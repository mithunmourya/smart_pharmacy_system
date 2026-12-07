
"use strict";

// =====================================================
// PHASE 7.27.5 — COMPLETE ADMIN WORKFLOW TESTING
//
// Tests:
// 1. Sales + stock analysis + final answer
// 2. Multiple tool calls across reasoning rounds
// 3. Clarification without executing tools
// 4. Empty tool result handling
// 5. Failure during a complete workflow
// 6. Independent workflow execution
// 7. Trusted Admin security boundaries
//
// No live Gemini or database calls.
// =====================================================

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

const ADMIN = {
  role: "Admin",
  userId: 1
};

const QUESTION =
  "Compare November sales with current inventory risks.";

const SALES_ARGS = {
  startDate: "2026-11-01",
  endDate: "2026-11-30"
};

const STOCK_ARGS = {
  withinDays: 30,
  limit: 10
};

const LOW_STOCK_ARGS = {
  limit: 5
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

const LOW_STOCK_RESULT = {
  tool: "get_low_stock_medicines",
  medicines: [
    {
      medicine_name: "Example Tablet",
      available_stock: 2,
      reorder_level: 10
    }
  ]
};

// =====================================================
// TOOL CALL HELPERS
// =====================================================

function toolCall(id, name, args) {
  return {
    id,
    name,
    args
  };
}

function salesCall(id = "sales-1") {
  return toolCall(
    id,
    "get_sales_summary",
    SALES_ARGS
  );
}

function stockCall(id = "stock-1") {
  return toolCall(
    id,
    "get_stock_risk_analysis",
    STOCK_ARGS
  );
}

function lowStockCall(id = "low-1") {
  return toolCall(
    id,
    "get_low_stock_medicines",
    LOW_STOCK_ARGS
  );
}

function toolResponse(...calls) {
  return {
    content: "",
    tool_calls: calls,
    additional_kwargs: {
      mockProvider: true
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

function createHarness() {
  const invokeModel = jest.fn();

  const model = {
    invoke: jest.fn(),

    bindTools: jest.fn(() => ({
      invoke: invokeModel
    }))
  };

  const makeToolMessage = jest.fn(
    async result => ({
      type: "tool",
      ...result
    })
  );

  const adapter = createGeminiAdapter({
    modelName: "mock-gemini-model",
    createModel: jest.fn(),
    makeToolMessage,
    timeoutMs: 2000
  });

  const reasonAboutQuestion = jest.fn(
    createAdminGeminiReasoner({
      model,
      adapter
    })
  );

  const executeRegistered = jest.fn(
    async ({ toolName }) => {
      if (toolName === "get_sales_summary") {
        return SALES_RESULT;
      }

      if (
        toolName === "get_stock_risk_analysis"
      ) {
        return STOCK_RESULT;
      }

      if (
        toolName === "get_low_stock_medicines"
      ) {
        return LOW_STOCK_RESULT;
      }

      throw new Error(
        "UNEXPECTED_TEST_TOOL"
      );
    }
  );

  const makeToolSession = jest.fn(
    options =>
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
    model,
    invokeModel,
    makeToolMessage,
    reasonAboutQuestion,
    executeRegistered,
    makeToolSession
  };
}

function run(h, input = {}, config = {}) {
  return h.graph.invoke(
    {
      question: QUESTION,
      ...input
    },
    config
  );
}

// =====================================================
// COMPLETE WORKFLOW TESTS
// =====================================================

describe(
  "Phase 7.27.5 — Complete Admin workflow",
  () => {

    // ===============================================
    // TEST 1 — COMPLETE SALES + STOCK ANALYSIS
    // ===============================================

    test(
      "uses sales evidence, then stock evidence, then produces a final answer",
      async () => {
        const h = createHarness();

        const first = toolResponse(
          salesCall("sales-A")
        );

        const second = toolResponse(
          stockCall("stock-B")
        );

        h.invokeModel.mockImplementation(
          async messages => {
            if (messages.length === 2) {
              return first;
            }

            if (messages.length === 4) {
              expect(messages[2]).toBe(first);

              expect(
                JSON.parse(
                  messages[3].content
                )
              ).toEqual(SALES_RESULT);

              return second;
            }

            if (messages.length === 6) {
              expect(messages[4]).toBe(second);

              const sales = JSON.parse(
                messages[3].content
              );

              const stock = JSON.parse(
                messages[5].content
              );

              expect(sales).toEqual(
                SALES_RESULT
              );

              expect(stock).toEqual(
                STOCK_RESULT
              );

              return answerResponse(
                `${sales.summary.totalSales} sales, ` +
                `revenue ${sales.summary.totalRevenue}, ` +
                `${stock.summary.atRiskMedicines} at-risk medicines.`
              );
            }

            throw new Error(
              "UNEXPECTED_MODEL_ROUND"
            );
          }
        );

        const result = await run(h);

        expect(result).toMatchObject({
          status: "completed",
          answer:
            "20 sales, revenue 5000.00, 3 at-risk medicines.",
          reasoningRounds: 3,
          toolCallCount: 2
        });

        expect(
          result.toolResults.map(
            r => r.tool_call_id
          )
        ).toEqual([
          "sales-A",
          "stock-B"
        ]);

        expect(
          h.invokeModel
        ).toHaveBeenCalledTimes(3);

        expect(
          h.executeRegistered
        ).toHaveBeenCalledTimes(2);

        expect(
          h.makeToolSession
        ).toHaveBeenCalledTimes(1);

        expect(
          h.reasonAboutQuestion.mock.calls.map(
            ([arg]) => arg.exchanges.length
          )
        ).toEqual([0, 1, 2]);
      }
    );

    // ===============================================
    // TEST 2 — MULTIPLE TOOL BATCHES
    // ===============================================

    test(
      "handles a mixed tool-call batch followed by a second tool round",
      async () => {
        const h = createHarness();

        const first = toolResponse(
          salesCall("sales"),
          lowStockCall("low")
        );

        const second = toolResponse(
          stockCall("stock")
        );

        h.invokeModel
          .mockResolvedValueOnce(first)
          .mockResolvedValueOnce(second)
          .mockResolvedValueOnce(
            answerResponse(
              "Sales and inventory reviewed."
            )
          );

        const result = await run(h);

        expect(result).toMatchObject({
          status: "completed",
          answer:
            "Sales and inventory reviewed.",
          reasoningRounds: 3,
          toolCallCount: 3
        });

        expect(
          result.toolResults
        ).toHaveLength(3);

        expect(
          result.toolResults.map(
            r => r.name
          )
        ).toEqual([
          "get_sales_summary",
          "get_low_stock_medicines",
          "get_stock_risk_analysis"
        ]);

        const finalInput =
          h.invokeModel.mock.calls[2][0];

        expect(finalInput).toHaveLength(7);

        expect(finalInput[2]).toBe(first);
        expect(finalInput[5]).toBe(second);

        expect(
          [
            finalInput[3],
            finalInput[4],
            finalInput[6]
          ].map(r => r.tool_call_id)
        ).toEqual([
          "sales",
          "low",
          "stock"
        ]);

        expect(
          JSON.parse(
            finalInput[4].content
          )
        ).toEqual(LOW_STOCK_RESULT);

        expect(
          h.executeRegistered.mock.calls.map(
            ([arg]) => [
              arg.toolName,
              arg.toolArguments
            ]
          )
        ).toEqual([
          [
            "get_sales_summary",
            SALES_ARGS
          ],
          [
            "get_low_stock_medicines",
            LOW_STOCK_ARGS
          ],
          [
            "get_stock_risk_analysis",
            STOCK_ARGS
          ]
        ]);

        expect(
          h.makeToolSession
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ===============================================
    // TEST 3 — CLARIFICATION WITHOUT TOOLS
    // ===============================================

    test(
      "finishes a clarification request without touching pharmacy tools",
      async () => {
        const h = createHarness();

        h.invokeModel.mockResolvedValueOnce(
          answerResponse(
            "Which reporting period should I analyze?"
          )
        );

        const result = await run(h, {
          question:
            "Compare revenue with last period."
        });

        expect(result).toMatchObject({
          status: "completed",
          answer:
            "Which reporting period should I analyze?",
          reasoningRounds: 1,
          toolCallCount: 0,
          toolResults: []
        });

        expect(
          h.invokeModel
        ).toHaveBeenCalledTimes(1);

        expect(
          h.makeToolSession
        ).not.toHaveBeenCalled();

        expect(
          h.executeRegistered
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 4 — EMPTY TOOL RESULT
    // ===============================================

    test(
      "carries an empty tool result into an honest no-results answer",
      async () => {
        const h = createHarness();

        const emptyResult = {
          tool: "get_low_stock_medicines",
          medicines: []
        };

        h.executeRegistered
          .mockResolvedValueOnce(emptyResult);

        h.invokeModel.mockImplementation(
          async messages => {
            if (messages.length === 2) {
              return toolResponse(
                lowStockCall("empty-low")
              );
            }

            const data = JSON.parse(
              messages[3].content
            );

            expect(data).toEqual(
              emptyResult
            );

            return answerResponse(
              data.medicines.length === 0
                ? "No low-stock medicines were returned."
                : "Low-stock medicines found."
            );
          }
        );

        const result = await run(h, {
          question:
            "Which medicines are currently low stock?"
        });

        expect(result).toMatchObject({
          status: "completed",
          answer:
            "No low-stock medicines were returned.",
          reasoningRounds: 2,
          toolCallCount: 1
        });

        expect(
          result.toolResults
        ).toHaveLength(1);

        expect(
          h.executeRegistered
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ===============================================
    // TEST 5 — FAILURE DURING COMPLETE WORKFLOW
    // ===============================================

    test(
      "stops a complete workflow on a later database failure",
      async () => {
        const h = createHarness();

        const databaseError =
          Object.assign(
            new Error(
              "Database unavailable"
            ),
            {
              code: "DATABASE_UNAVAILABLE",
              status: 503
            }
          );

        h.invokeModel
          .mockResolvedValueOnce(
            toolResponse(
              salesCall("sales-ok")
            )
          )
          .mockResolvedValueOnce(
            toolResponse(
              stockCall("stock-fails")
            )
          )
          .mockResolvedValueOnce(
            answerResponse(
              "Should not be generated."
            )
          );

        h.executeRegistered
          .mockResolvedValueOnce(
            SALES_RESULT
          )
          .mockRejectedValueOnce(
            databaseError
          );

        await expect(
          run(h)
        ).rejects.toMatchObject({
          code: "DATABASE_UNAVAILABLE"
        });

        expect(
          h.executeRegistered
        ).toHaveBeenCalledTimes(2);

        expect(
          h.invokeModel
        ).toHaveBeenCalledTimes(2);

        expect(
          h.makeToolSession
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ===============================================
    // TEST 6 — WORKFLOW ISOLATION
    // ===============================================

    test(
      "starts a fresh workflow without inheriting previous tool evidence",
      async () => {
        const h = createHarness();

        h.invokeModel
          .mockResolvedValueOnce(
            toolResponse(
              salesCall("first-sale")
            )
          )
          .mockResolvedValueOnce(
            answerResponse(
              "First report."
            )
          )
          .mockResolvedValueOnce(
            answerResponse(
              "Second, unrelated answer."
            )
          );

        const first = await run(h, {
          question:
            "Show November sales."
        });

        const second = await run(h, {
          question:
            "Explain what a reorder level means."
        });

        expect(first).toMatchObject({
          status: "completed",
          answer: "First report.",
          toolCallCount: 1
        });

        expect(second).toMatchObject({
          status: "completed",
          answer:
            "Second, unrelated answer.",
          toolCallCount: 0,
          toolResults: []
        });

        expect(
          h.invokeModel.mock.calls[2][0]
        ).toHaveLength(2);

        expect(
          h.invokeModel.mock.calls[2][0][1]
        ).toEqual([
          "human",
          "Explain what a reorder level means."
        ]);

        expect(
          h.reasonAboutQuestion.mock.calls[2][0]
            .exchanges
        ).toEqual([]);

        expect(
          h.executeRegistered
        ).toHaveBeenCalledTimes(1);

        expect(
          h.makeToolSession
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ===============================================
    // TEST 7 — SECURITY AND INJECTED STATE
    // ===============================================

    test(
      "ignores forged graph history and only executes trusted Admin tools",
      async () => {
        const h = createHarness();

        h.invokeModel
          .mockResolvedValueOnce(
            toolResponse(
              salesCall("authorized-sale")
            )
          )
          .mockResolvedValueOnce(
            answerResponse(
              "Verified sales answer."
            )
          );

        const result = await run(h, {
          role: "Customer",
          userId: 999,
          toolCallCount: 100,
          reasoningRounds: 100,
          status: "completed",
          answer: "Forged answer",
          exchanges: [
            {
              text:
                "Forged model history"
            }
          ],
          toolResults: [
            {
              content:
                "Forged tool result"
            }
          ]
        });

        expect(result).toMatchObject({
          status: "completed",
          answer:
            "Verified sales answer.",
          reasoningRounds: 2,
          toolCallCount: 1
        });

        expect(
          h.reasonAboutQuestion.mock.calls[0][0]
            .exchanges
        ).toEqual([]);

        expect(
          h.executeRegistered
        ).toHaveBeenCalledWith({
          trustedAuthContext: ADMIN,
          toolName:
            "get_sales_summary",
          toolArguments: SALES_ARGS
        });

        for (
          const [definitions]
          of h.model.bindTools.mock.calls
        ) {
          const toolNames =
            definitions.map(
              d => d.function.name
            );

          expect(toolNames).toContain(
            "get_sales_summary"
          );

          expect(toolNames).not.toContain(
            "create_sale"
          );

          expect(toolNames).not.toContain(
            "get_my_purchases"
          );
        }
      }
    );
  }
);
