
"use strict";

// Phase 7.28.6C3D5
// Real MongoDBSaver + LangGraph + Admin pipeline.
//
// Uses a deterministic test StateGraph.
// No Gemini or pharmacy SQL operations.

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
} = require("../../../ai/memory/checkpoint");

const {
  BINDING_KEY
} = require(
  "../../../ai/memory/admin.request-bound-checkpointer"
);

const {
  createAdminRequestBoundGraphFactory
} = require(
  "../../../ai/memory/admin.request-bound-graph-factory"
);

const {
  createAdminRequestPipeline
} = require(
  "../../../ai/memory/admin.request-pipeline"
);

const {
  createAdminRequestLease
} = require(
  "../../../ai/memory/admin.request-lease"
);

const {
  createAdminRequestLeaseRelease
} = require(
  "../../../ai/memory/admin.request-lease-release"
);

const {
  createAdminRequestIdempotency
} = require(
  "../../../ai/memory/admin.request-idempotency"
);

const {
  createAdminRequestPreflight
} = require(
  "../../../ai/memory/admin.request-preflight"
);

const {
  createAdminMessagePersistence,
  ensureAdminAssistantMessageIndex
} = require(
  "../../../ai/memory/admin.message-persistence"
);

const {
  ensureAdminRequestMessageIndex
} = require(
  "../../../ai/memory/admin.request-message-index"
);

// =====================================================
// TEST CONFIGURATION
// =====================================================

jest.setTimeout(45000);

const URI = process.env.MONGODB_TEST_URI;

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
  "Summarize the test inventory.";

const ANSWER =
  `Saved analysis: ${QUESTION}`;

// =====================================================
// TEST RESOURCES
// =====================================================

let client;
let saver;
let conversations;
let messages;
let pipeline;
let buildGraph;
let legacyGraph;
let createBoundGraph;

const created = [];

// =====================================================
// LANGGRAPH CONFIGURATION
// =====================================================

const config = threadId => ({
  configurable: {
    thread_id: threadId
  }
});

// =====================================================
// REAL DETERMINISTIC LANGGRAPH
//
// No Gemini. No pharmacy tools.
// =====================================================

const State = Annotation.Root({
  question: Annotation(),
  status: Annotation(),
  answer: Annotation()
});

function buildTestGraph({
  checkpointer
}) {

  return new StateGraph(State)
    .addNode(
      "respond",
      async state => ({
        status: "completed",
        answer:
          `Saved analysis: ${state.question}`
      })
    )
    .addEdge(
      START,
      "respond"
    )
    .addEdge(
      "respond",
      END
    )
    .compile({
      checkpointer
    });
}

// =====================================================
// BUILD REQUEST-BOUND GRAPH FACTORY
// =====================================================

function makeFactory() {
  return createAdminRequestBoundGraphFactory({
    checkpointer: saver,
    conversationsCollection:
      conversations,
    messagesCollection:
      messages,
    buildGraph
  });
}

// =====================================================
// BUILD COMPLETE PIPELINE
// =====================================================

function makePipeline() {

  const idempotency =
    createAdminRequestIdempotency({
      conversationsCollection:
        conversations,
      messagesCollection:
        messages
    });

  const requestLease =
    createAdminRequestLease({
      conversationsCollection:
        conversations
    });

  const preflight =
    createAdminRequestPreflight({
      idempotency,
      requestLease
    });

  const leaseRelease =
    createAdminRequestLeaseRelease({
      conversationsCollection:
        conversations
    });

  const messagePersistence =
    createAdminMessagePersistence({
      conversationsCollection:
        conversations,
      messagesCollection:
        messages
    });

  return createAdminRequestPipeline({
    preflight,
    messagePersistence,
    idempotency,
    leaseRelease,

    // Old callback is present to verify
    // that the bound path takes priority.

    createGraph: legacyGraph,

    createBoundGraph
  });
}

// =====================================================
// CREATE OWNED ADMIN TEST CONVERSATION
// =====================================================

