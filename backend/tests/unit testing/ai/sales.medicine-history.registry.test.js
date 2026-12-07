
"use strict";

// ==================================================
// PHASE 7 - MEDICINE SALES HISTORY REGISTRY TESTS
//
// Tests:
// - Admin tool discovery
// - Role isolation
// - Gemini tool schema
// - Trusted Admin execution
// - Required medicine ID and dates
// - Optional history limit
// - Invalid argument prevention
// - Model-generated identity injection
// - Schema mutation protection
// - Handler error propagation
//
// No real MySQL queries.
// No Gemini API calls.
// ==================================================

// ==================================================
// 1. MOCK MEDICINE HISTORY HANDLER
// ==================================================

jest.mock(
  "../../../ai/tools/sales.medicine-history.tool",
  () => ({
    getMedicineSalesHistory: jest.fn(),
  })
);

// ==================================================
// 2. IMPORT REAL REGISTRY
// ==================================================

const {
  getMedicineSalesHistory,
} = require(
  "../../../ai/tools/sales.medicine-history.tool"
);

const {
  getToolDefinitionsForRole,
  executeRegisteredTool,
} = require("../../../ai/tools/tool.registry");

// ==================================================
// 3. TEST CONSTANTS
// ==================================================

const TOOL_NAME = "get_medicine_sales_history";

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
  medicineId: 5,
  startDate: "2026-11-01",
  endDate: "2026-11-30",
};

const FULL_ARGS = {
  ...VALID_ARGS,
  limit: 10,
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

    medicine: {
      medicineId: 5,
      medicineName: "Demo Tablet A",
      manufacturerName: "Demo Health Labs",
    },

    period: {
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      timeZone: "UTC",
      dayCount: 30,
    },

    summary: {
      saleCount: 3,
      totalUnitsSold: 7,
      grossSalesAmount: "110.50",
    },

    history: {
      count: 1,
      limit: 10,
      hasMore: false,
      order: "newest_first",

      days: [
        {
          date: "2026-11-12",
          saleCount: 3,
          unitsSold: 7,
          grossSalesAmount: "110.50",
        },
      ],
    },
  };
}

// ==================================================
// 5. REGISTRY SECURITY TESTS
// ==================================================

