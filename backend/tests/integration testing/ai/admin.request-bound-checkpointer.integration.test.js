
"use strict";

// =====================================================
// PHASE 7.28.6C3D4
// REAL MONGODB CHECKPOINT BINDING INTEGRATION
//
// Uses:
// - Real MongoDB
// - Real MongoDBSaver
// - Real LangGraph StateGraph
// - Request-bound checkpoint wrapper
//
// No Gemini calls.
// No pharmacy SQL queries.
// No automatic tool replay.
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
  Annotation,
  StateGraph,
  START,
  END
} = require("@langchain/langgraph");

const {
  createAdminMongoCheckpointer
} = require(
  "../../../ai/memory/checkpoint"
);

const {
  BINDING_KEY,
  createAdminRequestBoundCheckpointer
} = require(
  "../../../ai/memory/admin.request-bound-checkpointer"
);

// =====================================================
// TEST CONFIGURATION
// =====================================================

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

const QUESTION =
  "Summarize stock for this Admin request.";

const clientOptions = {
  serverSelectionTimeoutMS: 10000,

  // MongoDB driver Jest compatibility fix.
  runtimeAdapters: {
    os
  }
};

// =====================================================
// TEST RESOURCES
// =====================================================

let client;
let rawSaver;
let conversations;
let messages;
let checkpointDocs;
let writeDocs;

const created = [];

// =====================================================
// LANGGRAPH CONFIGURATION
// =====================================================

function config(threadId) {
  return {
    configurable: {
      thread_id: threadId
    }
  };
}

// =====================================================
// BUILD SMALL REAL LANGGRAPH
//
// This is deliberately not the Admin AI agent.
// It creates real LangGraph checkpoints without
// invoking Gemini or any pharmacy tools.
//
// The final checkpoint has a reasoning-ready state
// suitable for read-only recovery inspection.
// =====================================================

function buildGraph(checkpointer) {

  const State = Annotation.Root({
    question: Annotation(),

    validatedQuestion: Annotation(),

    status: Annotation(),

    pendingDecision: Annotation(),

    exchanges: Annotation(),

    toolResults: Annotation(),

    toolCallCount: Annotation(),

    reasoningRounds: Annotation()
  });

  return new StateGraph(State)

    .addNode(
      "validate_request",

      async state => ({
        validatedQuestion:
          state.question,

        status: "ready",

        pendingDecision: null,

        exchanges: [],

        toolResults: [],

        toolCallCount: 0,

        reasoningRounds: 0
      })
    )

    .addEdge(
      START,
      "validate_request"
    )

    .addEdge(
      "validate_request",
      END
    )

    .compile({
      checkpointer
    });
}

// =====================================================
// CREATE OWNED ADMIN CONVERSATION
// =====================================================

async function fixture() {

  const conversationId =
    new ObjectId();

  const userMessageId =
    new ObjectId();

  const graphThreadId =
    randomUUID();

  const clientRequestId =
    randomUUID();

  const leaseId =
    randomUUID();

  // Register IDs before inserting.
  // Partial setup can still be cleaned up.

  created.push({
    conversationId,
    graphThreadId
  });

  // ===============================================
  // CANONICAL ADMIN CONVERSATION
  // ===============================================

  await conversations.insertOne({
    _id: conversationId,

    userId:
      ADMIN.userId,

    role: "Admin",

    kind: "admin",

    status: "active",

    adminSlot: 1,

    graphThreadId,

    memoryVersion: 0,

    lastSequence: 1,

    activeRequest: {
      leaseId,

      clientRequestId,

      memoryVersion: 0,

      startedAt:
        new Date(
          Date.now() - 1000
        ),

      expiresAt:
        new Date(
          Date.now() + 180000
        )
    }
  });

  // ===============================================
  // CANONICAL SAVED USER MESSAGE
  // ===============================================

  await messages.insertOne({
    _id: userMessageId,

    conversationId,

    memoryVersion: 0,

    sender: "user",

    sequence: 1,

    content: QUESTION,

    clientRequestId,

    leaseId,

    requestStatus:
      "processing"
  });

  // ===============================================
  // CREATE REQUEST-BOUND SAVER
  // ===============================================

  const bound =
    createAdminRequestBoundCheckpointer({
      checkpointer: rawSaver,

      conversationsCollection:
        conversations,

      messagesCollection:
        messages,

      trustedAuthContext:
        ADMIN,

      conversationId:
        conversationId.toHexString(),

      clientRequestId,

      leaseId,

      graphThreadId,

      memoryVersion: 0
    });

  return {
    conversationId,

    graphThreadId,

    clientRequestId,

    leaseId,

    userMessageId,

    bound
  };
}

