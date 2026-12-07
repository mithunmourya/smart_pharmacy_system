
"use strict";

// Phase 7 - Sales Trends Registry Security
// All sales-trends executions are mocked.
// No real MySQL or Gemini requests.

jest.mock(
  "../../../ai/tools/sales.trends.tool",
  () => ({
    getSalesTrends: jest.fn()
  })
);

const {
  getSalesTrends
} = require("../../../ai/tools/sales.trends.tool");

const {
  getToolDefinitionsForRole,
  executeRegisteredTool
} = require("../../../ai/tools/tool.registry");

const ADMIN = {
  role: "Admin",
  userId: 1
};

const VALID_ARGS = {
  startDate: "2026-11-01",
  endDate: "2026-11-30"
};

function execute(auth, args = VALID_ARGS) {
  return executeRegisteredTool({
    trustedAuthContext: auth,
    toolName: "get_sales_trends",
    toolArguments: args
  });
}

describe("Phase 7 - Sales Trends Registry Security", () => {
  beforeEach(() => {
    jest.resetAllMocks();

    getSalesTrends.mockResolvedValue({
      tool: "get_sales_trends",
      summary: {
        saleCount: 3,
        grossSalesAmount: "400.00"
      },
      days: []
    });
  });

  test("Admin can discover sales trends", () => {
    const tools = getToolDefinitionsForRole("Admin");

    const definition = tools.find(
      item => item.name === "get_sales_trends"
    );

    expect(definition).toBeDefined();

    expect(definition.parameters).toMatchObject({
      type: "object",
      required: ["startDate", "endDate"],
      additionalProperties: false
    });

    expect(
      Object.keys(definition.parameters.properties)
    ).toEqual(["startDate", "endDate"]);
  });

  test("Admin has 14 available tools", () => {
    const tools = getToolDefinitionsForRole("Admin");

    expect(tools).toHaveLength(18);

    expect(tools.map(tool => tool.name)).toEqual(
      expect.arrayContaining([
        "get_sales_summary",
        "get_sales_trends"
      ])
    );
  });

  test.each([
    ["Pharmacist", 12],
    ["Customer", 5]
  ])("%s cannot discover Admin sales trends", (role, count) => {
    const tools = getToolDefinitionsForRole(role);

    expect(tools).toHaveLength(count);

    expect(
      tools.some(tool => tool.name === "get_sales_trends")
    ).toBe(false);
  });

  test("Admin executes sales trends with trusted role", async () => {
    const result = await execute(ADMIN);

    expect(result).toMatchObject({
      tool: "get_sales_trends",
      summary: {
        saleCount: 3,
        grossSalesAmount: "400.00"
      }
    });

    expect(getSalesTrends).toHaveBeenCalledTimes(1);

    expect(getSalesTrends).toHaveBeenCalledWith({
      ...VALID_ARGS,
      role: "Admin"
    });
  });

  test.each([
    "Pharmacist",
    "Customer",
    "Unknown"
  ])("%s cannot execute sales trends", async role => {
    await expect(
      execute({
        role,
        userId: 2
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN"
    });

    expect(getSalesTrends).not.toHaveBeenCalled();
  });

  test("Missing authentication is rejected", async () => {
    await expect(
      executeRegisteredTool({
        toolName: "get_sales_trends",
        toolArguments: VALID_ARGS
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_FORBIDDEN",
      status: 403
    });

    expect(getSalesTrends).not.toHaveBeenCalled();
  });

  test.each([
    null,
    undefined,
    0,
    -1,
    "1",
    1.5
  ])("Rejects invalid Admin user ID %p", async userId => {
    await expect(
      execute({
        role: "Admin",
        userId
      })
    ).rejects.toMatchObject({
      code: "AI_AUTH_CONTEXT_INVALID",
      status: 401
    });

    expect(getSalesTrends).not.toHaveBeenCalled();
  });

  test.each([
    {},
    { startDate: "2026-11-01" },
    { endDate: "2026-11-30" },
    { startDate: "", endDate: "2026-11-30" },
    { startDate: 123, endDate: "2026-11-30" },
    {
      ...VALID_ARGS,
      role: "Admin"
    },
    {
      ...VALID_ARGS,
      userId: 999
    },
    {
      ...VALID_ARGS,
      customerId: 999
    },
    {
      ...VALID_ARGS,
      sql: "DELETE FROM sales"
    },
    null,
    [],
    "invalid"
  ])("Rejects invalid tool arguments %p", async args => {
    await expect(
      execute(ADMIN, args)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS",
      status: 400
    });

    expect(getSalesTrends).not.toHaveBeenCalled();
  });

  test("Schema mutation cannot weaken validation", () => {
    const first = getToolDefinitionsForRole("Admin");

    const definition = first.find(
      item => item.name === "get_sales_trends"
    );

    definition.parameters.properties.startDate.maxLength =
      9999;

    definition.parameters.required.length = 0;

    const second = getToolDefinitionsForRole("Admin");

    const fresh = second.find(
      item => item.name === "get_sales_trends"
    );

    expect(
      fresh.parameters.properties.startDate.maxLength
    ).toBe(10);

    expect(fresh.parameters.required).toEqual([
      "startDate",
      "endDate"
    ]);
  });

  test("Registered handler errors propagate", async () => {
    const error = Object.assign(
      new Error("Database unavailable"),
      {
        code: "AI_TOOL_INVALID_RESULT",
        status: 503
      }
    );

    getSalesTrends.mockRejectedValueOnce(error);

    await expect(
      execute(ADMIN)
    ).rejects.toBe(error);

    expect(getSalesTrends).toHaveBeenCalledTimes(1);
  });
});
