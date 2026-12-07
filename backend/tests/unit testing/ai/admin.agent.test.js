
"use strict";

// =====================================================
// PHASE 7 - ADMIN LANGGRAPH FOUNDATION
// AND REASONING WORKFLOW TESTS
//
// Real components:
// - LangGraph
// - Secure tool registry
// - Secure tool execution session
//
// Mocked components:
// - Reasoning function
// - Registered tool execution
//
// No Gemini API calls.
// No real MySQL queries.
// No MongoDB connections.
// =====================================================

const {
  MAX_QUESTION_LENGTH,

  createAdminAnalysisGraph,

  validateAdminQuestion,

  validateTrustedAdmin,

  validateReasoningDecision
} = require(
  "../../../ai/agents/admin.agent"
);

const {
  createToolCallSession
} = require(
  "../../../ai/services/chat.tool-execution"
);

// =====================================================
// TEST CONSTANTS
// =====================================================

const ADMIN = {
  role: "Admin",
  userId: 1
};

const QUESTION =
  "Analyze current pharmacy inventory";

const ANALYTICS_TOOLS = [
  "get_sales_summary",

  "get_sales_trends",

  "get_top_selling_medicines",

  "get_sales_by_manufacturer",

  "get_medicine_sales_history",

  "get_stock_risk_analysis"
];

// =====================================================
// TEST GRAPH FACTORY
// =====================================================

function createReasoningHarness({
  decision = {
    type: "answer",
    answer: "Inventory analysis completed."
  },

  toolResult = {
    tool: "get_inventory_summary",
    totalMedicines: 12
  }
} = {}) {

  const reasonAboutQuestion =
    jest.fn().mockResolvedValue(decision);

  const executeRegistered =
    jest.fn().mockResolvedValue(toolResult);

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
    graph,

    reasonAboutQuestion,

    executeRegistered,

    makeToolSession
  };
}

// =====================================================
// SECTION 1 - EXISTING FOUNDATION TESTS
// =====================================================

describe(
  "Phase 7 - Admin LangGraph Foundation",
  () => {

    test("validates an Admin analysis question", async () => {
      const graph = createAdminAnalysisGraph();

      const result = await graph.invoke({
        question: "  Show low-stock medicines  "
      });

      expect(result.validatedQuestion).toBe(
        "Show low-stock medicines"
      );

      expect(result.status).toBe("ready");
    });

    test("rejects empty questions", () => {
      expect(
        () => validateAdminQuestion("   ")
      ).toThrow(
        "ADMIN_QUESTION_INVALID"
      );
    });

    test("rejects non-string questions", () => {
      expect(
        () => validateAdminQuestion(null)
      ).toThrow(
        "ADMIN_QUESTION_INVALID"
      );
    });

    test("rejects questions over 2000 characters", () => {
      expect(
        () => validateAdminQuestion(
          "a".repeat(2001)
        )
      ).toThrow(
        "ADMIN_QUESTION_INVALID"
      );
    });

    test("graph rejects invalid input", async () => {
      const graph = createAdminAnalysisGraph();

      await expect(
        graph.invoke({
          question: ""
        })
      ).rejects.toThrow(
        "ADMIN_QUESTION_INVALID"
      );
    });

    // ===============================================
    // ADDITIONAL FOUNDATION BOUNDARIES
    // ===============================================

    test("maximum question length remains 2000", () => {
      expect(MAX_QUESTION_LENGTH).toBe(2000);
    });

    test("accepts exactly 2000 characters", () => {
      const question = "a".repeat(2000);

      expect(
        validateAdminQuestion(question)
      ).toBe(question);
    });

    test("normalizes surrounding whitespace", () => {
      expect(
        validateAdminQuestion(
          "  Analyze sales data  "
        )
      ).toBe(
        "Analyze sales data"
      );
    });

    test("validation-only graph has no final answer", async () => {
      const graph = createAdminAnalysisGraph();

      const result = await graph.invoke({
        question: QUESTION
      });

      expect(result.status).toBe("ready");

      expect(result.answer).toBeNull();

      expect(result.toolResults).toEqual([]);
    });

    test("rejects invalid tool call containers", async () => {
      const graph = createAdminAnalysisGraph();

      await expect(
        graph.invoke({
          question: QUESTION,

          toolCalls: {
            name: "get_inventory_summary"
          }
        })
      ).rejects.toMatchObject({
        code: "ADMIN_TOOL_CALLS_INVALID",

        status: 400
      });
    });
  }
);

// =====================================================
// SECTION 2 - TRUSTED ADMIN AUTHENTICATION
// =====================================================

