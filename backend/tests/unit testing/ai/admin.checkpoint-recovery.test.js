
"use strict";

// =====================================================
// PHASE 7.28.5A — CHECKPOINT RECOVERY GUARD TESTS
//
// Uses mocked MongoDB, checkpointer, and Admin graph.
// No external service calls.
// =====================================================

const {
  ObjectId
} = require("mongodb");

const {
  randomUUID
} = require("node:crypto");

// =====================================================
// MOCK ADMIN GRAPH
// =====================================================

jest.mock(
  "../../../ai/agents/admin.multi-step.agent",
  () => ({
    createAdminMultiStepGraph: jest.fn()
  })
);

const {
  createAdminMultiStepGraph
} = require(
  "../../../ai/agents/admin.multi-step.agent"
);

const {
  createAdminCheckpointRunner
} = require(
  "../../../ai/memory/admin.checkpoint-ownership"
);

// =====================================================
// TEST DATA
// =====================================================

const ADMIN_A = {
  role: "Admin",
  userId: 101
};

const ADMIN_B = {
  role: "Admin",
  userId: 202
};

const QUESTION =
  "Analyze November sales and stock risks.";

// =====================================================
// MOCK CONVERSATION
// =====================================================

function conversation(overrides = {}) {
  return {
    _id: new ObjectId(),

    userId: ADMIN_A.userId,

    role: "Admin",

    kind: "admin",

    status: "active",

    graphThreadId: randomUUID(),

    ...overrides
  };
}

// =====================================================
// MOCK SAVED CHECKPOINT
// =====================================================

function tuple(status, overrides = {}) {
  return {
    checkpoint: {
      channel_values: {
        status,

        pendingDecision: null,

        answer:
          status === "completed"
            ? "Stored final answer."
            : null,

        toolCallCount: 0,

        reasoningRounds: 1,

        ...overrides
      }
    }
  };
}

// =====================================================
// TEST HARNESS
// =====================================================

function harness(records = []) {

  const conversationsCollection = {
    findOne: jest.fn(
      async filter =>
        records.find(
          doc =>
            String(doc._id) ===
              String(filter._id) &&

            doc.userId ===
              filter.userId &&

            doc.role ===
              filter.role &&

            doc.kind ===
              filter.kind &&

            !filter.status.$nin.includes(
              doc.status
            )
        ) ?? null
    )
  };

  const checkpointer = {
    getTuple: jest.fn()
      .mockResolvedValue(undefined),

    put: jest.fn(),

    putWrites: jest.fn(),

    list: jest.fn()
  };

  const invokeGraph = jest.fn()
    .mockResolvedValue({
      status: "completed",

      answer: "New final answer."
    });

  createAdminMultiStepGraph
    .mockImplementation(
      () => ({
        invoke: invokeGraph
      })
    );

  const runner =
    createAdminCheckpointRunner({
      conversationsCollection,

      checkpointer,

      reasonAboutQuestion: jest.fn()
    });

  return {
    runner,
    checkpointer,
    conversationsCollection,
    invokeGraph
  };
}

// =====================================================
// INVOCATION HELPER
// =====================================================

