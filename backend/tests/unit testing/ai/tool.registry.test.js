
"use strict";

// Phase 7 - Complete Secure AI Tool Registry Tests
// 14 pharmacy tools + 1 medical RAG + 6 Admin analytics.
// All tool handlers are mocked.

// ========================================
// MOCK TOOL IMPLEMENTATIONS
// ========================================

jest.mock(
  "../../../ai/tools/medicine.search.tool",
  () => ({ searchMedicines: jest.fn() })
);

jest.mock(
  "../../../ai/tools/medicine.details.tool",
  () => ({ getMedicineDetails: jest.fn() })
);

jest.mock(
  "../../../ai/tools/medicine.public-search.tool",
  () => ({ searchPublicMedicines: jest.fn() })
);

jest.mock(
  "../../../ai/tools/medicine.batches.tool",
  () => ({ getMedicineBatches: jest.fn() })
);

jest.mock(
  "../../../ai/tools/manufacturer.list.tool",
  () => ({ listManufacturers: jest.fn() })
);

jest.mock(
  "../../../ai/tools/manufacturer.details.tool",
  () => ({ getManufacturerDetails: jest.fn() })
);

jest.mock(
  "../../../ai/tools/manufacturer.medicines.tool",
  () => ({ searchManufacturerMedicines: jest.fn() })
);

jest.mock(
  "../../../ai/tools/inventory.summary.tool",
  () => ({ getInventorySummary: jest.fn() })
);

jest.mock(
  "../../../ai/tools/inventory.search.tool",
  () => ({ searchInventory: jest.fn() })
);

jest.mock(
  "../../../ai/tools/inventory.lowstock.tool",
  () => ({ getLowStockMedicines: jest.fn() })
);

jest.mock(
  "../../../ai/tools/inventory.expiring.tool",
  () => ({ getExpiringBatches: jest.fn() })
);

jest.mock(
  "../../../ai/tools/inventory.public-availability.tool",
  () => ({ checkPublicAvailability: jest.fn() })
);

jest.mock(
  "../../../ai/tools/sales.my-purchases.tool",
  () => ({ getMyPurchases: jest.fn() })
);

jest.mock(
  "../../../ai/tools/sales.my-purchase-details.tool",
  () => ({ getMyPurchaseDetails: jest.fn() })
);

jest.mock(
  "../../../ai/tools/sales.summary.tool",
  () => ({ getSalesSummary: jest.fn() })
);

jest.mock(
  "../../../ai/tools/sales.trends.tool",
  () => ({ getSalesTrends: jest.fn() })
);

jest.mock(
  "../../../ai/tools/sales.top-medicines.tool",
  () => ({ getTopSellingMedicines: jest.fn() })
);

jest.mock(
  "../../../ai/tools/sales.manufacturer.tool",
  () => ({ getSalesByManufacturer: jest.fn() })
);

jest.mock(
  "../../../ai/tools/sales.medicine-history.tool",
  () => ({ getMedicineSalesHistory: jest.fn() })
);

jest.mock(
  "../../../ai/tools/inventory.stock-risk.tool",
  () => ({ getStockRiskAnalysis: jest.fn() })
);

jest.mock(
  "../../../ai/tools/medical.knowledge.tool",
  () => ({ searchVerifiedMedicalKnowledge: jest.fn() })
);

// ========================================
// IMPORT REAL REGISTRY
// ========================================

const {
  getToolDefinitionsForRole,
  executeRegisteredTool,
} = require("../../../ai/tools/tool.registry");