describe(
  "Phase 7 - Admin Graph Authentication",
  () => {

    test("accepts trusted Admin identity", () => {
      expect(
        validateTrustedAdmin(ADMIN)
      ).toEqual(ADMIN);
    });

    test("returns immutable authenticated identity", () => {
      const auth =
        validateTrustedAdmin(ADMIN);

      expect(
        Object.isFrozen(auth)
      ).toBe(true);
    });

    test("does not preserve unrelated identity fields", () => {
      const auth = validateTrustedAdmin({
        ...ADMIN,

        password: "private-value",

        token: "private-token"
      });

      expect(auth).toEqual({
        role: "Admin",

        userId: 1
      });
    });

    test.each([
      null,

      undefined,

      {},

      {
        role: "Customer",
        userId: 1
      },

      {
        role: "Pharmacist",
        userId: 1
      },

      {
        role: "admin",
        userId: 1
      },

      {
        role: "Admin",
        userId: 0
      },

      {
        role: "Admin",
        userId: -1
      },

      {
        role: "Admin",
        userId: "1"
      },

      {
        role: "Admin",
        userId: 1.5
      }
    ])(
      "rejects invalid trusted identity %p",
      (auth) => {
        expect(
          () => validateTrustedAdmin(auth)
        ).toThrow(
          "ADMIN_AUTH_REQUIRED"
        );
      }
    );

    test("reasoning mode requires trusted Admin authentication", () => {
      const reasonAboutQuestion =
        jest.fn();

      expect(
        () => createAdminAnalysisGraph({
          reasonAboutQuestion
        })
      ).toThrow(
        "ADMIN_AUTH_REQUIRED"
      );

      expect(reasonAboutQuestion)
        .not.toHaveBeenCalled();
    });

    test.each([
      "Pharmacist",
      "Customer"
    ])(
      "%s cannot create an Admin reasoning graph",
      (role) => {
        const reasonAboutQuestion =
          jest.fn();

        expect(
          () => createAdminAnalysisGraph({
            trustedAuthContext: {
              role,
              userId: 1
            },

            reasonAboutQuestion
          })
        ).toThrow(
          "ADMIN_AUTH_REQUIRED"
        );

        expect(reasonAboutQuestion)
          .not.toHaveBeenCalled();
      }
    );
  }
);

// =====================================================
// SECTION 3 - REASONING DECISION VALIDATION
// =====================================================

describe(
  "Phase 7 - Admin Reasoning Decisions",
  () => {

    test("accepts and normalizes direct answer", () => {
      expect(
        validateReasoningDecision({
          type: "answer",

          answer: "  Analysis completed.  "
        })
      ).toEqual({
        type: "answer",

        answer: "Analysis completed."
      });
    });

    test("accepts tool call decision", () => {
      const toolCalls = [
        {
          id: "call-1",

          name: "get_inventory_summary",

          args: {}
        }
      ];

      expect(
        validateReasoningDecision({
          type: "tool_calls",

          toolCalls
        })
      ).toEqual({
        type: "tool_calls",

        toolCalls
      });
    });

    test.each([
      null,

      undefined,

      [],

      "Analysis completed.",

      123,

      {},

      {
        type: "unknown"
      },

      {
        type: "answer"
      },

      {
        type: "answer",
        answer: ""
      },

      {
        type: "answer",
        answer: "   "
      },

      {
        type: "answer",
        answer: 123
      },

      {
        type: "answer",
        answer: null
      },

      {
        type: "answer",
        answer: "Analysis completed.",
        toolCalls: []
      },

      {
        type: "tool_calls"
      },

      {
        type: "tool_calls",
        toolCalls: []
      },

      {
        type: "tool_calls",
        toolCalls: null
      },

      {
        type: "tool_calls",
        toolCalls: "get_inventory_summary"
      },

      {
        type: "tool_calls",
        toolCalls: [
          {
            id: "call-1",
            name: "get_inventory_summary",
            args: {}
          }
        ],
        answer: "Unexpected direct answer"
      }
    ].map((value) => [value]))(
      "rejects invalid reasoning decision %p",
      (decision) => {
        expect(
          () => validateReasoningDecision(decision)
        ).toThrow(
          "ADMIN_REASONING_RESULT_INVALID"
        );
      }
    );
  }
);

// =====================================================
// SECTION 4 - GRAPH CONFIGURATION
// =====================================================

