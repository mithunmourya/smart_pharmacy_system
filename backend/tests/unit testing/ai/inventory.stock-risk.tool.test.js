
"use strict";

// =====================================================
// PHASE 7 - STOCK RISK ANALYSIS UNIT TESTS
//
// Database mocked.
// No MySQL connection.
// No Gemini API calls.
// =====================================================

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  TOOL_NAME,
  DEFAULT_WITHIN_DAYS,
  MAX_WITHIN_DAYS,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  validateArguments,
  getStockRiskAnalysis,
} = require(
  "../../../ai/tools/inventory.stock-risk.tool"
);

const ADMIN = {
  role: "Admin",
};

function summaryFixture() {
  return {
    as_of_date: "2026-12-01",

    total_medicines: "4",

    at_risk_medicines: "3",

    out_of_stock_medicines: "1",

    low_stock_medicines: "2",

    medicines_with_expiring_stock: "2",

    medicines_with_expired_stock: "1",

    total_expiring_batches: "3",

    total_expiring_units: "9",

    total_expired_batches: "1",

    total_expired_units: "6",
  };
}

function riskFixtures() {
  return [
    {
      ...summaryFixture(),

      medicine_id: 1,
      medicine_name: "Medicine A",
      manufacturer_name: "Demo Labs",

      reorder_level: "10",
      available_stock: "0",

      expiring_batches: "0",
      expiring_units: "0",

      expired_batches: "1",
      expired_units: "6",

      risk_priority: 0,
    },

    {
      ...summaryFixture(),

      medicine_id: 2,
      medicine_name: "Medicine B",
      manufacturer_name: "Demo Labs",

      reorder_level: "10",
      available_stock: "5",

      expiring_batches: "1",
      expiring_units: "3",

      expired_batches: "0",
      expired_units: "0",

      risk_priority: 1,
    },

    {
      ...summaryFixture(),

      medicine_id: 3,
      medicine_name: "Medicine C",
      manufacturer_name: "Demo Labs",

      reorder_level: "10",
      available_stock: "20",

      expiring_batches: "2",
      expiring_units: "6",

      expired_batches: "0",
      expired_units: "0",

      risk_priority: 3,
    },
  ];
}

function emptyFixture(totalMedicines = 0) {
  return {
    as_of_date: "2026-12-01",

    total_medicines: totalMedicines,

    at_risk_medicines: 0,

    out_of_stock_medicines: 0,

    low_stock_medicines: 0,

    medicines_with_expiring_stock: 0,

    medicines_with_expired_stock: 0,

    total_expiring_batches: 0,

    total_expiring_units: 0,

    total_expired_batches: 0,

    total_expired_units: 0,

    medicine_id: null,
  };
}

function execute(overrides = {}) {
  return getStockRiskAnalysis({
    ...ADMIN,
    ...overrides,
  });
}

function mockRows(rows) {
  db.execute.mockResolvedValueOnce(
    [rows]
  );
}

