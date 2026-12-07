
"use strict";

// Phase 7.28.6C3B — Real MongoDB Admin transcript persistence.
// Runs against smart_pharmacy_ai_test only.
// No live Gemini calls and no TiDB queries.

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
  ensureAdminAssistantMessageIndex,
  createAdminMessagePersistence,
  ASSISTANT_INDEX
} = require(
  "../../../ai/memory/admin.message-persistence"
);

const {
  ensureAdminRequestMessageIndex
} = require(
  "../../../ai/memory/admin.request-message-index"
);

const {
  createAdminRequestIdempotency
} = require(
  "../../../ai/memory/admin.request-idempotency"
);

jest.setTimeout(45000);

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
  "Which medicines have low stock?";

const ANSWER =
  "This is a saved test answer.";

let client;
let conversations;
let messages;
let persistence;
let idempotency;

const createdIds = [];

// =====================================================
// TEST CONVERSATION FIXTURE
// =====================================================

async function fixture({
  status = "active",
  expiresAt
} = {}) {
  const clientRequestId =
    randomUUID();

  const leaseId =
    randomUUID();

  const graphThreadId =
    randomUUID();

  const doc = {
    _id: new ObjectId(),

    userId: ADMIN.userId,

    role: "Admin",

    kind: "admin",

    status,

    adminSlot: 1,

    graphThreadId,

    memoryVersion: 0,

    lastSequence: 0,

    activeRequest: {
      clientRequestId,

      leaseId,

      memoryVersion: 0,

      startedAt:
        new Date(
          Date.now() - 1000
        ),

      expiresAt:
        expiresAt ||
        new Date(
          Date.now() + 180000
        )
    }
  };

  await conversations.insertOne(doc);

  createdIds.push(doc._id);

  return {
    doc,

    trustedAuthContext: ADMIN,

    conversationId:
      doc._id.toHexString(),

    clientRequestId,

    leaseId,

    graphThreadId,

    memoryVersion: 0
  };
}

// =====================================================
// TEST HELPERS
// =====================================================

async function saveUser(
  f,
  extra = {}
) {
  return persistence.saveUser({
    ...f,
    content: QUESTION,
    ...extra
  });
}

async function saveAssistant(
  f,
  userMessageId,
  extra = {}
) {
  return persistence.saveAssistant({
    ...f,

    userMessageId,

    content: ANSWER,

    ...extra
  });
}

async function savedMessages(f) {
  return messages
    .find({
      conversationId:
        f.doc._id
    })
    .sort({
      sequence: 1
    })
    .toArray();
}

// =====================================================
// CONNECT TO ISOLATED TEST DATABASE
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
        serverSelectionTimeoutMS:
          10000,

        runtimeAdapters: {
          os
        }
      }
    );

    await client.connect();

    const db =
      client.db(DB_NAME);

    conversations =
      db.collection(
        "chat_conversations"
      );

    messages =
      db.collection(
        "chat_messages"
      );

    // Preserve the user request-id index
    // from Phase 7.28.6C2C.

    await ensureAdminRequestMessageIndex({
      messagesCollection: messages
    });

    // Add an independent assistant-result index.

    await ensureAdminAssistantMessageIndex({
      messagesCollection: messages
    });

    persistence =
      createAdminMessagePersistence({
        conversationsCollection:
          conversations,

        messagesCollection:
          messages
      });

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
// CLEAN UP GENERATED TEST DATA
// =====================================================

