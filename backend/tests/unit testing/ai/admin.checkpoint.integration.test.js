
"use strict";

// =====================================================
// PHASE 7.28.3 — ADMIN CHECKPOINT STATE TESTS
//
// Uses real LangGraph + MemorySaver.
// Gemini and database tools are mocked.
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
  "Compare November sales and stock risks.";

const SALES_ARGS = {
  startDate: "2026-11-01",
  endDate: "2026-11-30"
};

const STOCK_ARGS = {
  withinDays: 30,
  limit: 10
};

// =====================================================
// MODEL RESPONSE HELPERS
// =====================================================

function salesCall(id = "sales-1") {
  return {
    id,
    name: "get_sales_summary",
    args: SALES_ARGS
  };
}

function stockCall(id = "stock-1") {
  return {
    id,
    name: "get_stock_risk_analysis",
    args: STOCK_ARGS
  };
}

function toolResponse(...calls) {
  return {
    content: "",
    tool_calls: calls,
    additional_kwargs: {
      original: "mock-provider-metadata"
    }
  };
}

function answerResponse(text) {
  return {
    text,
    tool_calls: []
  };
}

// =====================================================
// TEST HARNESS
// =====================================================

function createHarness({
  userId = 1,
  saver,
  threadId
} = {}) {

  const invokeModel = jest.fn();

  const model = {
    invoke: jest.fn(),

    bindTools: jest.fn(() => ({
      invoke: invokeModel
    }))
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
      checked: true
    })
  );

  const makeToolSession = jest.fn(
    options =>
      createToolCallSession({
        ...options,
        executeRegistered
      })
  );

  const graph = createAdminMultiStepGraph({
    trustedAuthContext: {
      role: "Admin",
      userId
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
    makeToolSession,
    reasonAboutQuestion
  };
}

// =====================================================
// READ SAVED CHECKPOINT
// =====================================================

async function readSavedValues(
  saver,
  threadId
) {
  const tuple = await saver.getTuple({
    configurable: {
      thread_id: threadId
    }
  });

  expect(tuple).toBeDefined();

  return tuple.checkpoint.channel_values;
}

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.28.3 — Admin checkpoint integration",
  () => {

    test(
      "saves completed multi-step exchanges and counters",
      async () => {
        const saver = new MemorySaver();
        const threadId = randomUUID();

        const h = createHarness({
          saver,
          threadId
        });

        const first = toolResponse(
          salesCall()
        );

        const second = toolResponse(
          stockCall()
        );

        h.invokeModel
          .mockResolvedValueOnce(first)
          .mockResolvedValueOnce(second)
          .mockResolvedValueOnce(
            answerResponse(
              "Completed analysis."
            )
          );

        const result =
          await h.graph.invoke({
            question: QUESTION
          });

        const saved =
          await readSavedValues(
            saver,
            threadId
          );

        expect(result).toMatchObject({
          status: "completed",
          reasoningRounds: 3,
          toolCallCount: 2,
          answer: "Completed analysis."
        });

        expect(saved).toMatchObject({
          status: "completed",
          reasoningRounds: 3,
          toolCallCount: 2,
          answer: "Completed analysis."
        });

        expect(
          saved.exchanges
        ).toHaveLength(2);

        expect(
          saved.exchanges[0]
            .assistantMessage
            .tool_calls[0].id
        ).toBe("sales-1");

        expect(
          saved.exchanges[1]
            .assistantMessage
            .tool_calls[0].id
        ).toBe("stock-1");

        expect(
          saved.exchanges[0]
            .toolResults[0]
            .tool_call_id
        ).toBe("sales-1");

        expect(
          saved.exchanges[1]
            .toolResults[0]
            .tool_call_id
        ).toBe("stock-1");

        expect(
          saved.toolResults
        ).toHaveLength(2);

        expect(
          saved.pendingDecision
        ).toBeNull();

        expect(
          h.executeRegistered
        ).toHaveBeenCalledTimes(2);
      }
    );

    test(
      "new completed turn clears previous tool evidence",
      async () => {
        const saver = new MemorySaver();
        const threadId = randomUUID();

        const h = createHarness({
          saver,
          threadId
        });

        h.invokeModel
          .mockResolvedValueOnce(
            toolResponse(salesCall())
          )
          .mockResolvedValueOnce(
            answerResponse(
              "Sales answer."
            )
          )
          .mockResolvedValueOnce(
            answerResponse(
              "Fresh answer."
            )
          );

        await h.graph.invoke({
          question: QUESTION
        });

        const second =
          await h.graph.invoke({
            question:
              "What is a reorder level?"
          });

        const saved =
          await readSavedValues(
            saver,
            threadId
          );

        expect(second).toMatchObject({
          status: "completed",
          answer: "Fresh answer.",
          reasoningRounds: 1,
          toolCallCount: 0,
          toolResults: [],
          exchanges: []
        });

        expect(
          saved.exchanges
        ).toEqual([]);

        expect(
          saved.toolResults
        ).toEqual([]);

        expect(saved.question).toBe(
          "What is a reorder level?"
        );

        expect(
          h.makeToolSession
        ).toHaveBeenCalledTimes(1);

        expect(
          h.executeRegistered
        ).toHaveBeenCalledTimes(1);

        expect(
          h.invokeModel.mock.calls[2][0]
        ).toHaveLength(2);
      }
    );

    test(
      "two Admin threads never inherit each other's checkpoint state",
      async () => {
        const saver = new MemorySaver();

        const firstThreadId =
          randomUUID();

        const secondThreadId =
          randomUUID();

        const first = createHarness({
          userId: 1,
          saver,
          threadId: firstThreadId
        });

        const second = createHarness({
          userId: 2,
          saver,
          threadId: secondThreadId
        });

        first.invokeModel
          .mockResolvedValueOnce(
            toolResponse(salesCall())
          )
          .mockResolvedValueOnce(
            answerResponse(
              "First Admin report."
            )
          );

        second.invokeModel
          .mockResolvedValueOnce(
            answerResponse(
              "Second Admin answer."
            )
          );

        await first.graph.invoke({
          question: QUESTION
        });

        await second.graph.invoke({
          question:
            "What is a reorder level?"
        });

        const a =
          await readSavedValues(
            saver,
            firstThreadId
          );

        const b =
          await readSavedValues(
            saver,
            secondThreadId
          );

        expect(a.answer).toBe(
          "First Admin report."
        );

        expect(
          a.exchanges
        ).toHaveLength(1);

        expect(b.answer).toBe(
          "Second Admin answer."
        );

        expect(
          b.exchanges
        ).toEqual([]);

        expect(
          second.executeRegistered
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "requires matching saver and backend-created thread ID",
      () => {
        const auth = {
          role: "Admin",
          userId: 1
        };

        const reasonAboutQuestion =
          jest.fn();

        const saver =
          new MemorySaver();

        expect(() =>
          createAdminMultiStepGraph({
            trustedAuthContext: auth,
            reasonAboutQuestion,
            checkpointer: saver
          })
        ).toThrow(
          "ADMIN_CHECKPOINT_CONFIG_INVALID"
        );

        expect(() =>
          createAdminMultiStepGraph({
            trustedAuthContext: auth,
            reasonAboutQuestion,
            graphThreadId: randomUUID()
          })
        ).toThrow(
          "ADMIN_CHECKPOINT_CONFIG_INVALID"
        );

        expect(() =>
          createAdminMultiStepGraph({
            trustedAuthContext: auth,
            reasonAboutQuestion,
            checkpointer: saver,
            graphThreadId:
              "client-controlled-id"
          })
        ).toThrow(
          "ADMIN_CHECKPOINT_CONFIG_INVALID"
        );
      }
    );
  }
);