// =====================================================
// RUN REAL LANGGRAPH
// =====================================================

async function execute(graph, f) {
  return graph.invoke(
    {
      question: QUESTION
    },

    config(f.graphThreadId)
  );
}

// =====================================================
// COUNT REAL CHECKPOINT DOCUMENTS
// =====================================================

async function countCheckpoints(f) {
  return checkpointDocs.countDocuments({
    thread_id:
      f.graphThreadId
  });
}

// =====================================================
// TEST DATA CLEANUP
// =====================================================

async function clean() {

  if (
    !client ||
    created.length === 0
  ) {
    return;
  }

  const items =
    created.splice(0);

  // Delete only generated checkpoint threads.

  for (const item of items) {

    if (rawSaver) {
      await rawSaver.deleteThread(
        item.graphThreadId
      );
    }
  }

  const ids =
    items.map(
      x => x.conversationId
    );

  // Delete only generated messages.

  if (messages) {
    await messages.deleteMany({
      conversationId: {
        $in: ids
      }
    });
  }

  // Delete only generated conversations.

  if (conversations) {
    await conversations.deleteMany({
      _id: {
        $in: ids
      }
    });
  }
}

// =====================================================
// CONNECT TO REAL TEST MONGODB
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

    client =
      new MongoClient(
        URI,
        clientOptions
      );

    await client.connect();

    rawSaver =
      await createAdminMongoCheckpointer({
        client,
        dbName: DB_NAME
      });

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

    checkpointDocs =
      db.collection(
        "checkpoints"
      );

    writeDocs =
      db.collection(
        "checkpoint_writes"
      );

  },
  45000
);

// One Admin conversation per test,
// preserving the unique adminSlot index.

afterEach(clean);

afterAll(
  async () => {

    try {
      await clean();

    } finally {
      if (client) {
        await client.close();
      }
    }

  },
  45000
);

// =====================================================
// REAL MONGODB INTEGRATION TESTS
// =====================================================

