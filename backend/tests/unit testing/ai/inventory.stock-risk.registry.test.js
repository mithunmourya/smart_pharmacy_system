
"use strict";

// =====================================================
// PHASE 7 - STOCK RISK REGISTRY SECURITY TESTS
//
// Verifies:
// - Admin-only tool discovery and execution
// - Role isolation
// - Safe Gemini argument schema
// - Trusted authentication
// - Optional arguments
// - Input validation
// - Identity injection protection
// - Schema mutation protection
// - Error propagation
//
// No real MySQL queries or Gemini API calls.
// =====================================================

jest.mock(
  "../../../ai/tools/inventory.stock-risk.tool",
  () => ({
    getStockRiskAnalysis: jest.fn(),
  })
);

const {
  getStockRiskAnalysis,
} = require(
  "../../../ai/tools/inventory.stock-risk.tool"
);

const {
  getToolDefinitionsForRole,
  executeRegisteredTool,
} = require(
  "../../../ai/tools/tool.registry"
);

// =====================================================
// TEST CONSTANTS
// =====================================================

const TOOL_NAME = "get_stock_risk_analysis";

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
  withinDays: 30,
  limit: 10,
};

const ADMIN_ANALYTICS = [
  "get_sales_summary",
  "get_sales_trends",
  "get_top_selling_medicines",
  "get_sales_by_manufacturer",
  "get_medicine_sales_history",
  TOOL_NAME,
];

// =====================================================
// HELPERS
// =====================================================

function getDefinition(role) {
  return getToolDefinitionsForRole(role).find(
    (tool) => tool.name === TOOL_NAME
  );
}

function execute(auth = ADMIN, args = {}) {
  return executeRegisteredTool({
    trustedAuthContext: auth,
    toolName: TOOL_NAME,
    toolArguments: args,
  });
}

function mockResult() {
  return {
    tool: TOOL_NAME,

    asOfDate: "2026-12-01",

    dateBasis: "database_session_date",

    withinDays: 30,

    summary: {
      totalMedicines: 5,
      atRiskMedicines: 2,
      outOfStockMedicines: 1,
      lowStockMedicines: 2,
      medicinesWithExpiringStock: 1,
      medicinesWithExpiredStock: 1,
      expiringBatches: 1,
      expiringUnits: 3,
      expiredBatches: 1,
      expiredUnits: 6,
      healthyMedicines: 3,
    },

    count: 2,

    limit: 10,

    hasMore: false,

    medicines: [
      {
        medicineId: 1,
        medicineName: "Medicine A",
        manufacturerName: "Demo Labs",

        availableStock: 0,
        reorderLevel: 10,
        stockShortfall: 10,

        expiringBatches: 0,
        expiringUnits: 0,

        expiredBatches: 1,
        expiredUnits: 6,

        primaryRisk: "OUT_OF_STOCK",

        stockSeverity: "Critical",

        risks: [
          "OUT_OF_STOCK",
          "EXPIRED_STOCK",
        ],
      },
      {
        medicineId: 2,
        medicineName: "Medicine B",
        manufacturerName: "Demo Labs",

        availableStock: 5,
        reorderLevel: 10,
        stockShortfall: 5,

        expiringBatches: 1,
        expiringUnits: 3,

        expiredBatches: 0,
        expiredUnits: 0,

        primaryRisk: "LOW_STOCK",

        stockSeverity: "Warning",

        risks: [
          "LOW_STOCK",
          "EXPIRING_STOCK",
        ],
      },
    ],

    note:
      "Risk categories can overlap. " +
      "This is not a demand forecast.",
  };
}

async function expectInvalid(args) {
  await expect(
    execute(ADMIN, args)
  ).rejects.toMatchObject({
    status: 400,
    code: "AI_TOOL_INVALID_ARGUMENTS",
  });

  expect(getStockRiskAnalysis)
    .not.toHaveBeenCalled();
}

// =====================================================
// TEST SUITE
// =====================================================

