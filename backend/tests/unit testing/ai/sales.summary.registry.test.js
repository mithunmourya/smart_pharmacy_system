"use strict";

jest.mock(
  "../../../ai/tools/sales.summary.tool",
  () => ({
    getSalesSummary: jest.fn()
  })
);

const {
  getSalesSummary
} = require("../../../ai/tools/sales.summary.tool");

const {
  getToolDefinitionsForRole,
  executeRegisteredTool
} = require("../../../ai/tools/tool.registry");

const args = {
  startDate: "2026-11-01",
  endDate: "2026-11-30"
};

describe("Phase 7 - Sales Summary Registry Security", () => {
  beforeEach(() => {
    getSalesSummary.mockReset();
    getSalesSummary.mockResolvedValue({
      tool: "get_sales_summary",
      summary: { saleCount: 3 }
    });
  });

  test("Admin can see the registered tool", () => {
    const tools = getToolDefinitionsForRole("Admin");

    const definition = tools.find(
      tool => tool.name === "get_sales_summary"
    );

    expect(definition).toBeDefined();

    expect(definition.parameters.required).toEqual([
      "startDate",
      "endDate"
    ]);

    expect(
      definition.parameters.additionalProperties
    ).toBe(false);
  });

  test.each(["Pharmacist", "Customer"])(
    "%s cannot see the Admin sales tool",
    role => {
      const tools = getToolDefinitionsForRole(role);

      expect(
        tools.some(
          tool => tool.name === "get_sales_summary"
        )
      ).toBe(false);
    }
  );

  test("Admin executes the registered handler", async () => {
    const result = await executeRegisteredTool({
      trustedAuthContext: {
        role: "Admin",
        userId: 1
      },
      toolName: "get_sales_summary",
      toolArguments: args
    });

    expect(result.summary.saleCount).toBe(3);

    expect(getSalesSummary).toHaveBeenCalledWith({
      ...args,
      role: "Admin"
    });
  });

  test.each(["Pharmacist", "Customer"])(
    "%s cannot execute sales summary",
    async role => {
      await expect(
        executeRegisteredTool({
          trustedAuthContext: {
            role,
            userId: 2
          },
          toolName: "get_sales_summary",
          toolArguments: args
        })
      ).rejects.toMatchObject({
        code: "AI_TOOL_FORBIDDEN"
      });

      expect(getSalesSummary).not.toHaveBeenCalled();
    }
  );

  test("Rejects missing dates", async () => {
    await expect(
      executeRegisteredTool({
        trustedAuthContext: {
          role: "Admin",
          userId: 1
        },
        toolName: "get_sales_summary",
        toolArguments: {}
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS"
    });

    expect(getSalesSummary).not.toHaveBeenCalled();
  });

  test("Rejects injected role arguments", async () => {
    await expect(
      executeRegisteredTool({
        trustedAuthContext: {
          role: "Admin",
          userId: 1
        },
        toolName: "get_sales_summary",
        toolArguments: {
          ...args,
          role: "Customer"
        }
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS"
    });

    expect(getSalesSummary).not.toHaveBeenCalled();
  });
});
