
"use strict";

// Phase 7.27.3 — extra multi-step tests.
// Add this file alongside admin.multi-step.agent.test.js.
// Gemini and data access are mocked; secure sessions are real.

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

const ADMIN = { role: "Admin", userId: 1 };
const SALES_ARGS = {
  startDate: "2026-11-01",
  endDate: "2026-11-30"
};
const STOCK_ARGS = { withinDays: 30, limit: 10 };

const sales = (id) => ({
  id, name: "get_sales_summary", args: SALES_ARGS
});
const stock = (id) => ({
  id, name: "get_stock_risk_analysis", args: STOCK_ARGS
});
const lowStock = (id, limit) => ({
  id, name: "get_low_stock_medicines", args: { limit }
});
const toolResponse = (...calls) => ({
  content: "",
  tool_calls: calls,
  additional_kwargs: { source: "mock-provider" }
});
const answerResponse = (text) => ({ text, tool_calls: [] });

function createHarness() {
  const invokeModel = jest.fn();
  const model = {
    invoke: jest.fn(),
    bindTools: jest.fn(() => ({ invoke: invokeModel }))
  };
  const adapter = createGeminiAdapter({
    modelName: "mock-gemini-model",
    createModel: jest.fn(),
    makeToolMessage: jest.fn(async (result) => ({
      type: "tool", ...result
    })),
    timeoutMs: 2000
  });
  const reasonAboutQuestion = jest.fn(
    createAdminGeminiReasoner({ model, adapter })
  );
  const executeRegistered = jest.fn(async ({
    toolName, toolArguments
  }) => ({
    source: toolName,
    arguments: toolArguments,
    verified: true
  }));
  const makeToolSession = jest.fn((options) =>
    createToolCallSession({ ...options, executeRegistered })
  );
  const graph = createAdminMultiStepGraph({
    trustedAuthContext: ADMIN,
    reasonAboutQuestion,
    makeToolSession
  });
  return {
    graph, invokeModel, reasonAboutQuestion,
    executeRegistered, makeToolSession
  };
}

const run = (h, question) => h.graph.invoke({ question });

describe("Phase 7.27.3 — Multi-step execution", () => {
  test("processes 1 tool, then 2 tools, then a final answer", async () => {
    const h = createHarness();
    const first = toolResponse(sales("s1"));
    const second = toolResponse(stock("r1"), lowStock("l1", 5));
    h.invokeModel
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(answerResponse("Reports verified."));

    const result = await run(
      h, "Analyze sales, stock risk and low-stock medicines."
    );

    expect(result).toMatchObject({
      status: "completed",
      answer: "Reports verified.",
      reasoningRounds: 3,
      toolCallCount: 3
    });
    expect(result.toolResults.map((r) => r.tool_call_id))
      .toEqual(["s1", "r1", "l1"]);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
    expect(h.executeRegistered).toHaveBeenCalledTimes(3);

    const input = h.invokeModel.mock.calls[2][0];
    expect(input).toHaveLength(7);
    expect(input[2]).toBe(first);
    expect(input[4]).toBe(second);
    expect([input[3], input[5], input[6]].map(
      (r) => r.tool_call_id
    )).toEqual(["s1", "r1", "l1"]);

    expect(h.executeRegistered.mock.calls.map(([args]) => [
      args.toolName, args.toolArguments
    ])).toEqual([
      ["get_sales_summary", SALES_ARGS],
      ["get_stock_risk_analysis", STOCK_ARGS],
      ["get_low_stock_medicines", { limit: 5 }]
    ]);
    expect(h.reasonAboutQuestion.mock.calls.map(
      ([input]) => input.exchanges.length
    )).toEqual([0, 1, 2]);
  });

  test("allows six calls across mixed batches 2 + 3 + 1", async () => {
    const h = createHarness();
    h.invokeModel
      .mockResolvedValueOnce(toolResponse(
        lowStock("c1", 1), lowStock("c2", 2)
      ))
      .mockResolvedValueOnce(toolResponse(
        lowStock("c3", 3), lowStock("c4", 4),
        lowStock("c5", 5)
      ))
      .mockResolvedValueOnce(toolResponse(lowStock("c6", 6)))
      .mockResolvedValueOnce(answerResponse("Six checks complete."));

    const result = await run(h, "Review six low-stock queries.");
    expect(result).toMatchObject({
      status: "completed",
      reasoningRounds: 4,
      toolCallCount: 6
    });
    expect(result.toolResults).toHaveLength(6);
    expect(h.executeRegistered).toHaveBeenCalledTimes(6);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
    expect(h.invokeModel).toHaveBeenCalledTimes(4);
  });

  test("waits for tool completion before the next model round", async () => {
    const h = createHarness();
    let releaseTool;
    let signalToolStarted;
    const toolStarted = new Promise((resolve) => {
      signalToolStarted = resolve;
    });
    const toolGate = new Promise((resolve) => {
      releaseTool = resolve;
    });
    h.executeRegistered.mockImplementationOnce(async () => {
      signalToolStarted();
      await toolGate;
      return { verified: true };
    });
    h.invokeModel
      .mockResolvedValueOnce(toolResponse(sales("delayed")))
      .mockResolvedValueOnce(answerResponse("Done."));

    const pending = run(h, "Verify the delayed sales report.");
    try {
      await toolStarted;
      expect(h.invokeModel).toHaveBeenCalledTimes(1);
      expect(h.executeRegistered).toHaveBeenCalledTimes(1);
    } finally {
      releaseTool();
    }
    expect((await pending).answer).toBe("Done.");
    expect(h.invokeModel).toHaveBeenCalledTimes(2);
  });

  test("isolates concurrent invocations using the same tool-call ID", async () => {
    const h = createHarness();
    h.invokeModel.mockImplementation(async (messages) => {
      const question = messages[1][1];
      if (messages.length > 2) {
        return answerResponse(
          question.includes("sales") ? "Sales answer." : "Stock answer."
        );
      }
      return question.includes("sales")
        ? toolResponse(sales("shared-id"))
        : toolResponse(stock("shared-id"));
    });

    const [a, b] = await Promise.all([
      run(h, "Analyze November sales."),
      run(h, "Analyze current stock risk.")
    ]);

    expect(a).toMatchObject({
      status: "completed", answer: "Sales answer.",
      reasoningRounds: 2, toolCallCount: 1
    });
    expect(b).toMatchObject({
      status: "completed", answer: "Stock answer.",
      reasoningRounds: 2, toolCallCount: 1
    });
    expect(a.toolResults[0].name).toBe("get_sales_summary");
    expect(b.toolResults[0].name).toBe("get_stock_risk_analysis");
    expect(h.makeToolSession).toHaveBeenCalledTimes(2);
    expect(h.executeRegistered).toHaveBeenCalledTimes(2);
    expect(h.invokeModel).toHaveBeenCalledTimes(4);

    for (const [messages] of h.invokeModel.mock.calls) {
      expect(messages[0][0]).toBe("system");
      expect(messages[1][0]).toBe("human");
      if (messages.length > 2) {
        expect(messages).toHaveLength(4);
        expect(messages[3].tool_call_id).toBe("shared-id");
      }
    }
  });
});