describe(
  "Phase 7 - Stock Risk Analysis Tool",
  () => {
    beforeEach(() => {
      jest.resetAllMocks();

      db.execute.mockResolvedValue(
        [riskFixtures()]
      );
    });

    // ==========================================
    // CONFIGURATION
    // ==========================================

    test("exports correct tool configuration", () => {
      expect(TOOL_NAME).toBe(
        "get_stock_risk_analysis"
      );

      expect(DEFAULT_WITHIN_DAYS).toBe(10);
      expect(MAX_WITHIN_DAYS).toBe(90);

      expect(DEFAULT_LIMIT).toBe(20);
      expect(MAX_LIMIT).toBe(50);
    });

    test("uses default arguments", () => {
      expect(
        validateArguments({})
      ).toEqual({
        withinDays: 10,
        limit: 20,
      });
    });

    test("accepts valid custom arguments", () => {
      expect(
        validateArguments({
          withinDays: 30,
          limit: 15,
        })
      ).toEqual({
        withinDays: 30,
        limit: 15,
      });
    });

    test("accepts minimum arguments", () => {
      expect(
        validateArguments({
          withinDays: 1,
          limit: 1,
        })
      ).toEqual({
        withinDays: 1,
        limit: 1,
      });
    });

    test("accepts maximum arguments", () => {
      expect(
        validateArguments({
          withinDays: 90,
          limit: 50,
        })
      ).toEqual({
        withinDays: 90,
        limit: 50,
      });
    });

    // ==========================================
    // SUMMARY RESULTS
    // ==========================================

    test("Admin receives complete risk summary", async () => {
      const result = await execute();

      expect(result.tool).toBe(TOOL_NAME);

      expect(result.summary).toEqual({
        totalMedicines: 4,

        atRiskMedicines: 3,

        outOfStockMedicines: 1,

        lowStockMedicines: 2,

        medicinesWithExpiringStock: 2,

        medicinesWithExpiredStock: 1,

        expiringBatches: 3,

        expiringUnits: 9,

        expiredBatches: 1,

        expiredUnits: 6,

        healthyMedicines: 1,
      });

      expect(result.count).toBe(3);
      expect(result.hasMore).toBe(false);
    });

    test("returns database reporting date", async () => {
      const result = await execute();

      expect(result.asOfDate)
        .toBe("2026-12-01");

      expect(result.dateBasis)
        .toBe("database_session_date");

      expect(result.withinDays)
        .toBe(10);
    });

    test("risk categories can overlap", async () => {
      const result = await execute();

      expect(
        result.summary.atRiskMedicines
      ).toBe(3);

      expect(
        result.summary.lowStockMedicines
      ).toBe(2);

      expect(
        result.summary.outOfStockMedicines
      ).toBe(1);

      expect(result.note).toContain(
        "Risk categories can overlap"
      );
    });

    // ==========================================
    // RISK CLASSIFICATION
    // ==========================================

    test("zero available stock is Critical", async () => {
      const result = await execute();

      expect(result.medicines[0]).toMatchObject({
        medicineId: 1,

        availableStock: 0,

        reorderLevel: 10,

        stockShortfall: 10,

        primaryRisk: "OUT_OF_STOCK",

        stockSeverity: "Critical",

        risks: [
          "OUT_OF_STOCK",
          "EXPIRED_STOCK",
        ],
      });
    });

    test("positive low stock is Warning", async () => {
      const result = await execute();

      expect(result.medicines[1]).toMatchObject({
        medicineId: 2,

        availableStock: 5,

        reorderLevel: 10,

        stockShortfall: 5,

        primaryRisk: "LOW_STOCK",

        stockSeverity: "Warning",

        risks: [
          "LOW_STOCK",
          "EXPIRING_STOCK",
        ],
      });
    });

    test("normal stock can still have expiry risk", async () => {
      const result = await execute();

      expect(result.medicines[2]).toMatchObject({
        medicineId: 3,

        availableStock: 20,

        reorderLevel: 10,

        stockShortfall: 0,

        primaryRisk: "EXPIRING_STOCK",

        stockSeverity: "Normal",

        risks: [
          "EXPIRING_STOCK",
        ],
      });
    });

    test("stock equal to reorder level is low stock", async () => {
      const rows = riskFixtures();

      rows[1].available_stock = "10";

      mockRows(rows);

      const result = await execute();

      expect(result.medicines[1])
        .toMatchObject({
          availableStock: 10,
          reorderLevel: 10,
          stockShortfall: 0,
          stockSeverity: "Warning",
          primaryRisk: "LOW_STOCK",
        });
    });

    test("expired stock is separate from available stock", async () => {
      const result = await execute();

      expect(result.medicines[0]).toMatchObject({
        availableStock: 0,

        expiredBatches: 1,

        expiredUnits: 6,
      });

      expect(result.note).toContain(
        "Expired stock is reported separately"
      );
    });

    test("expired stock is reported even with sufficient available stock", async () => {
      const rows = riskFixtures();

      rows[0].available_stock = "30";
      rows[0].risk_priority = 2;

      for (const row of rows) {
        row.out_of_stock_medicines = "0";
        row.low_stock_medicines = "1";
      }

      mockRows([
        rows[1],
        rows[0],
        rows[2],
      ]);

      const result = await execute();

      expect(result.medicines[1])
        .toMatchObject({
          primaryRisk: "EXPIRED_STOCK",

          stockSeverity: "Normal",

          availableStock: 30,

          expiredUnits: 6,

          risks: [
            "EXPIRED_STOCK",
          ],
        });
    });

    // ==========================================
    // SQL AND ELIGIBILITY
    // ==========================================

    test("uses a single read-only analytics statement", async () => {
      await execute();

      expect(db.execute)
        .toHaveBeenCalledTimes(1);

      const sql =
        db.execute.mock.calls[0][0];

      expect(sql).toMatch(
        /^\s*WITH medicine_stock AS/i
      );

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER)\b/i
      );
    });

    test("filters inactive medicines and manufacturers", async () => {
      await execute();

      const sql =
        db.execute.mock.calls[0][0];

      expect(sql).toMatch(
        /m\.is_active\s*=\s*1/i
      );

      expect(sql).toMatch(
        /mf\.is_active\s*=\s*1/i
      );
    });

    test("preserves medicines with no eligible batches", async () => {
      await execute();

      const sql =
        db.execute.mock.calls[0][0];

      expect(sql).toMatch(
        /LEFT JOIN medicine_batches b/i
      );

      expect(sql).toMatch(
        /ON b\.medicine_id = m\.medicine_id\s+AND b\.is_active = 1\s+AND b\.stock_quantity > 0/i
      );
    });

    test("excludes expired stock from available quantity", async () => {
      await execute();

      const sql =
        db.execute.mock.calls[0][0];

      expect(sql).toMatch(
        /WHEN b\.expiry_date >= CURDATE\(\)\s+THEN b\.stock_quantity/i
      );
    });

    test("includes batches expiring today", async () => {
      await execute();

      const sql =
        db.execute.mock.calls[0][0];

      expect(sql).toMatch(
        /BETWEEN 0 AND \?/i
      );
    });

    test("identifies expired batches separately", async () => {
      await execute();

      const sql =
        db.execute.mock.calls[0][0];

      expect(sql).toMatch(
        /b\.expiry_date < CURDATE\(\)/i
      );
    });

    test("prioritizes stock risks deterministically", async () => {
      await execute();

      const sql =
        db.execute.mock.calls[0][0];

      expect(sql).toMatch(
        /ORDER BY\s+risk_priority ASC,\s+available_stock ASC,\s+medicine_id ASC/i
      );
    });

    test("binds default expiry window and limit", async () => {
      await execute();

      expect(
        db.execute.mock.calls[0][1]
      ).toEqual([
        10,
        10]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("binds custom expiry window and limit", async () => {
      await execute({
        withinDays: 30,
        limit: 10,
      });

      expect(
        db.execute.mock.calls[0][1]
      ).toEqual([
        30,
        30]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+11\b/i);
    });

    test("binds maximum expiry window and limit", async () => {
      await execute({
        withinDays: 90,
        limit: 50,
      });

      expect(
        db.execute.mock.calls[0][1]
      ).toEqual([
        90,
        90]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
    });

    // ==========================================
    // LIMITS AND EMPTY RESULTS
    // ==========================================

    test("returns bounded details but complete summary", async () => {
      mockRows(
        riskFixtures().slice(0, 2)
      );

      const result = await execute({
        limit: 1,
      });

      expect(result.count).toBe(1);

      expect(result.hasMore).toBe(true);

      expect(result.medicines)
        .toHaveLength(1);

      expect(
        result.summary.atRiskMedicines
      ).toBe(3);

      expect(
        result.summary.expiringUnits
      ).toBe(9);
    });

    test("hasMore is false when all risks fit the limit", async () => {
      const result = await execute({
        limit: 3,
      });

      expect(result.count).toBe(3);

      expect(result.hasMore).toBe(false);
    });

    test("handles completely empty inventory", async () => {
      mockRows([
        emptyFixture(0),
      ]);

      const result = await execute();

      expect(result.summary.totalMedicines)
        .toBe(0);

      expect(result.summary.atRiskMedicines)
        .toBe(0);

      expect(result.summary.healthyMedicines)
        .toBe(0);

      expect(result.medicines).toEqual([]);

      expect(result.count).toBe(0);

      expect(result.hasMore).toBe(false);
    });

    test("handles inventory with no stock risks", async () => {
      mockRows([
        emptyFixture(8),
      ]);

      const result = await execute();

      expect(result.summary.totalMedicines)
        .toBe(8);

      expect(result.summary.healthyMedicines)
        .toBe(8);

      expect(result.summary.atRiskMedicines)
        .toBe(0);

      expect(result.medicines).toEqual([]);
    });

    // ==========================================
    // ROLE SECURITY
    // ==========================================

    test.each([
      "Pharmacist",
      "Customer",
      "Unknown",
      "admin",
      undefined,
      null,
    ])(
      "Unauthorized role %p is rejected",
      async (role) => {
        await expect(
          execute({ role })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    // ==========================================
    // INVALID EXPIRY WINDOW
    // ==========================================

    test.each([
      0,
      -1,
      91,
      1.5,
      "10",
      null,
      NaN,
      Infinity,
      "10 OR 1=1",
    ])(
      "Invalid withinDays %p is rejected",
      async (withinDays) => {
        await expect(
          execute({ withinDays })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    // ==========================================
    // INVALID LIMIT
    // ==========================================

    test.each([
      0,
      -1,
      51,
      1.5,
      "5",
      null,
      NaN,
      Infinity,
    ])(
      "Invalid limit %p is rejected",
      async (limit) => {
        await expect(
          execute({ limit })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      [null],
      [[]],
      ["invalid"],
      [123],
    ])(
      "Invalid argument object %p is rejected",
      (input) => {
        expect(
          () => validateArguments(input)
        ).toThrow(
          "Invalid stock risk analysis arguments."
        );
      }
    );

    // ==========================================
    // INVALID DATABASE RESULTS
    // ==========================================

    test("rejects malformed database rows", async () => {
      mockRows(null);

      await expect(
        execute()
      ).rejects.toMatchObject({
        status: 503,
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects a missing summary row", async () => {
      mockRows([]);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects invalid reporting date", async () => {
      const rows = riskFixtures();

      rows[0].as_of_date = "2026-02-30";

      mockRows(rows);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects invalid summary counts", async () => {
      const rows = riskFixtures();

      rows[0].total_medicines = "-5";

      mockRows(rows);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects impossible risk totals", async () => {
      const rows = riskFixtures();

      rows[0].at_risk_medicines = "10";

      mockRows(rows);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects negative available stock", async () => {
      const rows = riskFixtures();

      rows[1].available_stock = "-10";

      mockRows(rows);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects expiring units exceeding available stock", async () => {
      const rows = riskFixtures();

      rows[1].expiring_units = "50";

      mockRows(rows);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects invalid medicine identity", async () => {
      const rows = riskFixtures();

      rows[0].medicine_id = 0;

      mockRows(rows);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects duplicate medicine rows", async () => {
      const rows = riskFixtures();

      rows[1].medicine_id =
        rows[0].medicine_id;

      mockRows(rows);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects missing medicine names", async () => {
      const rows = riskFixtures();

      rows[0].medicine_name = "";

      mockRows(rows);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects inconsistent number of result rows", async () => {
      mockRows(
        riskFixtures().slice(0, 1)
      );

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects a healthy medicine inside risk results", async () => {
      const rows = riskFixtures();

      rows[2].expiring_batches = "0";
      rows[2].expiring_units = "0";

      mockRows(rows);

      await expect(
        execute()
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("propagates database errors", async () => {
      const error = new Error(
        "Database unavailable"
      );

      db.execute.mockRejectedValueOnce(
        error
      );

      await expect(
        execute()
      ).rejects.toBe(error);
    });

    // ==========================================
    // PRIVACY AND RESPONSE CONTRACT
    // ==========================================

    test("returns only approved medicine fields", async () => {
      const result = await execute();

      for (const medicine of result.medicines) {
        expect(
          Object.keys(medicine).sort()
        ).toEqual([
          "availableStock",
          "expiredBatches",
          "expiredUnits",
          "expiringBatches",
          "expiringUnits",
          "manufacturerName",
          "medicineId",
          "medicineName",
          "primaryRisk",
          "reorderLevel",
          "risks",
          "stockSeverity",
          "stockShortfall",
        ].sort());
      }
    });

    test("ignores unapproved database fields", async () => {
      const rows = riskFixtures();

      rows[0].customer_id = 101;
      rows[0].password_hash = "private";
      rows[0].purchase_price = "50.00";
      rows[0].selling_price = "90.00";

      mockRows(rows);

      const result = await execute();

      const serialized =
        JSON.stringify(result);

      for (const forbidden of [
        "customer_id",
        "password_hash",
        "purchase_price",
        "selling_price",
        "private",
      ]) {
        expect(serialized)
          .not.toContain(forbidden);
      }
    });

    test("does not claim to forecast future demand", async () => {
      const result = await execute();

      expect(result.note).toContain(
        "not a demand forecast"
      );
    });
  }
);
