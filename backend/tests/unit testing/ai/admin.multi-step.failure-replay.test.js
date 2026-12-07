
"use strict";

// PHASE 7.27.4 — FAILURE HANDLING AND REPLAY PROTECTION
// Scope: one in-memory LangGraph invocation.
// Durable request idempotency is tested in later phases.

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
const QUESTION = "Analyze sales and current stock risks.";

const SALES_ARGS = {
  startDate: "2026-11-01",
  endDate: "2026-11-30"
};

const STOCK_ARGS = {
  withinDays: 30,
  limit: 10
};

function salesCall(id) {
  return {
    id,
    name: "get_sales_summary",
    args: SALES_ARGS
  };
}

function stockCall(id) {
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
    additional_kwargs: { source: "mock-provider" }
  };
}

function answerResponse(text = "Completed analysis.") {
  return { text, tool_calls: [] };
}

function providerUnavailable() {
  return Object.assign(
    new Error("Provider temporarily unavailable"),
    {
      code: "UNAVAILABLE",
      status: 503
    }
  );
}

function databaseUnavailable() {
  return Object.assign(
    new Error("Database temporarily unavailable"),
    {
      code: "DATABASE_UNAVAILABLE",
      status: 503
    }
  );
}

function createHarness() {
  const invokeModel = jest.fn();

  const model = {
    invoke: jest.fn(),
    bindTools: jest.fn(() => ({ invoke: invokeModel }))
  };

  const adapter = createGeminiAdapter({
    modelName: "mock-gemini-model",
    createModel: jest.fn(),
    makeToolMessage: jest.fn(async result => ({
      type: "tool",
      ...result
    })),
    timeoutMs: 2000
  });

  const reasonAboutQuestion = jest.fn(
    createAdminGeminiReasoner({ model, adapter })
  );

  const executeRegistered = jest.fn(async ({
    toolName,
    toolArguments
  }) => ({
    tool: toolName,
    arguments: toolArguments,
    verified: true
  }));

  const makeToolSession = jest.fn(options =>
    createToolCallSession({
      ...options,
      executeRegistered
    })
  );

  const graph = createAdminMultiStepGraph({
    trustedAuthContext: ADMIN,
    reasonAboutQuestion,
    makeToolSession
  });

  return {
    graph,
    invokeModel,
    reasonAboutQuestion,
    executeRegistered,
    makeToolSession
  };
}

function run(harness, options = {}) {
  return harness.graph.invoke(
    { question: QUESTION },
    options
  );
}