describe(
  "Phase 7.28.6C3D4 — Real MongoDB checkpoint binding",
  () => {

    // ===============================================
    // TEST 1 — REAL METADATA PERSISTENCE
    // ===============================================

    test(
      "real LangGraph run stamps the request binding on all checkpoints",
      async () => {

        const f =
          await fixture();

        const result =
          await execute(
            buildGraph(f.bound),
            f
          );

        expect(result).toMatchObject({
          status: "ready",

          validatedQuestion:
            QUESTION,

          reasoningRounds: 0,

          toolCallCount: 0
        });

        const rows = [];

        for await (
          const tuple of rawSaver.list(
            config(f.graphThreadId)
          )
        ) {
          rows.push(tuple);
        }

        expect(
          rows.length
        ).toBeGreaterThan(0);

        for (const tuple of rows) {

          expect(
            tuple.metadata[BINDING_KEY]
          ).toEqual({
            clientRequestId:
              f.clientRequestId,

            leaseId:
              f.leaseId,

            graphThreadId:
              f.graphThreadId,

            memoryVersion: 0
          });

          expect(
            tuple.metadata.source
          ).toEqual(
            expect.any(String)
          );
        }
      }
    );

    // ===============================================
    // TEST 2 — FRESH CONNECTION PERSISTENCE
    // ===============================================

    test(
      "a second MongoDB client retrieves the same binding and graph state",
      async () => {

        const f =
          await fixture();

        await execute(
          buildGraph(f.bound),
          f
        );

        const fresh =
          new MongoClient(
            URI,
            clientOptions
          );

        try {
          await fresh.connect();

          const saver =
            await createAdminMongoCheckpointer({
              client: fresh,

              dbName: DB_NAME
            });

          const tuple =
            await saver.getTuple(
              config(f.graphThreadId)
            );

          expect(
            tuple
          ).toBeDefined();

          expect(
            tuple.metadata[BINDING_KEY]
          ).toMatchObject({
            clientRequestId:
              f.clientRequestId,

            leaseId:
              f.leaseId,

            graphThreadId:
              f.graphThreadId,

            memoryVersion: 0
          });

          expect(
            tuple.checkpoint.channel_values
          ).toMatchObject({
            status: "ready",

            validatedQuestion:
              QUESTION
          });

        } finally {
          await fresh.close();
        }
      }
    );

    // ===============================================
    // TEST 3 — READ-ONLY RECOVERY INSPECTION
    // ===============================================

    test(
      "reads a bound reasoning candidate without changing MongoDB data",
      async () => {

        const f =
          await fixture();

        await execute(
          buildGraph(f.bound),
          f
        );

        const checkpointsBefore =
          await countCheckpoints(f);

        const writesBefore =
          await writeDocs.countDocuments({
            thread_id:
              f.graphThreadId
          });

        await expect(
          f.bound.inspectRecoveryCandidate()
        ).resolves.toEqual({
          status:
            "bound_reasoning_checkpoint",

          leaseExpired: false,

          nextAction:
            "manual_review"
        });

        expect(
          await countCheckpoints(f)
        ).toBe(
          checkpointsBefore
        );

        expect(
          await writeDocs.countDocuments({
            thread_id:
              f.graphThreadId
          })
        ).toBe(
          writesBefore
        );
      }
    );

    // ===============================================
    // TEST 4 — REPLACED LEASE
    // ===============================================

    test(
      "a replaced lease cannot save additional checkpoint writes",
      async () => {

        const f =
          await fixture();

        await execute(
          buildGraph(f.bound),
          f
        );

        const before =
          await countCheckpoints(f);

        await conversations.updateOne(
          {
            _id:
              f.conversationId
          },

          {
            $set: {
              "activeRequest.leaseId":
                randomUUID()
            }
          }
        );

        await expect(
          f.bound.putWrites(
            {
              configurable: {
                thread_id:
                  f.graphThreadId,

                checkpoint_ns: "",

                checkpoint_id:
                  "not-executed"
              }
            },

            [
              [
                "test_channel",
                "must-not-be-written"
              ]
            ],

            "test-task"
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          await countCheckpoints(f)
        ).toBe(before);

        expect(
          await writeDocs.countDocuments({
            thread_id:
              f.graphThreadId,

            checkpoint_id:
              "not-executed"
          })
        ).toBe(0);
      }
    );

    // ===============================================
    // TEST 5 — EXPIRED LEASE
    // ===============================================

    test(
      "expired lease allows inspection but blocks checkpoint writes",
      async () => {

        const f =
          await fixture();

        await execute(
          buildGraph(f.bound),
          f
        );

        const before =
          await countCheckpoints(f);

        await conversations.updateOne(
          {
            _id:
              f.conversationId
          },

          {
            $set: {
              "activeRequest.expiresAt":
                new Date(
                  Date.now() - 1000
                )
            }
          }
        );

        await expect(
          f.bound.inspectRecoveryCandidate()
        ).resolves.toMatchObject({
          status:
            "bound_reasoning_checkpoint",

          leaseExpired: true,

          nextAction:
            "manual_review"
        });

        await expect(
          f.bound.put(
            config(f.graphThreadId),

            {},

            {
              source: "test"
            },

            {}
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          await countCheckpoints(f)
        ).toBe(before);
      }
    );

    // ===============================================
    // TEST 6 — THREAD ISOLATION
    // ===============================================

    test(
      "a different thread ID is blocked before accessing the saver",
      async () => {

        const f =
          await fixture();

        await expect(
          f.bound.getTuple(
            config(randomUUID())
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_THREAD_MISMATCH",

          status: 409
        });

        expect(
          await countCheckpoints(f)
        ).toBe(0);
      }
    );

    // ===============================================
    // TEST 7 — LEGACY UNBOUND CHECKPOINT
    // ===============================================

    test(
      "legacy unbound checkpoint cannot be approved for recovery",
      async () => {

        const f =
          await fixture();

        // Simulate a graph from before the
        // request-binding protection existed.

        await execute(
          buildGraph(rawSaver),
          f
        );

        expect(
          await countCheckpoints(f)
        ).toBeGreaterThan(0);

        await expect(
          f.bound.inspectRecoveryCandidate()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_REQUEST_UNBOUND",

          status: 409
        });
      }
    );

    // ===============================================
    // TEST 8 — DELETING CONVERSATION
    // ===============================================

    test(
      "conversation deletion blocks bound checkpoint reads",
      async () => {

        const f =
          await fixture();

        await execute(
          buildGraph(f.bound),
          f
        );

        await conversations.updateOne(
          {
            _id:
              f.conversationId
          },

          {
            $set: {
              status: "deleting"
            }
          }
        );

        await expect(
          f.bound.getTuple(
            config(f.graphThreadId)
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });

        await expect(
          f.bound.inspectRecoveryCandidate()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });
      }
    );
  }
);
