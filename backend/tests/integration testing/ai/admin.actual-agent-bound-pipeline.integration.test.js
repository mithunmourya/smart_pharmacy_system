
"use strict";

// =====================================================
// PHASE 7.28.6C3D6
//
// Actual Admin multi-step LangGraph agent integrated
// with the real MongoDBSaver and request-bound pipeline.
//
// Real:
// - Admin multi-step agent
// - LangGraph
// - MongoDBSaver
// - Request-bound checkpoint wrapper
// - Request leasing and idempotency
// - Canonical message persistence
//
// Mocked:
// - Gemini provider
// - Pharmacy business-data access
//
// Database: smart_pharmacy_ai_test ONLY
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

const {
  createAdminMultiStepGraph
} = require(
  "../../../ai/agents/admin.multi-step.agent"
);

const {
  createAdminGeminiReasoner
} = require(
  "../../../ai/agents/admin.gemini-reasoning"
);

const {
  createGeminiAdapter
} = require(
  "../../../ai/services/gemini.adapter"
);

const {
  createToolCallSession
} = require(
  "../../../ai/services/chat.tool-execution"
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
  "Compare November sales with current stock risks.";

const SECOND_QUESTION =
  "Explain the pharmacy reorder level.";

const ANSWER =
  "20 sales and 3 at-risk medicines, based on test tools.";

const SALES_ARGS = {
  startDate: "2026-11-01",
  endDate: "2026-11-30"
};

const STOCK_ARGS = {
  withinDays: 30,
  limit: 10
};

const SALES_RESULT = {
  tool: "get_sales_summary",
  summary: {
    totalSales: 20,
    totalRevenue: "5000.00"
  }
};

const STOCK_RESULT = {
  tool: "get_stock_risk_analysis",
  summary: {
    atRiskMedicines: 3
  }
};

// =====================================================
// MOCK MODEL RESPONSE HELPERS
// =====================================================

const salesCall = id => ({
  id,
  name: "get_sales_summary",
  args: SALES_ARGS
});

const stockCall = id => ({
  id,
  name: "get_stock_risk_analysis",
  args: STOCK_ARGS
});

const toolResponse = (...calls) => ({
  content: "",
  tool_calls: calls,
  additional_kwargs: {
    mockProvider: true
  }
});

const answerResponse = text => ({
  text,
  tool_calls: []
});

const graphConfig = threadId => ({
  configurable: {
    thread_id: threadId
  }
});

// =====================================================
// TEST RESOURCES
// =====================================================

let client;
let saver;
let conversations;
let messages;
let pipeline;

let invokeModel;
let executeRegistered;
let makeToolSession;
let buildGraph;

const created = [];

// =====================================================
// CREATE TEST ADMIN CONVERSATION
// =====================================================

async function fixture() {
  const doc = {
    _id: new ObjectId(),

    userId: ADMIN.userId,
    role: "Admin",
    kind: "admin",
    status: "active",

    adminSlot: 1,
    graphThreadId: randomUUID(),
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
// READ CANONICAL TRANSCRIPT
// =====================================================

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
// READ REAL MONGODB CHECKPOINTS
// =====================================================

async function savedCheckpoints(f) {
  const items = [];

  for await (
    const item of saver.list(
      graphConfig(
        f.doc.graphThreadId
      )
    )
  ) {
    items.push(item);
  }

  return items;
}

// =====================================================
// BUILD REAL ADMIN AGENT WITH MOCKED GEMINI
// =====================================================

function createHarness() {

  invokeModel = jest.fn();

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

  // Actual Admin tool authorization/session logic.
  // Only business-data IO is mocked.

  executeRegistered = jest.fn(
    async ({ toolName }) => {

      if (
        toolName ===
        "get_sales_summary"
      ) {
        return SALES_RESULT;
      }

      if (
        toolName ===
        "get_stock_risk_analysis"
      ) {
        return STOCK_RESULT;
      }

      throw new Error(
        "UNEXPECTED_TEST_TOOL"
      );
    }
  );

  makeToolSession = jest.fn(
    options =>
      createToolCallSession({
        ...options,
        executeRegistered
      })
  );

  // =================================================
  // REAL ADMIN MULTI-STEP GRAPH
  // =================================================

  buildGraph = jest.fn(
    ({
      trustedAuthContext,
      graphThreadId,
      checkpointer
    }) =>
      createAdminMultiStepGraph({
        trustedAuthContext,
        graphThreadId,
        checkpointer,
        reasonAboutQuestion,
        makeToolSession
      })
  );

  // =================================================
  // REQUEST-BOUND GRAPH FACTORY
  // =================================================

  const createBoundGraph =
    createAdminRequestBoundGraphFactory({
      checkpointer: saver,

      conversationsCollection:
        conversations,

      messagesCollection:
        messages,

      buildGraph
    });

  // =================================================
  // EXISTING MONGODB REQUEST SERVICES
  // =================================================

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

  // =================================================
  // COMPLETE REQUEST-BOUND PIPELINE
  // =================================================

  pipeline =
    createAdminRequestPipeline({
      preflight,
      messagePersistence,
      idempotency,
      leaseRelease,
      createBoundGraph
    });
}

// =====================================================
// TEST DATA CLEANUP
// =====================================================

async function clean() {
  if (
    !client ||
    !created.length
  ) {
    return;
  }

  const docs =
    created.splice(0);

  // Delete only test-created checkpoint threads.

  for (const doc of docs) {
    await saver.deleteThread(
      doc.graphThreadId
    );
  }

  const ids =
    docs.map(
      doc => doc._id
    );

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

// =====================================================
// CONNECT TO ISOLATED TEST MONGODB
// =====================================================

beforeAll(
  async () => {

    if (
      !URI ||
      !/^mongodb(\+srv)?:\/\//.test(URI)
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
// BUILD FRESH MOCKS FOR EACH TEST
// =====================================================

beforeEach(createHarness);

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
// REAL ADMIN AGENT INTEGRATION TESTS
// =====================================================

describe(
  "Phase 7.28.6C3D6 — actual Admin multi-step agent bound pipeline",
  () => {

    // ===============================================
    // TEST 1 — DIRECT ANSWER
    // ===============================================

    test(
      "direct answer persists real agent state and bound metadata",
      async () => {

        const f =
          await fixture();

        invokeModel.mockResolvedValueOnce(
          answerResponse(
            "Please specify a sales period."
          )
        );

        const result =
          await pipeline.send(f.input);

        expect(result).toMatchObject({
          status: "completed",
          reused: false,

          userMessage: {
            content: QUESTION,
            sequence: 1
          },

          assistantMessage: {
            content:
              "Please specify a sales period.",
            sequence: 2
          }
        });

        expect(
          executeRegistered
        ).not.toHaveBeenCalled();

        expect(
          buildGraph
        ).toHaveBeenCalledTimes(1);

        const latest =
          await saver.getTuple(
            graphConfig(
              f.doc.graphThreadId
            )
          );

        expect(
          latest.checkpoint.channel_values
        ).toMatchObject({
          status: "completed",
          reasoningRounds: 1,
          toolCallCount: 0,
          exchanges: []
        });

        expect(
          latest.metadata[BINDING_KEY]
        ).toMatchObject({
          clientRequestId:
            f.input.clientRequestId,

          graphThreadId:
            f.doc.graphThreadId,

          memoryVersion: 0
        });

        const conversation =
          await conversations.findOne({
            _id: f.doc._id
          });

        expect(
          conversation.activeRequest
        ).toBeNull();

        expect(
          await savedMessages(f)
        ).toHaveLength(2);
      }
    );

    // ===============================================
    // TEST 2 — MULTI-STEP ANALYTICS
    // ===============================================

    test(
      "real Admin agent executes mocked sales and stock tools once each",
      async () => {

        const f =
          await fixture();

        invokeModel
          .mockResolvedValueOnce(
            toolResponse(
              salesCall("sales-1")
            )
          )
          .mockResolvedValueOnce(
            toolResponse(
              stockCall("stock-1")
            )
          )
          .mockResolvedValueOnce(
            answerResponse(ANSWER)
          );

        const result =
          await pipeline.send(f.input);

        expect(
          result.assistantMessage.content
        ).toBe(ANSWER);

        expect(
          invokeModel
        ).toHaveBeenCalledTimes(3);

        expect(
          executeRegistered.mock.calls.map(
            ([args]) => args.toolName
          )
        ).toEqual([
          "get_sales_summary",
          "get_stock_risk_analysis"
        ]);

        expect(
          makeToolSession
        ).toHaveBeenCalledTimes(1);

        const latest =
          await saver.getTuple(
            graphConfig(
              f.doc.graphThreadId
            )
          );

        const state =
          latest.checkpoint.channel_values;

        expect(state).toMatchObject({
          status: "completed",
          answer: ANSWER,

          reasoningRounds: 3,
          toolCallCount: 2,
          pendingDecision: null
        });

        expect(
          state.exchanges
        ).toHaveLength(2);

        expect(
          state.toolResults
        ).toHaveLength(2);

        expect(
          latest.metadata[
            BINDING_KEY
          ].clientRequestId
        ).toBe(
          f.input.clientRequestId
        );

        expect(
          (
            await savedMessages(f)
          ).map(m => m.sender)
        ).toEqual([
          "user",
          "assistant"
        ]);
      }
    );

    // ===============================================
    // TEST 3 — COMPLETED RETRY
    // ===============================================

    test(
      "completed retry does not rerun Gemini, tools or checkpoint nodes",
      async () => {

        const f =
          await fixture();

        invokeModel
          .mockResolvedValueOnce(
            toolResponse(
              salesCall("sales-retry")
            )
          )
          .mockResolvedValueOnce(
            answerResponse(
              "Confirmed sales."
            )
          );

        const first =
          await pipeline.send(f.input);

        const before =
          (
            await savedCheckpoints(f)
          ).length;

        const second =
          await pipeline.send(f.input);

        expect(second).toEqual({
          ...first,
          reused: true
        });

        expect(
          invokeModel
        ).toHaveBeenCalledTimes(2);

        expect(
          executeRegistered
        ).toHaveBeenCalledTimes(1);

        expect(
          buildGraph
        ).toHaveBeenCalledTimes(1);

        expect(
          await savedCheckpoints(f)
        ).toHaveLength(before);

        expect(
          await savedMessages(f)
        ).toHaveLength(2);
      }
    );

    // ===============================================
    // TEST 4 — SECOND ADMIN TURN
    // ===============================================

    test(
      "second Admin turn clears prior tool exchanges and binds new checkpoints",
      async () => {

        const f =
          await fixture();

        invokeModel
          .mockResolvedValueOnce(
            toolResponse(
              salesCall("old-sales")
            )
          )
          .mockResolvedValueOnce(
            answerResponse(
              "First report."
            )
          )
          .mockResolvedValueOnce(
            answerResponse(
              "Reorder level explanation."
            )
          );

        await pipeline.send(f.input);

        const nextRequestId =
          randomUUID();

        const second =
          await pipeline.send({
            ...f.input,

            clientRequestId:
              nextRequestId,

            content:
              SECOND_QUESTION
          });

        expect(
          second.assistantMessage
        ).toMatchObject({
          content:
            "Reorder level explanation.",

          sequence: 4
        });

        const latest =
          await saver.getTuple(
            graphConfig(
              f.doc.graphThreadId
            )
          );

        expect(
          latest.checkpoint.channel_values
        ).toMatchObject({
          status: "completed",

          validatedQuestion:
            SECOND_QUESTION,

          toolCallCount: 0,
          reasoningRounds: 1,

          exchanges: [],
          toolResults: []
        });

        const all =
          await savedCheckpoints(f);

        const ids =
          new Set(
            all.map(
              checkpoint =>
                checkpoint.metadata?.[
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
          ids.has(nextRequestId)
        ).toBe(true);

        expect(
          executeRegistered
        ).toHaveBeenCalledTimes(1);

        expect(
          buildGraph
        ).toHaveBeenCalledTimes(2);

        expect(
          (
            await savedMessages(f)
          ).map(m => m.sequence)
        ).toEqual([
          1, 2, 3, 4
        ]);
      }
    );

    // ===============================================
    // TEST 5 — PROVIDER FAILURE
    // ===============================================

    test(
      "provider fails after one tool without automatic replay",
      async () => {

        const f =
          await fixture();

        const failure =
          Object.assign(
            new Error(
              "Mock provider offline"
            ),
            {
              code: "UNAVAILABLE",
              status: 503
            }
          );

        invokeModel
          .mockResolvedValueOnce(
            toolResponse(
              salesCall(
                "sales-before-failure"
              )
            )
          )
          .mockRejectedValueOnce(
            failure
          );

        await expect(
          pipeline.send(f.input)
        ).rejects.toMatchObject({
          code: "UNAVAILABLE"
        });

        expect(
          invokeModel
        ).toHaveBeenCalledTimes(2);

        expect(
          executeRegistered
        ).toHaveBeenCalledTimes(1);

        expect(
          (
            await savedMessages(f)
          ).map(m => m.sender)
        ).toEqual([
          "user"
        ]);

        const saved =
          await conversations.findOne({
            _id: f.doc._id
          });

        expect(
          saved.activeRequest.clientRequestId
        ).toBe(
          f.input.clientRequestId
        );

        await expect(
          pipeline.send(f.input)
        ).resolves.toEqual({
          status: "processing"
        });

        // Neither Gemini nor the completed tool
        // should execute again.

        expect(
          invokeModel
        ).toHaveBeenCalledTimes(2);

        expect(
          executeRegistered
        ).toHaveBeenCalledTimes(1);

        expect(
          buildGraph
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ===============================================
    // TEST 6 — CROSS-ADMIN ISOLATION
    // ===============================================

    test(
      "another Admin cannot execute the agent or read the conversation",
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
          invokeModel
        ).not.toHaveBeenCalled();

        expect(
          executeRegistered
        ).not.toHaveBeenCalled();

        expect(
          await savedMessages(f)
        ).toHaveLength(0);
      }
    );

    // ===============================================
    // TEST 7 — FORGED CLIENT FIELDS
    // ===============================================

    test(
      "forged client fields cannot change the checkpoint binding",
      async () => {

        const f =
          await fixture();

        const forgedThread =
          randomUUID();

        const forgedLease =
          randomUUID();

        invokeModel.mockResolvedValueOnce(
          answerResponse(
            "Trusted response."
          )
        );

        await pipeline.send({
          ...f.input,

          graphThreadId:
            forgedThread,

          leaseId:
            forgedLease,

          memoryVersion: 999,

          userId:
            OTHER_ADMIN.userId,

          role: "Customer"
        });

        const latest =
          await saver.getTuple(
            graphConfig(
              f.doc.graphThreadId
            )
          );

        const binding =
          latest.metadata[
            BINDING_KEY
          ];

        expect(
          binding.graphThreadId
        ).toBe(
          f.doc.graphThreadId
        );

        expect(
          binding.leaseId
        ).not.toBe(
          forgedLease
        );

        expect(
          binding.memoryVersion
        ).toBe(0);

        expect(
          binding.clientRequestId
        ).toBe(
          f.input.clientRequestId
        );

        expect(
          invokeModel
        ).toHaveBeenCalledTimes(1);
      }
    );
  }
);
