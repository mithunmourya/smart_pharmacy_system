
"use strict";

// ==================================================
// PHASE 5/6/7 - COMPLETE AI TOOL FLOW TESTS
//
// Real components:
// - Chat orchestrator
// - Gemini key manager
// - Gemini adapter
// - Secure tool executor
// - Secure tool registry
//
// Mocked components:
// - Gemini model
// - Pharmacy and analytics handlers
// - MongoDB chat service
//
// No real database or external API calls.
// ==================================================

// ==================================================
// 1. MOCK TOOL IMPLEMENTATIONS
// ==================================================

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

// ==================================================
// 2. IMPORT REAL AI COMPONENTS
// ==================================================

const {
  createChatOrchestrator,
} = require("../../../ai/services/chat.orchestrator");

const {
  createGeminiKeyManager,
} = require("../../../ai/services/gemini.keyManager");

const {
  createGeminiAdapter,
} = require("../../../ai/services/gemini.adapter");

// ==================================================
// 3. IMPORT MOCKED HANDLERS
// ==================================================

const {
  getMyPurchases,
} = require("../../../ai/tools/sales.my-purchases.tool");

const {
  getInventorySummary,
} = require("../../../ai/tools/inventory.summary.tool");

const {
  getLowStockMedicines,
} = require("../../../ai/tools/inventory.lowstock.tool");

const {
  getSalesTrends,
} = require("../../../ai/tools/sales.trends.tool");

const {
  getTopSellingMedicines,
} = require("../../../ai/tools/sales.top-medicines.tool");

const {
  getSalesByManufacturer,
} = require("../../../ai/tools/sales.manufacturer.tool");

const {
  getMedicineSalesHistory,
} = require("../../../ai/tools/sales.medicine-history.tool");

const {
  getStockRiskAnalysis,
} = require("../../../ai/tools/inventory.stock-risk.tool");

// ==================================================
// 4. TEST CONSTANTS
// ==================================================

const CONVERSATION_ID =
  "507f1f77bcf86cd799439011";

const REQUEST_ID =
  "6d3ecf33-1f34-4e35-a996-88c3a8088231";

const USERS = {
  Admin: {
    role: "Admin",
    userId: 1,
  },

  Pharmacist: {
    role: "Pharmacist",
    userId: 2,
  },

  Customer: {
    role: "Customer",
    userId: 101,
  },
};

const CREDENTIALS = [
  {
    slot: 1,
    projectId: "mock-project-1",
    apiKey: "mock-key-1",
  },
  {
    slot: 2,
    projectId: "mock-project-2",
    apiKey: "mock-key-2",
  },
];

const HISTORY_TOOL =
  "get_medicine_sales_history";

const HISTORY_ARGS = {
  medicineId: 5,
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  limit: 10,
};

const STOCK_RISK_TOOL =
  "get_stock_risk_analysis";

const STOCK_RISK_ARGS = {
  withinDays: 30,
  limit: 10,
};

const ADMIN_ANALYTICS = [
  "get_sales_summary",
  "get_sales_trends",
  "get_top_selling_medicines",
  "get_sales_by_manufacturer",
  HISTORY_TOOL,
  STOCK_RISK_TOOL,
];

// ==================================================
// 5. MODEL RESPONSE HELPERS
// ==================================================

function toolCall(name, args = {}, id = "call_1") {
  return {
    id,
    name,
    args,
  };
}

function toolResponse(call) {
  return {
    content: "",
    tool_calls: [call],
  };
}

function textResponse(text) {
  return {
    text,
    tool_calls: [],
  };
}

function boundToolNames(harness) {
  return harness.model.bindTools
    .mock.calls[0][0]
    .map((tool) => tool.function.name);
}

function getForwardedToolResult(harness) {
  const secondInput =
    harness.invoke.mock.calls[1][0];

  expect(secondInput).toHaveLength(4);

  expect(secondInput[3].tool_call_id)
    .toBe("call_1");

  return JSON.parse(secondInput[3].content);
}

// ==================================================
// 6. APPLICATION TEST HARNESS
// ==================================================