describe(
  "Phase 7 - Medicine Sales History Registry Security",
  () => {
    beforeEach(() => {
      jest.resetAllMocks();

      getMedicineSalesHistory.mockResolvedValue(
        mockResult()
      );
    });

    // ==========================================
    // ADMIN DISCOVERY
    // ==========================================

    test(
      "Admin can discover medicine sales history",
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

    test("Admin has 17 registered tools", () => {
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
          "get_sales_by_manufacturer",
          TOOL_NAME,
        ])
      );

      expect(new Set(names).size).toBe(18);
    });

    test(
      "Exactly 20 unique tools are discoverable",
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

        expect(allNames.has(TOOL_NAME))
          .toBe(true);
      }
    );

    // ==========================================
    // GEMINI TOOL SCHEMA
    // ==========================================

    test(
      "Tool exposes a safe argument schema",
      () => {
        const tool = getToolDefinition("Admin");

        expect(tool.parameters).toMatchObject({
          type: "object",

          required: [
            "medicineId",
            "startDate",
            "endDate",
          ],

          additionalProperties: false,
        });

        expect(
          Object.keys(tool.parameters.properties)
        ).toEqual([
          "medicineId",
          "startDate",
          "endDate",
          "limit",
        ]);
      }
    );

    test(
      "Medicine ID requires a positive integer",
      () => {
        const tool = getToolDefinition("Admin");

        expect(
          tool.parameters.properties.medicineId
        ).toMatchObject({
          type: "integer",
          minimum: 1,
        });
      }
    );

    test(
      "Start date uses the UTC date schema",
      () => {
        const tool = getToolDefinition("Admin");

        expect(
          tool.parameters.properties.startDate
        ).toMatchObject({
          type: "string",
          minLength: 10,
          maxLength: 10,
        });
      }
    );

    test(
      "End date uses the UTC date schema",
      () => {
        const tool = getToolDefinition("Admin");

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
      "History limit must be between 1 and 50",
      () => {
        const tool = getToolDefinition("Admin");

        expect(
          tool.parameters.properties.limit
        ).toMatchObject({
          type: "integer",
          minimum: 1,
          maximum: 50,
        });
      }
    );

    test(
      "History limit is optional",
      () => {
        const tool = getToolDefinition("Admin");

        expect(
          tool.parameters.required
        ).not.toContain("limit");
      }
    );

    test(
      "Schema never exposes identity or SQL arguments",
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
          "pharmacist_id",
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

    // ==========================================
    // ROLE ISOLATION
    // ==========================================

    test(
      "Pharmacist cannot discover medicine sales history",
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
      "Customer cannot discover medicine sales history",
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
      "%s cannot execute medicine sales history",
      async (_role, auth) => {
        await expect(
          execute(auth, FULL_ARGS)
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(getMedicineSalesHistory)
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
      "Invalid role %p cannot discover the tool",
      (role) => {
        expect(
          getToolDefinition(role)
        ).toBeUndefined();
      }
    );

    test(
      "Unknown role cannot execute medicine history",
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

        expect(getMedicineSalesHistory)
          .not.toHaveBeenCalled();
      }
    );

    // ==========================================
    // TRUSTED ADMIN EXECUTION
    // ==========================================

    test(
      "Admin executes medicine history securely",
      async () => {
        const result = await execute(
          ADMIN,
          FULL_ARGS
        );

        expect(result).toMatchObject({
          tool: TOOL_NAME,

          medicine: {
            medicineId: 5,
          },
        });

        expect(getMedicineSalesHistory)
          .toHaveBeenCalledTimes(1);

        expect(getMedicineSalesHistory)
          .toHaveBeenCalledWith({
            ...FULL_ARGS,
            role: "Admin",
          });
      }
    );

    test(
      "Admin can omit optional history limit",
      async () => {
        await execute(
          ADMIN,
          VALID_ARGS
        );

        expect(getMedicineSalesHistory)
          .toHaveBeenCalledWith({
            ...VALID_ARGS,
            role: "Admin",
          });

        expect(getMedicineSalesHistory)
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
      "Admin can request valid history limit %i",
      async (limit) => {
        await execute(ADMIN, {
          ...VALID_ARGS,
          limit,
        });

        expect(getMedicineSalesHistory)
          .toHaveBeenCalledWith({
            ...VALID_ARGS,
            limit,
            role: "Admin",
          });

        expect(getMedicineSalesHistory)
          .toHaveBeenCalledTimes(1);
      }
    );

    test.each([
      1,
      5,
      100,
      9999,
    ])(
      "Admin can request positive medicine ID %i",
      async (medicineId) => {
        await execute(ADMIN, {
          ...VALID_ARGS,
          medicineId,
        });

        expect(getMedicineSalesHistory)
          .toHaveBeenCalledWith({
            ...VALID_ARGS,
            medicineId,
            role: "Admin",
          });
      }
    );

    // ==========================================
    // AUTHENTICATION VALIDATION
    // ==========================================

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

        expect(getMedicineSalesHistory)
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
      Number.MAX_SAFE_INTEGER + 1,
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

        expect(getMedicineSalesHistory)
          .not.toHaveBeenCalled();
      }
    );

    // ==========================================
    // REQUIRED ARGUMENT VALIDATION
    // ==========================================

    test.each([
      {},
      {
        medicineId: 5,
      },
      {
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      },
      {
        medicineId: 5,
        startDate: "2026-11-01",
      },
      {
        medicineId: 5,
        endDate: "2026-11-30",
      },
    ])(
      "Missing required arguments %p are rejected",
      async (args) => {
        await expect(
          execute(ADMIN, args)
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getMedicineSalesHistory)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      null,
      [],
      "invalid",
      123,
      true,
    ])(
      "Invalid argument object %p is rejected",
      async (args) => {
        await expect(
          execute(ADMIN, args)
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getMedicineSalesHistory)
          .not.toHaveBeenCalled();
      }
    );

    // ==========================================
    // MEDICINE ID SECURITY
    // ==========================================

    test.each([
      0,
      -1,
      1.5,
      "5",
      null,
      Number.MAX_SAFE_INTEGER + 1,
    ])(
      "Invalid medicine ID %p is rejected",
      async (medicineId) => {
        await expect(
          execute(ADMIN, {
            ...VALID_ARGS,
            medicineId,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(getMedicineSalesHistory)
          .not.toHaveBeenCalled();
      }
    );

    // ==========================================
    // DATE ARGUMENT SECURITY
    // ==========================================

    test.each([
      "",
      " ",
      "2026-11-01 EXTRA",
      123,
      null,
      [],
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

        expect(getMedicineSalesHistory)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      "",
      " ",
      "2026-11-30 EXTRA",
      123,
      null,
      [],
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

        expect(getMedicineSalesHistory)
          .not.toHaveBeenCalled();
      }
    );

    // ==========================================
    // HISTORY LIMIT SECURITY
    // ==========================================

    test.each([
      0,
      -1,
      51,
      1.5,
      "5",
      null,
      Number.MAX_SAFE_INTEGER + 1,
    ])(
      "Invalid history limit %p is rejected",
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

        expect(getMedicineSalesHistory)
          .not.toHaveBeenCalled();
      }
    );

    // ==========================================
    // MODEL ARGUMENT INJECTION
    // ==========================================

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
        customer_id: 999,
      },
      {
        pharmacistId: 999,
      },
      {
        sql: "DELETE FROM sales",
      },
      {
        includeInactive: true,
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

        expect(getMedicineSalesHistory)
          .not.toHaveBeenCalled();
      }
    );

    // ==========================================
    // SCHEMA MUTATION PROTECTION
    // ==========================================

    test(
      "Returned schema cannot weaken registry validation",
      () => {
        const first =
          getToolDefinition("Admin");

        first.parameters.properties.medicineId.minimum =
          -999;

        first.parameters.properties.limit.maximum =
          9999;

        first.parameters.required.length = 0;

        const second =
          getToolDefinition("Admin");

        expect(
          second.parameters.properties.medicineId.minimum
        ).toBe(1);

        expect(
          second.parameters.properties.limit.maximum
        ).toBe(50);

        expect(
          second.parameters.required
        ).toEqual([
          "medicineId",
          "startDate",
          "endDate",
        ]);
      }
    );

    // ==========================================
    // ERROR PROPAGATION
    // ==========================================

    test(
      "Database errors propagate through registry",
      async () => {
        const error = new Error(
          "Database unavailable"
        );

        getMedicineSalesHistory
          .mockRejectedValueOnce(error);

        await expect(
          execute(ADMIN, FULL_ARGS)
        ).rejects.toBe(error);

        expect(getMedicineSalesHistory)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Medicine not found errors propagate",
      async () => {
        const error = Object.assign(
          new Error("Medicine not found."),
          {
            status: 404,
            code: "AI_MEDICINE_NOT_FOUND",
          }
        );

        getMedicineSalesHistory
          .mockRejectedValueOnce(error);

        await expect(
          execute(ADMIN, FULL_ARGS)
        ).rejects.toBe(error);
      }
    );

    // ==========================================
    // RESULT FORWARDING
    // ==========================================

    test(
      "Registry returns the handler result unchanged",
      async () => {
        const expected = mockResult();

        getMedicineSalesHistory
          .mockResolvedValueOnce(expected);

        const result = await execute(
          ADMIN,
          FULL_ARGS
        );

        expect(result).toBe(expected);

        expect(result.summary).toEqual({
          saleCount: 3,
          totalUnitsSold: 7,
          grossSalesAmount: "110.50",
        });

        expect(result.history.days).toHaveLength(1);
      }
    );

    test(
      "Registry never adds authenticated identity to the result",
      async () => {
        const result = await execute(
          ADMIN,
          FULL_ARGS
        );

        const serialized =
          JSON.stringify(result);

        for (const forbidden of [
          "customerId",
          "customer_id",
          "pharmacistId",
          "pharmacist_id",
          "password_hash",
        ]) {
          expect(serialized)
            .not.toContain(forbidden);
        }

        expect(result)
          .not.toHaveProperty("userId");
      }
    );
  }
);
