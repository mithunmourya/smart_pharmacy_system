
"use strict";

// =====================================================
// PHASE 7.28.6B — REAL MONGODB CHECKPOINT TESTS
//
// Fix:
// MongoDB Node.js driver 7.8.0 may fail its initial
// handshake under Jest without an explicit OS adapter.
//
// Uses real MongoDB + MongoDBSaver + LangGraph.
// Gemini and pharmacy database calls remain mocked.
// =====================================================

const {
  randomUUID
} = require("node:crypto");

const os = require("node:os");

const {
  MongoClient,
  ObjectId
} = require("mongodb");

const {
  createAdminMongoCheckpointer
} = require("../../../ai/memory/checkpoint");

const {
  createAdminMultiStepGraph
} = require("../../../ai/agents/admin.multi-step.agent");

const {
  createAdminCheckpointCleanup
} = require("../../../ai/memory/admin.checkpoint-cleanup");

const {
  createAdminGeminiReasoner
} = require("../../../ai/agents/admin.gemini-reasoning");

const {
  createGeminiAdapter
} = require("../../../ai/services/gemini.adapter");

// =====================================================
// TEST CONFIGURATION
// =====================================================

jest.setTimeout(45000);

const URI = process.env.MONGODB_TEST_URI;

const DB_NAME =
  process.env.MONGODB_TEST_DB_NAME;

const ADMIN = {
  role: "Admin",
  userId: 101
};

const QUESTION =
  "Summarize the test pharmacy report.";

// =====================================================
// MONGODB JEST COMPATIBILITY FIX
//
// Applies to BOTH the original connection and the
// independently created connection.
//
// This fixes the missing driver metadata handshake
// error reported in MongoDB NODE-7832.
// =====================================================

const MONGO_CLIENT_OPTIONS = {
  serverSelectionTimeoutMS: 10000,

  runtimeAdapters: {
    os
  }
};

// =====================================================
// TEST RESOURCES
// =====================================================

let client;
let saver;

const createdThreads = new Set();

const createdConversationIds = [];

// =====================================================
// CHECKPOINT CONFIGURATION
// =====================================================

function config(threadId) {
  return {
    configurable: {
      thread_id: threadId
    }
  };
}

// =====================================================
// MOCK GEMINI WITH REAL ADMIN LANGGRAPH
// =====================================================

function makeAgent(
  checkpointer,
  threadId
) {
  const invokeModel = jest.fn();

  const model = {
    invoke: jest.fn(),

    bindTools: jest.fn(
      () => ({
        invoke: invokeModel
      })
    )
  };

  const adapter =
    createGeminiAdapter({
      modelName: "mock-gemini",

      createModel: jest.fn(),

      makeToolMessage: jest.fn(
        async result => ({
          type: "tool",
          ...result
        })
      ),

      timeoutMs: 2000
    });

  const reasonAboutQuestion =
    createAdminGeminiReasoner({
      model,
      adapter
    });

  const graph =
    createAdminMultiStepGraph({
      trustedAuthContext: ADMIN,

      reasonAboutQuestion,

      checkpointer,

      graphThreadId: threadId
    });

  return {
    graph,
    invokeModel
  };
}

// =====================================================
// CREATE A FRESH MONGODB CONNECTION
// =====================================================

async function withFreshClient(callback) {

  // Use the same Jest driver workaround here.

  const freshClient = new MongoClient(
    URI,
    MONGO_CLIENT_OPTIONS
  );

  try {
    await freshClient.connect();

    const freshSaver =
      await createAdminMongoCheckpointer({
        client: freshClient,

        dbName: DB_NAME
      });

    return await callback(
      freshSaver
    );

  } finally {
    await freshClient.close();
  }
}

// =====================================================
// COMPLETE AN ADMIN WORKFLOW
// =====================================================

async function completeAnswer(
  threadId,
  answer
) {
  createdThreads.add(threadId);

  const {
    graph,
    invokeModel
  } = makeAgent(
    saver,
    threadId
  );

  invokeModel.mockResolvedValueOnce({
    text: answer,
    tool_calls: []
  });

  return graph.invoke({
    question: QUESTION
  });
}

// =====================================================
// CONNECT TO REAL TEST MONGODB
// =====================================================

beforeAll(
  async () => {

    // Never fall back to production credentials.

    if (
      !URI ||
      !/^mongodb(\+srv)?:\/\//.test(URI)
    ) {
      throw new Error(
        "MONGODB_TEST_URI_REQUIRED"
      );
    }

    // Explicitly restrict test database.

    if (
      DB_NAME !==
      "smart_pharmacy_ai_test"
    ) {
      throw new Error(
        "UNSAFE_MONGODB_TEST_DATABASE"
      );
    }

    // FIX:
    // Supply runtimeAdapters.os to MongoClient.

    client = new MongoClient(
      URI,
      MONGO_CLIENT_OPTIONS
    );

    await client.connect();

    // Initialize actual MongoDBSaver and indexes.

    saver =
      await createAdminMongoCheckpointer({
        client,

        dbName: DB_NAME
      });

  },
  45000
);

// =====================================================
// CLEAN UP ONLY TEST-CREATED DATA
// =====================================================

afterAll(
  async () => {

    if (!client) {
      return;
    }

    try {

      if (saver) {
        for (const threadId of createdThreads) {
          await saver.deleteThread(
            threadId
          );
        }
      }

      if (
        createdConversationIds.length > 0
      ) {
        await client
          .db(DB_NAME)
          .collection("chat_conversations")
          .deleteMany({
            _id: {
              $in: createdConversationIds
            }
          });
      }

    } finally {
      await client.close();
    }
  },
  45000
);

