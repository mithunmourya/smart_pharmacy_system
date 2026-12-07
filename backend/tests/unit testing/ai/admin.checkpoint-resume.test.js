
"use strict";

// =====================================================
// PHASE 7.28.5B — CONTROLLED CHECKPOINT RECOVERY
//
// Uses real LangGraph + MemorySaver.
// Gemini and pharmacy tools are mocked.
//
// Six tests:
// 1. First-round Gemini recovery
// 2. Recovery after a completed tool
// 3. No replay of interrupted tools
// 4. No replay of completed workflow
// 5. Missing checkpoint rejection
// 6. Disabled checkpoint rejection
// =====================================================

const {
  randomUUID
} = require("node:crypto");

const {
  MemorySaver
} = require("@langchain/langgraph");

const {
  createAdminMultiStepGraph
} = require("../../../ai/agents/admin.multi-step.agent");

const {
  createAdminGeminiReasoner
} = require("../../../ai/agents/admin.gemini-reasoning");

const {
  createGeminiAdapter
} = require("../../../ai/services/gemini.adapter");

const {
  createToolCallSession
} = require("../../../ai/services/chat.tool-execution");

// =====================================================
// TEST DATA
// =====================================================

const QUESTION =
  "Analyze November sales and stock risks.";

const SALES_ARGS = {
  startDate: "2026-11-01",
  endDate: "2026-11-30"
};

// =====================================================
// MODEL RESPONSE HELPERS
// =====================================================

function salesCall(id = "sale-a") {
  return {
    id,
    name: "get_sales_summary",
    args: SALES_ARGS
  };
}

function toolResponse(...calls) {
  return {
    content: "",
    tool_calls: calls
  };
}

function answerResponse(text) {
  return {
    text,
    tool_calls: []
  };
}

function providerError() {
  return Object.assign(
    new Error("Mock provider unavailable"),
    {
      code: "UNAVAILABLE",
      status: 503
    }
  );
}

// =====================================================
// TEST HARNESS
// =====================================================

