
"use strict";

const {
  createAdminAnalysisGraph
} = require("../../../ai/agents/admin.agent");

const {
  createToolCallSession
} = require("../../../ai/services/chat.tool-execution");

// =====================================================
// TRUSTED ADMIN IDENTITY
// =====================================================

const ADMIN = {
  role: "Admin",
  userId: 1
};

// =====================================================
// ADMIN ANALYTICS TEST CASES
// =====================================================

const ANALYTICS_CASES = [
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
];

// =====================================================
// TEST GRAPH FACTORY
// =====================================================

function createTestGraph(executeRegistered) {
  return createAdminAnalysisGraph({
    trustedAuthContext: ADMIN,

    makeToolSession: (options) =>
      createToolCallSession({
        ...options,
        executeRegistered
      })
  });
}

// =====================================================
// MAIN TEST SUITE
// =====================================================

describe("Phase 7 - Admin LangGraph Tool Security", () => {

  // ===================================================
  // AUTHORIZED INVENTORY TOOL EXECUTION
  // ===================================================

  test("runs an authorized read-only inventory tool", async () => {
    const execute = jest.fn().mockResolvedValue({
      medicines: [
        {
          medicineId: 5,
          stock: 3
        }
      ]
    });

    const graph = createTestGraph(execute);

    const result = await graph.invoke({
      question: "Show low-stock medicines",

      toolCalls: [{
        id: "call-1",
        name: "get_low_stock_medicines",
        args: {
          limit: 5
        }
      }]
    });

    expect(result.status).toBe(
      "tool_results_ready"
    );

    expect(result.toolResults).toHaveLength(1);

    expect(execute).toHaveBeenCalledWith({
      trustedAuthContext: ADMIN,
      toolName: "get_low_stock_medicines",
      toolArguments: {
        limit: 5
      }
    });

    expect(
      JSON.parse(result.toolResults[0].content)
    ).toEqual({
      medicines: [
        {
          medicineId: 5,
          stock: 3
        }
      ]
    });
  });

  // ===================================================
  // ADMIN AUTHENTICATION
  // ===================================================

  test("rejects Customer identity", () => {
    expect(() => createAdminAnalysisGraph({
      trustedAuthContext: {
        role: "Customer",
        userId: 2
      }
    })).toThrow("ADMIN_AUTH_REQUIRED");
  });

  test("rejects Pharmacist identity", () => {
    expect(() => createAdminAnalysisGraph({
      trustedAuthContext: {
        role: "Pharmacist",
        userId: 3
      }
    })).toThrow("ADMIN_AUTH_REQUIRED");
  });

  test("does not accept an Admin role from graph state", async () => {
    const graph = createAdminAnalysisGraph();

    await expect(graph.invoke({
      question: "Show inventory",

      role: "Admin",
      userId: 1,

      toolCalls: [{
        id: "call-1",
        name: "get_inventory_summary",
        args: {}
      }]
    })).rejects.toMatchObject({
      code: "ADMIN_AUTH_REQUIRED"
    });
  });

  // ===================================================
  // CUSTOMER TOOL ISOLATION
  // ===================================================

  test("blocks Customer purchase tools for Admin", async () => {
    const execute = jest.fn();

    const graph = createTestGraph(execute);

    await expect(graph.invoke({
      question: "Show customer purchases",

      toolCalls: [{
        id: "call-1",
        name: "get_my_purchases",
        args: {}
      }]
    })).rejects.toMatchObject({
      code: "AI_TOOL_FORBIDDEN"
    });

    expect(execute).not.toHaveBeenCalled();
  });

  // ===================================================
  // UNKNOWN TOOL PROTECTION
  //
  // All six planned analytics tools are now registered.
  // Unknown tools must still be blocked.
  // ===================================================

  test("blocks unregistered analytics tools", async () => {
    const execute = jest.fn();

    const graph = createTestGraph(execute);

    await expect(graph.invoke({
      question: "Run unsupported analytics",

      toolCalls: [{
        id: "call-1",
        name: "get_unknown_analytics",
        args: {}
      }]
    })).rejects.toMatchObject({
      code: "AI_TOOL_FORBIDDEN"
    });

    expect(execute).not.toHaveBeenCalled();
  });

  // ===================================================
  // ALL SIX REGISTERED ADMIN ANALYTICS TOOLS
  //
  // The real LangGraph and secure tool session are used.
  // The registered tool executor is mocked.
  // ===================================================

  test.each(ANALYTICS_CASES)(
    "runs registered Admin analytics tool %s",
    async (toolName, args) => {

      const expectedResult = {
        tool: toolName,
        summary: {
          fixtureValue: 10
        }
      };

      const execute = jest.fn()
        .mockResolvedValue(expectedResult);

      const graph = createTestGraph(execute);

      const result = await graph.invoke({
        question: "Analyze pharmacy data",

        toolCalls: [{
          id: "analytics-call-1",
          name: toolName,
          args
        }]
      });

      expect(result.status).toBe(
        "tool_results_ready"
      );

      expect(result.toolResults)
        .toHaveLength(1);

      expect(execute)
        .toHaveBeenCalledTimes(1);

      expect(execute).toHaveBeenCalledWith({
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

  // ===================================================
  // MAXIMUM TOOL CALL LIMIT
  // ===================================================

  test("rejects more than six tool calls", async () => {
    const execute = jest.fn();

    const graph = createTestGraph(execute);

    const toolCalls = Array.from(
      { length: 7 },

      (_, index) => ({
        id: `call-${index + 1}`,
        name: "get_inventory_summary",
        args: {}
      })
    );

    await expect(graph.invoke({
      question: "Analyze inventory",
      toolCalls
    })).rejects.toMatchObject({
      code: "AI_TOOL_LIMIT_REACHED"
    });

    expect(execute).not.toHaveBeenCalled();
  });

  // ===================================================
  // DUPLICATE TOOL CALL PROTECTION
  // ===================================================

  test("rejects duplicate tool call IDs", async () => {
    const execute = jest.fn();

    const graph = createTestGraph(execute);

    await expect(graph.invoke({
      question: "Analyze stock",

      toolCalls: [
        {
          id: "same-id",
          name: "get_inventory_summary",
          args: {}
        },

        {
          id: "same-id",
          name: "get_low_stock_medicines",
          args: {}
        }
      ]
    })).rejects.toMatchObject({
      code: "AI_TOOL_CALL_DUPLICATE"
    });

    expect(execute).not.toHaveBeenCalled();
  });

  // ===================================================
  // EXISTING VALIDATION-ONLY BEHAVIOR
  // ===================================================

  test("preserves validation-only graph behavior", async () => {
    const graph = createAdminAnalysisGraph();

    const result = await graph.invoke({
      question: "  Analyze pharmacy inventory  "
    });

    expect(result.validatedQuestion).toBe(
      "Analyze pharmacy inventory"
    );

    expect(result.status).toBe("ready");

    expect(result.toolResults).toEqual([]);
  });
});