describe(
  "Phase 7 - Stock Risk Registry Security",
  () => {
    beforeEach(() => {
      jest.resetAllMocks();

      getStockRiskAnalysis.mockResolvedValue(
        mockResult()
      );
    });

    // ==============================================
    // TOOL DISCOVERY
    // ==============================================

    test("Admin can discover stock risk analysis", () => {
      const definition =
        getDefinition("Admin");

      expect(definition).toBeDefined();

      expect(definition.name)
        .toBe(TOOL_NAME);

      expect(typeof definition.description)
        .toBe("string");

      expect(definition.description.length)
        .toBeGreaterThan(0);
    });

    test("Admin has exactly 18 tools", () => {
      const tools =
        getToolDefinitionsForRole("Admin");

      expect(tools).toHaveLength(18);

      const names = tools.map(
        (tool) => tool.name
      );

      expect(new Set(names).size)
        .toBe(18);
    });

    test("All six Admin analytics tools are registered", () => {
      const names =
        getToolDefinitionsForRole("Admin")
          .map((tool) => tool.name);

      expect(names).toEqual(
        expect.arrayContaining(
          ADMIN_ANALYTICS
        )
      );
    });

    test("Pharmacist retains exactly 12 tools", () => {
      expect(
        getToolDefinitionsForRole(
          "Pharmacist"
        )
      ).toHaveLength(12);
    });

    test("Customer retains exactly 5 tools", () => {
      expect(
        getToolDefinitionsForRole(
          "Customer"
        )
      ).toHaveLength(5);
    });

    test("Exactly 21 unique tools are registered", () => {
      const names = new Set();

      for (const role of [
        "Admin",
        "Pharmacist",
        "Customer",
      ]) {
        for (
          const tool of
          getToolDefinitionsForRole(role)
        ) {
          names.add(tool.name);
        }
      }

      expect(names.size).toBe(21);

      expect(names.has(TOOL_NAME))
        .toBe(true);
    });

    // ==============================================
    // GEMINI SCHEMA
    // ==============================================

    test("Tool uses a safe object schema", () => {
      const definition =
        getDefinition("Admin");

      expect(definition.parameters)
        .toMatchObject({
          type: "object",
          additionalProperties: false,
        });
    });

    test("Tool exposes only withinDays and limit", () => {
      const definition =
        getDefinition("Admin");

      expect(
        Object.keys(
          definition.parameters.properties
        )
      ).toEqual([
        "withinDays",
        "limit",
      ]);
    });

    test("Expiry window is limited to 1-90 days", () => {
      const definition =
        getDefinition("Admin");

      expect(
        definition.parameters
          .properties.withinDays
      ).toMatchObject({
        type: "integer",
        minimum: 1,
        maximum: 90,
      });
    });

    test("Result limit is restricted to 1-50", () => {
      const definition =
        getDefinition("Admin");

      expect(
        definition.parameters
          .properties.limit
      ).toMatchObject({
        type: "integer",
        minimum: 1,
        maximum: 50,
      });
    });

    test("Both tool arguments are optional", () => {
      const definition =
        getDefinition("Admin");

      expect(
        definition.parameters.required || []
      ).toEqual([]);
    });

    test("Tool schema does not expose private arguments", () => {
      const definition =
        getDefinition("Admin");

      const properties =
        definition.parameters.properties;

      for (const forbidden of [
        "role",
        "userId",
        "customerId",
        "customer_id",
        "pharmacistId",
        "password",
        "password_hash",
        "token",
        "apiKey",
        "sql",
        "includeInactive",
      ]) {
        expect(properties)
          .not.toHaveProperty(forbidden);
      }
    });

    // ==============================================
    // ROLE ISOLATION
    // ==============================================

    test("Pharmacist cannot discover stock risk analysis", () => {
      expect(
        getDefinition("Pharmacist")
      ).toBeUndefined();
    });

    test("Customer cannot discover stock risk analysis", () => {
      expect(
        getDefinition("Customer")
      ).toBeUndefined();
    });

    test.each([
      "Unknown",
      "admin",
      "customer",
      "",
      null,
      undefined,
      123,
      "__proto__",
    ])(
      "Invalid role %p cannot discover stock risk analysis",
      (role) => {
        expect(
          getDefinition(role)
        ).toBeUndefined();
      }
    );

    test.each([
      ["Pharmacist", PHARMACIST],
      ["Customer", CUSTOMER],
    ])(
      "%s cannot execute stock risk analysis",
      async (_role, auth) => {
        await expect(
          execute(auth, VALID_ARGS)
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(getStockRiskAnalysis)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      "Unknown",
      "admin",
      "",
      null,
      undefined,
    ])(
      "Unauthorized role %p cannot execute the tool",
      async (role) => {
        await expect(
          execute({
            role,
            userId: 1,
          }, VALID_ARGS)
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(getStockRiskAnalysis)
          .not.toHaveBeenCalled();
      }
    );

    test("Authorization occurs before argument validation", async () => {
      await expect(
        execute(CUSTOMER, {
          withinDays: -1,
          role: "Admin",
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(getStockRiskAnalysis)
        .not.toHaveBeenCalled();
    });

    // ==============================================
    // AUTHORIZED ADMIN EXECUTION
    // ==============================================

    test("Admin executes stock risk analysis securely", async () => {
      const result =
        await execute(ADMIN, VALID_ARGS);

      expect(result.tool)
        .toBe(TOOL_NAME);

      expect(getStockRiskAnalysis)
        .toHaveBeenCalledTimes(1);

      expect(getStockRiskAnalysis)
        .toHaveBeenCalledWith({
          withinDays: 30,
          limit: 10,
          role: "Admin",
        });
    });

    test("Admin can omit both optional arguments", async () => {
      await execute(ADMIN, {});

      expect(getStockRiskAnalysis)
        .toHaveBeenCalledTimes(1);

      expect(getStockRiskAnalysis)
        .toHaveBeenCalledWith({
          role: "Admin",
        });
    });

    test("Admin can provide only withinDays", async () => {
      await execute(ADMIN, {
        withinDays: 45,
      });

      expect(getStockRiskAnalysis)
        .toHaveBeenCalledWith({
          withinDays: 45,
          role: "Admin",
        });
    });

    test("Admin can provide only limit", async () => {
      await execute(ADMIN, {
        limit: 15,
      });

      expect(getStockRiskAnalysis)
        .toHaveBeenCalledWith({
          limit: 15,
          role: "Admin",
        });
    });

    test.each([
      1,
      10,
      30,
      60,
      90,
    ])(
      "Admin can request expiry window %i",
      async (withinDays) => {
        await execute(ADMIN, {
          withinDays,
        });

        expect(getStockRiskAnalysis)
          .toHaveBeenCalledWith({
            withinDays,
            role: "Admin",
          });

        expect(getStockRiskAnalysis)
          .toHaveBeenCalledTimes(1);
      }
    );

    test.each([
      1,
      5,
      10,
      20,
      50,
    ])(
      "Admin can request valid limit %i",
      async (limit) => {
        await execute(ADMIN, {
          limit,
        });

        expect(getStockRiskAnalysis)
          .toHaveBeenCalledWith({
            limit,
            role: "Admin",
          });

        expect(getStockRiskAnalysis)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ==============================================
    // AUTHENTICATION SECURITY
    // ==============================================

    test("Missing authentication is rejected", async () => {
      await expect(
        executeRegisteredTool({
          toolName: TOOL_NAME,
          toolArguments: VALID_ARGS,
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(getStockRiskAnalysis)
        .not.toHaveBeenCalled();
    });

    test.each([
      undefined,
      null,
      0,
      -1,
      "1",
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
    ])(
      "Invalid Admin user ID %p is rejected",
      async (userId) => {
        await expect(
          execute({
            role: "Admin",
            userId,
          }, VALID_ARGS)
        ).rejects.toMatchObject({
          status: 401,
          code: "AI_AUTH_CONTEXT_INVALID",
        });

        expect(getStockRiskAnalysis)
          .not.toHaveBeenCalled();
      }
    );

    test("Trusted user ID is not passed into analytics handler", async () => {
      await execute({
        role: "Admin",
        userId: 999,
      }, VALID_ARGS);

      const args =
        getStockRiskAnalysis.mock.calls[0][0];

      expect(args).toEqual({
        ...VALID_ARGS,
        role: "Admin",
      });

      expect(args)
        .not.toHaveProperty("userId");
    });

    // ==============================================
    // EXPIRY WINDOW VALIDATION
    // ==============================================

    test.each([
      0,
      -1,
      91,
      1.5,
      "30",
      null,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      "30 OR 1=1",
    ])(
      "Invalid withinDays %p is rejected",
      async (withinDays) => {
        await expectInvalid({
          ...VALID_ARGS,
          withinDays,
        });
      }
    );

    // ==============================================
    // LIMIT VALIDATION
    // ==============================================

    test.each([
      0,
      -1,
      51,
      1.5,
      "10",
      null,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
    ])(
      "Invalid limit %p is rejected",
      async (limit) => {
        await expectInvalid({
          ...VALID_ARGS,
          limit,
        });
      }
    );

    // ==============================================
    // INVALID ARGUMENT OBJECTS
    // ==============================================

    test.each([
      [null],
      [[]],
      ["invalid"],
      [123],
      [true],
    ])(
      "Invalid argument object %p is rejected",
      async (args) => {
        await expectInvalid(args);
      }
    );

    // ==============================================
    // MODEL ARGUMENT INJECTION
    // ==============================================

    test.each([
      { role: "Admin" },

      { userId: 999 },

      { customerId: 999 },

      { customer_id: 999 },

      { pharmacistId: 999 },

      { includeInactive: true },

      { includeExpiredAsAvailable: true },

      { manufacturerId: 1 },

      { medicineId: 5 },

      { startDate: "2026-11-01" },

      { sql: "SELECT * FROM users" },

      { password: "secret" },

      { token: "fake-token" },

      {
        filters: {
          includePrivateData: true,
        },
      },
    ])(
      "Unexpected model argument %p is rejected",
      async (extra) => {
        await expectInvalid({
          ...VALID_ARGS,
          ...extra,
        });
      }
    );

    test("Customer cannot escalate role through tool arguments", async () => {
      await expect(
        execute(CUSTOMER, {
          ...VALID_ARGS,
          role: "Admin",
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(getStockRiskAnalysis)
        .not.toHaveBeenCalled();
    });

    test("Prototype-related argument is rejected", async () => {
      const args = JSON.parse(
        '{"withinDays":30,"__proto__":{"role":"Admin"}}'
      );

      await expectInvalid(args);
    });

    // ==============================================
    // SCHEMA MUTATION PROTECTION
    // ==============================================

    test("Returned schemas cannot weaken validation", () => {
      const first =
        getDefinition("Admin");

      first.parameters.properties
        .withinDays.maximum = 9999;

      first.parameters.properties
        .withinDays.minimum = -100;

      first.parameters.properties
        .limit.maximum = 9999;

      first.parameters.properties.role = {
        type: "string",
      };

      first.parameters.additionalProperties =
        true;

      const fresh =
        getDefinition("Admin");

      expect(
        fresh.parameters.properties
          .withinDays.maximum
      ).toBe(90);

      expect(
        fresh.parameters.properties
          .withinDays.minimum
      ).toBe(1);

      expect(
        fresh.parameters.properties
          .limit.maximum
      ).toBe(50);

      expect(
        fresh.parameters.properties
      ).not.toHaveProperty("role");

      expect(
        fresh.parameters.additionalProperties
      ).toBe(false);
    });

    test("Modified schema does not permit invalid execution", async () => {
      const definition =
        getDefinition("Admin");

      definition.parameters.properties
        .limit.maximum = 9999;

      await expectInvalid({
        limit: 999,
      });
    });

    // ==============================================
    // ERROR PROPAGATION
    // ==============================================

    test("Database errors propagate through registry", async () => {
      const error = new Error(
        "Database unavailable"
      );

      getStockRiskAnalysis
        .mockRejectedValueOnce(error);

      await expect(
        execute(ADMIN, VALID_ARGS)
      ).rejects.toBe(error);

      expect(getStockRiskAnalysis)
        .toHaveBeenCalledTimes(1);
    });

    test("Invalid result errors propagate through registry", async () => {
      const error = Object.assign(
        new Error(
          "Invalid stock risk analysis result."
        ),
        {
          status: 503,
          code: "AI_TOOL_INVALID_RESULT",
        }
      );

      getStockRiskAnalysis
        .mockRejectedValueOnce(error);

      await expect(
        execute(ADMIN, VALID_ARGS)
      ).rejects.toBe(error);
    });

    // ==============================================
    // RESULT FORWARDING
    // ==============================================

    test("Registry forwards handler result unchanged", async () => {
      const expected =
        mockResult();

      getStockRiskAnalysis
        .mockResolvedValueOnce(expected);

      const actual =
        await execute(ADMIN, VALID_ARGS);

      expect(actual).toBe(expected);
    });

    test("Registry preserves full inventory risk summary", async () => {
      const result =
        await execute(ADMIN, VALID_ARGS);

      expect(result.summary)
        .toMatchObject({
          totalMedicines: 5,
          atRiskMedicines: 2,
          outOfStockMedicines: 1,
          lowStockMedicines: 2,
          healthyMedicines: 3,
        });
    });

    test("Registry preserves multiple risk classifications", async () => {
      const result =
        await execute(ADMIN, VALID_ARGS);

      expect(
        result.medicines[0].risks
      ).toEqual([
        "OUT_OF_STOCK",
        "EXPIRED_STOCK",
      ]);

      expect(
        result.medicines[1].risks
      ).toEqual([
        "LOW_STOCK",
        "EXPIRING_STOCK",
      ]);
    });

    test("Registry preserves truncated results", async () => {
      const expected =
        mockResult();

      expected.count = 1;
      expected.limit = 1;
      expected.hasMore = true;

      expected.medicines =
        expected.medicines.slice(0, 1);

      getStockRiskAnalysis
        .mockResolvedValueOnce(expected);

      const result =
        await execute(ADMIN, {
          withinDays: 30,
          limit: 1,
        });

      expect(result.count)
        .toBe(1);

      expect(result.hasMore)
        .toBe(true);

      expect(
        result.summary.atRiskMedicines
      ).toBe(2);

      expect(result.medicines)
        .toHaveLength(1);
    });

    test("Registry does not add authenticated identity to results", async () => {
      const result =
        await execute(ADMIN, VALID_ARGS);

      const serialized =
        JSON.stringify(result);

      for (const forbidden of [
        "userId",
        "customerId",
        "customer_id",
        "pharmacistId",
        "pharmacist_id",
        "password_hash",
        "apiKey",
      ]) {
        expect(serialized)
          .not.toContain(forbidden);
      }
    });
  }
);