function harness({
  saver,
  threadId
} = {}) {

  const invokeModel = jest.fn();

  const model = {
    invoke: jest.fn(),

    bindTools: jest.fn(
      () => ({
        invoke: invokeModel
      })
    )
  };

  const adapter = createGeminiAdapter({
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

  const reasonAboutQuestion = jest.fn(
    createAdminGeminiReasoner({
      model,
      adapter
    })
  );

  const executeRegistered = jest.fn(
    async ({ toolName }) => ({
      tool: toolName,
      verified: true
    })
  );

  const makeToolSession = jest.fn(
    options =>
      createToolCallSession({
        ...options,
        executeRegistered
      })
  );

  const graph =
    createAdminMultiStepGraph({
      trustedAuthContext: {
        role: "Admin",
        userId: 101
      },

      reasonAboutQuestion,

      makeToolSession,

      ...(
        saver
          ? {
              checkpointer: saver,
              graphThreadId: threadId
            }
          : {}
      )
    });

  return {
    graph,
    invokeModel,
    executeRegistered,
    makeToolSession
  };
}

// =====================================================
// READ SAVED CHECKPOINT STATE
// =====================================================

async function saved(
  saver,
  threadId
) {

  const tuple =
    await saver.getTuple({
      configurable: {
        thread_id: threadId
      }
    });

  return tuple?.checkpoint?.channel_values;
}

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.28.5B — Controlled reasoning resume",
  () => {

    // ===============================================
    // TEST 1 — FIRST GEMINI ROUND RECOVERY
    // ===============================================

    test(
      "resumes failed first Gemini round without restarting validation",
      async () => {

        const saver = new MemorySaver();
        const threadId = randomUUID();

        const before = harness({
          saver,
          threadId
        });

        before.invokeModel
          .mockRejectedValueOnce(
            providerError()
          );

        await expect(
          before.graph.invoke({
            question: QUESTION
          })
        ).rejects.toMatchObject({
          code: "UNAVAILABLE"
        });

        expect(
          (
            await saved(
              saver,
              threadId
            )
          ).status
        ).toBe("ready");

        // Simulate a new agent instance.

        const after = harness({
          saver,
          threadId
        });

        after.invokeModel
          .mockResolvedValueOnce(
            answerResponse(
              "Safe retry completed."
            )
          );

        const result =
          await after.graph.resume();

        expect(result).toMatchObject({
          status: "completed",
          answer: "Safe retry completed.",
          toolCallCount: 0,
          reasoningRounds: 1
        });

        expect(
          after.invokeModel
        ).toHaveBeenCalledTimes(1);

        expect(
          after.executeRegistered
        ).not.toHaveBeenCalled();

        expect(
          after.invokeModel
            .mock.calls[0][0][1]
        ).toEqual([
          "human",
          QUESTION
        ]);
      }
    );

    // ===============================================
    // TEST 2 — COMPLETED TOOL NOT REPLAYED
    // ===============================================

    test(
      "resumes reasoning after a completed tool without replaying it",
      async () => {

        const saver = new MemorySaver();
        const threadId = randomUUID();

        const before = harness({
          saver,
          threadId
        });

        before.invokeModel
          .mockResolvedValueOnce(
            toolResponse(
              salesCall()
            )
          )
          .mockRejectedValueOnce(
            providerError()
          );

        await expect(
          before.graph.invoke({
            question: QUESTION
          })
        ).rejects.toMatchObject({
          code: "UNAVAILABLE"
        });

        expect(
          before.executeRegistered
        ).toHaveBeenCalledTimes(1);

        const beforeSaved =
          await saved(
            saver,
            threadId
          );

        expect(
          beforeSaved.status
        ).toBe(
          "tool_results_ready"
        );

        expect(
          beforeSaved.toolCallCount
        ).toBe(1);

        // Create a new agent using saved state.

        const after = harness({
          saver,
          threadId
        });

        after.invokeModel
          .mockResolvedValueOnce(
            answerResponse(
              "Sales verified after recovery."
            )
          );

        const result =
          await after.graph.resume();

        expect(result).toMatchObject({
          status: "completed",

          answer:
            "Sales verified after recovery.",

          toolCallCount: 1,

          reasoningRounds: 2
        });

        expect(
          result.toolResults
        ).toHaveLength(1);

        expect(
          after.executeRegistered
        ).not.toHaveBeenCalled();

        expect(
          after.makeToolSession
        ).not.toHaveBeenCalled();

        const modelInput =
          after.invokeModel
            .mock.calls[0][0];

        expect(
          modelInput
        ).toHaveLength(4);

        expect(
          modelInput[2]
            .tool_calls[0].id
        ).toBe("sale-a");

        expect(
          modelInput[3]
            .tool_call_id
        ).toBe("sale-a");
      }
    );

    // ===============================================
    // TEST 3 — INTERRUPTED TOOL NOT REPLAYED
    // ===============================================

    test(
      "does not resume an interrupted tool-execution node",
      async () => {

        const saver = new MemorySaver();
        const threadId = randomUUID();

        const before = harness({
          saver,
          threadId
        });

        before.invokeModel
          .mockResolvedValueOnce(
            toolResponse(
              salesCall()
            )
          );

        before.executeRegistered
          .mockRejectedValueOnce(
            Object.assign(
              new Error("DB offline"),
              {
                code:
                  "DATABASE_UNAVAILABLE",

                status: 503
              }
            )
          );

        await expect(
          before.graph.invoke({
            question: QUESTION
          })
        ).rejects.toMatchObject({
          code:
            "DATABASE_UNAVAILABLE"
        });

        expect(
          (
            await saved(
              saver,
              threadId
            )
          ).status
        ).toBe(
          "tool_calls_planned"
        );

        const after = harness({
          saver,
          threadId
        });

        await expect(
          after.graph.resume()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_UNSAFE_RESUME",

          status: 409
        });

        expect(
          after.executeRegistered
        ).not.toHaveBeenCalled();

        expect(
          after.invokeModel
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 4 — COMPLETED WORKFLOW
    // ===============================================

    test(
      "refuses recovery of an already completed workflow",
      async () => {

        const saver = new MemorySaver();
        const threadId = randomUUID();

        const h = harness({
          saver,
          threadId
        });

        h.invokeModel
          .mockResolvedValueOnce(
            answerResponse(
              "Done."
            )
          );

        await h.graph.invoke({
          question: QUESTION
        });

        await expect(
          h.graph.resume()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_UNSAFE_RESUME",

          status: 409
        });

        expect(
          h.invokeModel
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ===============================================
    // TEST 5 — MISSING CHECKPOINT
    // ===============================================

    test(
      "refuses recovery when no checkpoint exists",
      async () => {

        const saver = new MemorySaver();

        const h = harness({
          saver,
          threadId: randomUUID()
        });

        await expect(
          h.graph.resume()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_NOT_FOUND",

          status: 404
        });

        expect(
          h.invokeModel
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 6 — CHECKPOINTING DISABLED
    // ===============================================

    test(
      "refuses recovery when checkpointing is disabled",
      async () => {

        const h = harness();

        await expect(
          h.graph.resume()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_CONFIG_INVALID",

          status: 500
        });

        expect(
          h.invokeModel
        ).not.toHaveBeenCalled();
      }
    );
  }
);