describe(
  "Phase 7 - Admin Graph Configuration",
  () => {

    test.each([
      "invalid",

      123,

      {},

      true
    ])(
      "rejects invalid reasoning function %p",
      (reasonAboutQuestion) => {
        expect(
          () => createAdminAnalysisGraph({
            trustedAuthContext: ADMIN,

            reasonAboutQuestion
          })
        ).toThrow(
          "INVALID_ADMIN_REASONING_FUNCTION"
        );
      }
    );

    test("rejects invalid tool session factory", () => {
      expect(
        () => createAdminAnalysisGraph({
          trustedAuthContext: ADMIN,

          makeToolSession: null
        })
      ).toThrow(
        "INVALID_ADMIN_TOOL_SESSION_FACTORY"
      );
    });

    test("rejects invalid tool session implementation", async () => {
      const graph = createAdminAnalysisGraph({
        trustedAuthContext: ADMIN,

        makeToolSession: () => ({})
      });

      await expect(
        graph.invoke({
          question: QUESTION,

          toolCalls: [{
            id: "call-1",

            name: "get_inventory_summary",

            args: {}
          }]
        })
      ).rejects.toThrow(
        "INVALID_ADMIN_TOOL_SESSION"
      );
    });
  }
);

// =====================================================
// SECTION 5 - REASONING GRAPH EXECUTION
// =====================================================

