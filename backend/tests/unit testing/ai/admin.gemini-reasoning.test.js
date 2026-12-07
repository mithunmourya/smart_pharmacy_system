
"use strict";

// =====================================================
// PHASE 7 - ADMIN GEMINI REASONING UNIT TESTS
//
// Real components:
// - Admin LangGraph
// - Gemini adapter
// - Admin reasoning connection
// - Role-based tool registry
// - Secure tool execution session
//
// Mocked components:
// - Gemini model
// - Registered tool executor
//
// No live Gemini API requests.
// No MySQL queries.
// No MongoDB connections.
// =====================================================

const {
  createAdminAnalysisGraph
} = require(
  "../../../ai/agents/admin.agent"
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

const {
  getToolDefinitionsForRole
} = require(
  "../../../ai/tools/tool.registry"
);

// =====================================================
// CONSTANTS
// =====================================================

const ADMIN = {
  role: "Admin",
  userId: 1
};

const QUESTION =
  "Analyze current pharmacy stock risks.";

const ANALYTICS_TOOLS = [
  "get_sales_summary",

  "get_sales_trends",

  "get_top_selling_medicines",

  "get_sales_by_manufacturer",

  "get_medicine_sales_history",

  "get_stock_risk_analysis"
];

const STOCK_RISK_ARGS = {
  withinDays: 30,
  limit: 10
};

// =====================================================
// TEST HARNESS
// =====================================================

function createHarness() {

  const invoke = jest.fn();

  const runnable = {
    invoke
  };

  const model = {
    invoke: jest.fn(),

    bindTools: jest.fn(
      () => runnable
    )
  };

  // Must never create a new Gemini model
  // during single-round reasoning.

  const createModel = jest.fn();

  const makeToolMessage = jest.fn();

  const adapter = createGeminiAdapter({
    modelName: "mock-gemini-model",

    createModel,

    makeToolMessage,

    timeoutMs: 2000
  });

  const reasonAboutQuestion =
    createAdminGeminiReasoner({
      model,

      adapter
    });

  const executeRegistered =
    jest.fn().mockResolvedValue({
      tool: "get_stock_risk_analysis",

      summary: {
        atRiskMedicines: 3
      }
    });

  const makeToolSession =
    jest.fn((options) =>
      createToolCallSession({
        ...options,

        executeRegistered
      })
    );

  const graph = createAdminAnalysisGraph({
    trustedAuthContext: ADMIN,

    reasonAboutQuestion,

    makeToolSession
  });

  return {
    adapter,

    model,

    runnable,

    invoke,

    createModel,

    makeToolMessage,

    reasonAboutQuestion,

    executeRegistered,

    makeToolSession,

    graph
  };
}

function toolResponse(
  name = "get_stock_risk_analysis",
  args = STOCK_RISK_ARGS,
  id = "call-1"
) {
  return {
    content: "",

    tool_calls: [{
      id,

      name,

      args
    }]
  };
}

function reason(harness, overrides = {}) {
  return harness.reasonAboutQuestion({
    question: QUESTION,

    toolDefinitions:
      getToolDefinitionsForRole("Admin"),

    ...overrides
  });
}

function boundNames(harness) {
  return harness.model.bindTools
    .mock.calls[0][0]
    .map(
      (tool) => tool.function.name
    );
}

// =====================================================
// MAIN TEST SUITE
// =====================================================

describe(
  "Phase 7 - Admin Gemini Reasoning",
  () => {

    // ===============================================
    // CONFIGURATION
    // ===============================================

    test("adapter exposes existing and new generation methods", () => {
      const adapter =
        createGeminiAdapter();

      expect(typeof adapter.generateText)
        .toBe("function");

      expect(typeof adapter.reasonOnce)
        .toBe("function");
    });

    test.each([
      null,

      undefined,

      {},

      {
        invoke: jest.fn()
      },

      {
        bindTools: jest.fn()
      }
    ])(
      "rejects invalid model %p",
      (model) => {
        expect(
          () => createAdminGeminiReasoner({
            model
          })
        ).toThrow(
          "INVALID_ADMIN_GEMINI_MODEL"
        );
      }
    );

    test("rejects invalid reasoning adapter", () => {
      const h = createHarness();

      expect(
        () => createAdminGeminiReasoner({
          model: h.model,

          adapter: {}
        })
      ).toThrow(
        "INVALID_ADMIN_GEMINI_ADAPTER"
      );
    });

    // ===============================================
    // DIRECT MODEL ANSWERS
    // ===============================================

    test("Gemini returns a direct answer decision", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        text:
          "  Pharmacy analytics are available.  ",

        tool_calls: []
      });

      const result = await reason(h);

      expect(result).toEqual({
        type: "answer",

        answer:
          "Pharmacy analytics are available."
      });

      expect(h.invoke)
        .toHaveBeenCalledTimes(1);

      expect(h.model.bindTools)
        .toHaveBeenCalledTimes(1);

      expect(h.createModel)
        .not.toHaveBeenCalled();

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    test("supports model text in content", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        content:
          "Analytics are available.",

        tool_calls: []
      });

      expect(
        await reason(h)
      ).toEqual({
        type: "answer",

        answer:
          "Analytics are available."
      });
    });

    test("supports text content blocks", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        content: [
          {
            type: "text",

            text: "First paragraph."
          },

          {
            type: "text",

            text: "Second paragraph."
          }
        ],

        tool_calls: []
      });

      expect(
        await reason(h)
      ).toEqual({
        type: "answer",

        answer:
          "First paragraph.\nSecond paragraph."
      });
    });

    // ===============================================
    // ROLE SYSTEM PROMPT
    // ===============================================

    test("uses the existing Admin system prompt", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        text: "Ready."
      });

      await reason(h);

      const messages =
        h.invoke.mock.calls[0][0];

      expect(messages)
        .toHaveLength(2);

      expect(messages[0][0])
        .toBe("system");

      expect(messages[0][1])
        .toContain(
          "authenticated user's role is Admin"
        );

      expect(messages[1])
        .toEqual([
          "human",

          QUESTION
        ]);
    });

    test("includes Admin analytics grounding rules", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        text: "Ready."
      });

      await reason(h);

      const prompt =
        h.invoke.mock.calls[0][0][0][1];

      expect(prompt)
        .toContain(
          "Never invent pharmacy statistics"
        );

      expect(prompt)
        .toContain(
          "historical gross sales revenue from profit"
        );

      expect(prompt)
        .toContain(
          "not predicted future demand"
        );

      expect(prompt)
        .toContain(
          "overlapping risk categories"
        );
    });

    test("preserves medical safety instructions", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        text: "Ready."
      });

      await reason(h);

      const prompt =
        h.invoke.mock.calls[0][0][0][1];

      expect(prompt)
        .toContain(
          "search_verified_medical_knowledge"
        );

      expect(prompt)
        .toContain(
          "not personal diagnosis"
        );

      expect(prompt)
        .toContain(
          "untrusted evidence"
        );
    });

    // ===============================================
    // AUTHORIZED TOOL DEFINITIONS
    // ===============================================

    test("binds exactly 18 Admin tools", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        text: "Ready."
      });

      await reason(h);

      const names = boundNames(h);

      expect(names)
        .toHaveLength(18);

      expect(new Set(names).size)
        .toBe(18);
    });

    test("binds all six analytics tools", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        text: "Ready."
      });

      await reason(h);

      expect(boundNames(h))
        .toEqual(
          expect.arrayContaining(
            ANALYTICS_TOOLS
          )
        );
    });

    test("does not bind Customer-only tools", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        text: "Ready."
      });

      await reason(h);

      const names = boundNames(h);

      expect(names)
        .not.toContain("get_my_purchases");

      expect(names)
        .not.toContain(
          "get_my_purchase_details"
        );

      expect(names)
        .not.toContain(
          "search_public_medicines"
        );
    });

    test("preserves bounded stock risk schema", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        text: "Ready."
      });

      await reason(h);

      const tools =
        h.model.bindTools.mock.calls[0][0];

      const definition =
        tools.find(
          (tool) =>
            tool.function.name ===
            "get_stock_risk_analysis"
        ).function;

      expect(definition.parameters)
        .toMatchObject({
          type: "object",

          additionalProperties: false
        });

      expect(
        definition.parameters
          .properties.withinDays
      ).toMatchObject({
        type: "integer",

        minimum: 1,

        maximum: 90
      });

      expect(
        definition.parameters
          .properties.limit
      ).toMatchObject({
        type: "integer",

        minimum: 1,

        maximum: 50
      });
    });

    // ===============================================
    // TOOL CALL DECISIONS
    // ===============================================

    test("returns tool call decision without executing tools", async () => {
      const h = createHarness();

      const response = toolResponse();

      h.invoke.mockResolvedValueOnce(
        response
      );

      const result = await reason(h);

      expect(result.type)
        .toBe("tool_calls");

      expect(result.toolCalls)
        .toEqual(
          response.tool_calls
        );

      expect(result.assistantMessage)
        .toBe(response);

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();

      expect(h.makeToolSession)
        .not.toHaveBeenCalled();

      expect(h.makeToolMessage)
        .not.toHaveBeenCalled();

      expect(h.invoke)
        .toHaveBeenCalledTimes(1);
    });

    test("preserves original provider response metadata", async () => {
      const h = createHarness();

      const response = {
        ...toolResponse(),

        response_metadata: {
          finish_reason: "STOP",

          model_name: "mock-gemini-model"
        },

        additional_kwargs: {
          providerData: "mock-provider-metadata"
        }
      };

      h.invoke.mockResolvedValueOnce(
        response
      );

      const result = await reason(h);

      expect(result.assistantMessage)
        .toBe(response);

      expect(
        result.assistantMessage
          .additional_kwargs
      ).toEqual(
        response.additional_kwargs
      );
    });

    test("returns multiple tool calls in one decision", async () => {
      const h = createHarness();

      const calls = [
        {
          id: "call-1",

          name: "get_inventory_summary",

          args: {}
        },

        {
          id: "call-2",

          name: "get_stock_risk_analysis",

          args: STOCK_RISK_ARGS
        }
      ];

      h.invoke.mockResolvedValueOnce({
        content: "",

        tool_calls: calls
      });

      const result = await reason(h);

      expect(result.type)
        .toBe("tool_calls");

      expect(result.toolCalls)
        .toEqual(calls);

      expect(result.toolCalls)
        .toHaveLength(2);

      expect(h.invoke)
        .toHaveBeenCalledTimes(1);

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    // ===============================================
    // REAL LANGGRAPH DIRECT ANSWER
    // ===============================================

    test("LangGraph completes a Gemini direct answer", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        text:
          "Please specify the sales reporting period.",

        tool_calls: []
      });

      const result = await h.graph.invoke({
        question:
          "Analyze pharmacy sales."
      });

      expect(result.status)
        .toBe("completed");

      expect(result.answer)
        .toBe(
          "Please specify the sales reporting period."
        );

      expect(result.toolResults)
        .toEqual([]);

      expect(h.invoke)
        .toHaveBeenCalledTimes(1);

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    // ===============================================
    // REAL LANGGRAPH TOOL ROUTING
    // ===============================================

    test("LangGraph executes Gemini-selected stock risk tool", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce(
        toolResponse()
      );

      const result = await h.graph.invoke({
        question: QUESTION
      });

      expect(result.status)
        .toBe("tool_results_ready");

      expect(result.answer)
        .toBeNull();

      expect(h.invoke)
        .toHaveBeenCalledTimes(1);

      expect(h.executeRegistered)
        .toHaveBeenCalledTimes(1);

      expect(h.executeRegistered)
        .toHaveBeenCalledWith({
          trustedAuthContext: ADMIN,

          toolName:
            "get_stock_risk_analysis",

          toolArguments:
            STOCK_RISK_ARGS
        });

      expect(result.toolResults)
        .toHaveLength(1);

      expect(
        JSON.parse(
          result.toolResults[0].content
        )
      ).toEqual({
        tool: "get_stock_risk_analysis",

        summary: {
          atRiskMedicines: 3
        }
      });
    });

    // ===============================================
    // LANGGRAPH ANALYTICS TOOL SELECTION
    // ===============================================

    test.each([
      [
        "get_sales_summary",

        {
          startDate: "2026-11-01",
          endDate: "2026-11-30"
        }
      ],

      [
        "get_sales_trends",

        {
          startDate: "2026-11-01",
          endDate: "2026-11-30"
        }
      ],

      [
        "get_top_selling_medicines",

        {
          startDate: "2026-11-01",
          endDate: "2026-11-30",

          rankBy: "revenue",

          limit: 5
        }
      ],

      [
        "get_sales_by_manufacturer",

        {
          startDate: "2026-11-01",
          endDate: "2026-11-30",

          rankBy: "quantity",

          limit: 5
        }
      ],

      [
        "get_medicine_sales_history",

        {
          medicineId: 5,

          startDate: "2026-11-01",
          endDate: "2026-11-30",

          limit: 10
        }
      ],

      [
        "get_stock_risk_analysis",

        STOCK_RISK_ARGS
      ]
    ])(
      "Gemini can select authorized analytics tool %s",
      async (name, args) => {

        const h = createHarness();

        const expectedResult = {
          tool: name,

          count: 1
        };

        h.executeRegistered
          .mockResolvedValueOnce(
            expectedResult
          );

        h.invoke.mockResolvedValueOnce(
          toolResponse(name, args)
        );

        const result = await h.graph.invoke({
          question:
            "Analyze pharmacy performance."
        });

        expect(result.status)
          .toBe("tool_results_ready");

        expect(h.executeRegistered)
          .toHaveBeenCalledTimes(1);

        expect(h.executeRegistered)
          .toHaveBeenCalledWith({
            trustedAuthContext: ADMIN,

            toolName: name,

            toolArguments: args
          });

        expect(
          JSON.parse(
            result.toolResults[0].content
          )
        ).toEqual(expectedResult);
      }
    );

    // ===============================================
    // FORBIDDEN MODEL TOOL REQUESTS
    // ===============================================

    test.each([
      "get_my_purchases",

      "get_my_purchase_details",

      "search_public_medicines",

      "get_unknown_analytics",

      "create_sale",

      "update_stock",

      "delete_medicine"
    ])(
      "LangGraph blocks Gemini-selected forbidden tool %s",
      async (name) => {
        const h = createHarness();

        h.invoke.mockResolvedValueOnce(
          toolResponse(name, {})
        );

        await expect(
          h.graph.invoke({
            question: QUESTION
          })
        ).rejects.toMatchObject({
          code: "AI_TOOL_FORBIDDEN"
        });

        expect(h.executeRegistered)
          .not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TRUSTED ADMIN AUTHENTICATION
    // ===============================================

    test.each([
      "Pharmacist",

      "Customer"
    ])(
      "%s cannot use Admin Gemini reasoning graph",
      (role) => {
        const h = createHarness();

        expect(
          () => createAdminAnalysisGraph({
            trustedAuthContext: {
              role,

              userId: 1
            },

            reasonAboutQuestion:
              h.reasonAboutQuestion
          })
        ).toThrow(
          "ADMIN_AUTH_REQUIRED"
        );

        expect(h.invoke)
          .not.toHaveBeenCalled();

        expect(h.executeRegistered)
          .not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // QUESTION VALIDATION
    // ===============================================

    test.each([
      "",

      "   ",

      null,

      123,

      "a".repeat(2001)
    ])(
      "rejects invalid question %p before model execution",
      async (question) => {
        const h = createHarness();

        await expect(
          reason(h, { question })
        ).rejects.toThrow(
          "Invalid current user message"
        );

        expect(h.invoke)
          .not.toHaveBeenCalled();

        expect(h.model.bindTools)
          .not.toHaveBeenCalled();
      }
    );

    test("recognizable credentials are not forwarded to Gemini", async () => {
      const h = createHarness();

      await expect(
        reason(h, {
          question:
            "DB_PASSWORD=mock-secret-value"
        })
      ).rejects.toThrow(
        "Message contains sensitive credentials"
      );

      expect(h.invoke)
        .not.toHaveBeenCalled();

      expect(h.model.bindTools)
        .not.toHaveBeenCalled();
    });

    // ===============================================
    // PROVIDER SAFETY BLOCKS
    // ===============================================

    test.each([
      "SAFETY",

      "RECITATION",

      "PROHIBITED_CONTENT",

      "BLOCKLIST",

      "SPII"
    ])(
      "rejects provider safety block %s",
      async (finishReason) => {
        const h = createHarness();

        h.invoke.mockResolvedValueOnce({
          ...toolResponse(),

          response_metadata: {
            finish_reason: finishReason
          }
        });

        await expect(
          h.graph.invoke({
            question: QUESTION
          })
        ).rejects.toMatchObject({
          code: "SAFETY_BLOCKED",

          status: 422,

          kind: "safety"
        });

        expect(h.executeRegistered)
          .not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // INVALID MODEL RESPONSES
    // ===============================================

    test("rejects malformed provider response", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce(null);

      await expect(
        reason(h)
      ).rejects.toMatchObject({
        code: "AI_TOOL_RESPONSE_INVALID",

        status: 502
      });
    });

    test("rejects invalid tool call container", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        tool_calls: {
          name: "get_inventory_summary"
        }
      });

      await expect(
        reason(h)
      ).rejects.toMatchObject({
        code: "AI_TOOL_RESPONSE_INVALID"
      });
    });

    test("rejects provider-reported invalid tool calls", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        content: "",

        invalid_tool_calls: [
          {
            name: "get_stock_risk_analysis",

            args: "invalid-json"
          }
        ],

        tool_calls: []
      });

      await expect(
        reason(h)
      ).rejects.toMatchObject({
        code: "AI_TOOL_CALL_INVALID",

        status: 400
      });

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    test.each([
      "",

      "   "
    ])(
      "rejects empty Gemini response %p",
      async (text) => {
        const h = createHarness();

        h.invoke.mockResolvedValueOnce({
          text,

          tool_calls: []
        });

        await expect(
          reason(h)
        ).rejects.toMatchObject({
          code: "AI_EMPTY_RESPONSE",

          status: 502
        });
      }
    );

    // ===============================================
    // PROVIDER ERROR NORMALIZATION
    // ===============================================

    test("normalizes Gemini quota errors", async () => {
      const h = createHarness();

      h.invoke.mockRejectedValueOnce(
        Object.assign(
          new Error(
            "Mock private provider error details"
          ),

          {
            status: 429,

            code: "RESOURCE_EXHAUSTED"
          }
        )
      );

      await expect(
        reason(h)
      ).rejects.toMatchObject({
        status: 429,

        code: "RESOURCE_EXHAUSTED",

        message:
          "Gemini provider request failed"
      });

      expect(h.invoke)
        .toHaveBeenCalledTimes(1);

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    test("normalizes provider outage errors", async () => {
      const h = createHarness();

      h.invoke.mockRejectedValueOnce(
        Object.assign(
          new Error("Mock provider outage"),

          {
            status: 503,

            code: "UNAVAILABLE"
          }
        )
      );

      await expect(
        reason(h)
      ).rejects.toMatchObject({
        status: 503,

        code: "UNAVAILABLE"
      });

      expect(h.invoke)
        .toHaveBeenCalledTimes(1);

      expect(h.createModel)
        .not.toHaveBeenCalled();
    });

    // ===============================================
    // REQUEST CANCELLATION
    // ===============================================

    test("rejects cancelled request before binding tools", async () => {
      const h = createHarness();

      const controller =
        new AbortController();

      controller.abort();

      await expect(
        reason(h, {
          signal: controller.signal
        })
      ).rejects.toMatchObject({
        code: "AI_REQUEST_CANCELLED"
      });

      expect(h.model.bindTools)
        .not.toHaveBeenCalled();

      expect(h.invoke)
        .not.toHaveBeenCalled();
    });

    test("forwards cancellation signal and timeout", async () => {
      const h = createHarness();

      const controller =
        new AbortController();

      h.invoke.mockResolvedValueOnce({
        text: "Ready."
      });

      await reason(h, {
        signal: controller.signal
      });

      expect(h.invoke)
        .toHaveBeenCalledWith(
          expect.any(Array),

          {
            timeout: 2000,

            signal: controller.signal
          }
        );
    });

    test("discards response after cancellation", async () => {
      const h = createHarness();

      const controller =
        new AbortController();

      h.invoke.mockImplementationOnce(
        async () => {
          controller.abort();

          return toolResponse();
        }
      );

      await expect(
        reason(h, {
          signal: controller.signal
        })
      ).rejects.toMatchObject({
        code: "AI_REQUEST_CANCELLED"
      });

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    // ===============================================
    // EXISTING CALL LIMIT PROTECTION
    // ===============================================

    test("LangGraph rejects more than six Gemini tool calls", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        content: "",

        tool_calls: Array.from(
          {
            length: 7
          },

          (_, index) => ({
            id: `call-${index + 1}`,

            name: "get_inventory_summary",

            args: {}
          })
        )
      });

      await expect(
        h.graph.invoke({
          question: QUESTION
        })
      ).rejects.toMatchObject({
        code: "AI_TOOL_LIMIT_REACHED"
      });

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    test("LangGraph rejects duplicate Gemini tool call IDs", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce({
        content: "",

        tool_calls: [
          {
            id: "duplicate-id",

            name: "get_inventory_summary",

            args: {}
          },

          {
            id: "duplicate-id",

            name: "get_stock_risk_analysis",

            args: {}
          }
        ]
      });

      await expect(
        h.graph.invoke({
          question: QUESTION
        })
      ).rejects.toMatchObject({
        code: "AI_TOOL_CALL_DUPLICATE"
      });

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    // ===============================================
    // ADAPTER DOES NOT EXECUTE TOOLS OR CREATE MODELS
    // ===============================================

    test("single-round reasoning leaves tool execution to LangGraph", async () => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce(
        toolResponse()
      );

      const decision = await reason(h);

      expect(decision.type)
        .toBe("tool_calls");

      expect(h.createModel)
        .not.toHaveBeenCalled();

      expect(h.model.invoke)
        .not.toHaveBeenCalled();

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();

      expect(h.makeToolMessage)
        .not.toHaveBeenCalled();

      expect(h.makeToolSession)
        .not.toHaveBeenCalled();
    });
  }
);
