
"use strict";

// ==================================================
// PHASE 7 - SALES BY MANUFACTURER REGISTRY SECURITY
//
// Tests:
// - Admin-only tool discovery
// - Tool schema correctness
// - Trusted Admin execution
// - Pharmacist and Customer isolation
// - Authentication validation
// - Required date arguments
// - Ranking enum validation
// - Result limit validation
// - Model argument injection prevention
// - Schema mutation protection
// - Handler error propagation
//
// MySQL is NOT accessed.
// Gemini is NOT accessed.
// ==================================================

// ==================================================
// 1. MOCK THE NEW ANALYTICS HANDLER
// ==================================================

jest.mock(
  "../../../ai/tools/sales.manufacturer.tool",
  () => ({
    getSalesByManufacturer: jest.fn(),
  })
);

// ==================================================
// 2. IMPORT MOCKED HANDLER AND REAL REGISTRY
// ==================================================

const {
  getSalesByManufacturer,
} = require(
  "../../../ai/tools/sales.manufacturer.tool"
);

const {
  getToolDefinitionsForRole,
  executeRegisteredTool,
} = require("../../../ai/tools/tool.registry");

// ==================================================
// 3. TEST CONSTANTS
// ==================================================

const TOOL_NAME = "get_sales_by_manufacturer";

const ADMIN = {
  role: "Admin",
  userId: 1,
};

const PHARMACIST = {
  role: "Pharmacist",
  userId: 2,
};

const CUSTOMER = {
  role: "Customer",
  userId: 101,
};

const VALID_ARGS = {
  startDate: "2026-11-01",
  endDate: "2026-11-30",
};

const FULL_ARGS = {
  ...VALID_ARGS,
  rankBy: "revenue",
  limit: 5,
};

// ==================================================
// 4. HELPERS
// ==================================================

function getToolDefinition(role) {
  return getToolDefinitionsForRole(role).find(
    (tool) => tool.name === TOOL_NAME
  );
}

function execute(auth, args = VALID_ARGS) {
  return executeRegisteredTool({
    trustedAuthContext: auth,
    toolName: TOOL_NAME,
    toolArguments: args,
  });
}

function mockResult() {
  return {
    tool: TOOL_NAME,

    period: {
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      timeZone: "UTC",
      dayCount: 30,
    },

    ranking: {
      rankBy: "revenue",
      limit: 5,
    },

    count: 1,

    manufacturers: [
      {
        rank: 1,
        manufacturerId: 11,
        manufacturerName: "Demo Health Labs",
        unitsSold: 25,
        saleCount: 12,
        medicineCount: 4,
        grossSalesAmount: "420.70",
      },
    ],
  };
}

// ==================================================
// 5. TEST SUITE
// ==================================================

