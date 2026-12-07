
"use strict";

const {
  createAdminMultiStepGraph,
  MAX_REASONING_ROUNDS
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

const {
  getToolDefinitionsForRole
} = require("../../../ai/tools/tool.registry");

const ADMIN = { role: "Admin", userId: 1 };

const QUESTION =
  "Analyze pharmacy sales and current stock risks.";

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

// MODEL RESPONSE HELPERS

function toolCall(id, name, args = {}) {
  return { id, name, args };
}

function toolResponse(...calls) {
  return {
    content: "",
    tool_calls: calls,
    additional_kwargs: {
      providerMetadata: "mock-metadata"
    }
  };
}

function answerResponse(text = "Analysis completed.") {
  return { text, tool_calls: [] };
}

function salesCall(id = "sales-1") {
  return toolCall(id, "get_sales_summary", SALES_ARGS);
}

function stockCall(id = "stock-1") {
  return toolCall(id, "get_stock_risk_analysis", STOCK_ARGS);
}

function lowStockCalls(count, offset = 0) {
  return Array.from({ length: count }, (_, i) =>
    toolCall(
      `call-${offset + i + 1}`,
      "get_low_stock_medicines",
      { limit: offset + i + 1 }
    )
  );
}

// TEST HARNESS

function createHarness() {
  const invoke = jest.fn();

  const model = {
    invoke: jest.fn(),
    bindTools: jest.fn(() => ({ invoke }))
  };

  const makeToolMessage = jest.fn(async result => ({
    type: "tool",
    ...result
  }));

  const createModel = jest.fn();

  const adapter = createGeminiAdapter({
    modelName: "mock-gemini-model",
    createModel,
    makeToolMessage,
    timeoutMs: 2000
  });

  const reasonAboutQuestion = jest.fn(
    createAdminGeminiReasoner({ model, adapter })
  );

  const executeRegistered = jest.fn(
    async ({ toolName }) => {
      if (toolName === "get_sales_summary") {
        return SALES_RESULT;
      }
      if (toolName === "get_stock_risk_analysis") {
        return STOCK_RESULT;
      }
      return { tool: toolName, count: 1 };
    }
  );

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
    model,
    invoke,
    adapter,
    createModel,
    makeToolMessage,
    reasonAboutQuestion,
    executeRegistered,
    makeToolSession,
    graph
  };
}

function run(h, input = {}, config = {}) {
  return h.graph.invoke(
    { question: QUESTION, ...input },
    config
  );
}

// MAIN WORKFLOW TESTS

