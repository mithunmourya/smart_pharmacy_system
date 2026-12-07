
"use strict";

// Phase 7.29.2A — bootstrap composition and startup safety.
// Does not connect to MongoDB or call the live Gemini provider.

const {
  createAdminPipelineBootstrap
} = require(
  "../../../ai/memory/admin.pipeline-bootstrap"
);

const {
  INDEX_NAME: USER_INDEX
} = require(
  "../../../ai/memory/admin.request-message-index"
);

const {
  ASSISTANT_INDEX
} = require(
  "../../../ai/memory/admin.message-persistence"
);

// =====================================================
// EXPECTED DATABASE INDEXES
// =====================================================

function expectedIndexes() {
  return [
    {
      name: "_id_",
      key: { _id: 1 },
      unique: true
    },
    {
      name: USER_INDEX,
      key: {
        conversationId: 1,
        memoryVersion: 1,
        clientRequestId: 1
      },
      unique: true,
      partialFilterExpression: {
        sender: "user",
        clientRequestId: {
          $type: "string"
        }
      }
    },
    {
      name: ASSISTANT_INDEX,
      key: {
        conversationId: 1,
        memoryVersion: 1,
        userMessageId: 1
      },
      unique: true,
      partialFilterExpression: {
        sender: "assistant",
        userMessageId: {
          $type: "objectId"
        }
      }
    }
  ];
}

// =====================================================
// MOCK MONGODB AND GRAPH DEPENDENCIES
// =====================================================

function setup() {

  const conversations = {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    insertOne: jest.fn(),
    updateOne: jest.fn()
  };

  const messages = {
    indexes: jest.fn().mockResolvedValue(
      expectedIndexes()
    ),
    findOne: jest.fn(),
    insertOne: jest.fn(),
    updateOne: jest.fn(),
    createIndex: jest.fn(),
    dropIndex: jest.fn(),
    deleteMany: jest.fn()
  };

  const db = {
    collection: jest.fn(name => {
      if (name === "chat_conversations") {
        return conversations;
      }

      if (name === "chat_messages") {
        return messages;
      }

      throw new Error("Unknown collection");
    })
  };

  const mongoClient = {
    db: jest.fn().mockReturnValue(db)
  };

  const checkpointer = {
    getTuple: jest.fn(),
    put: jest.fn(),
    putWrites: jest.fn(),
    list: jest.fn(async function* () {})
  };

  const createCheckpointer =
    jest.fn().mockResolvedValue(checkpointer);

  const reasonAboutQuestion = jest.fn();
  const buildGraph = jest.fn();

  const input = {
    mongoClient,
    dbName: "smart_pharmacy_ai_test",
    reasonAboutQuestion,
    createCheckpointer,
    buildGraph
  };

  return {
    input,
    mongoClient,
    db,
    conversations,
    messages,
    checkpointer,
    createCheckpointer,
    reasonAboutQuestion,
    buildGraph
  };
}

// =====================================================
// CHECK THAT BOOTSTRAP PERFORMS NO WRITES
// =====================================================