const handlers = {
  search_medicines:
    require("../../../ai/tools/medicine.search.tool").searchMedicines,

  get_medicine_details:
    require("../../../ai/tools/medicine.details.tool").getMedicineDetails,

  search_public_medicines:
    require("../../../ai/tools/medicine.public-search.tool").searchPublicMedicines,

  get_medicine_batches:
    require("../../../ai/tools/medicine.batches.tool").getMedicineBatches,

  list_manufacturers:
    require("../../../ai/tools/manufacturer.list.tool").listManufacturers,

  get_manufacturer_details:
    require("../../../ai/tools/manufacturer.details.tool").getManufacturerDetails,

  search_manufacturer_medicines:
    require("../../../ai/tools/manufacturer.medicines.tool").searchManufacturerMedicines,

  get_inventory_summary:
    require("../../../ai/tools/inventory.summary.tool").getInventorySummary,

  search_inventory:
    require("../../../ai/tools/inventory.search.tool").searchInventory,

  get_low_stock_medicines:
    require("../../../ai/tools/inventory.lowstock.tool").getLowStockMedicines,

  get_expiring_batches:
    require("../../../ai/tools/inventory.expiring.tool").getExpiringBatches,

  check_public_availability:
    require("../../../ai/tools/inventory.public-availability.tool").checkPublicAvailability,

  get_my_purchases:
    require("../../../ai/tools/sales.my-purchases.tool").getMyPurchases,

  get_my_purchase_details:
    require("../../../ai/tools/sales.my-purchase-details.tool").getMyPurchaseDetails,

  get_sales_summary:
    require("../../../ai/tools/sales.summary.tool").getSalesSummary,

  get_sales_trends:
    require("../../../ai/tools/sales.trends.tool").getSalesTrends,

  get_top_selling_medicines:
    require("../../../ai/tools/sales.top-medicines.tool").getTopSellingMedicines,

  get_sales_by_manufacturer:
    require("../../../ai/tools/sales.manufacturer.tool").getSalesByManufacturer,

  get_medicine_sales_history:
    require("../../../ai/tools/sales.medicine-history.tool").getMedicineSalesHistory,

  get_stock_risk_analysis:
    require("../../../ai/tools/inventory.stock-risk.tool").getStockRiskAnalysis,

  search_verified_medical_knowledge:
    require("../../../ai/tools/medical.knowledge.tool").searchVerifiedMedicalKnowledge,
};

// ========================================
// TEST CONSTANTS
// ========================================

const adminAuth = {
  role: "Admin",
  userId: 1,
};

const pharmacistAuth = {
  role: "Pharmacist",
  userId: 2,
};

const customerAuth = {
  role: "Customer",
  userId: 101,
};

const RAG = "search_verified_medical_knowledge";
const HISTORY = "get_medicine_sales_history";
const STOCK_RISK = "get_stock_risk_analysis";

const staffTools = [
  "search_medicines",
  "get_medicine_details",
  "get_medicine_batches",
  "list_manufacturers",
  "get_manufacturer_details",
  "search_manufacturer_medicines",
  "get_inventory_summary",
  "search_inventory",
  "get_low_stock_medicines",
  "get_expiring_batches",
  "check_public_availability",
  RAG,
];

const adminTools = [
  ...staffTools.slice(0, -1),
  "get_sales_summary",
  "get_sales_trends",
  "get_top_selling_medicines",
  "get_sales_by_manufacturer",
  HISTORY,
  STOCK_RISK,
  RAG,
];

const customerTools = [
  "search_public_medicines",
  "check_public_availability",
  "get_my_purchases",
  "get_my_purchase_details",
  RAG,
];

const staffCases = [
  ["search_medicines", {
    searchTerm: "Paracetamol",
    limit: 5,
  }],
  ["get_medicine_details", { medicineId: 10 }],
  ["get_medicine_batches", {
    medicineId: 10,
    limit: 5,
  }],
  ["list_manufacturers", { limit: 5 }],
  ["get_manufacturer_details", { manufacturerId: 3 }],
  ["search_manufacturer_medicines", {
    manufacturerName: "Demo Labs",
    limit: 5,
  }],
  ["get_inventory_summary", {}],
  ["search_inventory", {
    searchTerm: "Paracetamol",
    limit: 5,
  }],
  ["get_low_stock_medicines", { limit: 5 }],
  ["get_expiring_batches", {
    withinDays: 10,
    limit: 5,
  }],
  ["check_public_availability", {
    searchTerm: "Paracetamol",
    limit: 5,
  }],
];

