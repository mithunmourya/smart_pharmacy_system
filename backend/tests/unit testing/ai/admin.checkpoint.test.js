
"use strict";

// =====================================================
// PHASE 7.28.2 — MONGODB CHECKPOINTER UNIT TESTS
//
// MongoDBSaver is mocked.
// No actual database connection is made.
// =====================================================

jest.mock(
  "@langchain/langgraph-checkpoint-mongodb",
  () => ({
    MongoDBSaver: jest.fn()
  })
);

const {
  MongoDBSaver
} = require("@langchain/langgraph-checkpoint-mongodb");

const {
  createAdminMongoCheckpointer
} = require("../../../ai/memory/checkpoint");

// =====================================================
// TEST DATA
// =====================================================

const TEST_DB = "smart_pharmacy_ai_test";

function mockMongoClient() {
  return {
    db: jest.fn(),
    appendMetadata: jest.fn()
  };
}

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.28.2 — Admin MongoDB Checkpointer",
  () => {

    let saver;
    let setup;

    beforeEach(() => {
      jest.clearAllMocks();

      setup = jest.fn().mockResolvedValue([]);

      saver = { setup };

      MongoDBSaver.mockImplementation(
        () => saver
      );
    });

    test(
      "creates a checkpointer using the supplied MongoDB client",
      async () => {
        const client = mockMongoClient();

        const result =
          await createAdminMongoCheckpointer({
            client,
            dbName: TEST_DB
          });

        expect(result).toBe(saver);

        expect(
          MongoDBSaver
        ).toHaveBeenCalledWith({
          client,
          dbName: TEST_DB,
          checkpointCollectionName:
            "checkpoints",
          checkpointWritesCollectionName:
            "checkpoint_writes"
        });

        expect(setup).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "rejects a missing MongoDB client",
      async () => {
        await expect(
          createAdminMongoCheckpointer({
            dbName: TEST_DB
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINTER_CLIENT_INVALID"
        });

        expect(
          MongoDBSaver
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects an invalid MongoDB client",
      async () => {
        await expect(
          createAdminMongoCheckpointer({
            client: {},
            dbName: TEST_DB
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINTER_CLIENT_INVALID"
        });

        expect(
          MongoDBSaver
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects an invalid database name",
      async () => {
        await expect(
          createAdminMongoCheckpointer({
            client: mockMongoClient(),
            dbName: ""
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINTER_DATABASE_INVALID"
        });

        expect(
          MongoDBSaver
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects errors returned by checkpoint setup",
      async () => {
        setup.mockResolvedValueOnce([
          new Error("Index creation failed")
        ]);

        await expect(
          createAdminMongoCheckpointer({
            client: mockMongoClient(),
            dbName: TEST_DB
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINTER_INIT_FAILED",
          status: 503
        });

        expect(setup).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "normalizes an exception thrown by checkpoint setup",
      async () => {
        setup.mockRejectedValueOnce(
          new Error("MongoDB unavailable")
        );

        await expect(
          createAdminMongoCheckpointer({
            client: mockMongoClient(),
            dbName: TEST_DB
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINTER_INIT_FAILED",
          status: 503
        });

        expect(setup).toHaveBeenCalledTimes(1);
      }
    );
  }
);