function assertNoWrites(s) {

  expect(
    s.conversations.findOneAndUpdate
  ).not.toHaveBeenCalled();

  expect(
    s.conversations.insertOne
  ).not.toHaveBeenCalled();

  expect(
    s.messages.insertOne
  ).not.toHaveBeenCalled();

  expect(
    s.messages.createIndex
  ).not.toHaveBeenCalled();

  expect(
    s.messages.dropIndex
  ).not.toHaveBeenCalled();

  expect(
    s.messages.deleteMany
  ).not.toHaveBeenCalled();

  expect(
    s.checkpointer.put
  ).not.toHaveBeenCalled();

  expect(
    s.checkpointer.putWrites
  ).not.toHaveBeenCalled();

  expect(
    s.reasonAboutQuestion
  ).not.toHaveBeenCalled();

  expect(
    s.buildGraph
  ).not.toHaveBeenCalled();
}

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.29.2A — Admin pipeline bootstrap",
  () => {

    test(
      "assembles a request-bound Admin pipeline after verifying indexes",
      async () => {

        const s = setup();

        const result =
          await createAdminPipelineBootstrap(
            s.input
          );

        expect(
          result.indexReadiness
        ).toEqual({
          ready: true,
          indexes: [
            USER_INDEX,
            ASSISTANT_INDEX
          ]
        });

        expect(
          typeof result.pipeline.send
        ).toBe("function");

        expect(
          Object.isFrozen(result)
        ).toBe(true);

        expect(
          s.mongoClient.db
        ).toHaveBeenCalledWith(
          "smart_pharmacy_ai_test"
        );

        expect(
          s.db.collection
        ).toHaveBeenCalledWith(
          "chat_conversations"
        );

        expect(
          s.db.collection
        ).toHaveBeenCalledWith(
          "chat_messages"
        );

        expect(
          s.createCheckpointer
        ).toHaveBeenCalledWith({
          client: s.mongoClient,
          dbName: "smart_pharmacy_ai_test"
        });

        assertNoWrites(s);
      }
    );

    test(
      "index audit runs before the MongoDBSaver is constructed",
      async () => {

        const s = setup();

        s.messages.indexes.mockResolvedValue([]);

        await expect(
          createAdminPipelineBootstrap(s.input)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_USER_REQUEST_INDEX_NOT_READY",
          status: 503
        });

        expect(
          s.createCheckpointer
        ).not.toHaveBeenCalled();

        assertNoWrites(s);
      }
    );

    test(
      "legacy unique index prevents bootstrap without dropping indexes",
      async () => {

        const s = setup();

        s.messages.indexes.mockResolvedValue([
          ...expectedIndexes(),
          {
            name: "unique_message_request_idx",
            unique: true,
            key: {
              conversationId: 1,
              clientRequestId: 1
            }
          }
        ]);

        await expect(
          createAdminPipelineBootstrap(s.input)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_LEGACY_REQUEST_INDEX_PRESENT"
        });

        expect(
          s.createCheckpointer
        ).not.toHaveBeenCalled();

        assertNoWrites(s);
      }
    );

    test(
      "missing assistant index prevents bootstrap",
      async () => {

        const s = setup();

        s.messages.indexes.mockResolvedValue(
          expectedIndexes().slice(0, 2)
        );

        await expect(
          createAdminPipelineBootstrap(s.input)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_ASSISTANT_INDEX_NOT_READY"
        });

        expect(
          s.createCheckpointer
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "MongoDB index-read failure aborts before graph construction",
      async () => {

        const s = setup();

        s.messages.indexes.mockRejectedValue(
          new Error("secret MongoDB URI")
        );

        await expect(
          createAdminPipelineBootstrap(s.input)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_INDEX_AUDIT_READ_FAILED",
          status: 503
        });

        expect(
          s.createCheckpointer
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "checkpoint construction failure is sanitized",
      async () => {

        const s = setup();

        s.createCheckpointer.mockRejectedValue(
          new Error("private connection details")
        );

        await expect(
          createAdminPipelineBootstrap(s.input)
        ).rejects.toMatchObject({
          code:
            "ADMIN_PIPELINE_CHECKPOINTER_UNAVAILABLE",
          status: 503
        });

        assertNoWrites(s);
      }
    );

    test(
      "an invalid MongoDBSaver fails closed",
      async () => {

        const s = setup();

        s.createCheckpointer.mockResolvedValue({
          getTuple() {}
        });

        await expect(
          createAdminPipelineBootstrap(s.input)
        ).rejects.toMatchObject({
          code:
            "ADMIN_PIPELINE_CHECKPOINTER_UNAVAILABLE"
        });
      }
    );

    test(
      "no MongoDB client fails before accessing collections",
      async () => {

        const s = setup();

        await expect(
          createAdminPipelineBootstrap({
            ...s.input,
            mongoClient: null
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_PIPELINE_BOOTSTRAP_CONFIG_INVALID",
          status: 500
        });

        expect(
          s.mongoClient.db
        ).not.toHaveBeenCalled();

        expect(
          s.createCheckpointer
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "missing database name or reasoning callback fails closed",
      async () => {

        const s = setup();

        for (const invalid of [
          { dbName: "" },
          { reasonAboutQuestion: null }
        ]) {

          await expect(
            createAdminPipelineBootstrap({
              ...s.input,
              ...invalid
            })
          ).rejects.toMatchObject({
            code:
              "ADMIN_PIPELINE_BOOTSTRAP_CONFIG_INVALID"
          });
        }

        expect(
          s.mongoClient.db
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "invalid optional tool session factory is rejected",
      async () => {

        const s = setup();

        await expect(
          createAdminPipelineBootstrap({
            ...s.input,
            makeToolSession: {}
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_PIPELINE_BOOTSTRAP_CONFIG_INVALID"
        });
      }
    );

    test(
      "malformed MongoDB collection is rejected",
      async () => {

        const s = setup();

        s.db.collection.mockReturnValue({});

        await expect(
          createAdminPipelineBootstrap(s.input)
        ).rejects.toMatchObject({
          code:
            "ADMIN_PIPELINE_BOOTSTRAP_DATABASE_INVALID"
        });

        expect(
          s.createCheckpointer
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "bootstrap never runs Gemini, tools, graph nodes or message writes",
      async () => {

        const s = setup();
        const makeToolSession = jest.fn();

        await createAdminPipelineBootstrap({
          ...s.input,
          makeToolSession
        });

        expect(
          makeToolSession
        ).not.toHaveBeenCalled();

        assertNoWrites(s);
      }
    );
  }
);
