
"use strict";

// ==================================================
// PHASE 7 - TOP-SELLING MEDICINES REGISTRY SECURITY
//
// Tests:
// - Admin tool discovery
// - Role isolation
// - Trusted authentication
// - Secure execution
// - Argument validation
// - Ranking enum validation
// - Result limit validation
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
  "../../../ai/tools/sales.top-medicines.tool",
  () => ({
    getTopSellingMedicines: jest.fn(),
  })
);

const {
  getTopSellingMedicines,
} = require(
  "../../../ai/tools/sales.top-medicines.tool"
);

// ==================================================
// 2. IMPORT REAL SECURE REGISTRY
// ==================================================

const {
  getToolDefinitionsForRole,
  executeRegisteredTool,
} = require("../../../ai/tools/tool.registry");

// ==================================================
// 3. TEST DATA
// ==================================================

const TOOL_NAME = "get_top_selling_medicines";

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
// 4. HELPER FUNCTIONS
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

    medicines: [
      {
        rank: 1,
        medicineId: 5,
        medicineName: "Demo Tablet A",
        unitsSold: 30,
        saleCount: 10,
        grossSalesAmount: "150.25",
      },
    ],
  };
}

// ==================================================
// 5. TEST SUITE
// ==================================================

describe(
  "Phase 7 - Top-Selling Medicines Registry Security",
  () => {
    beforeEach(() => {
      jest.resetAllMocks();

      getTopSellingMedicines.mockResolvedValue(
        mockResult()
      );
    });

    // ============================================
    // ADMIN TOOL DISCOVERY
    // ============================================

    test("Admin can discover top-selling medicines", () => {
      const tool = getToolDefinition("Admin");

      expect(tool).toBeDefined();

      expect(tool.name).toBe(TOOL_NAME);

      expect(typeof tool.description)
        .toBe("string");

      expect(tool.description.length)
        .toBeGreaterThan(0);
    });

    test("Admin has 15 registered tools", () => {
      const tools =
        getToolDefinitionsForRole("Admin");

      expect(tools).toHaveLength(18);

      const names = tools.map(
        (tool) => tool.name
      );

      expect(names).toContain(
        "get_sales_summary"
      );

      expect(names).toContain(
        "get_sales_trends"
      );

      expect(names).toContain(
        "get_top_selling_medicines"
      );
    });

    // ============================================
    // TOOL SCHEMA
    // ============================================

    test("Tool exposes a safe argument schema", () => {
      const tool = getToolDefinition("Admin");

      expect(tool.parameters.type)
        .toBe("object");

      expect(
        tool.parameters.additionalProperties
      ).toBe(false);

      expect(tool.parameters.required).toEqual([
        "startDate",
        "endDate",
      ]);

      expect(
        Object.keys(tool.parameters.properties)
      ).toEqual([
        "startDate",
        "endDate",
        "rankBy",
        "limit",
      ]);
    });

    test("Date arguments are restricted to strings", () => {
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
    });

    test("Ranking supports quantity and revenue only", () => {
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
    });

    test("Limit schema allows 1 to 20", () => {
      const tool = getToolDefinition("Admin");

      expect(
        tool.parameters.properties.limit
      ).toMatchObject({
        type: "integer",
        minimum: 1,
        maximum: 20,
      });
    });

    test("Tool schema never exposes identity fields", () => {
      const tool = getToolDefinition("Admin");

      const properties =
        tool.parameters.properties;

      for (const forbidden of [
        "role",
        "userId",
        "customerId",
        "customer_id",
        "password",
        "token",
        "sql",
      ]) {
        expect(properties)
          .not.toHaveProperty(forbidden);
      }
    });

    // ============================================
    // ROLE ISOLATION
    // ============================================

    test("Pharmacist cannot discover top-selling medicines", () => {
      const tools =
        getToolDefinitionsForRole("Pharmacist");

      expect(tools).toHaveLength(12);

      expect(
        getToolDefinition("Pharmacist")
      ).toBeUndefined();
    });

    test("Customer cannot discover top-selling medicines", () => {
      const tools =
        getToolDefinitionsForRole("Customer");

      expect(tools).toHaveLength(5);

      expect(
        getToolDefinition("Customer")
      ).toBeUndefined();
    });

    test.each([
      ["Pharmacist", PHARMACIST],
      ["Customer", CUSTOMER],
    ])(
      "%s cannot execute top-selling medicines",
      async (role, auth) => {
        await expect(
          execute(auth, FULL_ARGS)
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(getTopSellingMedicines)
          .not.toHaveBeenCalled();
      }
    );

    test("Unknown role cannot execute the tool", async () => {
      await expect(
        execute({
          role: "Unknown",
          userId: 1,
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(getTopSellingMedicines)
        .not.toHaveBeenCalled();
    });

    // ============================================
    // ADMIN EXECUTION
    // ============================================

    test("Admin executes top-selling medicines", async () => {
      const result = await execute(
        ADMIN,
        FULL_ARGS
      );

      expect(result).toMatchObject({
        tool: TOOL_NAME,
        count: 1,
      });

      expect(getTopSellingMedicines)
        .toHaveBeenCalledTimes(1);

      expect(getTopSellingMedicines)
        .toHaveBeenCalledWith({
          ...FULL_ARGS,
          role: "Admin",
        });
    });

    test("Admin executes with optional arguments omitted", async () => {
      await execute(ADMIN, VALID_ARGS);

      expect(getTopSellingMedicines)
        .toHaveBeenCalledWith({
          ...VALID_ARGS,
          role: "Admin",
        });

      expect(getTopSellingMedicines)
        .toHaveBeenCalledTimes(1);
    });

    test.each([
      "quantity",
      "revenue",
    ])(
      "Admin can select %s ranking",
      async (rankBy) => {
        await execute(ADMIN, {
          ...VALID_ARGS,
          rankBy,
        });

        expect(getTopSellingMedicines)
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
      "Admin can request valid result limit %i",
      async (limit) => {
        await execute(ADMIN, {
          ...VALID_ARGS,
          limit,
        });

        expect(getTopSellingMedicines)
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

    test("Missing authentication is rejected", async () => {
      await expect(
        executeRegisteredTool({
          toolName: TOOL_NAME,
          toolArguments: FULL_ARGS,
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(getTopSellingMedicines)
        .not.toHaveBeenCalled();
    });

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

        expect(getTopSellingMedicines)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // REQUIRED ARGUMENT VALIDATION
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

        expect(getTopSellingMedicines)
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

        expect(getTopSellingMedicines)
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

        expect(getTopSellingMedicines)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // RANKING ARGUMENT SECURITY
    // ============================================

    test.each([
      "profit",
      "QUANTITY",
      "REVENUE",
      "",
      null,
      123,
      "quantity ",
      "revenue ",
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

        expect(getTopSellingMedicines)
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

        expect(getTopSellingMedicines)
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
        sql: "DELETE FROM sales",
      },
      {
        manufacturerId: 1,
      },
      {
        filters: {
          includePrivateData: true,
        },
      },
    ])(
      "Rejects unexpected model arguments %p",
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

        expect(getTopSellingMedicines)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // SCHEMA MUTATION PROTECTION
    // ============================================

    test("Mutating returned schema cannot weaken enum security", () => {
      const first = getToolDefinition("Admin");

      first.parameters.properties.rankBy.enum.push(
        "profit"
      );

      first.parameters.properties.limit.maximum =
        9999;

      first.parameters.required.length = 0;

      const second = getToolDefinition("Admin");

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
    });

    // ============================================
    // HANDLER ERROR PROPAGATION
    // ============================================

    test("Database errors propagate through registry", async () => {
      const error = new Error(
        "Database unavailable"
      );

      getTopSellingMedicines
        .mockRejectedValueOnce(error);

      await expect(
        execute(ADMIN, FULL_ARGS)
      ).rejects.toBe(error);

      expect(getTopSellingMedicines)
        .toHaveBeenCalledTimes(1);
    });

    // ============================================
    // RESULT FORWARDING
    // ============================================

    test("Registry returns the handler result unchanged", async () => {
      const expected = mockResult();

      getTopSellingMedicines
        .mockResolvedValueOnce(expected);

      const result = await execute(
        ADMIN,
        FULL_ARGS
      );

      expect(result).toBe(expected);

      expect(result.medicines[0]).toMatchObject({
        medicineId: 5,
        unitsSold: 30,
        grossSalesAmount: "150.25",
      });
    });
  }
);
