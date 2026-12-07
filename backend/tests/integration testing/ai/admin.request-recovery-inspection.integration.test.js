
"use strict";

// Phase 7.28.6C3D1 — real MongoDB read-only recovery inspection.
// Requires isolated smart_pharmacy_ai_test database.
// No Gemini or pharmacy database tools.

const os = require("node:os");
const { randomInt, randomUUID } = require("node:crypto");
const { MongoClient, ObjectId } = require("mongodb");

const {
  createAdminRequestRecoveryInspection
} = require("../../../ai/memory/admin.request-recovery-inspection");

jest.setTimeout(45000);

const URI = process.env.MONGODB_TEST_URI;
const DB = process.env.MONGODB_TEST_DB_NAME;

const ADMIN = {
  role: "Admin",
  userId: randomInt(1000000, 1000000000)
};

const OTHER = {
  role: "Admin",
  userId: ADMIN.userId + 1
};

const QUESTION = "Summarize today's stock.";
const ANSWER = "Stock summary saved.";

let client;
let conversations;
let messages;
let inspection;

const created = [];

// =====================================================
// CREATE TEST CONVERSATION
// =====================================================

async function fixture({
  lease = "none",
  status = "active"
} = {}) {
  const conversationId = new ObjectId();
  const clientRequestId = randomUUID();

  const activeRequest = lease === "none" ? null : {
    leaseId: randomUUID(),
    clientRequestId:
      lease === "other" ? randomUUID() : clientRequestId,
    memoryVersion: 0,
    startedAt: new Date(Date.now() - 1000),
    expiresAt: new Date(
      Date.now() + (lease === "expired" ? -1000 : 180000)
    )
  };

  const doc = {
    _id: conversationId,
    userId: ADMIN.userId,
    role: "Admin",
    kind: "admin",
    status,
    adminSlot: 1,
    graphThreadId: randomUUID(),
    memoryVersion: 0,
    lastSequence: 0,
    activeRequest
  };

  await conversations.insertOne(doc);
  created.push(conversationId);

  return {
    doc,
    input: {
      trustedAuthContext: ADMIN,
      conversationId: conversationId.toHexString(),
      clientRequestId,
      content: QUESTION
    }
  };
}

// =====================================================
// INSERT CANONICAL TEST USER MESSAGE
// =====================================================

async function putUser(f, {
  requestStatus = "processing",
  content = QUESTION
} = {}) {
  const doc = {
    _id: new ObjectId(),
    conversationId: f.doc._id,
    memoryVersion: 0,
    sender: "user",
    sequence: 1,
    content,
    clientRequestId: f.input.clientRequestId,
    requestStatus
  };

  await messages.insertOne(doc);
  return doc;
}

// =====================================================
// INSERT CANONICAL TEST ASSISTANT MESSAGE
// =====================================================

async function putAssistant(f, user) {
  const doc = {
    _id: new ObjectId(),
    conversationId: f.doc._id,
    memoryVersion: 0,
    sender: "assistant",
    sequence: 2,
    content: ANSWER,
    userMessageId: user._id
  };

  await messages.insertOne(doc);
  return doc;
}

// =====================================================
// CLEANUP
// =====================================================

async function clean() {
  if (!conversations || !created.length) return;

  const ids = created.splice(0);

  await messages.deleteMany({
    conversationId: { $in: ids }
  });

  await conversations.deleteMany({
    _id: { $in: ids }
  });
}

// =====================================================
// CONNECT TO ISOLATED TEST MONGODB
// =====================================================

beforeAll(async () => {
  if (!URI || !/^mongodb(\+srv)?:\/\//.test(URI)) {
    throw new Error("MONGODB_TEST_URI_REQUIRED");
  }

  if (DB !== "smart_pharmacy_ai_test") {
    throw new Error("UNSAFE_MONGODB_TEST_DATABASE");
  }

  client = new MongoClient(URI, {
    serverSelectionTimeoutMS: 10000,
    runtimeAdapters: { os }
  });

  await client.connect();

  const database = client.db(DB);

  conversations = database.collection("chat_conversations");
  messages = database.collection("chat_messages");

  inspection = createAdminRequestRecoveryInspection({
    conversationsCollection: conversations,
    messagesCollection: messages
  });
}, 45000);

afterEach(clean);

afterAll(async () => {
  try {
    await clean();
  } finally {
    if (client) await client.close();
  }
}, 45000);

// =====================================================
// RECOVERY INSPECTION TESTS
// =====================================================