function createHarness() {
  const invoke = jest.fn();

  const boundModel = {
    invoke,
  };

  const model = {
    invoke: jest.fn(),
    bindTools: jest.fn(() => boundModel),
  };

  const createModel = jest.fn(
    async () => model
  );

  const makeToolMessage = jest.fn(
    async (result) => ({
      type: "tool",
      ...result,
    })
  );

  const adapter = createGeminiAdapter({
    modelName: "mock-gemini-model",
    createModel,
    makeToolMessage,
    timeoutMs: 2000,
  });

  const keyManager = createGeminiKeyManager({
    credentials: CREDENTIALS,
    generateText: adapter.generateText,
    maxAttempts: 2,
    rateLimitCooldownMs: 1000,
    outageCooldownMs: 1000,
  });

  const userMessage = {
    sender: "user",
    sequence: 3,
    conversationId: CONVERSATION_ID,
    content: "Show my recent purchases",
  };

  const chatService = {
    beginMessageRequest: jest.fn(
      async () => ({
        state: "started",
        memoryVersion: 1,
        userMessage,
      })
    ),

    getRecentContextMessages: jest.fn(
      async () => []
    ),

    completeMessageRequest: jest.fn(
      async ({ content }) => ({
        userMessage,

        assistantMessage: {
          sender: "assistant",
          sequence: 4,
          conversationId: CONVERSATION_ID,
          content,
        },
      })
    ),

    failMessageRequest: jest.fn(
      async () => undefined
    ),
  };

  let currentContent =
    "Show my recent purchases";

  const orchestrator = createChatOrchestrator({
    chatService,
    keyManager,
    enablePharmacyTools: true,

    makeMessages: ({ role }) => [
      {
        role: "system",
        content: `Authenticated role: ${role}`,
      },
      {
        role: "user",
        content: currentContent,
      },
    ],
  });

  function send(role = "Customer", overrides = {}) {
    currentContent =
      overrides.content ??
      "Show my recent purchases";

    userMessage.content = currentContent;

    return orchestrator.sendMessage({
      user: USERS[role],
      conversationId: CONVERSATION_ID,
      clientRequestId: REQUEST_ID,
      content: currentContent,
      ...overrides,
    });
  }

  return {
    adapter,
    keyManager,
    orchestrator,
    chatService,
    model,
    invoke,
    createModel,
    makeToolMessage,
    send,
  };
}

// ==================================================
// 7. COMPLETE FLOW TESTS
// ==================================================