afterEach(
  async () => {

    const ids =
      createdIds.splice(0);

    if (
      !ids.length ||
      !messages ||
      !conversations
    ) {
      return;
    }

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
);

afterAll(
  async () => {

    try {
      if (
        createdIds.length &&
        messages &&
        conversations
      ) {
        const ids =
          createdIds.splice(0);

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
  "Phase 7.28.6C3B — Canonical Admin messages",
  () => {

    test(
      "creates the unique assistant-to-user-turn index",
      async () => {

        const index =
          (
            await messages.indexes()
          ).find(
            x =>
              x.name ===
              ASSISTANT_INDEX
          );

        expect(index).toMatchObject({
          unique: true,

          key: {
            conversationId: 1,
            memoryVersion: 1,
            userMessageId: 1
          },

          partialFilterExpression: {
            sender: "assistant",

            userMessageId: {
              $type: "objectId"
            }
          }
        });

        await expect(
          ensureAdminAssistantMessageIndex({
            messagesCollection:
              messages
          })
        ).resolves.toEqual({
          indexName:
            ASSISTANT_INDEX
        });
      }
    );

    test(
      "persists canonical user message with sequence 1 under the lease",
      async () => {

        const f =
          await fixture();

        const result =
          await saveUser(f);

        expect(result).toMatchObject({
          status: "saved",
          alreadySaved: false,
          sequence: 1
        });

        const stored =
          await messages.findOne({
            _id:
              new ObjectId(
                result.messageId
              )
          });

        expect(stored).toMatchObject({
          sender: "user",
          content: QUESTION,

          requestStatus:
            "processing",

          clientRequestId:
            f.clientRequestId,

          memoryVersion: 0,

          leaseId: f.leaseId
        });

        expect(
          (
            await conversations.findOne({
              _id: f.doc._id
            })
          ).lastSequence
        ).toBe(1);
      }
    );

    test(
      "repeated saveUser reuses the same message without new sequence",
      async () => {

        const f =
          await fixture();

        const first =
          await saveUser(f);

        const second =
          await saveUser(f);

        expect(second).toEqual({
          ...first,
          alreadySaved: true
        });

        expect(
          await savedMessages(f)
        ).toHaveLength(1);

        expect(
          (
            await conversations.findOne({
              _id: f.doc._id
            })
          ).lastSequence
        ).toBe(1);
      }
    );

    test(
      "the same request ID with changed content is rejected",
      async () => {

        const f =
          await fixture();

        await saveUser(f);

        await expect(
          saveUser(f, {
            content:
              "A different question"
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_ID_REUSED",

          status: 409
        });

        expect(
          await savedMessages(f)
        ).toHaveLength(1);
      }
    );

    test(
      "saves assistant in sequence and integrates with confirmCompleted and lookup",
      async () => {

        const f =
          await fixture();

        const user =
          await saveUser(f);

        const assistant =
          await saveAssistant(
            f,
            user.messageId
          );

        expect(assistant).toMatchObject({
          status: "saved",
          alreadySaved: false,
          sequence: 2
        });

        const stored =
          await messages.findOne({
            _id:
              new ObjectId(
                assistant.messageId
              )
          });

        expect(
          stored.sender
        ).toBe("assistant");

        expect(
          stored.userMessageId
        ).toEqual(
          new ObjectId(
            user.messageId
          )
        );

        await expect(
          idempotency.confirmCompleted({
            ...f,

            content: QUESTION,

            userMessageId:
              user.messageId,

            assistantMessageId:
              assistant.messageId
          })
        ).resolves.toEqual({
          status: "completed",

          alreadyCompleted: false
        });

        await expect(
          idempotency.lookup({
            trustedAuthContext:
              ADMIN,

            conversationId:
              f.conversationId,

            clientRequestId:
              f.clientRequestId,

            content: QUESTION
          })
        ).resolves.toEqual({
          status: "completed",

          userMessage: {
            id: user.messageId,

            content: QUESTION,

            sequence: 1
          },

          assistantMessage: {
            id:
              assistant.messageId,

            content: ANSWER,

            sequence: 2
          }
        });
      }
    );

    test(
      "repeated assistant save returns one canonical answer",
      async () => {

        const f =
          await fixture();

        const user =
          await saveUser(f);

        const first =
          await saveAssistant(
            f,
            user.messageId
          );

        const second =
          await saveAssistant(
            f,
            user.messageId
          );

        expect(second).toEqual({
          ...first,
          alreadySaved: true
        });

        expect(
          await savedMessages(f)
        ).toHaveLength(2);
      }
    );

    test(
      "different assistant content for the same user message conflicts",
      async () => {

        const f =
          await fixture();

        const user =
          await saveUser(f);

        await saveAssistant(
          f,
          user.messageId
        );

        await expect(
          saveAssistant(
            f,
            user.messageId,
            {
              content:
                "Changed answer"
            }
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_ASSISTANT_RESULT_CONFLICT",

          status: 409
        });
      }
    );

    test(
      "assistant cannot be saved without a persisted matching user message",
      async () => {

        const f =
          await fixture();

        await expect(
          saveAssistant(
            f,
            new ObjectId()
              .toHexString()
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_TRANSCRIPT_NOT_READY",

          status: 409
        });

        expect(
          await savedMessages(f)
        ).toHaveLength(0);
      }
    );

    test(
      "simultaneous same-request user saves produce exactly one message",
      async () => {

        const f =
          await fixture();

        const results =
          await Promise.all([
            saveUser(f),
            saveUser(f)
          ]);

        expect(
          results.filter(
            r =>
              r.alreadySaved ===
              false
          )
        ).toHaveLength(1);

        expect(
          results.filter(
            r =>
              r.alreadySaved ===
              true
          )
        ).toHaveLength(1);

        expect(
          results[0].messageId
        ).toBe(
          results[1].messageId
        );

        expect(
          await savedMessages(f)
        ).toHaveLength(1);
      }
    );

    test(
      "simultaneous assistant saves produce exactly one answer",
      async () => {

        const f =
          await fixture();

        const user =
          await saveUser(f);

        const results =
          await Promise.all([
            saveAssistant(
              f,
              user.messageId
            ),

            saveAssistant(
              f,
              user.messageId
            )
          ]);

        expect(
          results.filter(
            r =>
              r.alreadySaved ===
              false
          )
        ).toHaveLength(1);

        expect(
          results.filter(
            r =>
              r.alreadySaved ===
              true
          )
        ).toHaveLength(1);

        expect(
          results[0].messageId
        ).toBe(
          results[1].messageId
        );

        expect(
          await savedMessages(f)
        ).toHaveLength(2);
      }
    );

    test(
      "another Admin cannot write to an owned conversation",
      async () => {

        const f =
          await fixture();

        await expect(
          saveUser(f, {
            trustedAuthContext:
              OTHER_ADMIN
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });

        expect(
          await savedMessages(f)
        ).toHaveLength(0);
      }
    );

    test(
      "wrong lease ID blocks writes without advancing sequence",
      async () => {

        const f =
          await fixture();

        await expect(
          saveUser(f, {
            leaseId: randomUUID()
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          (
            await conversations.findOne({
              _id: f.doc._id
            })
          ).lastSequence
        ).toBe(0);
      }
    );

    test(
      "expired lease blocks both kinds of messages",
      async () => {

        const f =
          await fixture({
            expiresAt:
              new Date(
                Date.now() - 1000
              )
          });

        await expect(
          saveUser(f)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        await expect(
          saveAssistant(
            f,
            new ObjectId()
              .toHexString()
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });
      }
    );

    test(
      "cleared memory generation prevents stale message persistence",
      async () => {

        const f =
          await fixture();

        await conversations.updateOne(
          {
            _id: f.doc._id
          },
          {
            $inc: {
              memoryVersion: 1
            }
          }
        );

        await expect(
          saveUser(f)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });
      }
    );

    test(
      "deleting conversations are inaccessible for message writes",
      async () => {

        const f =
          await fixture({
            status: "deleting"
          });

        await expect(
          saveUser(f)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });
      }
    );

    test(
      "successive leased turns retain monotonic sequence numbers",
      async () => {

        const f =
          await fixture();

        const user1 =
          await saveUser(f);

        const answer1 =
          await saveAssistant(
            f,
            user1.messageId
          );

        const next = {
          ...f,

          clientRequestId:
            randomUUID(),

          leaseId:
            randomUUID()
        };

        await conversations.updateOne(
          {
            _id: f.doc._id
          },
          {
            $set: {
              activeRequest: {
                clientRequestId:
                  next.clientRequestId,

                leaseId:
                  next.leaseId,

                memoryVersion: 0,

                startedAt:
                  new Date(),

                expiresAt:
                  new Date(
                    Date.now() + 180000
                  )
              }
            }
          }
        );

        const user2 =
          await saveUser(next);

        const answer2 =
          await saveAssistant(
            next,
            user2.messageId
          );

        expect([
          user1.sequence,
          answer1.sequence,
          user2.sequence,
          answer2.sequence
        ]).toEqual([
          1, 2, 3, 4
        ]);

        expect(
          await savedMessages(f)
        ).toHaveLength(4);
      }
    );

    test(
      "invalid dependencies are rejected",
      () => {

        expect(
          () =>
            createAdminMessagePersistence({
              conversationsCollection: {},
              messagesCollection: {}
            })
        ).toThrow(
          "ADMIN_MESSAGE_PERSISTENCE_CONFIG_INVALID"
        );
      }
    );
  }
);
