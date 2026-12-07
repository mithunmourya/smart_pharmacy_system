
"use strict";

// Phase 7.28.6C2C — real MongoDB partial unique index tests.
// No Gemini, pharmacy SQL or production database access.

const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { MongoClient, ObjectId } = require("mongodb");

const {
  INDEX_NAME,
  ensureAdminRequestMessageIndex
} = require("../../../ai/memory/admin.request-message-index");

jest.setTimeout(45000);

const URI = process.env.MONGODB_TEST_URI;
const DB_NAME = process.env.MONGODB_TEST_DB_NAME;

let client;
let messages;

const createdConversationIds = [];

function newConversationId() {
  const id = new ObjectId();

  createdConversationIds.push(id);

  return id;
}

function message({
  conversationId = newConversationId(),
  memoryVersion = 0,
  sender = "user",
  clientRequestId = randomUUID(),
  sequence = 1,
  includeRequestId = true
} = {}) {
  return {
    _id: new ObjectId(),
    conversationId,
    memoryVersion,
    sender,
    sequence,
    content: "Test message",

    ...(includeRequestId ? { clientRequestId } : {})
  };
}

async function cleanup() {
  if (!messages || createdConversationIds.length === 0) {
    return;
  }

  const ids = createdConversationIds.splice(0);

  await messages.deleteMany({
    conversationId: {
      $in: ids
    }
  });
}

// =====================================================
// REAL MONGODB CONNECTION
// =====================================================

beforeAll(async () => {
  if (!URI || !/^mongodb(\+srv)?:\/\//.test(URI)) {
    throw new Error("MONGODB_TEST_URI_REQUIRED");
  }

  if (DB_NAME !== "smart_pharmacy_ai_test") {
    throw new Error("UNSAFE_MONGODB_TEST_DATABASE");
  }

  client = new MongoClient(URI, {
    serverSelectionTimeoutMS: 10000,

    runtimeAdapters: {
      os
    }
  });

  await client.connect();

  messages = client
    .db(DB_NAME)
    .collection("chat_messages");

  await ensureAdminRequestMessageIndex({
    messagesCollection: messages
  });
}, 45000);

afterEach(cleanup);

afterAll(async () => {
  try {
    await cleanup();
  } finally {
    if (client) {
      await client.close();
    }
  }
}, 45000);

// =====================================================
// INTEGRATION TESTS
// =====================================================

describe("Phase 7.28.6C2C — Request ID unique index", () => {

  // ===============================================
  // TEST 1 — INDEX CONFIGURATION
  // ===============================================

  test("creates the intended partial unique compound index", async () => {
    const indexes = await messages.indexes();

    const found = indexes.find(
      index => index.name === INDEX_NAME
    );

    expect(found).toMatchObject({
      name: INDEX_NAME,

      unique: true,

      key: {
        conversationId: 1,
        memoryVersion: 1,
        clientRequestId: 1
      },

      partialFilterExpression: {
        sender: "user",
        clientRequestId: {
          $type: "string"
        }
      }
    });

    // Running setup a second time must be safe.

    await expect(
      ensureAdminRequestMessageIndex({
        messagesCollection: messages
      })
    ).resolves.toEqual({
      indexName: INDEX_NAME
    });
  });

  // ===============================================
  // TEST 2 — DUPLICATE USER REQUEST
  // ===============================================

  test("rejects duplicate user requests within one conversation generation", async () => {
    const conversationId = newConversationId();
    const clientRequestId = randomUUID();

    await messages.insertOne(
      message({
        conversationId,
        clientRequestId
      })
    );

    await expect(
      messages.insertOne(
        message({
          conversationId,
          clientRequestId,
          sequence: 2
        })
      )
    ).rejects.toMatchObject({
      code: 11000
    });
  });

  // ===============================================
  // TEST 3 — CONCURRENT DUPLICATES
  // ===============================================

  test("concurrent duplicates have exactly one winner", async () => {
    const conversationId = newConversationId();
    const clientRequestId = randomUUID();

    const results = await Promise.allSettled([
      messages.insertOne(
        message({
          conversationId,
          clientRequestId
        })
      ),

      messages.insertOne(
        message({
          conversationId,
          clientRequestId,
          sequence: 2
        })
      )
    ]);

    expect(
      results.filter(r => r.status === "fulfilled")
    ).toHaveLength(1);

    const failed = results.filter(
      r => r.status === "rejected"
    );

    expect(failed).toHaveLength(1);

    expect(failed[0].reason.code).toBe(11000);
  });

  // ===============================================
  // TEST 4 — DIFFERENT REQUEST IDS
  // ===============================================

  test("different request IDs in the same conversation are allowed", async () => {
    const conversationId = newConversationId();

    await messages.insertOne(
      message({
        conversationId
      })
    );

    await expect(
      messages.insertOne(
        message({
          conversationId,
          sequence: 2
        })
      )
    ).resolves.toHaveProperty(
      "acknowledged",
      true
    );
  });

  // ===============================================
  // TEST 5 — DIFFERENT CONVERSATIONS
  // ===============================================

  test("same request ID is allowed in a different conversation", async () => {
    const clientRequestId = randomUUID();

    await messages.insertOne(
      message({
        clientRequestId
      })
    );

    await expect(
      messages.insertOne(
        message({
          clientRequestId
        })
      )
    ).resolves.toHaveProperty(
      "acknowledged",
      true
    );
  });

  // ===============================================
  // TEST 6 — NEW MEMORY GENERATION
  // ===============================================

  test("a new memoryVersion can reuse a previous request ID", async () => {
    const conversationId = newConversationId();
    const clientRequestId = randomUUID();

    await messages.insertOne(
      message({
        conversationId,
        clientRequestId
      })
    );

    await expect(
      messages.insertOne(
        message({
          conversationId,
          clientRequestId,
          memoryVersion: 1,
          sequence: 2
        })
      )
    ).resolves.toHaveProperty(
      "acknowledged",
      true
    );
  });

  // ===============================================
  // TEST 7 — ASSISTANT MESSAGE EXCLUSION
  // ===============================================

  test("assistant messages do not participate in the unique request key", async () => {
    const conversationId = newConversationId();
    const clientRequestId = randomUUID();

    await messages.insertOne(
      message({
        conversationId,
        clientRequestId,
        sender: "assistant"
      })
    );

    await expect(
      messages.insertOne(
        message({
          conversationId,
          clientRequestId,
          sender: "assistant",
          sequence: 2
        })
      )
    ).resolves.toHaveProperty(
      "acknowledged",
      true
    );
  });

  // ===============================================
  // TEST 8 — MISSING REQUEST ID
  // ===============================================

  test("messages without clientRequestId are excluded from the index", async () => {
    const conversationId = newConversationId();

    await messages.insertOne(
      message({
        conversationId,
        includeRequestId: false
      })
    );

    await expect(
      messages.insertOne(
        message({
          conversationId,
          includeRequestId: false,
          sequence: 2
        })
      )
    ).resolves.toHaveProperty(
      "acknowledged",
      true
    );
  });

  // ===============================================
  // TEST 9 — INVALID DEPENDENCY
  // ===============================================

  test("rejects an invalid collection dependency", async () => {
    await expect(
      ensureAdminRequestMessageIndex({
        messagesCollection: {}
      })
    ).rejects.toMatchObject({
      code: "ADMIN_MESSAGE_INDEX_COLLECTION_INVALID",
      status: 500
    });
  });
});