describe("Phase 7.27.4 — Failure handling and replay protection", () => {

  test("provider failure in round one performs no tool calls", async () => {
    const h = createHarness();

    h.invokeModel.mockRejectedValueOnce(
      providerUnavailable()
    );

    await expect(run(h)).rejects.toMatchObject({
      code: "UNAVAILABLE"
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(1);
    expect(h.makeToolSession).not.toHaveBeenCalled();
    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("provider failure after two completed tools never replays them", async () => {
    const h = createHarness();

    h.invokeModel
      .mockResolvedValueOnce(
        toolResponse(salesCall("sales-1"))
      )
      .mockResolvedValueOnce(
        toolResponse(stockCall("stock-1"))
      )
      .mockRejectedValueOnce(providerUnavailable());

    await expect(run(h)).rejects.toMatchObject({
      code: "UNAVAILABLE"
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(3);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
    expect(h.executeRegistered).toHaveBeenCalledTimes(2);

    expect(
      h.executeRegistered.mock.calls.map(
        ([args]) => args.toolName
      )
    ).toEqual([
      "get_sales_summary",
      "get_stock_risk_analysis"
    ]);

    expect(
      h.reasonAboutQuestion.mock.calls.map(
        ([args]) => args.exchanges.length
      )
    ).toEqual([0, 1, 2]);
  });

  test("database tool failure prevents any follow-up Gemini call", async () => {
    const h = createHarness();

    h.invokeModel.mockResolvedValueOnce(
      toolResponse(salesCall("db-failure"))
    );

    h.executeRegistered.mockRejectedValueOnce(
      databaseUnavailable()
    );

    await expect(run(h)).rejects.toMatchObject({
      code: "DATABASE_UNAVAILABLE"
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(1);
    expect(h.executeRegistered).toHaveBeenCalledTimes(1);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
  });

  test("later tool failure does not rerun a completed earlier tool", async () => {
    const h = createHarness();

    h.invokeModel
      .mockResolvedValueOnce(
        toolResponse(salesCall("done-sales"))
      )
      .mockResolvedValueOnce(
        toolResponse(stockCall("failed-stock"))
      );

    h.executeRegistered
      .mockResolvedValueOnce({ verified: true })
      .mockRejectedValueOnce(databaseUnavailable());

    await expect(run(h)).rejects.toMatchObject({
      code: "DATABASE_UNAVAILABLE"
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(2);
    expect(h.executeRegistered).toHaveBeenCalledTimes(2);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);

    expect(
      h.executeRegistered.mock.calls[0][0].toolName
    ).toBe("get_sales_summary");

    expect(
      h.executeRegistered.mock.calls[1][0].toolName
    ).toBe("get_stock_risk_analysis");
  });

  test("empty Gemini answer after a tool result fails without a retry", async () => {
    const h = createHarness();

    h.invokeModel
      .mockResolvedValueOnce(
        toolResponse(salesCall("sales-result"))
      )
      .mockResolvedValueOnce(
        answerResponse("   ")
      );

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_EMPTY_RESPONSE"
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(2);
    expect(h.executeRegistered).toHaveBeenCalledTimes(1);
  });

  test("repeated tool-call ID in a later batch is blocked before a new call", async () => {
    const h = createHarness();

    h.invokeModel
      .mockResolvedValueOnce(
        toolResponse(salesCall("same-call-id"))
      )
      .mockResolvedValueOnce(
        toolResponse(
          salesCall("same-call-id"),
          stockCall("new-stock-id")
        )
      );

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_CALL_DUPLICATE"
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(2);
    expect(h.executeRegistered).toHaveBeenCalledTimes(1);

    expect(
      h.executeRegistered.mock.calls[0][0].toolName
    ).toBe("get_sales_summary");
  });

  test("a forbidden tool in a later mixed batch blocks the entire batch", async () => {
    const h = createHarness();

    h.invokeModel
      .mockResolvedValueOnce(
        toolResponse(salesCall("safe-first"))
      )
      .mockResolvedValueOnce(
        toolResponse(
          stockCall("safe-second"),
          {
            id: "forbidden",
            name: "create_sale",
            args: {}
          }
        )
      );

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_FORBIDDEN"
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(2);
    expect(h.executeRegistered).toHaveBeenCalledTimes(1);

    expect(
      h.executeRegistered.mock.calls[0][0].toolName
    ).toBe("get_sales_summary");
  });

  test("corrupt tool result IDs are not forwarded to another model round", async () => {
    const h = createHarness();

    h.invokeModel.mockResolvedValueOnce(
      toolResponse(salesCall("expected-id"))
    );

    h.makeToolSession.mockImplementationOnce(() => ({
      runToolCalls: jest.fn(async () => [{
        name: "get_sales_summary",
        tool_call_id: "wrong-id",
        content: '{"verified":true}'
      }])
    }));

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT"
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(1);
    expect(h.reasonAboutQuestion).toHaveBeenCalledTimes(1);
    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("cancellation during reasoning prevents planned tool execution", async () => {
    const h = createHarness();
    const controller = new AbortController();

    h.invokeModel.mockImplementationOnce(async () => {
      controller.abort();

      return toolResponse(
        salesCall("cancelled-before-tool")
      );
    });

    await expect(
      run(h, { signal: controller.signal })
    ).rejects.toMatchObject({
      code: "AI_REQUEST_CANCELLED"
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(1);
    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("a failed invocation does not leak state into the next invocation", async () => {
    const h = createHarness();

    h.invokeModel
      .mockResolvedValueOnce(
        toolResponse(salesCall("first-request"))
      )
      .mockRejectedValueOnce(
        providerUnavailable()
      )
      .mockResolvedValueOnce(
        answerResponse("Fresh answer.")
      );

    await expect(run(h)).rejects.toMatchObject({
      code: "UNAVAILABLE"
    });

    const second = await run(h);

    expect(second).toMatchObject({
      status: "completed",
      answer: "Fresh answer.",
      reasoningRounds: 1,
      toolCallCount: 0,
      toolResults: []
    });

    expect(h.invokeModel).toHaveBeenCalledTimes(3);

    expect(
      h.invokeModel.mock.calls[2][0]
    ).toHaveLength(2);

    expect(
      h.reasonAboutQuestion.mock.calls[2][0].exchanges
    ).toEqual([]);

    expect(h.executeRegistered).toHaveBeenCalledTimes(1);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
  });
});