describe(
  "Phase 7 - Sales by Manufacturer Registry Security",
  () => {
    beforeEach(() => {
      jest.resetAllMocks();

      getSalesByManufacturer.mockResolvedValue(
        mockResult()
      );
    });

    // ============================================
    // ADMIN DISCOVERY
    // ============================================

    test(
      "Admin can discover manufacturer sales analytics",
      () => {
        const tool = getToolDefinition("Admin");

        expect(tool).toBeDefined();

        expect(tool.name).toBe(TOOL_NAME);

        expect(typeof tool.description)
          .toBe("string");

        expect(tool.description.length)
          .toBeGreaterThan(0);
      }
    );

    test("Admin has 18 registered tools", () => {
      const tools =
        getToolDefinitionsForRole("Admin");

      expect(tools).toHaveLength(18);

      const names = tools.map(
        (tool) => tool.name
      );

      expect(names).toEqual(
        expect.arrayContaining([
          "get_sales_summary",
          "get_sales_trends",
          "get_top_selling_medicines",
          TOOL_NAME,
        ])
      );

      expect(new Set(names).size).toBe(18);
    });

    test(
      "Exactly 19 unique tools are discoverable",
      () => {
        const allNames = new Set([
          ...getToolDefinitionsForRole("Admin")
            .map((tool) => tool.name),

          ...getToolDefinitionsForRole("Pharmacist")
            .map((tool) => tool.name),

          ...getToolDefinitionsForRole("Customer")
            .map((tool) => tool.name),
        ]);

        expect(allNames.size).toBe(21);

        expect(allNames.has(TOOL_NAME)).toBe(true);
      }
    );

    // ============================================
    // GEMINI TOOL SCHEMA
    // ============================================

    test(
      "Tool exposes a safe object argument schema",
      () => {
        const tool = getToolDefinition("Admin");

        expect(tool.parameters).toMatchObject({
          type: "object",
          required: [
            "startDate",
            "endDate",
          ],
          additionalProperties: false,
        });

        expect(
          Object.keys(tool.parameters.properties)
        ).toEqual([
          "startDate",
          "endDate",
          "rankBy",
          "limit",
        ]);
      }
    );

    test(
      "Both dates use the UTC date schema",
      () => {
        const tool = getToolDefinition("Admin");

        expect(
          tool.parameters.properties.startDate
        ).toMatchObject({
          type: "string",
          minLength: 10,
          maxLength: 10,
        });

        expect(
          tool.parameters.properties.endDate
        ).toMatchObject({
          type: "string",
          minLength: 10,
          maxLength: 10,
        });
      }
    );

    test(
      "Ranking accepts revenue and quantity only",
      () => {
        const tool = getToolDefinition("Admin");

        expect(
          tool.parameters.properties.rankBy
        ).toMatchObject({
          type: "string",
          enum: [
            "quantity",
            "revenue",
          ],
        });
      }
    );

    test(
      "Result limit must be between 1 and 20",
      () => {
        const tool = getToolDefinition("Admin");

        expect(
          tool.parameters.properties.limit
        ).toMatchObject({
          type: "integer",
          minimum: 1,
          maximum: 20,
        });
      }
    );

    test(
      "Schema never exposes identity or SQL fields",
      () => {
        const tool = getToolDefinition("Admin");

        const properties =
          tool.parameters.properties;

        for (const forbidden of [
          "role",
          "userId",
          "customerId",
          "customer_id",
          "pharmacistId",
          "password",
          "token",
          "apiKey",
          "sql",
        ]) {
          expect(properties)
            .not.toHaveProperty(forbidden);
        }
      }
    );

    // ============================================
    // ROLE ISOLATION
    // ============================================

    test(
      "Pharmacist cannot discover manufacturer analytics",
      () => {
        const tools =
          getToolDefinitionsForRole("Pharmacist");

        expect(tools).toHaveLength(12);

        expect(
          getToolDefinition("Pharmacist")
        ).toBeUndefined();
      }
    );

    test(
      "Customer cannot discover manufacturer analytics",
      () => {
        const tools =
          getToolDefinitionsForRole("Customer");

        expect(tools).toHaveLength(5);

        expect(
          getToolDefinition("Customer")
        ).toBeUndefined();
      }
    );

    test.each([
      ["Pharmacist", PHARMACIST],
      ["Customer", CUSTOMER],
    ])(
      "%s cannot execute manufacturer sales",
      async (_role, auth) => {
        await expect(
          execute(auth, FULL_ARGS)
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Unknown role cannot execute manufacturer analytics",
      async () => {
        await expect(
          execute({
            role: "Unknown",
            userId: 1,
          })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // ADMIN EXECUTION
    // ============================================

    test(
      "Admin executes manufacturer analytics securely",
      async () => {
        const result = await execute(
          ADMIN,
          FULL_ARGS
        );

        expect(result).toMatchObject({
          tool: TOOL_NAME,
          count: 1,
        });

        expect(getSalesByManufacturer)
          .toHaveBeenCalledTimes(1);

        expect(getSalesByManufacturer)
          .toHaveBeenCalledWith({
            ...FULL_ARGS,
            role: "Admin",
          });
      }
    );

    test(
      "Admin can omit optional ranking and limit",
      async () => {
        await execute(
          ADMIN,
          VALID_ARGS
        );

        expect(getSalesByManufacturer)
          .toHaveBeenCalledWith({
            ...VALID_ARGS,
            role: "Admin",
          });

        expect(getSalesByManufacturer)
          .toHaveBeenCalledTimes(1);
      }
    );

    test.each([
      "quantity",
      "revenue",
    ])(
      "Admin can choose %s ranking",
      async (rankBy) => {
        await execute(ADMIN, {
          ...VALID_ARGS,
          rankBy,
        });

        expect(getSalesByManufacturer)
          .toHaveBeenCalledWith({
            ...VALID_ARGS,
            rankBy,
            role: "Admin",
          });
      }
    );

    test.each([
      1,
      5,
      10,
      20,
    ])(
      "Admin can request valid limit %i",
      async (limit) => {
        await execute(ADMIN, {
          ...VALID_ARGS,
          limit,
        });

        expect(getSalesByManufacturer)
          .toHaveBeenCalledWith({
            ...VALID_ARGS,
            limit,
            role: "Admin",
          });
      }
    );

    // ============================================
    // AUTHENTICATION VALIDATION
    // ============================================

    test(
      "Missing authentication is denied",
      async () => {
        await expect(
          executeRegisteredTool({
            toolName: TOOL_NAME,
            toolArguments: FULL_ARGS,
          })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      undefined,
      null,
      0,
      -1,
      "1",
      1.5,
    ])(
      "Invalid Admin user ID %p is rejected",
      async (userId) => {
        await expect(
          execute({
            role: "Admin",
            userId,
          })
        ).rejects.toMatchObject({
          status: 401,
          code: "AI_AUTH_CONTEXT_INVALID",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // REQUIRED ARGUMENTS
    // ============================================

    test.each([
      {},
      {
        startDate: "2026-11-01",
      },
      {
        endDate: "2026-11-30",
      },
    ])(
      "Missing required dates %p are rejected",
      async (args) => {
        await expect(
          execute(ADMIN, args)
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      null,
      [],
      "invalid",
      123,
    ])(
      "Invalid argument object %p is rejected",
      async (args) => {
        await expect(
          execute(ADMIN, args)
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      "",
      " ",
      "2026-11-01 EXTRA",
      123,
      null,
    ])(
      "Invalid startDate %p is rejected",
      async (startDate) => {
        await expect(
          execute(ADMIN, {
            ...VALID_ARGS,
            startDate,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      "",
      " ",
      "2026-11-30 EXTRA",
      123,
      null,
    ])(
      "Invalid endDate %p is rejected",
      async (endDate) => {
        await expect(
          execute(ADMIN, {
            ...VALID_ARGS,
            endDate,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // RANKING ARGUMENT SECURITY
    // ============================================

    test.each([
      "profit",
      "REVENUE",
      "QUANTITY",
      "",
      null,
      123,
      "revenue ",
      "quantity ",
    ])(
      "Invalid rankBy %p is rejected",
      async (rankBy) => {
        await expect(
          execute(ADMIN, {
            ...VALID_ARGS,
            rankBy,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // LIMIT ARGUMENT SECURITY
    // ============================================

    test.each([
      0,
      -1,
      21,
      1.5,
      "5",
      null,
    ])(
      "Invalid limit %p is rejected",
      async (limit) => {
        await expect(
          execute(ADMIN, {
            ...VALID_ARGS,
            limit,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // MODEL ARGUMENT INJECTION
    // ============================================

    test.each([
      {
        role: "Admin",
      },
      {
        userId: 999,
      },
      {
        customerId: 999,
      },
      {
        pharmacistId: 999,
      },
      {
        sql: "DELETE FROM sales",
      },
      {
        filters: {
          includePrivateData: true,
        },
      },
    ])(
      "Unexpected model argument %p is rejected",
      async (extra) => {
        await expect(
          execute(ADMIN, {
            ...VALID_ARGS,
            ...extra,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getSalesByManufacturer)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // SCHEMA MUTATION PROTECTION
    // ============================================

    test(
      "Returned schemas cannot weaken registry validation",
      () => {
        const first =
          getToolDefinition("Admin");

        first.parameters.properties.rankBy.enum.push(
          "profit"
        );

        first.parameters.properties.limit.maximum =
          9999;

        first.parameters.required.length = 0;

        const second =
          getToolDefinition("Admin");

        expect(
          second.parameters.properties.rankBy.enum
        ).toEqual([
          "quantity",
          "revenue",
        ]);

        expect(
          second.parameters.properties.limit.maximum
        ).toBe(20);

        expect(second.parameters.required).toEqual([
          "startDate",
          "endDate",
        ]);
      }
    );

    // ============================================
    // HANDLER ERROR PROPAGATION
    // ============================================

    test(
      "Database errors propagate through registry",
      async () => {
        const error = new Error(
          "Database unavailable"
        );

        getSalesByManufacturer
          .mockRejectedValueOnce(error);

        await expect(
          execute(ADMIN, FULL_ARGS)
        ).rejects.toBe(error);

        expect(getSalesByManufacturer)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ============================================
    // RESULT FORWARDING
    // ============================================

    test(
      "Registry forwards the original handler result",
      async () => {
        const expected = mockResult();

        getSalesByManufacturer
          .mockResolvedValueOnce(expected);

        const result = await execute(
          ADMIN,
          FULL_ARGS
        );

        expect(result).toBe(expected);

        expect(
          result.manufacturers[0]
        ).toMatchObject({
          manufacturerId: 11,
          unitsSold: 25,
          medicineCount: 4,
          grossSalesAmount: "420.70",
        });
      }
    );
  }
);