function send(
  h,
  doc,
  auth = ADMIN_A,
  extras = {}
) {
  return h.runner.invoke({
    trustedAuthContext: auth,

    conversationId:
      doc._id.toHexString(),

    question: QUESTION,

    ...extras
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

// =====================================================
// RECOVERY TESTS
// =====================================================

describe(
  "Phase 7.28.5A — Checkpoint recovery guard",
  () => {

    // ===============================================
    // TEST 1 — NEW THREAD
    // ===============================================

    test(
      "allows a new thread when no checkpoint exists",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await expect(
          send(h, doc)
        ).resolves.toMatchObject({
          status: "completed"
        });

        expect(
          h.checkpointer.getTuple
        ).toHaveBeenCalledWith({
          configurable: {
            thread_id:
              doc.graphThreadId
          }
        });

        expect(
          h.invokeGraph
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ===============================================
    // TEST 2 — COMPLETED CHECKPOINT
    // ===============================================

    test(
      "allows a new question after a completed checkpoint",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple("completed")
          );

        await send(h, doc);

        expect(
          h.invokeGraph
        ).toHaveBeenCalledWith({
          question: QUESTION
        });
      }
    );

    // ===============================================
    // TEST 3 — PENDING TOOL EXECUTION
    // ===============================================

    test(
      "blocks a planned tool batch before executing anything",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple(
              "tool_calls_planned",
              {
                pendingDecision: {
                  toolCalls: [
                    {
                      id: "x",
                      name: "get_sales_summary"
                    }
                  ]
                }
              }
            )
          );

        await expect(
          send(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_PENDING_TOOLS",
          status: 409
        });

        expect(
          createAdminMultiStepGraph
        ).not.toHaveBeenCalled();

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 4 — INCONSISTENT PENDING STATE
    // ===============================================

    test(
      "blocks a pending decision even if status was incorrectly completed",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple(
              "completed",
              {
                pendingDecision: {
                  toolCalls: []
                }
              }
            )
          );

        await expect(
          send(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_PENDING_TOOLS",
          status: 409
        });

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 5 — FAILED LATER REASONING
    // ===============================================

    test(
      "blocks a checkpoint awaiting Gemini after completed tools",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple(
              "tool_results_ready",
              {
                toolCallCount: 1,
                reasoningRounds: 1
              }
            )
          );

        await expect(
          send(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_RECOVERY_REQUIRED",
          status: 409
        });

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 6 — INCOMPLETE REASONING
    // ===============================================

    test(
      "blocks an uncompleted reasoning checkpoint",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple("ready")
          );

        await expect(
          send(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_RECOVERY_REQUIRED",
          status: 409
        });

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 7 — CORRUPTED CHECKPOINT
    // ===============================================

    test(
      "rejects invalid saved checkpoint structure without executing",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce({
            checkpoint: {}
          });

        await expect(
          send(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_STATE_INVALID",
          status: 503
        });

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 8 — MISSING FINAL ANSWER
    // ===============================================

    test(
      "blocks completed status that lacks a usable answer",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple(
              "completed",
              {
                answer: "   "
              }
            )
          );

        await expect(
          send(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_RECOVERY_REQUIRED",
          status: 409
        });

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 9 — MONGODB FAILURE
    // ===============================================

    test(
      "sanitizes a MongoDB checkpoint lookup failure",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockRejectedValueOnce(
            new Error(
              "mongodb://secret-user:secret-password"
            )
          );

        await expect(
          send(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_READ_FAILED",
          status: 503
        });

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 10 — CROSS-ADMIN SECURITY
    // ===============================================

    test(
      "cross-Admin access never reads the checkpoint",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await expect(
          send(
            h,
            doc,
            ADMIN_B
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",
          status: 404
        });

        expect(
          h.checkpointer.getTuple
        ).not.toHaveBeenCalled();

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 11 — FORGED THREAD ID
    // ===============================================

    test(
      "ignores a forged client thread ID",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await send(
          h,
          doc,
          ADMIN_A,
          {
            graphThreadId:
              randomUUID(),

            role: "Customer",

            userId: 999
          }
        );

        expect(
          h.checkpointer.getTuple
        ).toHaveBeenCalledWith({
          configurable: {
            thread_id:
              doc.graphThreadId
          }
        });

        expect(
          createAdminMultiStepGraph
            .mock.calls[0][0]
            .graphThreadId
        ).toBe(
          doc.graphThreadId
        );
      }
    );

    // ===============================================
    // TEST 12 — CANCELLATION
    // ===============================================

    test(
      "aborted invocation stops before MongoDB checkpoint lookup",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        const controller =
          new AbortController();

        controller.abort();

        await expect(
          send(
            h,
            doc,
            ADMIN_A,
            {
              signal:
                controller.signal
            }
          )
        ).rejects.toMatchObject({
          code:
            "AI_REQUEST_CANCELLED",
          status: 499
        });

        expect(
          h.conversationsCollection.findOne
        ).not.toHaveBeenCalled();

        expect(
          h.checkpointer.getTuple
        ).not.toHaveBeenCalled();
      }
    );
  }
);