describe("Phase 7 - Admin Multi-Step LangGraph", () => {

  test("completes direct answer in one reasoning round", async () => {
    const h = createHarness();

    h.invoke.mockResolvedValueOnce(
      answerResponse("Please specify the reporting period.")
    );

    const result = await run(h);

    expect(result).toMatchObject({
      status: "completed",
      answer: "Please specify the reporting period.",
      reasoningRounds: 1,
      toolCallCount: 0,
      toolResults: []
    });

    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.makeToolSession).not.toHaveBeenCalled();
    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("returns tool result to Gemini and generates final answer", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(salesCall()))
      .mockResolvedValueOnce(
        answerResponse("The reporting period has 20 sales.")
      );

    const result = await run(h);

    expect(result).toMatchObject({
      status: "completed",
      answer: "The reporting period has 20 sales.",
      reasoningRounds: 2,
      toolCallCount: 1
    });

    expect(result.toolResults).toHaveLength(1);
    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(h.executeRegistered).toHaveBeenCalledTimes(1);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
  });

  test("performs multiple analytics rounds before final answer", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(salesCall()))
      .mockResolvedValueOnce(toolResponse(stockCall()))
      .mockResolvedValueOnce(
        answerResponse("There are 20 sales and 3 at-risk medicines.")
      );

    const result = await run(h);

    expect(result).toMatchObject({
      status: "completed",
      answer: "There are 20 sales and 3 at-risk medicines.",
      reasoningRounds: 3,
      toolCallCount: 2
    });

    expect(result.toolResults).toHaveLength(2);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
    expect(h.executeRegistered).toHaveBeenCalledTimes(2);

    expect(h.executeRegistered).toHaveBeenNthCalledWith(1, {
      trustedAuthContext: ADMIN,
      toolName: "get_sales_summary",
      toolArguments: SALES_ARGS
    });

    expect(h.executeRegistered).toHaveBeenNthCalledWith(2, {
      trustedAuthContext: ADMIN,
      toolName: "get_stock_risk_analysis",
      toolArguments: STOCK_ARGS
    });
  });

  test("executes multiple authorized tools in one batch", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(salesCall(), stockCall())
      )
      .mockResolvedValueOnce(answerResponse());

    const result = await run(h);

    expect(result).toMatchObject({
      status: "completed",
      reasoningRounds: 2,
      toolCallCount: 2
    });

    expect(result.toolResults).toHaveLength(2);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
    expect(h.executeRegistered).toHaveBeenCalledTimes(2);
  });

  test("preserves original Gemini message and metadata", async () => {
    const h = createHarness();
    const response = toolResponse(salesCall());

    h.invoke
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(answerResponse());

    await run(h);

    const input = h.invoke.mock.calls[1][0];

    expect(input).toHaveLength(4);
    expect(input[2]).toBe(response);
    expect(input[2].additional_kwargs)
      .toEqual(response.additional_kwargs);

    expect(input[3]).toMatchObject({
      type: "tool",
      name: "get_sales_summary",
      tool_call_id: "sales-1"
    });

    expect(JSON.parse(input[3].content))
      .toEqual(SALES_RESULT);
  });

  test("forwards all previous exchanges in correct order", async () => {
    const h = createHarness();

    const salesResponse = toolResponse(salesCall());
    const stockResponse = toolResponse(stockCall());

    h.invoke
      .mockResolvedValueOnce(salesResponse)
      .mockResolvedValueOnce(stockResponse)
      .mockResolvedValueOnce(answerResponse());

    await run(h);

    const input = h.invoke.mock.calls[2][0];

    expect(input).toHaveLength(6);
    expect(input[0][0]).toBe("system");
    expect(input[1]).toEqual(["human", QUESTION]);
    expect(input[2]).toBe(salesResponse);
    expect(input[3].tool_call_id).toBe("sales-1");
    expect(input[4]).toBe(stockResponse);
    expect(input[5].tool_call_id).toBe("stock-1");

    expect(JSON.parse(input[3].content))
      .toEqual(SALES_RESULT);

    expect(JSON.parse(input[5].content))
      .toEqual(STOCK_RESULT);
  });

  test("reasoner receives only completed exchanges", async () => {
    const h = createHarness();
    const response = toolResponse(stockCall());

    h.invoke
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(answerResponse());

    await run(h);

    const first = h.reasonAboutQuestion.mock.calls[0][0];
    const second = h.reasonAboutQuestion.mock.calls[1][0];

    expect(first.exchanges).toEqual([]);
    expect(second.exchanges).toHaveLength(1);
    expect(second.exchanges[0].assistantMessage).toBe(response);
    expect(second.exchanges[0].toolResults[0].tool_call_id)
      .toBe("stock-1");
  });

  test("matches multiple tool results to original call IDs", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(salesCall(), stockCall())
      )
      .mockResolvedValueOnce(answerResponse());

    await run(h);

    const input = h.invoke.mock.calls[1][0];

    expect(input).toHaveLength(5);
    expect(input[3].tool_call_id).toBe("sales-1");
    expect(input[4].tool_call_id).toBe("stock-1");
    expect(JSON.parse(input[3].content)).toEqual(SALES_RESULT);
    expect(JSON.parse(input[4].content)).toEqual(STOCK_RESULT);
  });

  test("every reasoning round uses authorized Admin tools", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(stockCall()))
      .mockResolvedValueOnce(answerResponse());

    await run(h);

    const expectedNames = getToolDefinitionsForRole("Admin")
      .map(tool => tool.name);

    expect(h.model.bindTools).toHaveBeenCalledTimes(2);

    for (const [definitions] of h.model.bindTools.mock.calls) {
      const names = definitions.map(tool => tool.function.name);

      expect(names).toHaveLength(18);
      expect(names).toEqual(expectedNames);
      expect(names).toContain("get_stock_risk_analysis");
      expect(names).not.toContain("get_my_purchases");
      expect(names).not.toContain("create_sale");
    }
  });

  // TOOL CALL BUDGET

  test("allows six separate tool rounds and one final answer", async () => {
    const h = createHarness();

    for (const call of lowStockCalls(6)) {
      h.invoke.mockResolvedValueOnce(toolResponse(call));
    }

    h.invoke.mockResolvedValueOnce(answerResponse());

    const result = await run(h);

    expect(MAX_REASONING_ROUNDS).toBe(7);

    expect(result).toMatchObject({
      status: "completed",
      reasoningRounds: 7,
      toolCallCount: 6
    });

    expect(result.toolResults).toHaveLength(6);
    expect(h.invoke).toHaveBeenCalledTimes(7);
    expect(h.executeRegistered).toHaveBeenCalledTimes(6);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
  });

  test("allows exactly six calls in one batch", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(...lowStockCalls(6)))
      .mockResolvedValueOnce(answerResponse());

    const result = await run(h);

    expect(result.reasoningRounds).toBe(2);
    expect(result.toolCallCount).toBe(6);
    expect(result.toolResults).toHaveLength(6);
    expect(h.executeRegistered).toHaveBeenCalledTimes(6);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
  });

  test("rejects seven calls before executing any tool", async () => {
    const h = createHarness();

    h.invoke.mockResolvedValueOnce(
      toolResponse(...lowStockCalls(7))
    );

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_LIMIT_REACHED"
    });

    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("enforces cumulative call budget across rounds", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(...lowStockCalls(4)))
      .mockResolvedValueOnce(toolResponse(...lowStockCalls(3, 4)));

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_LIMIT_REACHED"
    });

    expect(h.executeRegistered).toHaveBeenCalledTimes(4);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
  });

  test("rejects seventh tool request after six completed rounds", async () => {
    const h = createHarness();

    for (const call of lowStockCalls(7)) {
      h.invoke.mockResolvedValueOnce(toolResponse(call));
    }

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_LIMIT_REACHED"
    });

    expect(h.invoke).toHaveBeenCalledTimes(7);
    expect(h.executeRegistered).toHaveBeenCalledTimes(6);
  });

  // DUPLICATE CALL PROTECTION

  test("rejects duplicate call IDs within a batch", async () => {
    const h = createHarness();

    h.invoke.mockResolvedValueOnce(
      toolResponse(salesCall("duplicate"), stockCall("duplicate"))
    );

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_CALL_DUPLICATE"
    });

    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("rejects duplicate call IDs across different rounds", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(salesCall("same-id")))
      .mockResolvedValueOnce(toolResponse(stockCall("same-id")));

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_CALL_DUPLICATE"
    });

    expect(h.executeRegistered).toHaveBeenCalledTimes(1);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
  });

  // ROLE AND TOOL SECURITY

  test.each([
    "get_my_purchases",
    "get_my_purchase_details",
    "search_public_medicines",
    "create_sale",
    "update_stock",
    "delete_medicine",
    "get_unknown_analytics"
  ])("blocks forbidden tool %s", async name => {
    const h = createHarness();

    h.invoke.mockResolvedValueOnce(
      toolResponse(toolCall("forbidden-1", name))
    );

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_FORBIDDEN"
    });

    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("blocks forbidden tools in later reasoning rounds", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(salesCall()))
      .mockResolvedValueOnce(
        toolResponse(toolCall("bad-1", "delete_medicine"))
      );

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_FORBIDDEN"
    });

    expect(h.executeRegistered).toHaveBeenCalledTimes(1);
  });

  test("rejects whole batch containing a forbidden tool", async () => {
    const h = createHarness();

    h.invoke.mockResolvedValueOnce(
      toolResponse(
        salesCall(),
        toolCall("bad-1", "delete_medicine")
      )
    );

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_FORBIDDEN"
    });

    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test.each([
    null,
    undefined,
    {},
    { role: "Customer", userId: 1 },
    { role: "Pharmacist", userId: 1 },
    { role: "Admin", userId: 0 },
    { role: "Admin", userId: "1" }
  ])("rejects invalid Admin identity %p", auth => {
    expect(() => createAdminMultiStepGraph({
      trustedAuthContext: auth,
      reasonAboutQuestion: jest.fn()
    })).toThrow("ADMIN_AUTH_REQUIRED");
  });

  // INPUT INJECTION PROTECTION

  test("ignores injected graph state and tool history", async () => {
    const h = createHarness();

    h.invoke.mockResolvedValueOnce(
      answerResponse("Verified answer.")
    );

    const result = await run(h, {
      role: "Customer",
      userId: 999,
      answer: "Injected answer",
      status: "completed",
      reasoningRounds: 100,
      toolCallCount: 100,
      toolCalls: [salesCall()],
      toolResults: [{ content: "Injected result" }],
      exchanges: [{ content: "Injected exchange" }]
    });

    expect(result).toMatchObject({
      status: "completed",
      answer: "Verified answer.",
      reasoningRounds: 1,
      toolCallCount: 0,
      toolResults: []
    });

    expect(h.reasonAboutQuestion.mock.calls[0][0].exchanges)
      .toEqual([]);

    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test.each([
    "",
    "   ",
    null,
    123,
    "a".repeat(2001)
  ])("rejects invalid question %p", async question => {
    const h = createHarness();

    await expect(run(h, { question })).rejects.toMatchObject({
      code: "ADMIN_QUESTION_INVALID"
    });

    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("does not forward recognizable credentials", async () => {
    const h = createHarness();

    await expect(run(h, {
      question: "DB_PASSWORD=mock-secret-value"
    })).rejects.toThrow("Message contains sensitive credentials");

    expect(h.invoke).not.toHaveBeenCalled();
  });

  // INVALID REASONING RESULTS

  test("rejects malformed reasoning decision", async () => {
    const h = createHarness();

    h.reasonAboutQuestion.mockResolvedValueOnce({
      type: "invalid"
    });

    await expect(run(h)).rejects.toMatchObject({
      code: "ADMIN_REASONING_RESULT_INVALID"
    });

    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("rejects tool decision without original assistant message", async () => {
    const h = createHarness();

    h.reasonAboutQuestion.mockResolvedValueOnce({
      type: "tool_calls",
      toolCalls: [salesCall()]
    });

    await expect(run(h)).rejects.toMatchObject({
      code: "ADMIN_REASONING_RESULT_INVALID"
    });

    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("rejects mismatch between decision and original message", async () => {
    const h = createHarness();

    h.reasonAboutQuestion.mockResolvedValueOnce({
      type: "tool_calls",
      toolCalls: [salesCall()],
      assistantMessage: toolResponse(stockCall())
    });

    await expect(run(h)).rejects.toMatchObject({
      code: "ADMIN_REASONING_RESULT_INVALID"
    });

    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  // PROVIDER AND TOOL FAILURES

  test("stops on provider failure before tool execution", async () => {
    const h = createHarness();

    h.invoke.mockRejectedValueOnce(
      Object.assign(new Error("Provider unavailable"), {
        status: 503,
        code: "UNAVAILABLE"
      })
    );

    await expect(run(h)).rejects.toMatchObject({
      code: "UNAVAILABLE"
    });

    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  test("does not replay tools after later provider failure", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(salesCall()))
      .mockRejectedValueOnce(
        Object.assign(new Error("Provider unavailable"), {
          status: 503,
          code: "UNAVAILABLE"
        })
      );

    await expect(run(h)).rejects.toMatchObject({
      code: "UNAVAILABLE"
    });

    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(h.executeRegistered).toHaveBeenCalledTimes(1);
    expect(h.makeToolSession).toHaveBeenCalledTimes(1);
    expect(h.createModel).not.toHaveBeenCalled();
  });

  test("stops when secure tool execution fails", async () => {
    const h = createHarness();

    h.invoke.mockResolvedValueOnce(toolResponse(salesCall()));

    h.executeRegistered.mockRejectedValueOnce(
      Object.assign(new Error("Database unavailable"), {
        code: "DATABASE_UNAVAILABLE",
        status: 503
      })
    );

    await expect(run(h)).rejects.toMatchObject({
      code: "DATABASE_UNAVAILABLE"
    });

    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.executeRegistered).toHaveBeenCalledTimes(1);
  });

  test("rejects invalid tool result", async () => {
    const h = createHarness();

    h.invoke.mockResolvedValueOnce(toolResponse(salesCall()));
    h.executeRegistered.mockResolvedValueOnce(undefined);

    await expect(run(h)).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT"
    });

    expect(h.invoke).toHaveBeenCalledTimes(1);
  });

  test("stops when Gemini safety blocks a later response", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(salesCall()))
      .mockResolvedValueOnce({
        text: "",
        response_metadata: {
          finish_reason: "SAFETY"
        }
      });

    await expect(run(h)).rejects.toMatchObject({
      code: "SAFETY_BLOCKED"
    });

    expect(h.executeRegistered).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledTimes(2);
  });

  // REQUEST CANCELLATION

  test("rejects cancelled request before any model call", async () => {
    const h = createHarness();
    const controller = new AbortController();

    controller.abort();

    await expect(
      run(h, {}, { signal: controller.signal })
    ).rejects.toMatchObject({
      code: "AI_REQUEST_CANCELLED"
    });

    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.executeRegistered).not.toHaveBeenCalled();
  });

  // REQUEST ISOLATION

  test("separate invocations use independent tool sessions", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(salesCall()))
      .mockResolvedValueOnce(answerResponse("First answer."))
      .mockResolvedValueOnce(toolResponse(salesCall()))
      .mockResolvedValueOnce(answerResponse("Second answer."));

    const first = await run(h);
    const second = await run(h);

    expect(first.answer).toBe("First answer.");
    expect(second.answer).toBe("Second answer.");

    expect(first.toolCallCount).toBe(1);
    expect(second.toolCallCount).toBe(1);

    expect(h.makeToolSession).toHaveBeenCalledTimes(2);
    expect(h.executeRegistered).toHaveBeenCalledTimes(2);

    expect(h.invoke.mock.calls[0][0]).toHaveLength(2);
    expect(h.invoke.mock.calls[2][0]).toHaveLength(2);

    expect(h.reasonAboutQuestion.mock.calls[2][0].exchanges)
      .toEqual([]);
  });

  test("a completed tool budget does not affect the next invocation", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(toolResponse(...lowStockCalls(6)))
      .mockResolvedValueOnce(answerResponse("First completed."))
      .mockResolvedValueOnce(toolResponse(...lowStockCalls(6)))
      .mockResolvedValueOnce(answerResponse("Second completed."));

    const first = await run(h);
    const second = await run(h);

    expect(first.toolCallCount).toBe(6);
    expect(second.toolCallCount).toBe(6);
    expect(h.executeRegistered).toHaveBeenCalledTimes(12);
    expect(h.makeToolSession).toHaveBeenCalledTimes(2);
  });
});