const customerCases = [
  ["search_public_medicines", {
    searchTerm: "Paracetamol",
    limit: 5,
  }],
  ["check_public_availability", {
    searchTerm: "Paracetamol",
    limit: 5,
  }],
  ["get_my_purchases", { limit: 5 }],
  ["get_my_purchase_details", { saleId: 25 }],
];

const historyArgs = {
  medicineId: 5,
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  limit: 10,
};

const analyticsCases = [
  ["get_sales_summary", {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
  }],
  ["get_sales_trends", {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
  }],
  ["get_top_selling_medicines", {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    rankBy: "revenue",
    limit: 5,
  }],
  ["get_sales_by_manufacturer", {
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    rankBy: "quantity",
    limit: 5,
  }],
  [HISTORY, historyArgs],
];

// Stock Risk is tested separately because it
// does not require startDate and endDate.

const rankingTools = [
  "get_top_selling_medicines",
  "get_sales_by_manufacturer",
];

// ========================================
// HELPERS
// ========================================

function namesFor(role) {
  return getToolDefinitionsForRole(role).map(
    (tool) => tool.name
  );
}

function definitionFor(role, name) {
  return getToolDefinitionsForRole(role).find(
    (tool) => tool.name === name
  );
}

function handlerCallCount() {
  return Object.values(handlers).reduce(
    (sum, handler) => sum + handler.mock.calls.length,
    0
  );
}

function execute(auth, name, args = {}) {
  return executeRegisteredTool({
    trustedAuthContext: auth,
    toolName: name,
    toolArguments: args,
  });
}

async function expectInvalid(auth, name, args) {
  await expect(
    execute(auth, name, args)
  ).rejects.toMatchObject({
    status: 400,
    code: "AI_TOOL_INVALID_ARGUMENTS",
  });

  expect(handlerCallCount()).toBe(0);
}

async function expectForbidden(auth, name, args = {}) {
  await expect(
    execute(auth, name, args)
  ).rejects.toMatchObject({
    status: 403,
    code: "AI_TOOL_FORBIDDEN",
  });

  expect(handlerCallCount()).toBe(0);
}

// ========================================
// MAIN TEST SUITE
// ========================================