describe("Phase 5/6/7 - Complete AI Tool Flow", () => {
  beforeEach(() => {
    jest.resetAllMocks();

    getMyPurchases.mockResolvedValue({
      tool: "get_my_purchases",
      count: 1,
      hasMore: false,

      purchases: [
        {
          saleId: 25,
          totalAmount: "145.50",
        },
      ],
    });

    getInventorySummary.mockResolvedValue({
      tool: "get_inventory_summary",
      totalMedicines: 12,
    });

    getLowStockMedicines.mockResolvedValue({
      tool: "get_low_stock_medicines",
      count: 2,
      medicines: [],
    });

    getSalesTrends.mockResolvedValue({
      tool: "get_sales_trends",

      period: {
        startDate: "2026-11-01",
        endDate: "2026-11-03",
      },

      summary: {
        saleCount: 3,
        grossSalesAmount: "200.00",
      },

      days: [],
    });

    getTopSellingMedicines.mockResolvedValue({
      tool: "get_top_selling_medicines",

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
    });

    getSalesByManufacturer.mockResolvedValue({
      tool: "get_sales_by_manufacturer",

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
    });

    getMedicineSalesHistory.mockResolvedValue({
      tool: HISTORY_TOOL,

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
        count: 2,
        limit: 10,
        hasMore: false,
        order: "newest_first",

        days: [
          {
            date: "2026-11-12",
            saleCount: 1,
            unitsSold: 4,
            grossSalesAmount: "80.25",
          },
          {
            date: "2026-11-10",
            saleCount: 2,
            unitsSold: 3,
            grossSalesAmount: "30.25",
          },
        ],
      },
    });
  });

  // ============================================
  // CUSTOMER PURCHASE FLOW
  // ============================================

  test("Customer purchase request completes through all AI components", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall("get_my_purchases", { limit: 2 })
        )
      )
      .mockResolvedValueOnce(
        textResponse("You have one recent purchase.")
      );

    const response = await h.send();

    expect(response.status).toBe(201);

    expect(response.data.assistantMessage.content)
      .toBe("You have one recent purchase.");

    expect(getMyPurchases).toHaveBeenCalledTimes(1);

    expect(getMyPurchases).toHaveBeenCalledWith(
      {
        role: "Customer",
        userId: 101,
      },
      {
        limit: 2,
      }
    );

    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(h.createModel).toHaveBeenCalledTimes(1);

    expect(boundToolNames(h)).toEqual([
      "search_public_medicines",
      "check_public_availability",
      "get_my_purchases",
      "get_my_purchase_details",
      "search_verified_medical_knowledge",
    ]);

    const toolResult = getForwardedToolResult(h);

    expect(toolResult.purchases[0].saleId).toBe(25);

    const saved =
      h.chatService.completeMessageRequest.mock.calls[0][0];

    expect(saved.content)
      .toBe("You have one recent purchase.");

    expect(saved.content).not.toContain('"saleId"');

    expect(h.chatService.failMessageRequest)
      .not.toHaveBeenCalled();
  });

  // ============================================
  // ADMIN INVENTORY FLOW
  // ============================================

  test("Admin can execute authorized inventory summary", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall("get_inventory_summary")
        )
      )
      .mockResolvedValueOnce(
        textResponse("There are 12 medicines.")
      );

    const response = await h.send("Admin");

    expect(response.status).toBe(201);

    expect(getInventorySummary).toHaveBeenCalledWith({
      role: "Admin",
    });

    expect(getMyPurchases).not.toHaveBeenCalled();

    const names = boundToolNames(h);

    expect(names).toHaveLength(18);

    expect(names).toEqual(
      expect.arrayContaining(ADMIN_ANALYTICS)
    );

    expect(names).toContain("get_inventory_summary");
    expect(names).toContain("search_verified_medical_knowledge");

    expect(names).not.toContain("get_my_purchases");
    expect(names).not.toContain("get_my_purchase_details");
  });

  // ============================================
  // PHARMACIST INVENTORY FLOW
  // ============================================

  test("Pharmacist can execute authorized low-stock tool", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall("get_low_stock_medicines", { limit: 5 })
        )
      )
      .mockResolvedValueOnce(
        textResponse("Two medicines need restocking.")
      );

    const response = await h.send("Pharmacist");

    expect(response.status).toBe(201);

    expect(getLowStockMedicines).toHaveBeenCalledWith({
      role: "Pharmacist",
      limit: 5,
    });

    expect(getMyPurchases).not.toHaveBeenCalled();

    const names = boundToolNames(h);

    expect(names).toHaveLength(12);

    for (const name of ADMIN_ANALYTICS) {
      expect(names).not.toContain(name);
    }

    expect(names).toContain("get_low_stock_medicines");
    expect(names).toContain("search_verified_medical_knowledge");

    expect(names).not.toContain("get_my_purchases");
    expect(names).not.toContain("get_my_purchase_details");
  });

  // ============================================
  // CUSTOMER PERMISSION ENFORCEMENT
  // ============================================

  test("Customer cannot execute internal inventory tool", async () => {
    const h = createHarness();

    h.invoke.mockResolvedValueOnce(
      toolResponse(
        toolCall("get_inventory_summary")
      )
    );

    await expect(h.send("Customer")).rejects.toMatchObject({
      status: 503,
      code: "AI_SERVICE_UNAVAILABLE",
    });

    expect(getInventorySummary).not.toHaveBeenCalled();

    expect(h.chatService.completeMessageRequest)
      .not.toHaveBeenCalled();

    expect(h.chatService.failMessageRequest)
      .toHaveBeenCalledTimes(1);
  });

  // ============================================
  // PURCHASE OWNERSHIP ENFORCEMENT
  // ============================================

  test("Customer cannot override purchase ownership through Gemini arguments", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall("get_my_purchases", {
            limit: 2,
            customerId: 999,
          })
        )
      )
      .mockResolvedValueOnce(
        textResponse("The purchase request was invalid.")
      );

    const response = await h.send();

    expect(response.status).toBe(201);
    expect(getMyPurchases).not.toHaveBeenCalled();

    const toolResult = getForwardedToolResult(h);

    expect(toolResult).toMatchObject({
      error: {
        code: "AI_TOOL_INVALID_ARGUMENTS",
      },
    });
  });

  // ============================================
  // COMPLETED REQUEST IDEMPOTENCY
  // ============================================

  test("Completed duplicate never executes Gemini or pharmacy tools", async () => {
    const h = createHarness();

    h.chatService.beginMessageRequest.mockResolvedValueOnce({
      state: "completed",

      userMessage: {
        sender: "user",
        content: "Hello",
      },

      assistantMessage: {
        sender: "assistant",
        content: "Saved reply",
      },
    });

    const response = await h.send();

    expect(response.status).toBe(200);
    expect(response.data.state).toBe("completed");

    expect(h.createModel).not.toHaveBeenCalled();
    expect(getMyPurchases).not.toHaveBeenCalled();
    expect(getMedicineSalesHistory).not.toHaveBeenCalled();
    expect(getStockRiskAnalysis).not.toHaveBeenCalled();

    expect(h.chatService.completeMessageRequest)
      .not.toHaveBeenCalled();
  });

  // ============================================
  // GEMINI KEY FALLBACK
  // ============================================

  test("Gemini can rotate keys before any pharmacy tool executes", async () => {
    const h = createHarness();

    h.invoke
      .mockRejectedValueOnce(
        Object.assign(
          new Error("Mock Gemini quota exceeded"),
          {
            status: 429,
            code: "RESOURCE_EXHAUSTED",
          }
        )
      )
      .mockResolvedValueOnce(
        textResponse("Fallback provider succeeded.")
      );

    const response = await h.send();

    expect(response.status).toBe(201);

    expect(response.data.assistantMessage.content)
      .toBe("Fallback provider succeeded.");

    expect(h.createModel).toHaveBeenCalledTimes(2);

    expect(h.createModel.mock.calls[0][0].apiKey)
      .toBe("mock-key-1");

    expect(h.createModel.mock.calls[1][0].apiKey)
      .toBe("mock-key-2");

    expect(getMyPurchases).not.toHaveBeenCalled();
  });

  // ============================================
  // NEVER REPLAY EXECUTED TOOLS
  // ============================================

  test("Provider failure after a tool executes never rotates Gemini keys", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall("get_my_purchases", { limit: 2 })
        )
      )
      .mockRejectedValueOnce(
        Object.assign(
          new Error("Mock provider unavailable"),
          {
            status: 503,
            code: "UNAVAILABLE",
          }
        )
      );

    await expect(h.send()).rejects.toMatchObject({
      status: 503,
      code: "AI_SERVICE_UNAVAILABLE",
    });

    expect(getMyPurchases).toHaveBeenCalledTimes(1);
    expect(h.createModel).toHaveBeenCalledTimes(1);

    expect(h.chatService.completeMessageRequest)
      .not.toHaveBeenCalled();

    expect(h.chatService.failMessageRequest)
      .toHaveBeenCalledTimes(1);
  });

  // ============================================
  // ADMIN SALES TRENDS FLOW
  // ============================================

  test("Admin executes sales trends through Gemini and secure registry", async () => {
    const h = createHarness();

    const args = {
      startDate: "2026-11-01",
      endDate: "2026-11-03",
    };

    const finalAnswer =
      "Three sales generated 200.00 in gross sales.";

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall("get_sales_trends", args)
        )
      )
      .mockResolvedValueOnce(
        textResponse(finalAnswer)
      );

    const response = await h.send("Admin", {
      content: "Show daily sales trends.",
    });

    expect(response.status).toBe(201);
    expect(getSalesTrends).toHaveBeenCalledTimes(1);

    expect(getSalesTrends).toHaveBeenCalledWith({
      ...args,
      role: "Admin",
    });

    expect(response.data.assistantMessage.content)
      .toBe(finalAnswer);

    expect(h.invoke).toHaveBeenCalledTimes(2);

    const names = boundToolNames(h);

    expect(names).toContain("get_sales_trends");
    expect(names).toHaveLength(18);

    expect(h.chatService.completeMessageRequest)
      .toHaveBeenCalledTimes(1);

    expect(h.chatService.failMessageRequest)
      .not.toHaveBeenCalled();
  });

  // ============================================
  // ADMIN TOP-SELLING MEDICINES FLOW
  // ============================================

  test("Admin executes top-selling medicines through Gemini and secure registry", async () => {
    const h = createHarness();

    const args = {
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      rankBy: "revenue",
      limit: 5,
    };

    const finalAnswer =
      "Demo Tablet A is the top-selling medicine.";

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall("get_top_selling_medicines", args)
        )
      )
      .mockResolvedValueOnce(
        textResponse(finalAnswer)
      );

    const response = await h.send("Admin", {
      content: "Show the top medicines by sales revenue.",
    });

    expect(response.status).toBe(201);
    expect(getTopSellingMedicines).toHaveBeenCalledTimes(1);

    expect(getTopSellingMedicines).toHaveBeenCalledWith({
      ...args,
      role: "Admin",
    });

    expect(response.data.assistantMessage.content)
      .toBe(finalAnswer);

    expect(h.invoke).toHaveBeenCalledTimes(2);

    const names = boundToolNames(h);

    expect(names).toHaveLength(18);
    expect(names).toContain("get_top_selling_medicines");
    expect(names).not.toContain("get_my_purchases");

    expect(getForwardedToolResult(h)).toMatchObject({
      tool: "get_top_selling_medicines",
      count: 1,

      medicines: [
        {
          medicineId: 5,
          medicineName: "Demo Tablet A",
          grossSalesAmount: "150.25",
        },
      ],
    });

    const saved =
      h.chatService.completeMessageRequest.mock.calls[0][0];

    expect(saved.content).toBe(finalAnswer);
    expect(saved.content).not.toContain('"medicineId"');

    expect(h.chatService.failMessageRequest)
      .not.toHaveBeenCalled();
  });

  // ============================================
  // ADMIN MANUFACTURER SALES FLOW
  // ============================================

  test("Admin executes manufacturer sales analytics through Gemini and registry", async () => {
    const h = createHarness();

    const args = {
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      rankBy: "revenue",
      limit: 5,
    };

    const finalAnswer =
      "Demo Health Labs generated 420.70 in gross sales.";

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall("get_sales_by_manufacturer", args)
        )
      )
      .mockResolvedValueOnce(
        textResponse(finalAnswer)
      );

    const response = await h.send("Admin", {
      content: "Rank manufacturers by sales revenue for November.",
    });

    expect(response.status).toBe(201);
    expect(getSalesByManufacturer).toHaveBeenCalledTimes(1);

    expect(getSalesByManufacturer).toHaveBeenCalledWith({
      ...args,
      role: "Admin",
    });

    expect(response.data.assistantMessage.content)
      .toBe(finalAnswer);

    expect(h.invoke).toHaveBeenCalledTimes(2);

    const names = boundToolNames(h);

    expect(names).toHaveLength(18);
    expect(names).toContain("get_sales_by_manufacturer");
    expect(names).not.toContain("get_my_purchases");

    expect(getForwardedToolResult(h)).toMatchObject({
      tool: "get_sales_by_manufacturer",
      count: 1,

      manufacturers: [
        {
          manufacturerId: 11,
          manufacturerName: "Demo Health Labs",
          unitsSold: 25,
          grossSalesAmount: "420.70",
        },
      ],
    });

    const saved =
      h.chatService.completeMessageRequest.mock.calls[0][0];

    expect(saved.content).toBe(finalAnswer);
    expect(saved.content).not.toContain('"manufacturerId"');

    expect(h.chatService.failMessageRequest)
      .not.toHaveBeenCalled();
  });

  // ============================================
  // MANUFACTURER ANALYTICS ROLE ISOLATION
  // ============================================

  test.each(["Pharmacist", "Customer"])(
    "%s cannot discover manufacturer sales analytics",
    async (role) => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce(
        textResponse("No analytics requested.")
      );

      const response = await h.send(role, {
        content: "Show manufacturer sales analytics.",
      });

      expect(response.status).toBe(201);

      expect(boundToolNames(h))
        .not.toContain("get_sales_by_manufacturer");

      expect(getSalesByManufacturer)
        .not.toHaveBeenCalled();
    }
  );

  // ============================================
  // ADMIN MEDICINE SALES HISTORY FLOW
  // ============================================

  test("Admin executes medicine sales history through Gemini and registry", async () => {
    const h = createHarness();

    const finalAnswer =
      "Demo Tablet A sold 7 units across 3 sales, " +
      "generating 110.50 in gross sales.";

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall(HISTORY_TOOL, HISTORY_ARGS)
        )
      )
      .mockResolvedValueOnce(
        textResponse(finalAnswer)
      );

    const response = await h.send("Admin", {
      content: "Show November sales history for medicine 5.",
    });

    expect(response.status).toBe(201);
    expect(getMedicineSalesHistory).toHaveBeenCalledTimes(1);

    expect(getMedicineSalesHistory).toHaveBeenCalledWith({
      ...HISTORY_ARGS,
      role: "Admin",
    });

    expect(response.data.assistantMessage.content)
      .toBe(finalAnswer);

    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(h.createModel).toHaveBeenCalledTimes(1);

    const names = boundToolNames(h);

    expect(names).toHaveLength(18);
    expect(names).toContain(HISTORY_TOOL);
    expect(names).not.toContain("get_my_purchases");

    const toolResult = getForwardedToolResult(h);

    expect(toolResult).toMatchObject({
      tool: HISTORY_TOOL,

      medicine: {
        medicineId: 5,
        medicineName: "Demo Tablet A",
      },

      summary: {
        saleCount: 3,
        totalUnitsSold: 7,
        grossSalesAmount: "110.50",
      },

      history: {
        count: 2,
        hasMore: false,
        order: "newest_first",
      },
    });

    expect(toolResult.history.days).toHaveLength(2);

    expect(
      toolResult.history.days.map((day) => day.date)
    ).toEqual([
      "2026-11-12",
      "2026-11-10",
    ]);

    expect(h.chatService.completeMessageRequest)
      .toHaveBeenCalledTimes(1);

    const saved =
      h.chatService.completeMessageRequest.mock.calls[0][0];

    expect(saved.content).toBe(finalAnswer);
    expect(saved.content).not.toContain('"medicineId"');

    expect(h.chatService.failMessageRequest)
      .not.toHaveBeenCalled();
  });

  // ============================================
  // MEDICINE HISTORY ROLE DISCOVERY
  // ============================================

  test.each(["Pharmacist", "Customer"])(
    "%s cannot discover medicine sales history",
    async (role) => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce(
        textResponse("Medicine sales analytics are unavailable.")
      );

      const response = await h.send(role, {
        content: "Show sales history for medicine 5.",
      });

      expect(response.status).toBe(201);

      const names = boundToolNames(h);

      expect(names).not.toContain(HISTORY_TOOL);
      expect(names).toHaveLength(
        role === "Pharmacist" ? 12 : 5
      );

      expect(getMedicineSalesHistory)
        .not.toHaveBeenCalled();
    }
  );

  // ============================================
  // MEDICINE HISTORY EXECUTION SECURITY
  // ============================================

  test.each(["Pharmacist", "Customer"])(
    "%s cannot force execution of medicine sales history",
    async (role) => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce(
        toolResponse(
          toolCall(HISTORY_TOOL, HISTORY_ARGS)
        )
      );

      await expect(
        h.send(role, {
          content: "Execute the medicine sales history tool.",
        })
      ).rejects.toMatchObject({
        status: 503,
        code: "AI_SERVICE_UNAVAILABLE",
      });

      expect(getMedicineSalesHistory)
        .not.toHaveBeenCalled();

      expect(h.chatService.completeMessageRequest)
        .not.toHaveBeenCalled();

      expect(h.chatService.failMessageRequest)
        .toHaveBeenCalledTimes(1);
    }
  );

  // ============================================
  // MEDICINE HISTORY ARGUMENT SECURITY
  // ============================================

  test("Admin tool arguments cannot override authenticated identity", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall(HISTORY_TOOL, {
            ...HISTORY_ARGS,
            customerId: 999,
          })
        )
      )
      .mockResolvedValueOnce(
        textResponse("The medicine sales request was invalid.")
      );

    const response = await h.send("Admin");

    expect(response.status).toBe(201);
    expect(getMedicineSalesHistory).not.toHaveBeenCalled();

    expect(getForwardedToolResult(h)).toMatchObject({
      error: {
        code: "AI_TOOL_INVALID_ARGUMENTS",
      },
    });
  });

  // ============================================
  // MEDICINE HISTORY RETRY SAFETY
  // ============================================

  test("Provider failure after medicine history execution never replays the tool", async () => {
    const h = createHarness();

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall(HISTORY_TOOL, HISTORY_ARGS)
        )
      )
      .mockRejectedValueOnce(
        Object.assign(
          new Error("Mock provider unavailable"),
          {
            status: 503,
            code: "UNAVAILABLE",
          }
        )
      );

    await expect(h.send("Admin")).rejects.toMatchObject({
      status: 503,
      code: "AI_SERVICE_UNAVAILABLE",
    });

    expect(getMedicineSalesHistory).toHaveBeenCalledTimes(1);
    expect(h.createModel).toHaveBeenCalledTimes(1);

    expect(h.chatService.completeMessageRequest)
      .not.toHaveBeenCalled();

    expect(h.chatService.failMessageRequest)
      .toHaveBeenCalledTimes(1);
  });

  // ============================================
  // NEW - ADMIN STOCK RISK ANALYTICS FLOW
  // ============================================

  test("Admin executes stock risk analysis through Gemini and registry", async () => {
    const h = createHarness();

    const expectedResult = {
      tool: STOCK_RISK_TOOL,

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

    getStockRiskAnalysis.mockResolvedValueOnce(
      expectedResult
    );

    const finalAnswer =
      "Two medicines require attention. " +
      "One medicine is out of stock.";

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall(STOCK_RISK_TOOL, STOCK_RISK_ARGS)
        )
      )
      .mockResolvedValueOnce(
        textResponse(finalAnswer)
      );

    const response = await h.send("Admin", {
      content:
        "Analyze current stock risks and batches " +
        "expiring within 30 days.",
    });

    expect(response.status).toBe(201);
    expect(getStockRiskAnalysis).toHaveBeenCalledTimes(1);

    expect(getStockRiskAnalysis).toHaveBeenCalledWith({
      ...STOCK_RISK_ARGS,
      role: "Admin",
    });

    expect(response.data.assistantMessage.content)
      .toBe(finalAnswer);

    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(h.createModel).toHaveBeenCalledTimes(1);

    const names = boundToolNames(h);

    expect(names).toHaveLength(18);
    expect(names).toContain(STOCK_RISK_TOOL);

    expect(names).toEqual(
      expect.arrayContaining(ADMIN_ANALYTICS)
    );

    expect(names).not.toContain("get_my_purchases");

    expect(getForwardedToolResult(h))
      .toEqual(expectedResult);

    expect(h.chatService.completeMessageRequest)
      .toHaveBeenCalledTimes(1);

    const saved =
      h.chatService.completeMessageRequest.mock.calls[0][0];

    expect(saved.content).toBe(finalAnswer);
    expect(saved.content).not.toContain('"medicineId"');

    expect(h.chatService.failMessageRequest)
      .not.toHaveBeenCalled();
  });

  // ============================================
  // STOCK RISK OPTIONAL ARGUMENTS
  // ============================================

  test("Admin can execute stock risk analysis without arguments", async () => {
    const h = createHarness();

    getStockRiskAnalysis.mockResolvedValueOnce({
      tool: STOCK_RISK_TOOL,

      asOfDate: "2026-12-01",
      dateBasis: "database_session_date",

      withinDays: 10,

      summary: {
        totalMedicines: 0,
        atRiskMedicines: 0,
        outOfStockMedicines: 0,
        lowStockMedicines: 0,
        medicinesWithExpiringStock: 0,
        medicinesWithExpiredStock: 0,
        expiringBatches: 0,
        expiringUnits: 0,
        expiredBatches: 0,
        expiredUnits: 0,
        healthyMedicines: 0,
      },

      limit: 20,
      count: 0,
      hasMore: false,
      medicines: [],

      note: "No eligible medicine records.",
    });

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall(STOCK_RISK_TOOL, {})
        )
      )
      .mockResolvedValueOnce(
        textResponse("No inventory risks were identified.")
      );

    const response = await h.send("Admin", {
      content: "Analyze inventory risks.",
    });

    expect(response.status).toBe(201);

    expect(getStockRiskAnalysis).toHaveBeenCalledWith({
      role: "Admin",
    });

    expect(getStockRiskAnalysis).toHaveBeenCalledTimes(1);
  });

  // ============================================
  // STOCK RISK ROLE DISCOVERY
  // ============================================

  test.each(["Pharmacist", "Customer"])(
    "%s cannot discover stock risk analysis",
    async (role) => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce(
        textResponse("Admin stock analytics are unavailable.")
      );

      const response = await h.send(role, {
        content: "Analyze stock risks.",
      });

      expect(response.status).toBe(201);

      const names = boundToolNames(h);

      expect(names).not.toContain(STOCK_RISK_TOOL);

      expect(names).toHaveLength(
        role === "Pharmacist" ? 12 : 5
      );

      expect(getStockRiskAnalysis)
        .not.toHaveBeenCalled();
    }
  );

  // ============================================
  // STOCK RISK UNAUTHORIZED EXECUTION
  // ============================================

  test.each(["Pharmacist", "Customer"])(
    "%s cannot force execution of stock risk analysis",
    async (role) => {
      const h = createHarness();

      h.invoke.mockResolvedValueOnce(
        toolResponse(
          toolCall(STOCK_RISK_TOOL, STOCK_RISK_ARGS)
        )
      );

      await expect(
        h.send(role, {
          content: "Force stock risk analytics execution.",
        })
      ).rejects.toMatchObject({
        status: 503,
        code: "AI_SERVICE_UNAVAILABLE",
      });

      expect(getStockRiskAnalysis)
        .not.toHaveBeenCalled();

      expect(h.chatService.completeMessageRequest)
        .not.toHaveBeenCalled();

      expect(h.chatService.failMessageRequest)
        .toHaveBeenCalledTimes(1);
    }
  );

  // ============================================
  // STOCK RISK ARGUMENT INJECTION
  // ============================================

  test.each([
    { userId: 999 },
    { role: "Admin" },
    { includeInactive: true },
    { withinDays: 91 },
    { limit: 51 },
  ])(
    "Stock risk rejects invalid Gemini arguments %p",
    async (extra) => {
      const h = createHarness();

      h.invoke
        .mockResolvedValueOnce(
          toolResponse(
            toolCall(STOCK_RISK_TOOL, {
              ...STOCK_RISK_ARGS,
              ...extra,
            })
          )
        )
        .mockResolvedValueOnce(
          textResponse("The stock risk request was invalid.")
        );

      const response = await h.send("Admin");

      expect(response.status).toBe(201);

      expect(getStockRiskAnalysis)
        .not.toHaveBeenCalled();

      expect(getForwardedToolResult(h)).toMatchObject({
        error: {
          code: "AI_TOOL_INVALID_ARGUMENTS",
        },
      });
    }
  );

  // ============================================
  // STOCK RISK TOOL REPLAY PROTECTION
  // ============================================

  test("Provider failure after stock risk execution never replays the tool", async () => {
    const h = createHarness();

    getStockRiskAnalysis.mockResolvedValueOnce({
      tool: STOCK_RISK_TOOL,
      count: 0,
      medicines: [],
    });

    h.invoke
      .mockResolvedValueOnce(
        toolResponse(
          toolCall(STOCK_RISK_TOOL, STOCK_RISK_ARGS)
        )
      )
      .mockRejectedValueOnce(
        Object.assign(
          new Error("Mock provider unavailable"),
          {
            status: 503,
            code: "UNAVAILABLE",
          }
        )
      );

    await expect(h.send("Admin")).rejects.toMatchObject({
      status: 503,
      code: "AI_SERVICE_UNAVAILABLE",
    });

    expect(getStockRiskAnalysis).toHaveBeenCalledTimes(1);
    expect(h.createModel).toHaveBeenCalledTimes(1);

    expect(h.chatService.completeMessageRequest)
      .not.toHaveBeenCalled();

    expect(h.chatService.failMessageRequest)
      .toHaveBeenCalledTimes(1);
  });
});
