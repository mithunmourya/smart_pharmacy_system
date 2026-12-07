
"use strict";

// =====================================================
// PHASE 7.28.6C2B — REAL MONGODB IDEMPOTENCY TESTS
//
// Uses the isolated smart_pharmacy_ai_test database.
// No Gemini calls or pharmacy SQL queries.
// =====================================================

const os = require("node:os");

const {
  randomUUID,
  randomInt
} = require("node:crypto");

const {
  MongoClient,
  ObjectId
} = require("mongodb");

const {
  createAdminRequestIdempotency
} = require(
  "../../../ai/memory/admin.request-idempotency"
);

jest.setTimeout(45000);

// =====================================================
// TEST CONFIG
// =====================================================

const URI =
  process.env.MONGODB_TEST_URI;

const DB_NAME =
  process.env.MONGODB_TEST_DB_NAME;

const ADMIN = {
  role: "Admin",
  userId: randomInt(
    1000000,
    1000000000
  )
};

const OTHER_ADMIN = {
  role: "Admin",
  userId: ADMIN.userId + 1
};

const QUESTION =
  "Analyze November sales.";

const ANSWER =
  "Saved November analysis.";

// =====================================================
// TEST RESOURCES
// =====================================================

let client;
let conversations;
let messages;
let idempotency;

const createdConversations = [];

// =====================================================
// CREATE TEST CONVERSATION AND MESSAGES
// =====================================================

async function fixture({
  status = "processing",
  assistant = true,
  active = true
} = {}) {

  const conversationId =
    new ObjectId();

  const clientRequestId =
    randomUUID();

  const graphThreadId =
    randomUUID();

  const leaseId =
    randomUUID();

  const userMessageId =
    new ObjectId();

  const assistantMessageId =
    new ObjectId();

  const activeRequest = active
    ? {
        leaseId,

        clientRequestId,

        memoryVersion: 0,

        startedAt: new Date(
          Date.now() - 1000
        ),

        expiresAt: new Date(
          Date.now() + 180000
        )
      }
    : null;

  const conversation = {
    _id: conversationId,

    userId: ADMIN.userId,

    role: "Admin",

    kind: "admin",

    status: "active",

    adminSlot: 1,

    graphThreadId,

    memoryVersion: 0,

    activeRequest
  };

  const userMessage = {
    _id: userMessageId,

    conversationId,

    sender: "user",

    sequence: 1,

    memoryVersion: 0,

    clientRequestId,

    content: QUESTION,

    requestStatus: status,

    ...(
      status === "completed"
        ? { assistantMessageId }
        : {}
    )
  };

  const assistantMessage = {
    _id: assistantMessageId,

    conversationId,

    sender: "assistant",

    sequence: 2,

    memoryVersion: 0,

    content: ANSWER
  };

  createdConversations.push(
    conversationId
  );

  await conversations.insertOne(
    conversation
  );

  await messages.insertOne(
    userMessage
  );

  if (assistant) {
    await messages.insertOne(
      assistantMessage
    );
  }

  return {
    conversation,
    userMessage,
    assistantMessage,

    conversationId:
      conversationId.toHexString(),

    clientRequestId,
    leaseId,
    graphThreadId,

    memoryVersion: 0,

    userMessageId:
      userMessageId.toHexString(),

    assistantMessageId:
      assistantMessageId.toHexString()
  };
}

// =====================================================
// HELPERS
// =====================================================

function lookup(
  f,
  extras = {}
) {
  return idempotency.lookup({
    trustedAuthContext: ADMIN,

    conversationId:
      f.conversationId,

    clientRequestId:
      f.clientRequestId,

    content: QUESTION,

    ...extras
  });
}

function confirm(
  f,
  extras = {}
) {
  return idempotency.confirmCompleted({
    trustedAuthContext: ADMIN,

    conversationId:
      f.conversationId,

    clientRequestId:
      f.clientRequestId,

    content: QUESTION,

    leaseId:
      f.leaseId,

    graphThreadId:
      f.graphThreadId,

    memoryVersion:
      f.memoryVersion,

    userMessageId:
      f.userMessageId,

    assistantMessageId:
      f.assistantMessageId,

    ...extras
  });
}

// =====================================================
// MONGODB CONNECTION
// =====================================================

beforeAll(
  async () => {

    if (
      !URI ||
      !/^mongodb(\+srv)?:\/\//.test(
        URI
      )
    ) {
      throw new Error(
        "MONGODB_TEST_URI_REQUIRED"
      );
    }

    if (
      DB_NAME !==
      "smart_pharmacy_ai_test"
    ) {
      throw new Error(
        "UNSAFE_MONGODB_TEST_DATABASE"
      );
    }

    client = new MongoClient(
      URI,
      {
        serverSelectionTimeoutMS: 10000,

        runtimeAdapters: {
          os
        }
      }
    );

    await client.connect();

    const database =
      client.db(DB_NAME);

    conversations =
      database.collection(
        "chat_conversations"
      );

    messages =
      database.collection(
        "chat_messages"
      );

    idempotency =
      createAdminRequestIdempotency({
        conversationsCollection:
          conversations,

        messagesCollection:
          messages
      });

  },
  45000
);

// =====================================================
// CLEAN UP AFTER EACH TEST
// =====================================================