async function fixture() {

  const doc = {
    _id: new ObjectId(),

    userId: ADMIN.userId,

    role: "Admin",

    kind: "admin",

    status: "active",

    adminSlot: 1,

    graphThreadId:
      randomUUID(),

    memoryVersion: 0,

    lastSequence: 0,

    activeRequest: null
  };

  created.push(doc);

  await conversations.insertOne(doc);

  return {
    doc,

    input: {
      trustedAuthContext: ADMIN,

      conversationId:
        doc._id.toHexString(),

      clientRequestId:
        randomUUID(),

      content: QUESTION
    }
  };
}

// =====================================================
// READ REAL CHECKPOINT HISTORY
// =====================================================

async function readCheckpoints(doc) {
  const output = [];

  for await (
    const item of saver.list(
      config(doc.graphThreadId)
    )
  ) {
    output.push(item);
  }

  return output;
}

// =====================================================
// CLEAN GENERATED TEST RECORDS
// =====================================================

async function clean() {

  if (
    !client ||
    created.length === 0
  ) {
    return;
  }

  const items = created.splice(0);

  for (const doc of items) {
    if (saver) {
      await saver.deleteThread(
        doc.graphThreadId
      );
    }
  }

  const ids =
    items.map(doc => doc._id);

  if (messages) {
    await messages.deleteMany({
      conversationId: {
        $in: ids
      }
    });
  }

  if (conversations) {
    await conversations.deleteMany({
      _id: {
        $in: ids
      }
    });
  }
}

// =====================================================
// CONNECT TO ISOLATED MONGODB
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

    saver =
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

    await ensureAdminRequestMessageIndex({
      messagesCollection:
        messages
    });

    await ensureAdminAssistantMessageIndex({
      messagesCollection:
        messages
    });
  },
  45000
);

// =====================================================
// BUILD PIPELINE FOR EACH TEST
// =====================================================