describe(
  "Phase 7 - Admin Reasoning Graph",
  () => {

    // ===============================================
    // DIRECT ANSWER
    // ===============================================

    test("returns a direct answer without executing tools", async () => {
      const h = createReasoningHarness({
        decision: {
          type: "answer",

          answer:
            "Pharmacy analytics are available."
        }
      });

      const result = await h.graph.invoke({
        question: QUESTION
      });

      expect(result.status)
        .toBe("completed");

      expect(result.answer)
        .toBe(
          "Pharmacy analytics are available."
        );

      expect(result.validatedQuestion)
        .toBe(QUESTION);

      expect(result.toolCalls)
        .toEqual([]);

      expect(result.toolResults)
        .toEqual([]);

      expect(h.reasonAboutQuestion)
        .toHaveBeenCalledTimes(1);

      expect(h.makeToolSession)
        .not.toHaveBeenCalled();

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    // ===============================================
    // QUESTION NORMALIZATION
    // ===============================================

    test("reasoning receives the validated question", async () => {
      const h = createReasoningHarness();

      await h.graph.invoke({
        question:
          "  Analyze current pharmacy inventory  "
      });

      expect(h.reasonAboutQuestion)
        .toHaveBeenCalledWith(
          expect.objectContaining({
            question: QUESTION
          })
        );
    });

    test("invalid question never reaches reasoning", async () => {
      const h = createReasoningHarness();

      await expect(
        h.graph.invoke({
          question: "   "
        })
      ).rejects.toMatchObject({
        code: "ADMIN_QUESTION_INVALID"
      });

      expect(h.reasonAboutQuestion)
        .not.toHaveBeenCalled();

      expect(h.makeToolSession)
        .not.toHaveBeenCalled();
    });

    // ===============================================
    // AUTHORIZED TOOL DISCOVERY
    // ===============================================

    test("reasoning receives exactly 18 Admin tool definitions", async () => {
      const h = createReasoningHarness();

      await h.graph.invoke({
        question: QUESTION
      });

      const args =
        h.reasonAboutQuestion.mock.calls[0][0];

      expect(args.toolDefinitions)
        .toHaveLength(18);

      const names = args.toolDefinitions.map(
        (tool) => tool.name
      );

      expect(new Set(names).size)
        .toBe(18);
    });

    test("reasoning receives all six analytics tools", async () => {
      const h = createReasoningHarness();

      await h.graph.invoke({
        question: QUESTION
      });

      const names =
        h.reasonAboutQuestion
          .mock.calls[0][0]
          .toolDefinitions.map(
            (tool) => tool.name
          );

      expect(names).toEqual(
        expect.arrayContaining(
          ANALYTICS_TOOLS
        )
      );
    });

    test("reasoning does not receive Customer-only tools", async () => {
      const h = createReasoningHarness();

      await h.graph.invoke({
        question: QUESTION
      });

      const names =
        h.reasonAboutQuestion
          .mock.calls[0][0]
          .toolDefinitions.map(
            (tool) => tool.name
          );

      expect(names)
        .not.toContain("get_my_purchases");

      expect(names)
        .not.toContain("get_my_purchase_details");

      expect(names)
        .not.toContain("search_public_medicines");
    });

    test("reasoning does not receive authenticated identity fields", async () => {
      const h = createReasoningHarness();

      await h.graph.invoke({
        question: QUESTION
      });

      const args =
        h.reasonAboutQuestion.mock.calls[0][0];

      expect(args)
        .not.toHaveProperty("userId");

      expect(args)
        .not.toHaveProperty("role");

      expect(args)
        .not.toHaveProperty("trustedAuthContext");

      expect(args)
        .not.toHaveProperty("apiKey");
    });

    // ===============================================
    // AUTHORIZED TOOL ROUTING
    // ===============================================

    test("routes reasoning decision to secure tool execution", async () => {
      const expectedResult = {
        tool: "get_inventory_summary",

        totalMedicines: 12
      };

      const h = createReasoningHarness({
        decision: {
          type: "tool_calls",

          toolCalls: [{
            id: "call-1",

            name: "get_inventory_summary",

            args: {}
          }]
        },

        toolResult: expectedResult
      });

      const result = await h.graph.invoke({
        question: QUESTION
      });

      expect(result.status)
        .toBe("tool_results_ready");

      expect(result.answer)
        .toBeNull();

      expect(h.reasonAboutQuestion)
        .toHaveBeenCalledTimes(1);

      expect(h.makeToolSession)
        .toHaveBeenCalledTimes(1);

      expect(h.makeToolSession)
        .toHaveBeenCalledWith({
          trustedAuthContext: ADMIN
        });

      expect(h.executeRegistered)
        .toHaveBeenCalledTimes(1);

      expect(h.executeRegistered)
        .toHaveBeenCalledWith({
          trustedAuthContext: ADMIN,

          toolName: "get_inventory_summary",

          toolArguments: {}
        });

      expect(result.toolResults)
        .toHaveLength(1);

      expect(result.toolResults[0])
        .toMatchObject({
          tool_call_id: "call-1",

          name: "get_inventory_summary"
        });

      expect(
        JSON.parse(
          result.toolResults[0].content
        )
      ).toEqual(expectedResult);
    });

    // ===============================================
    // ALL SIX ANALYTICS TOOLS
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
        {
          withinDays: 30,
          limit: 10
        }
      ]
    ])(
      "reasoning can select Admin analytics tool %s",
      async (toolName, args) => {
        const expectedResult = {
          tool: toolName,

          count: 1
        };

        const h = createReasoningHarness({
          decision: {
            type: "tool_calls",

            toolCalls: [{
              id: "analytics-call-1",

              name: toolName,

              args
            }]
          },

          toolResult: expectedResult
        });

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

            toolName,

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
    // MULTIPLE TOOLS IN ONE BATCH
    // ===============================================

    test("reasoning can select multiple authorized tools", async () => {
      const h = createReasoningHarness({
        decision: {
          type: "tool_calls",

          toolCalls: [
            {
              id: "call-1",

              name: "get_inventory_summary",

              args: {}
            },

            {
              id: "call-2",

              name: "get_stock_risk_analysis",

              args: {
                withinDays: 30
              }
            }
          ]
        }
      });

      h.executeRegistered
        .mockResolvedValueOnce({
          tool: "get_inventory_summary",

          totalMedicines: 12
        })
        .mockResolvedValueOnce({
          tool: "get_stock_risk_analysis",

          summary: {
            atRiskMedicines: 3
          }
        });

      const result = await h.graph.invoke({
        question:
          "Analyze inventory and stock risks."
      });

      expect(result.status)
        .toBe("tool_results_ready");

      expect(result.toolResults)
        .toHaveLength(2);

      expect(h.makeToolSession)
        .toHaveBeenCalledTimes(1);

      expect(h.executeRegistered)
        .toHaveBeenCalledTimes(2);

      expect(
        result.toolResults.map(
          (tool) => tool.tool_call_id
        )
      ).toEqual([
        "call-1",
        "call-2"
      ]);

      expect(
        JSON.parse(
          result.toolResults[1].content
        ).summary.atRiskMedicines
      ).toBe(3);
    });

    // ===============================================
    // UNAUTHORIZED TOOL SELECTION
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
      "reasoning cannot execute forbidden tool %s",
      async (toolName) => {
        const h = createReasoningHarness({
          decision: {
            type: "tool_calls",

            toolCalls: [{
              id: "call-1",

              name: toolName,

              args: {}
            }]
          }
        });

        await expect(
          h.graph.invoke({
            question: QUESTION
          })
        ).rejects.toMatchObject({
          code: "AI_TOOL_FORBIDDEN",

          status: 403
        });

        expect(h.executeRegistered)
          .not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // GRAPH INPUT INJECTION PROTECTION
    // ===============================================

    test("reasoning mode rejects caller-supplied tool plans", async () => {
      const h = createReasoningHarness();

      await expect(
        h.graph.invoke({
          question: QUESTION,

          toolCalls: [{
            id: "injected-call",

            name: "get_stock_risk_analysis",

            args: {}
          }]
        })
      ).rejects.toMatchObject({
        code:
          "ADMIN_PREPLANNED_TOOLS_NOT_ALLOWED",

        status: 400
      });

      expect(h.reasonAboutQuestion)
        .not.toHaveBeenCalled();

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    test("caller cannot inject an existing answer or tool result", async () => {
      const h = createReasoningHarness({
        decision: {
          type: "answer",

          answer: "Verified graph response."
        }
      });

      const result = await h.graph.invoke({
        question: QUESTION,

        status: "completed",

        answer: "Injected answer",

        validatedQuestion:
          "Injected question",

        toolResults: [
          {
            content: "Injected tool result"
          }
        ]
      });

      expect(result.answer)
        .toBe("Verified graph response.");

      expect(result.validatedQuestion)
        .toBe(QUESTION);

      expect(result.toolResults)
        .toEqual([]);

      expect(h.reasonAboutQuestion)
        .toHaveBeenCalledTimes(1);
    });

    // ===============================================
    // DUPLICATE CALL PROTECTION
    // ===============================================

    test("reasoning cannot reuse duplicate call IDs in a batch", async () => {
      const h = createReasoningHarness({
        decision: {
          type: "tool_calls",

          toolCalls: [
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
        }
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
    // TOOL CALL LIMIT
    // ===============================================

    test("reasoning cannot exceed six tool calls", async () => {
      const toolCalls = Array.from(
        {
          length: 7
        },

        (_, index) => ({
          id: `call-${index + 1}`,

          name: "get_inventory_summary",

          args: {}
        })
      );

      const h = createReasoningHarness({
        decision: {
          type: "tool_calls",

          toolCalls
        }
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

    // ===============================================
    // FAILURE PROPAGATION
    // ===============================================

    test("invalid reasoning result stops the graph", async () => {
      const h = createReasoningHarness({
        decision: {
          type: "invalid"
        }
      });

      await expect(
        h.graph.invoke({
          question: QUESTION
        })
      ).rejects.toMatchObject({
        code: "ADMIN_REASONING_RESULT_INVALID",

        status: 503
      });

      expect(h.makeToolSession)
        .not.toHaveBeenCalled();

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    test("reasoning failure does not execute any tools", async () => {
      const h = createReasoningHarness();

      const error = Object.assign(
        new Error("Mock reasoning unavailable"),
        {
          code: "AI_SERVICE_UNAVAILABLE",

          status: 503
        }
      );

      h.reasonAboutQuestion
        .mockRejectedValueOnce(error);

      await expect(
        h.graph.invoke({
          question: QUESTION
        })
      ).rejects.toMatchObject({
        code: "AI_SERVICE_UNAVAILABLE"
      });

      expect(h.reasonAboutQuestion)
        .toHaveBeenCalledTimes(1);

      expect(h.executeRegistered)
        .not.toHaveBeenCalled();
    });

    test("tool execution failure is propagated without retry", async () => {
      const h = createReasoningHarness({
        decision: {
          type: "tool_calls",

          toolCalls: [{
            id: "call-1",

            name: "get_inventory_summary",

            args: {}
          }]
        }
      });

      const error = Object.assign(
        new Error("Mock database unavailable"),
        {
          code: "DATABASE_UNAVAILABLE",

          status: 503
        }
      );

      h.executeRegistered
        .mockRejectedValueOnce(error);

      await expect(
        h.graph.invoke({
          question: QUESTION
        })
      ).rejects.toMatchObject({
        code: "DATABASE_UNAVAILABLE"
      });

      expect(h.executeRegistered)
        .toHaveBeenCalledTimes(1);

      expect(h.reasonAboutQuestion)
        .toHaveBeenCalledTimes(1);
    });

    // ===============================================
    // INDEPENDENT GRAPH INVOCATIONS
    // ===============================================

    test("separate invocations create independent tool sessions", async () => {
      const h = createReasoningHarness({
        decision: {
          type: "tool_calls",

          toolCalls: [{
            id: "call-1",

            name: "get_inventory_summary",

            args: {}
          }]
        }
      });

      const first = await h.graph.invoke({
        question: "First inventory analysis"
      });

      const second = await h.graph.invoke({
        question: "Second inventory analysis"
      });

      expect(first.status)
        .toBe("tool_results_ready");

      expect(second.status)
        .toBe("tool_results_ready");

      expect(h.makeToolSession)
        .toHaveBeenCalledTimes(2);

      expect(h.executeRegistered)
        .toHaveBeenCalledTimes(2);
    });
  }
);