afterEach(async () => {

  if (
    !client ||
    !createdConversations.length
  ) {
    return;
  }

  const ids =
    createdConversations.splice(0);

  await messages.deleteMany({
    conversationId: {
      $in: ids
    }
  });

  await conversations.deleteMany({
    _id: {
      $in: ids
    }
  });
});

// =====================================================
// FINAL CLEANUP
// =====================================================

afterAll(
  async () => {

    try {

      if (
        client &&
        createdConversations.length
      ) {
        const ids =
          createdConversations.splice(0);

        await messages.deleteMany({
          conversationId: {
            $in: ids
          }
        });

        await conversations.deleteMany({
          _id: {
            $in: ids
          }
        });
      }

    } finally {

      if (client) {
        await client.close();
      }
    }
  },
  45000
);

// =====================================================
// INTEGRATION TESTS
// =====================================================

describe(
  "Phase 7.28.6C2B — Persistent request idempotency",
  () => {

    test(
      "returns new when no user message exists for the request ID",
      async () => {

        const f =
          await fixture();

        expect(
          await lookup(
            f,
            {
              clientRequestId:
                randomUUID()
            }
          )
        ).toEqual({
          status: "new"
        });
      }
    );

    test(
      "an unfinished user turn returns processing",
      async () => {

        const f =
          await fixture();

        expect(
          await lookup(f)
        ).toEqual({
          status: "processing"
        });
      }
    );

    test(
      "failed turns stay failed instead of being automatically replayed",
      async () => {

        const f =
          await fixture({
            status: "failed"
          });

        expect(
          await lookup(f)
        ).toEqual({
          status: "failed"
        });
      }
    );

    test(
      "links saved transcript messages and retrieves them after lease release",
      async () => {

        const f =
          await fixture();

        await expect(
          confirm(f)
        ).resolves.toEqual({
          status: "completed",
          alreadyCompleted: false
        });

        // Simulate lease release after persistence.

        await conversations.updateOne(
          {
            _id:
              f.conversation._id
          },

          {
            $set: {
              activeRequest: null
            }
          }
        );

        const result =
          await lookup(f);

        expect(result).toEqual({
          status: "completed",

          userMessage: {
            id: f.userMessageId,

            content: QUESTION,

            sequence: 1
          },

          assistantMessage: {
            id:
              f.assistantMessageId,

            content: ANSWER,

            sequence: 2
          }
        });

        expect(
          await messages.countDocuments({
            conversationId:
              f.conversation._id
          })
        ).toBe(2);
      }
    );

    test(
      "two simultaneous completions cannot create duplicate outcomes",
      async () => {

        const f =
          await fixture();

        const results =
          await Promise.all([
            confirm(f),
            confirm(f)
          ]);

        expect(
          results.map(
            r => r.status
          )
        ).toEqual([
          "completed",
          "completed"
        ]);

        expect(
          results.filter(
            r =>
              r.alreadyCompleted ===
              false
          )
        ).toHaveLength(1);

        expect(
          results.filter(
            r =>
              r.alreadyCompleted ===
              true
          )
        ).toHaveLength(1);

        expect(
          await messages.countDocuments({
            conversationId:
              f.conversation._id
          })
        ).toBe(2);
      }
    );

    test(
      "a reused request ID with different question content is rejected",
      async () => {

        const f =
          await fixture();

        await expect(
          lookup(f, {
            content:
              "A different question."
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_ID_REUSED",

          status: 409
        });
      }
    );

    test(
      "another Admin cannot read or finalize an owned request",
      async () => {

        const f =
          await fixture();

        await expect(
          lookup(f, {
            trustedAuthContext:
              OTHER_ADMIN
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });

        await expect(
          confirm(f, {
            trustedAuthContext:
              OTHER_ADMIN
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });
      }
    );

    test(
      "stale lease tokens cannot mark a user turn completed",
      async () => {

        const f =
          await fixture();

        await expect(
          confirm(f, {
            leaseId:
              randomUUID()
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        const stored =
          await messages.findOne({
            _id:
              f.userMessage._id
          });

        expect(
          stored.requestStatus
        ).toBe("processing");
      }
    );

    test(
      "a missing assistant message blocks completion",
      async () => {

        const f =
          await fixture({
            assistant: false
          });

        await expect(
          confirm(f)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_TRANSCRIPT_NOT_READY",

          status: 409
        });

        const stored =
          await messages.findOne({
            _id:
              f.userMessage._id
          });

        expect(
          stored.requestStatus
        ).toBe("processing");
      }
    );

    test(
      "an incomplete saved result never returns fabricated assistant data",
      async () => {

        const f =
          await fixture({
            status: "completed",
            assistant: false,
            active: false
          });

        await expect(
          lookup(f)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_RESULT_INCOMPLETE",

          status: 503
        });
      }
    );

    test(
      "an old memory generation is excluded from completed request lookup",
      async () => {

        const f =
          await fixture({
            status: "completed",
            active: false
          });

        await conversations.updateOne(
          {
            _id:
              f.conversation._id
          },

          {
            $inc: {
              memoryVersion: 1
            }
          }
        );

        expect(
          await lookup(f)
        ).toEqual({
          status: "new"
        });
      }
    );

    test(
      "invalid request IDs are rejected",
      async () => {

        const f =
          await fixture();

        await expect(
          lookup(f, {
            clientRequestId:
              "bad-id"
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_ID_INVALID",

          status: 400
        });
      }
    );
  }
);