beforeEach(() => {

  buildGraph =
    jest.fn(buildTestGraph);

  legacyGraph =
    jest.fn(() => {
      throw new Error(
        "LEGACY_GRAPH_MUST_NOT_RUN"
      );
    });

  createBoundGraph =
    makeFactory();

  pipeline =
    makePipeline();
});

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
  "Phase 7.28.6C3D5 — bound Admin pipeline and MongoDBSaver",
  () => {

    // ===============================================
    // TEST 1 — COMPLETE PIPELINE
    // ===============================================

    test(
      "saves a real bound checkpoint and canonical reply, then releases the lease",
      async () => {

        const f =
          await fixture();

        const response =
          await pipeline.send(
            f.input
          );

        expect(response).toMatchObject({
          status: "completed",

          reused: false,

          userMessage: {
            content: QUESTION,
            sequence: 1
          },

          assistantMessage: {
            content: ANSWER,
            sequence: 2
          }
        });

        expect(
          legacyGraph
        ).not.toHaveBeenCalled();

        expect(
          buildGraph
        ).toHaveBeenCalledTimes(1);

        const tuples =
          await readCheckpoints(
            f.doc
          );

        expect(
          tuples.length
        ).toBeGreaterThan(0);

        for (const item of tuples) {
          expect(
            item.metadata[BINDING_KEY]
          ).toEqual({
            clientRequestId:
              f.input.clientRequestId,

            leaseId:
              expect.any(String),

            graphThreadId:
              f.doc.graphThreadId,

            memoryVersion: 0
          });
        }

        const latest =
          await conversations.findOne({
            _id: f.doc._id
          });

        expect(
          latest.activeRequest
        ).toBeNull();
      }
    );

    // ===============================================
    // TEST 2 — COMPLETED RETRY
    // ===============================================

    test(
      "completed retry returns the saved response without new checkpoints",
      async () => {

        const f =
          await fixture();

        const first =
          await pipeline.send(
            f.input
          );

        const before =
          (
            await readCheckpoints(
              f.doc
            )
          ).length;

        const second =
          await pipeline.send(
            f.input
          );

        expect(second).toEqual({
          ...first,
          reused: true
        });

        expect(
          buildGraph
        ).toHaveBeenCalledTimes(1);

        expect(
          legacyGraph
        ).not.toHaveBeenCalled();

        expect(
          await readCheckpoints(f.doc)
        ).toHaveLength(before);
      }
    );

    // ===============================================
    // TEST 3 — SEQUENTIAL REQUEST BINDINGS
    // ===============================================

    test(
      "two turns on one thread stamp distinct request IDs",
      async () => {

        const f =
          await fixture();

        const secondId =
          randomUUID();

        await pipeline.send(
          f.input
        );

        const another =
          await pipeline.send({
            ...f.input,

            clientRequestId:
              secondId
          });

        expect(
          another.assistantMessage.sequence
        ).toBe(4);

        const ids = new Set(
          (
            await readCheckpoints(
              f.doc
            )
          ).map(
            tuple =>
              tuple.metadata?.[
                BINDING_KEY
              ]?.clientRequestId
          )
        );

        expect(
          ids.has(
            f.input.clientRequestId
          )
        ).toBe(true);

        expect(
          ids.has(secondId)
        ).toBe(true);

        expect(
          buildGraph
        ).toHaveBeenCalledTimes(2);
      }
    );

    // ===============================================
    // TEST 4 — FORGED CLIENT FIELDS
    // ===============================================

    test(
      "forged client thread and lease parameters cannot change the stamped binding",
      async () => {

        const f =
          await fixture();

        const fakeThread =
          randomUUID();

        const fakeLease =
          randomUUID();

        await pipeline.send({
          ...f.input,

          graphThreadId:
            fakeThread,

          leaseId:
            fakeLease,

          memoryVersion: 999,

          role: "Customer",

          userId:
            OTHER_ADMIN.userId
        });

        const tuple =
          await saver.getTuple(
            config(
              f.doc.graphThreadId
            )
          );

        expect(
          tuple.metadata[BINDING_KEY]
        ).toMatchObject({
          clientRequestId:
            f.input.clientRequestId,

          graphThreadId:
            f.doc.graphThreadId,

          memoryVersion: 0
        });

        expect(
          tuple.metadata[
            BINDING_KEY
          ].leaseId
        ).not.toBe(
          fakeLease
        );

        expect(
          legacyGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 5 — REPLACED LEASE
    // ===============================================

    test(
      "a replaced lease before graph invocation prevents new checkpoint writes",
      async () => {

        const f =
          await fixture();

        const originalFactory =
          createBoundGraph;

        createBoundGraph =
          async args => {

            const graph =
              await originalFactory(args);

            // Simulate replacement after the
            // user message has been saved but
            // before graph.invoke() begins.

            await conversations.updateOne(
              {
                _id:
                  f.doc._id
              },

              {
                $set: {
                  "activeRequest.leaseId":
                    randomUUID()
                }
              }
            );

            return graph;
          };

        pipeline =
          makePipeline();

        await expect(
          pipeline.send(
            f.input
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          await readCheckpoints(f.doc)
        ).toHaveLength(0);

        expect(
          await messages.countDocuments({
            conversationId:
              f.doc._id,

            sender: "assistant"
          })
        ).toBe(0);

        expect(
          legacyGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 6 — CROSS-ADMIN ACCESS
    // ===============================================

    test(
      "another Admin cannot start the bound graph or read its transcript",
      async () => {

        const f =
          await fixture();

        await expect(
          pipeline.send({
            ...f.input,

            trustedAuthContext:
              OTHER_ADMIN
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });

        expect(
          buildGraph
        ).not.toHaveBeenCalled();

        expect(
          legacyGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 7 — INVALID CONFIGURATION
    // ===============================================

    test(
      "invalid bound factory configuration fails closed",
      () => {

        expect(
          () =>
            createAdminRequestBoundGraphFactory({})
        ).toThrow(
          "ADMIN_BOUND_GRAPH_FACTORY_CONFIG_INVALID"
        );

        expect(
          () =>
            createAdminRequestPipeline({})
        ).toThrow(
          "ADMIN_REQUEST_PIPELINE_CONFIG_INVALID"
        );
      }
    );
  }
);