describe("Phase 7.28.6C3D1 — Admin recovery inspection", () => {

  test("new request with no transcript or lease is new", async () => {
    const f = await fixture();

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "new"
    });
  });

  test("a lease acquired before user persistence is reserved", async () => {
    const f = await fixture({ lease: "own" });

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "reserved"
    });
  });

  test("another live lease reports busy without exposing its token", async () => {
    const f = await fixture({ lease: "other" });

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "busy"
    });
  });

  test("existing user message without assistant remains processing", async () => {
    const f = await fixture({ lease: "own" });
    const user = await putUser(f);

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "processing",
      userMessageId: user._id.toHexString()
    });
  });

  test("saved answer before confirmation is recognized without replay", async () => {
    const f = await fixture({ lease: "own" });
    const user = await putUser(f);
    const assistant = await putAssistant(f, user);

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "answer_saved",
      userMessageId: user._id.toHexString(),
      assistantMessageId: assistant._id.toHexString()
    });
  });

  test("completed saved result is identifiable even after lease release", async () => {
    const f = await fixture();
    const user = await putUser(f, {
      requestStatus: "completed"
    });

    const assistant = await putAssistant(f, user);

    await messages.updateOne(
      { _id: user._id },
      {
        $set: {
          assistantMessageId: assistant._id
        }
      }
    );

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "completed",
      userMessageId: user._id.toHexString(),
      assistantMessageId: assistant._id.toHexString()
    });
  });

  test("completed user record with no stored answer fails closed", async () => {
    const f = await fixture();

    await putUser(f, {
      requestStatus: "completed"
    });

    await expect(
      inspection.inspect(f.input)
    ).rejects.toMatchObject({
      code: "ADMIN_REQUEST_RESULT_INCOMPLETE",
      status: 503
    });
  });

  test("same request ID with different question is rejected", async () => {
    const f = await fixture({ lease: "own" });
    await putUser(f);

    await expect(
      inspection.inspect({
        ...f.input,
        content: "Changed question"
      })
    ).rejects.toMatchObject({
      code: "ADMIN_REQUEST_ID_REUSED",
      status: 409
    });
  });

  test("expired lease with saved answer requires explicit recovery", async () => {
    const f = await fixture({ lease: "expired" });
    const user = await putUser(f);

    await putAssistant(f, user);

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "recovery_required",
      stage: "answer_saved"
    });
  });

  test("uncompleted user record without lease requires explicit recovery", async () => {
    const f = await fixture();
    await putUser(f);

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "recovery_required",
      stage: "user_saved"
    });
  });

  test("expired lease without saved user cannot be taken over", async () => {
    const f = await fixture({ lease: "expired" });

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "recovery_required",
      stage: "lease_reserved"
    });
  });

  test("failed user request remains failed without automatic retry", async () => {
    const f = await fixture();
    await putUser(f, {
      requestStatus: "failed"
    });

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "failed"
    });
  });

  test("other Admin sees 404 and cannot inspect messages", async () => {
    const f = await fixture({ lease: "own" });
    await putUser(f);

    await expect(
      inspection.inspect({
        ...f.input,
        trustedAuthContext: OTHER
      })
    ).rejects.toMatchObject({
      code: "ADMIN_CONVERSATION_NOT_FOUND",
      status: 404
    });
  });

  test("deleted conversation is inaccessible", async () => {
    const f = await fixture({
      status: "deleting"
    });

    await expect(
      inspection.inspect(f.input)
    ).rejects.toMatchObject({
      code: "ADMIN_CONVERSATION_NOT_FOUND",
      status: 404
    });
  });

  test("previous memory generation is invisible after clear", async () => {
    const f = await fixture();

    await putUser(f, {
      requestStatus: "completed"
    });

    await conversations.updateOne(
      { _id: f.doc._id },
      {
        $inc: {
          memoryVersion: 1
        }
      }
    );

    await expect(
      inspection.inspect(f.input)
    ).resolves.toEqual({
      status: "new"
    });
  });

  test("inspection never updates the conversation or transcript", async () => {
    const f = await fixture({ lease: "own" });
    await putUser(f);

    const beforeConversation = await conversations.findOne({
      _id: f.doc._id
    });

    const beforeMessages = await messages.find({
      conversationId: f.doc._id
    }).toArray();

    await inspection.inspect(f.input);

    const afterConversation = await conversations.findOne({
      _id: f.doc._id
    });

    const afterMessages = await messages.find({
      conversationId: f.doc._id
    }).toArray();

    expect(afterConversation).toEqual(beforeConversation);
    expect(afterMessages).toEqual(beforeMessages);
  });

  test("invalid factory dependencies are rejected", () => {
    expect(
      () => createAdminRequestRecoveryInspection({})
    ).toThrow(
      "ADMIN_RECOVERY_INSPECTION_CONFIG_INVALID"
    );
  });
});