// =====================================================
// REAL MONGODB INTEGRATION TESTS
// =====================================================

describe(
  "Phase 7.28.6B — Real MongoDB checkpoints",
  () => {

    // ===============================================
    // TEST 1 — DURABLE CHECKPOINT
    // ===============================================

    test(
      "persists completed Admin state for an independent MongoDB connection",
      async () => {

        const threadId = randomUUID();

        const result =
          await completeAnswer(
            threadId,
            "Saved in real MongoDB."
          );

        expect(result).toMatchObject({
          status: "completed",

          answer:
            "Saved in real MongoDB.",

          reasoningRounds: 1,

          toolCallCount: 0
        });

        // A second client must see the same data.

        await withFreshClient(
          async freshSaver => {

            const tuple =
              await freshSaver.getTuple(
                config(threadId)
              );

            expect(
              tuple
            ).toBeDefined();

            expect(
              tuple.checkpoint.channel_values
            ).toMatchObject({
              status: "completed",

              answer:
                "Saved in real MongoDB.",

              reasoningRounds: 1,

              toolCallCount: 0
            });
          }
        );
      }
    );

    // ===============================================
    // TEST 2 — REAL MONGODB RECOVERY
    // ===============================================

    test(
      "resumes failed Gemini reasoning using the persisted MongoDB checkpoint",
      async () => {

        const threadId = randomUUID();

        createdThreads.add(
          threadId
        );

        const before =
          makeAgent(
            saver,
            threadId
          );

        // Simulate provider failure.

        before.invokeModel
          .mockRejectedValueOnce(
            Object.assign(
              new Error(
                "Mock provider unavailable"
              ),
              {
                code: "UNAVAILABLE",
                status: 503
              }
            )
          );

        await expect(
          before.graph.invoke({
            question: QUESTION
          })
        ).rejects.toMatchObject({
          code: "UNAVAILABLE"
        });

        // Verify that MongoDB holds the failed
        // workflow's reasoning-ready state.

        const failedTuple =
          await saver.getTuple(
            config(threadId)
          );

        expect(
          failedTuple.checkpoint
            .channel_values.status
        ).toBe("ready");

        // Create a new MongoDB connection.
        // Recover using the existing checkpoint.

        await withFreshClient(
          async freshSaver => {

            const after =
              makeAgent(
                freshSaver,
                threadId
              );

            after.invokeModel
              .mockResolvedValueOnce({
                text:
                  "Recovered using MongoDB.",

                tool_calls: []
              });

            const result =
              await after.graph.resume();

            expect(result).toMatchObject({
              status: "completed",

              answer:
                "Recovered using MongoDB.",

              toolCallCount: 0,

              reasoningRounds: 1
            });

            expect(
              after.invokeModel
            ).toHaveBeenCalledTimes(1);
          }
        );
      }
    );

    // ===============================================
    // TEST 3 — REAL CHECKPOINT DELETION
    // ===============================================

    test(
      "owned deletion removes only its checkpoint and writes",
      async () => {

        const toDelete = randomUUID();

        const toKeep = randomUUID();

        // Create two independent Admin threads.

        await completeAnswer(
          toDelete,
          "Delete this checkpoint."
        );

        await completeAnswer(
          toKeep,
          "Keep this checkpoint."
        );

        const conversationsCollection =
          client
            .db(DB_NAME)
            .collection(
              "chat_conversations"
            );

        // Create an owned conversation that is
        // already marked for deletion.

        const conversationId =
          new ObjectId();

        createdConversationIds.push(
          conversationId
        );

        await conversationsCollection
          .insertOne({
            _id: conversationId,

            userId: ADMIN.userId,

            role: "Admin",

            kind: "admin",

            status: "deleting",

            graphThreadId: toDelete,

            activeRequest: null
          });

        const checkpointCollection =
          client
            .db(DB_NAME)
            .collection("checkpoints");

        const writesCollection =
          client
            .db(DB_NAME)
            .collection("checkpoint_writes");

        // Confirm checkpoints actually exist.

        expect(
          await checkpointCollection
            .countDocuments({
              thread_id: toDelete
            })
        ).toBeGreaterThan(0);

        expect(
          await writesCollection
            .countDocuments({
              thread_id: toDelete
            })
        ).toBeGreaterThan(0);

        // Run real ownership-aware cleanup.

        const cleanup =
          createAdminCheckpointCleanup({
            conversationsCollection,

            checkpointer: saver
          });

        await expect(
          cleanup.cleanup({
            trustedAuthContext: ADMIN,

            conversationId:
              conversationId.toHexString()
          })
        ).resolves.toEqual({
          checkpointDeleted: true
        });

        // Deleted thread must no longer exist.

        expect(
          await saver.getTuple(
            config(toDelete)
          )
        ).toBeUndefined();

        expect(
          await checkpointCollection
            .countDocuments({
              thread_id: toDelete
            })
        ).toBe(0);

        expect(
          await writesCollection
            .countDocuments({
              thread_id: toDelete
            })
        ).toBe(0);

        // Another Admin conversation's
        // checkpoint must remain unchanged.

        expect(
          await saver.getTuple(
            config(toKeep)
          )
        ).toBeDefined();
      }
    );
  }
);