describe("Phase 7 - Complete AI Tool Registry", () => {
  beforeEach(() => {
    jest.resetAllMocks();

    for (const [name, handler] of Object.entries(handlers)) {
      handler.mockResolvedValue({
        tool: name,
        mocked: true,
      });
    }
  });

  // ========================================
  // ROLE TOOL COUNTS
  // ========================================

  test("Admin has 18 tools", () => {
    expect(namesFor("Admin")).toHaveLength(18);
    expect(namesFor("Admin")).toEqual(adminTools);
  });

  test("Pharmacist has 12 tools", () => {
    expect(namesFor("Pharmacist")).toEqual(staffTools);
  });

  test("Customer has 5 tools", () => {
    expect(namesFor("Customer")).toEqual(customerTools);
  });

  test("Exactly 21 unique tools are registered", () => {
    const actual = new Set([
      ...namesFor("Admin"),
      ...namesFor("Pharmacist"),
      ...namesFor("Customer"),
    ]);

    const expected = new Set([
      ...adminTools,
      ...customerTools,
    ]);

    expect(actual.size).toBe(21);
    expect(expected.size).toBe(21);

    expect([...actual].sort()).toEqual(
      [...expected].sort()
    );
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
  ])("Unknown role %p receives no tools", (role) => {
    expect(getToolDefinitionsForRole(role)).toEqual([]);
  });

  // ========================================
  // SAFE TOOL SCHEMAS
  // ========================================

  test("Every tool has a safe schema", () => {
    for (const role of ["Admin", "Pharmacist", "Customer"]) {
      for (const tool of getToolDefinitionsForRole(role)) {
        expect(typeof tool.name).toBe("string");
        expect(typeof tool.description).toBe("string");
        expect(tool.description.length).toBeGreaterThan(0);
        expect(tool.parameters.type).toBe("object");

        expect(tool.parameters.additionalProperties)
          .toBe(false);

        for (const field of [
          "userId",
          "customerId",
          "customer_id",
          "role",
          "password",
          "token",
          "apiKey",
          "sql",
        ]) {
          expect(tool.parameters.properties)
            .not.toHaveProperty(field);
        }
      }
    }
  });

  test("Customer purchase history retains limit schema", () => {
    const tool = definitionFor("Customer", "get_my_purchases");

    expect(Object.keys(tool.parameters.properties))
      .toEqual(["limit"]);

    expect(tool.parameters.properties.limit).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 50,
    });
  });

  test("Customer purchase details requires saleId", () => {
    const tool = definitionFor(
      "Customer",
      "get_my_purchase_details"
    );

    expect(tool.parameters.required).toEqual(["saleId"]);

    expect(Object.keys(tool.parameters.properties))
      .toEqual(["saleId"]);
  });

  test.each(analyticsCases)(
    "Admin analytics schema for %s has required arguments",
    (name) => {
      const definition = definitionFor("Admin", name);

      expect(definition).toBeDefined();

      const required = name === HISTORY
        ? ["medicineId", "startDate", "endDate"]
        : ["startDate", "endDate"];

      expect(definition.parameters.required).toEqual(required);

      expect(definition.parameters.additionalProperties)
        .toBe(false);

      let expectedFields = ["startDate", "endDate"];

      if (rankingTools.includes(name)) {
        expectedFields = [
          "startDate",
          "endDate",
          "rankBy",
          "limit",
        ];
      }

      if (name === HISTORY) {
        expectedFields = [
          "medicineId",
          "startDate",
          "endDate",
          "limit",
        ];
      }

      expect(
        Object.keys(definition.parameters.properties)
      ).toEqual(expectedFields);
    }
  );

  test.each(rankingTools)(
    "%s schema restricts ranking and limit",
    (name) => {
      const definition = definitionFor("Admin", name);

      expect(definition.parameters.properties.rankBy)
        .toMatchObject({
          type: "string",
          enum: ["quantity", "revenue"],
        });

      expect(definition.parameters.properties.limit)
        .toMatchObject({
          type: "integer",
          minimum: 1,
          maximum: 20,
        });
    }
  );

  test("Medicine history schema restricts medicine ID and limit", () => {
    const definition = definitionFor("Admin", HISTORY);

    expect(definition.parameters.properties.medicineId)
      .toMatchObject({
        type: "integer",
        minimum: 1,
      });

    expect(definition.parameters.properties.limit)
      .toMatchObject({
        type: "integer",
        minimum: 1,
        maximum: 50,
      });

    expect(definition.parameters.required)
      .not.toContain("limit");
  });

  test("Returned schemas cannot modify the registry", () => {
    const first = getToolDefinitionsForRole("Customer");

    first.find(
      (item) => item.name === "get_my_purchases"
    ).parameters.properties.limit.minimum = -10;

    first.find(
      (item) => item.name === RAG
    ).parameters.properties.query.maxLength = 9999;

    expect(
      definitionFor("Customer", "get_my_purchases")
        .parameters.properties.limit.minimum
    ).toBe(1);

    expect(
      definitionFor("Customer", RAG)
        .parameters.properties.query.maxLength
    ).toBe(500);
  });

  test.each(rankingTools)(
    "%s enum mutation cannot modify registry",
    (name) => {
      const first = definitionFor("Admin", name);

      first.parameters.properties.rankBy.enum.push("profit");
      first.parameters.properties.limit.maximum = 9999;
      first.parameters.required.length = 0;

      const fresh = definitionFor("Admin", name);

      expect(fresh.parameters.properties.rankBy.enum)
        .toEqual(["quantity", "revenue"]);

      expect(fresh.parameters.properties.limit.maximum)
        .toBe(20);

      expect(fresh.parameters.required).toEqual([
        "startDate",
        "endDate",
      ]);
    }
  );

  test("Medicine history schema mutation cannot weaken validation", () => {
    const first = definitionFor("Admin", HISTORY);

    first.parameters.properties.medicineId.minimum = -1;
    first.parameters.properties.limit.maximum = 9999;
    first.parameters.required.length = 0;

    const fresh = definitionFor("Admin", HISTORY);

    expect(fresh.parameters.properties.medicineId.minimum)
      .toBe(1);

    expect(fresh.parameters.properties.limit.maximum)
      .toBe(50);

    expect(fresh.parameters.required).toEqual([
      "medicineId",
      "startDate",
      "endDate",
    ]);
  });

  // ========================================
  // AUTHORIZED EXECUTION
  // ========================================

  test.each(staffCases)(
    "Admin executes %s securely",
    async (name, args) => {
      const result = await execute(adminAuth, name, args);

      expect(result).toEqual({
        tool: name,
        mocked: true,
      });

      expect(handlers[name]).toHaveBeenCalledWith({
        ...args,
        role: "Admin",
      });

      expect(handlerCallCount()).toBe(1);
    }
  );

  test.each(analyticsCases)(
    "Admin executes analytics tool %s securely",
    async (name, args) => {
      const result = await execute(adminAuth, name, args);

      expect(result).toEqual({
        tool: name,
        mocked: true,
      });

      expect(handlers[name]).toHaveBeenCalledWith({
        ...args,
        role: "Admin",
      });

      expect(handlerCallCount()).toBe(1);
    }
  );

  test("Admin can execute medicine history without a limit", async () => {
    const { limit, ...args } = historyArgs;

    await execute(adminAuth, HISTORY, args);

    expect(handlers[HISTORY]).toHaveBeenCalledWith({
      ...args,
      role: "Admin",
    });

    expect(handlerCallCount()).toBe(1);
  });

  test.each(staffCases)(
    "Pharmacist executes %s securely",
    async (name, args) => {
      await execute(pharmacistAuth, name, args);

      expect(handlers[name]).toHaveBeenCalledWith({
        ...args,
        role: "Pharmacist",
      });

      expect(handlerCallCount()).toBe(1);
    }
  );

  test.each(customerCases)(
    "Customer executes %s securely",
    async (name, args) => {
      await execute(customerAuth, name, args);

      if (
        name === "get_my_purchases" ||
        name === "get_my_purchase_details"
      ) {
        expect(handlers[name])
          .toHaveBeenCalledWith(customerAuth, args);
      } else {
        expect(handlers[name]).toHaveBeenCalledWith({
          ...args,
          role: "Customer",
        });
      }

      expect(handlerCallCount()).toBe(1);
    }
  );

  // ========================================
  // ROLE ISOLATION
  // ========================================

  test.each([
    "get_my_purchases",
    "get_my_purchase_details",
    "search_public_medicines",
  ])("Admin cannot execute Customer-only %s", async (name) => {
    await expectForbidden(adminAuth, name);
  });

  test.each([
    "get_my_purchases",
    "get_my_purchase_details",
    "search_public_medicines",
  ])("Pharmacist cannot execute Customer-only %s", async (name) => {
    await expectForbidden(pharmacistAuth, name);
  });

  test.each(
    staffTools.filter(
      (name) =>
        name !== "check_public_availability" &&
        name !== RAG
    )
  )("Customer cannot execute staff-only %s", async (name) => {
    await expectForbidden(customerAuth, name);
  });

  test.each(analyticsCases)(
    "Pharmacist cannot execute Admin analytics %s",
    async (name, args) => {
      await expectForbidden(pharmacistAuth, name, args);
    }
  );

  test.each(analyticsCases)(
    "Customer cannot execute Admin analytics %s",
    async (name, args) => {
      await expectForbidden(customerAuth, name, args);
    }
  );

  // ========================================
  // ARGUMENT VALIDATION
  // ========================================

  test.each([
    { limit: 0 },
    { limit: -1 },
    { limit: 51 },
    { limit: 1.5 },
    { limit: "5" },
    { limit: null },
  ])("Invalid purchase limit %p is rejected", async (args) => {
    await expectInvalid(customerAuth, "get_my_purchases", args);
  });

  test.each([
    {},
    { saleId: 0 },
    { saleId: -1 },
    { saleId: "25" },
    { saleId: null },
    { saleId: 1.5 },
  ])("Invalid purchase details %p are rejected", async (args) => {
    await expectInvalid(
      customerAuth,
      "get_my_purchase_details",
      args
    );
  });

  test.each([
    "",
    " ",
    "x".repeat(101),
    123,
    null,
  ])("Invalid search term %p is rejected", async (searchTerm) => {
    await expectInvalid(adminAuth, "search_medicines", {
      searchTerm,
    });
  });

  test.each([0, -1, 91, "10", 1.5])(
    "Invalid expiry window %p is rejected",
    async (withinDays) => {
      await expectInvalid(adminAuth, "get_expiring_batches", {
        withinDays,
      });
    }
  );

  test("Required search term cannot be omitted", async () => {
    await expectInvalid(pharmacistAuth, "search_inventory", {});
  });

  test.each([
    [null],
    [[]],
    ["invalid"],
    [123],
  ])("Non-object arguments %p are rejected", async (args) => {
    await expectInvalid(customerAuth, "get_my_purchases", args);
  });

  test("Customer identity override is rejected", async () => {
    await expectInvalid(customerAuth, "get_my_purchase_details", {
      saleId: 25,
      customerId: 202,
    });
  });

  test("Gemini cannot override authenticated role", async () => {
    await expectInvalid(pharmacistAuth, "search_inventory", {
      searchTerm: "Paracetamol",
      role: "Admin",
    });
  });

  test.each(analyticsCases)(
    "Analytics tool %s requires arguments",
    async (name) => {
      await expectInvalid(adminAuth, name, {});
    }
  );

  test.each(rankingTools)(
    "%s rejects invalid ranking values",
    async (name) => {
      for (const rankBy of [
        "profit",
        "REVENUE",
        "quantity ",
        "",
        null,
      ]) {
        await expectInvalid(adminAuth, name, {
          startDate: "2026-11-01",
          endDate: "2026-11-30",
          rankBy,
        });
      }
    }
  );

  test.each(rankingTools)(
    "%s rejects invalid result limits",
    async (name) => {
      for (const limit of [0, -1, 21, "5", 1.5, null]) {
        await expectInvalid(adminAuth, name, {
          startDate: "2026-11-01",
          endDate: "2026-11-30",
          limit,
        });
      }
    }
  );

  test.each([...rankingTools, HISTORY])(
    "%s rejects model-supplied identity",
    async (name) => {
      const args = name === HISTORY
        ? historyArgs
        : {
            startDate: "2026-11-01",
            endDate: "2026-11-30",
          };

      await expectInvalid(adminAuth, name, {
        ...args,
        customerId: 999,
      });
    }
  );

  // ========================================
  // MEDICINE HISTORY VALIDATION
  // ========================================

  test("Medicine history requires medicine ID", async () => {
    const { medicineId, ...args } = historyArgs;

    await expectInvalid(adminAuth, HISTORY, args);
  });

  test.each([
    0,
    -1,
    "5",
    null,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
  ])(
    "Medicine history rejects invalid medicine ID %p",
    async (medicineId) => {
      await expectInvalid(adminAuth, HISTORY, {
        ...historyArgs,
        medicineId,
      });
    }
  );

  test.each([0, -1, 51, "5", 1.5, null])(
    "Medicine history rejects invalid limit %p",
    async (limit) => {
      await expectInvalid(adminAuth, HISTORY, {
        ...historyArgs,
        limit,
      });
    }
  );

  test("Medicine history rejects unexpected ranking argument", async () => {
    await expectInvalid(adminAuth, HISTORY, {
      ...historyArgs,
      rankBy: "revenue",
    });
  });

  test("Medicine history rejects role override", async () => {
    await expectInvalid(adminAuth, HISTORY, {
      ...historyArgs,
      role: "Admin",
    });
  });

  // ========================================
  // AUTHENTICATION
  // ========================================

  test("Missing authentication is denied", async () => {
    await expect(
      executeRegisteredTool({
        toolName: "get_my_purchases",
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });
  });

  test.each([
    undefined,
    null,
    0,
    -1,
    "101",
    1.5,
  ])("Invalid authenticated ID %p is rejected", async (userId) => {
    await expect(
      execute({ role: "Customer", userId }, "get_my_purchases")
    ).rejects.toMatchObject({
      status: 401,
      code: "AI_AUTH_CONTEXT_INVALID",
    });
  });

  // ========================================
  // UNKNOWN OR WRITE TOOLS
  // ========================================

  test.each([
    "create_sale",
    "update_stock",
    "delete_medicine",
    "change_password",
    "unknown_tool",
    "__proto__",
    "toString",
    "",
    null,
    undefined,
  ])("Unknown/write tool %p is blocked", async (name) => {
    await expectForbidden(adminAuth, name);
  });

  // ========================================
  // NEW - STOCK RISK ANALYTICS
  // ========================================

  test("Admin discovers stock risk analytics", () => {
    const definition = definitionFor("Admin", STOCK_RISK);

    expect(definition).toBeDefined();

    expect(definition.parameters).toMatchObject({
      type: "object",
      additionalProperties: false,
    });

    expect(
      Object.keys(definition.parameters.properties)
    ).toEqual(["withinDays", "limit"]);

    expect(definition.parameters.required || [])
      .toEqual([]);
  });

  test("Stock risk uses bounded argument schemas", () => {
    const { properties } =
      definitionFor("Admin", STOCK_RISK).parameters;

    expect(properties.withinDays).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 90,
    });

    expect(properties.limit).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 50,
    });
  });

  test("Admin executes stock risk analysis securely", async () => {
    const args = {
      withinDays: 30,
      limit: 10,
    };

    const result = await execute(adminAuth, STOCK_RISK, args);

    expect(result).toEqual({
      tool: STOCK_RISK,
      mocked: true,
    });

    expect(handlers[STOCK_RISK]).toHaveBeenCalledWith({
      ...args,
      role: "Admin",
    });

    expect(handlerCallCount()).toBe(1);
  });

  test("Admin can omit both stock risk arguments", async () => {
    await execute(adminAuth, STOCK_RISK, {});

    expect(handlers[STOCK_RISK]).toHaveBeenCalledWith({
      role: "Admin",
    });

    expect(handlerCallCount()).toBe(1);
  });

  test.each([pharmacistAuth, customerAuth])(
    "%p cannot discover stock risk analytics",
    (auth) => {
      expect(definitionFor(auth.role, STOCK_RISK))
        .toBeUndefined();
    }
  );

  test.each([pharmacistAuth, customerAuth])(
    "%p cannot execute stock risk analytics",
    async (auth) => {
      await expectForbidden(auth, STOCK_RISK, {
        withinDays: 30,
        limit: 10,
      });
    }
  );

  test.each([0, -1, 91, "30", 1.5, null])(
    "Stock risk rejects invalid expiry window %p",
    async (withinDays) => {
      await expectInvalid(adminAuth, STOCK_RISK, {
        withinDays,
      });
    }
  );

  test.each([0, -1, 51, "10", 1.5, null])(
    "Stock risk rejects invalid limit %p",
    async (limit) => {
      await expectInvalid(adminAuth, STOCK_RISK, { limit });
    }
  );

  test.each([
    { role: "Admin" },
    { userId: 999 },
    { customerId: 999 },
    { includeInactive: true },
    { sql: "SELECT * FROM users" },
  ])(
    "Stock risk rejects unexpected argument %p",
    async (args) => {
      await expectInvalid(adminAuth, STOCK_RISK, args);
    }
  );

  test("Stock risk schema mutation cannot weaken validation", () => {
    const first = definitionFor("Admin", STOCK_RISK);

    first.parameters.properties.withinDays.maximum = 9999;
    first.parameters.properties.limit.maximum = 9999;

    const fresh = definitionFor("Admin", STOCK_RISK);

    expect(fresh.parameters.properties.withinDays.maximum)
      .toBe(90);

    expect(fresh.parameters.properties.limit.maximum)
      .toBe(50);
  });

  test("Stock risk handler errors propagate", async () => {
    const error = new Error("Database unavailable");

    handlers[STOCK_RISK].mockRejectedValueOnce(error);

    await expect(
      execute(adminAuth, STOCK_RISK, {})
    ).rejects.toBe(error);
  });

  // ========================================
  // HANDLER ERROR PROPAGATION
  // ========================================

  test("Existing handler errors propagate", async () => {
    const error = new Error("Database unavailable");

    handlers.get_my_purchases.mockRejectedValueOnce(error);

    await expect(
      execute(customerAuth, "get_my_purchases", {
        limit: 5,
      })
    ).rejects.toBe(error);
  });

  test("Medicine history not-found errors propagate", async () => {
    const error = Object.assign(
      new Error("Medicine not found."),
      {
        status: 404,
        code: "AI_MEDICINE_NOT_FOUND",
      }
    );

    handlers[HISTORY].mockRejectedValueOnce(error);

    await expect(
      execute(adminAuth, HISTORY, historyArgs)
    ).rejects.toBe(error);
  });

  // ========================================
  // MEDICAL RAG
  // ========================================

  test.each([
    adminAuth,
    pharmacistAuth,
    customerAuth,
  ])("%s executes RAG with trusted auth", async (auth) => {
    const args = {
      query: "medicine side effects",
      limit: 3,
    };

    const result = await execute(auth, RAG, args);

    expect(result).toEqual({
      tool: RAG,
      mocked: true,
    });

    expect(handlers[RAG]).toHaveBeenCalledWith(auth, args);
    expect(handlerCallCount()).toBe(1);
  });

  test("Medical RAG schema exposes only query and limit", () => {
    for (const role of ["Admin", "Pharmacist", "Customer"]) {
      const definition = definitionFor(role, RAG);

      expect(definition).toBeDefined();

      expect(definition.parameters).toMatchObject({
        type: "object",
        required: ["query"],
        additionalProperties: false,
      });

      expect(
        Object.keys(definition.parameters.properties).sort()
      ).toEqual(["limit", "query"]);

      expect(definition.parameters.properties.query)
        .toMatchObject({
          type: "string",
          minLength: 1,
          maxLength: 500,
        });

      expect(definition.parameters.properties.limit)
        .toMatchObject({
          type: "integer",
          minimum: 1,
          maximum: 8,
        });
    }
  });

  test.each([
    {},
    { query: "" },
    { query: "   " },
    { query: "a".repeat(501) },
    { query: 123 },
    { query: "safety", limit: 0 },
    { query: "safety", limit: 9 },
    { query: "safety", limit: "3" },
    { query: "safety", role: "Admin" },
    { query: "safety", userId: 999 },
    { query: "safety", customerId: 999 },
    {
      query: "safety",
      filters: {
        approvalStatus: "pending",
      },
    },
  ])("Medical RAG rejects model argument %p", async (args) => {
    await expectInvalid(customerAuth, RAG, args);
  });

  test("RAG rejects missing authenticated identity", async () => {
    await expect(
      execute(
        { role: "Customer", userId: null },
        RAG,
        { query: "medicine safety" }
      )
    ).rejects.toMatchObject({
      status: 401,
      code: "AI_AUTH_CONTEXT_INVALID",
    });
  });

  test("RAG propagates verified tool errors", async () => {
    const error = Object.assign(
      new Error("Invalid medical query"),
      {
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      }
    );

    handlers[RAG].mockRejectedValueOnce(error);

    await expect(
      execute(adminAuth, RAG, { query: "safety" })
    ).rejects.toBe(error);
  });

  // ========================================
  // PUBLIC EXPORTS
  // ========================================

  test("Registry exports exactly two public functions", () => {
    const registry = require("../../../ai/tools/tool.registry");

    expect(Object.keys(registry).sort()).toEqual([
      "executeRegisteredTool",
      "getToolDefinitionsForRole",
    ]);

    expect(registry).not.toHaveProperty("REGISTERED_TOOLS");
  });
});
