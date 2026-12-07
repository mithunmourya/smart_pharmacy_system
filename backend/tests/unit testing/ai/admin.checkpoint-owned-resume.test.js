
"use strict";

// =====================================================
// PHASE 7.28.5C — AUTHENTICATED CHECKPOINT RESUME TESTS
//
// MongoDB and LangGraph are mocked.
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
  "Analyze November sales.";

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

        validatedQuestion: QUESTION,

        pendingDecision: null,

        exchanges: [],

        toolResults: [],

        toolCallCount: 0,

        reasoningRounds: 0,

        answer:
          status === "completed"
            ? "Saved answer."
            : null,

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
      answer: "New answer."
    });

  const resumeGraph = jest.fn()
    .mockResolvedValue({
      status: "completed",
      answer: "Recovered answer."
    });

  createAdminMultiStepGraph
    .mockImplementation(() => ({
      invoke: invokeGraph,
      resume: resumeGraph
    }));

  const reasonAboutQuestion =
    jest.fn();

  const runner =
    createAdminCheckpointRunner({
      conversationsCollection,
      checkpointer,
      reasonAboutQuestion
    });

  return {
    runner,
    conversationsCollection,
    checkpointer,
    invokeGraph,
    resumeGraph,
    reasonAboutQuestion
  };
}

// =====================================================
// RECOVERY HELPER
// =====================================================

function resume(
  h,
  doc,
  auth = ADMIN_A,
  extras = {}
) {
  return h.runner.resume({
    trustedAuthContext: auth,

    conversationId:
      doc._id.toHexString(),

    ...extras
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.28.5C — Authenticated Admin checkpoint resume",
  () => {

    test(
      "resumes an owned reasoning-ready checkpoint with its stored thread",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple("ready")
          );

        await expect(
          resume(h, doc)
        ).resolves.toMatchObject({
          answer: "Recovered answer."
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
          createAdminMultiStepGraph
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            trustedAuthContext: ADMIN_A,

            graphThreadId:
              doc.graphThreadId,

            checkpointer:
              h.checkpointer
          })
        );

        expect(
          h.resumeGraph
        ).toHaveBeenCalledWith({});

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "resumes reasoning after completed tool evidence without starting a new question",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple(
              "tool_results_ready",
              {
                toolCallCount: 1,

                reasoningRounds: 1,

                toolResults: [
                  {
                    name:
                      "get_sales_summary",

                    tool_call_id:
                      "sale-1",

                    content: "{}"
                  }
                ],

                exchanges: [
                  {
                    assistantMessage: {
                      tool_calls: [
                        {
                          id: "sale-1",
                          name:
                            "get_sales_summary"
                        }
                      ]
                    },

                    toolResults: []
                  }
                ]
              }
            )
          );

        await resume(h, doc);

        expect(
          h.resumeGraph
        ).toHaveBeenCalledTimes(1);

        expect(
          h.invokeGraph
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects another Admin without reading any checkpoint",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await expect(
          resume(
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
          h.resumeGraph
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "unknown conversations have the same not-found response",
      async () => {
        const doc = conversation();
        const h = harness([]);

        await expect(
          resume(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",
          status: 404
        });

        expect(
          h.checkpointer.getTuple
        ).not.toHaveBeenCalled();
      }
    );

    test.each([
      "deleting",
      "deleted"
    ])(
      "rejects %s conversations before touching checkpoints",
      async status => {
        const doc = conversation({
          status
        });

        const h = harness([doc]);

        await expect(
          resume(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",
          status: 404
        });

        expect(
          h.checkpointer.getTuple
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "ignores forged thread, user, role and checkpoint fields",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple("ready")
          );

        await resume(
          h,
          doc,
          ADMIN_A,
          {
            graphThreadId:
              randomUUID(),

            thread_id:
              randomUUID(),

            checkpoint_id:
              "old-checkpoint",

            userId: 999,

            role: "Customer",

            question:
              "Forged question"
          }
        );

        expect(
          h.checkpointer.getTuple
            .mock.calls[0][0]
        ).toEqual({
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

        expect(
          h.resumeGraph
        ).toHaveBeenCalledWith({});
      }
    );

    test(
      "blocks a pending tool batch",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple(
              "tool_calls_planned",
              {
                pendingDecision: {
                  toolCalls: []
                }
              }
            )
          );

        await expect(
          resume(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_UNSAFE_RESUME",
          status: 409
        });

        expect(
          h.resumeGraph
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "does not replay a completed workflow",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple("completed")
          );

        await expect(
          resume(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_UNSAFE_RESUME",
          status: 409
        });

        expect(
          h.resumeGraph
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects invalid recovery counters before opening the graph",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple(
              "ready",
              {
                toolCallCount: 7
              }
            )
          );

        await expect(
          resume(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_UNSAFE_RESUME",
          status: 409
        });

        expect(
          createAdminMultiStepGraph
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects missing checkpoints",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await expect(
          resume(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_NOT_FOUND",
          status: 404
        });

        expect(
          h.resumeGraph
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "sanitizes checkpoint read failures",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.getTuple
          .mockRejectedValueOnce(
            new Error(
              "mongodb://internal-password"
            )
          );

        await expect(
          resume(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_READ_FAILED",
          status: 503
        });

        expect(
          h.resumeGraph
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "aborted resumes do not query conversations",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        const controller =
          new AbortController();

        controller.abort();

        await expect(
          resume(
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
      }
    );

    test(
      "forwards cancellation signal to the recovered graph",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        const controller =
          new AbortController();

        h.checkpointer.getTuple
          .mockResolvedValueOnce(
            tuple("ready")
          );

        await resume(
          h,
          doc,
          ADMIN_A,
          {
            signal:
              controller.signal
          }
        );

        expect(
          h.resumeGraph
        ).toHaveBeenCalledWith({
          signal:
            controller.signal
        });
      }
    );

    test(
      "normal new-question invocation keeps the previous behavior",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        const result =
          await h.runner.invoke({
            trustedAuthContext:
              ADMIN_A,

            conversationId:
              doc._id.toHexString(),

            question: QUESTION
          });

        expect(result.answer).toBe(
          "New answer."
        );

        expect(
          h.invokeGraph
        ).toHaveBeenCalledWith({
          question: QUESTION
        });

        expect(
          h.resumeGraph
        ).not.toHaveBeenCalled();
      }
    );
  }
);
