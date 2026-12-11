
"use strict";

// Fail before loading database configuration; existing database-identity and
// fixture-cleanup guards below remain in force. Run with the supplied local
// Jest driver guard to also validate the effective MySQL connection settings.
if (
  process.env.DB_NAME !== "smart_pharmacy_test" ||
  !["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST)
) {
  throw new Error("Integration tests require local smart_pharmacy_test.");
}


// =====================================================
// PHASE 7 - STOCK RISK ANALYSIS INTEGRATION TESTS
//
// Real MySQL database.
//
// Verifies:
// - Actual inventory risk calculations
// - Out-of-stock medicines
// - Low-stock medicines
// - Reorder-level boundaries
// - Expiring and expired stock
// - Active/inactive record filtering
// - Overlapping risk categories
// - Expiry date boundaries
// - Deterministic risk ordering
// - Result limits and complete summaries
// - Admin-only authorization
// - Read-only execution
// - Safe test fixture cleanup
// =====================================================

const db = require("../../../config/db");

const {
  getStockRiskAnalysis,
} = require(
  "../../../ai/tools/inventory.stock-risk.tool"
);

const {
  executeRegisteredTool,
} = require("../../../ai/tools/tool.registry");

jest.setTimeout(60000);

// =====================================================
// MAIN INTEGRATION SUITE
// =====================================================

describe(
  "Phase 7 - Stock Risk Analysis MySQL Integration",
  () => {
    const TOOL_NAME = "get_stock_risk_analysis";

    const runId =
      `AI-SR-${process.pid}-${Date.now().toString(36)}`;

    const WINDOWS = [1, 10, 30, 90];

    const ids = {
      activeManufacturer: null,
      inactiveManufacturer: null,

      noBatches: null,
      expiredOnly: null,
      inactiveBatchOnly: null,
      zeroStockOnly: null,
      lowStock: null,
      equalStock: null,
      expiredWithAvailable: null,
      expiringStock: null,
      healthy: null,
      inactiveMedicine: null,
      inactiveManufacturerMedicine: null,
    };

    const created = {
      manufacturers: [],
      medicines: [],
      batches: [],
    };

    const baseline = {};

    let databaseDate = null;

    // =================================================
    // HELPERS
    // =================================================

    function execute(overrides = {}) {
      return getStockRiskAnalysis({
        role: "Admin",
        withinDays: 10,
        limit: 50,
        ...overrides,
      });
    }

    function dateOffset(days) {
      const date = new Date(
        `${databaseDate}T00:00:00.000Z`
      );

      date.setUTCDate(
        date.getUTCDate() + days
      );

      return date.toISOString().slice(0, 10);
    }

    async function insertManufacturer(
      suffix,
      isActive = 1
    ) {
      const [result] = await db.execute(
        `INSERT INTO manufacturers
         (
           name,
           is_active
         )
         VALUES (?, ?)`,
        [
          `${runId}-${suffix}`,
          isActive,
        ]
      );

      created.manufacturers.push(
        result.insertId
      );

      return result.insertId;
    }

    async function insertMedicine(
      suffix,
      {
        manufacturerId = ids.activeManufacturer,
        reorderLevel = 10,
        isActive = 1,
      } = {}
    ) {
      const [result] = await db.execute(
        `INSERT INTO medicines
         (
           manufacturer_id,
           name,
           category,
           reorder_level,
           is_active
         )
         VALUES (?, ?, ?, ?, ?)`,
        [
          manufacturerId,
          `${runId}-${suffix}`,
          "Tablet",
          reorderLevel,
          isActive,
        ]
      );

      created.medicines.push(
        result.insertId
      );

      return result.insertId;
    }

    async function insertBatch(
      medicineId,
      suffix,
      {
        stock = 0,
        expiryOffset = 100,
        isActive = 1,
      } = {}
    ) {
      const [result] = await db.execute(
        `INSERT INTO medicine_batches
         (
           medicine_id,
           batch_number,
           purchase_price,
           selling_price,
           stock_quantity,
           expiry_date,
           is_active
         )
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          medicineId,
          `${runId}-${suffix}`,
          "5.00",
          "10.00",
          stock,
          dateOffset(expiryOffset),
          isActive,
        ]
      );

      created.batches.push(
        result.insertId
      );

      return result.insertId;
    }

    function findMedicine(result, medicineId) {
      return result.medicines.find(
        (medicine) =>
          medicine.medicineId === medicineId
      );
    }

    function requireMedicine(result, medicineId) {
      const medicine = findMedicine(
        result,
        medicineId
      );

      expect(medicine).toBeDefined();

      return medicine;
    }

    function summaryDifference(
      current,
      previous
    ) {
      const difference = {};

      for (const key of Object.keys(previous)) {
        difference[key] =
          current[key] - previous[key];
      }

      return difference;
    }

    function expectedDifference(withinDays) {
      // Low-stock medicine:
      // 2 units expire today.
      // 3 units expire in 10 days.
      //
      // Expiring-stock medicine:
      // 6 units expire in 1 day.
      // 4 units expire in 11 days.
      // 5 units expire in 90 days.

      let expiringBatches = 2;
      let expiringUnits = 8;

      if (withinDays >= 10) {
        expiringBatches += 1;
        expiringUnits += 3;
      }

      if (withinDays >= 11) {
        expiringBatches += 1;
        expiringUnits += 4;
      }

      if (withinDays >= 90) {
        expiringBatches += 1;
        expiringUnits += 5;
      }

      return {
        totalMedicines: 9,

        atRiskMedicines: 8,

        outOfStockMedicines: 4,

        lowStockMedicines: 6,

        medicinesWithExpiringStock: 2,

        medicinesWithExpiredStock: 2,

        expiringBatches,

        expiringUnits,

        expiredBatches: 2,

        expiredUnits: 11,

        healthyMedicines: 1,
      };
    }

    // =================================================
    // CREATE TEST FIXTURES
    // =================================================

    beforeAll(async () => {
      // -----------------------------------------------
      // SAFETY CHECK
      // -----------------------------------------------

      const [databaseRows] = await db.execute(
        "SELECT DATABASE() AS db_name"
      );

      const databaseName =
        databaseRows[0]?.db_name;

      if (
        databaseName !== "smart_pharmacy_test"
      ) {
        throw new Error(
          `Unsafe database: ${databaseName}. ` +
          "Expected smart_pharmacy_test."
        );
      }

      // -----------------------------------------------
      // USE DATABASE DATE
      // -----------------------------------------------

      const [dateRows] = await db.execute(
        `SELECT DATE_FORMAT(
           CURDATE(),
           '%Y-%m-%d'
         ) AS today`
      );

      databaseDate = dateRows[0]?.today;

      if (
        typeof databaseDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(databaseDate)
      ) {
        throw new Error(
          "Unable to determine database date."
        );
      }

      // -----------------------------------------------
      // CAPTURE EXISTING INVENTORY BASELINE
      //
      // Do not delete existing inventory.
      //
      // Eight new at-risk medicines will be inserted.
      // Ensure all fixture risk rows can fit within
      // the tool's maximum result limit of 50.
      // -----------------------------------------------

      for (const withinDays of WINDOWS) {
        baseline[withinDays] = await execute({
          withinDays,
          limit: 50,
        });

        if (
          baseline[withinDays]
            .summary.atRiskMedicines > 42
        ) {
          throw new Error(
            "Test database contains too many " +
            "existing at-risk medicines to inspect " +
            "all integration fixtures within the " +
            "50-record limit. Use an isolated " +
            "integration test database."
          );
        }

        if (
          baseline[withinDays].asOfDate !==
          databaseDate
        ) {
          throw new Error(
            "Database reporting date changed."
          );
        }
      }

      // -----------------------------------------------
      // MANUFACTURERS
      // -----------------------------------------------

      ids.activeManufacturer =
        await insertManufacturer(
          "Active",
          1
        );

      ids.inactiveManufacturer =
        await insertManufacturer(
          "Inactive",
          0
        );

      // -----------------------------------------------
      // MEDICINE 1 - NO BATCHES
      //
      // Available stock: 0
      // Expected: OUT_OF_STOCK
      // -----------------------------------------------

      ids.noBatches = await insertMedicine(
        "NoBatches"
      );

      // -----------------------------------------------
      // MEDICINE 2 - EXPIRED STOCK ONLY
      //
      // Expired stock: 7
      // Available stock: 0
      // Expected:
      // OUT_OF_STOCK + EXPIRED_STOCK
      // -----------------------------------------------

      ids.expiredOnly =
        await insertMedicine("ExpiredOnly");

      await insertBatch(
        ids.expiredOnly,
        "EXP1",
        {
          stock: 7,
          expiryOffset: -1,
        }
      );

      // -----------------------------------------------
      // MEDICINE 3 - INACTIVE BATCH ONLY
      //
      // Inactive stock: 100
      // Available stock: 0
      // Expected: OUT_OF_STOCK
      // -----------------------------------------------

      ids.inactiveBatchOnly =
        await insertMedicine("InactiveBatch");

      await insertBatch(
        ids.inactiveBatchOnly,
        "INA1",
        {
          stock: 100,
          expiryOffset: 5,
          isActive: 0,
        }
      );

      // -----------------------------------------------
      // MEDICINE 4 - ZERO STOCK BATCHES
      //
      // Expired and expiring zero-stock batches
      // must not be counted.
      //
      // Available stock: 0
      // Expected: OUT_OF_STOCK
      // -----------------------------------------------

      ids.zeroStockOnly =
        await insertMedicine("ZeroStock");

      await insertBatch(
        ids.zeroStockOnly,
        "ZERO1",
        {
          stock: 0,
          expiryOffset: 0,
        }
      );

      await insertBatch(
        ids.zeroStockOnly,
        "ZERO2",
        {
          stock: 0,
          expiryOffset: -5,
        }
      );

      // -----------------------------------------------
      // MEDICINE 5 - LOW STOCK
      //
      // Batch A: 2 units, expires today.
      // Batch B: 3 units, expires in 10 days.
      //
      // Available stock: 5
      // Reorder level: 10
      //
      // Expected:
      // LOW_STOCK + EXPIRING_STOCK
      // -----------------------------------------------

      ids.lowStock =
        await insertMedicine("LowStock");

      await insertBatch(
        ids.lowStock,
        "LOW1",
        {
          stock: 2,
          expiryOffset: 0,
        }
      );

      await insertBatch(
        ids.lowStock,
        "LOW2",
        {
          stock: 3,
          expiryOffset: 10,
        }
      );

      // -----------------------------------------------
      // MEDICINE 6 - EXACT REORDER LEVEL
      //
      // Available stock: 10
      // Reorder level: 10
      // Expected: LOW_STOCK
      // -----------------------------------------------

      ids.equalStock =
        await insertMedicine("EqualStock");

      await insertBatch(
        ids.equalStock,
        "EQ1",
        {
          stock: 10,
          expiryOffset: 100,
        }
      );

      // -----------------------------------------------
      // MEDICINE 7 - EXPIRED + AVAILABLE STOCK
      //
      // Available stock: 20
      // Expired stock: 4
      //
      // Expected: EXPIRED_STOCK
      // Quantity severity: Normal
      // -----------------------------------------------

      ids.expiredWithAvailable =
        await insertMedicine("MixedExpired");

      await insertBatch(
        ids.expiredWithAvailable,
        "MIX1",
        {
          stock: 20,
          expiryOffset: 100,
        }
      );

      await insertBatch(
        ids.expiredWithAvailable,
        "MIX2",
        {
          stock: 4,
          expiryOffset: -10,
        }
      );

      // -----------------------------------------------
      // MEDICINE 8 - EXPIRY RISK ONLY
      //
      // 6 units expire in 1 day.
      // 4 units expire in 11 days.
      // 5 units expire in 90 days.
      //
      // Available stock: 15
      // Expected: EXPIRING_STOCK
      // -----------------------------------------------

      ids.expiringStock =
        await insertMedicine("Expiring");

      await insertBatch(
        ids.expiringStock,
        "SOON1",
        {
          stock: 6,
          expiryOffset: 1,
        }
      );

      await insertBatch(
        ids.expiringStock,
        "SOON2",
        {
          stock: 4,
          expiryOffset: 11,
        }
      );

      await insertBatch(
        ids.expiringStock,
        "SOON3",
        {
          stock: 5,
          expiryOffset: 90,
        }
      );

      // -----------------------------------------------
      // MEDICINE 9 - HEALTHY INVENTORY
      //
      // Available stock: 20
      // Expires in 91 days.
      //
      // Expected:
      // Included in summary, not risk details.
      // -----------------------------------------------

      ids.healthy =
        await insertMedicine("Healthy");

      await insertBatch(
        ids.healthy,
        "GOOD1",
        {
          stock: 20,
          expiryOffset: 91,
        }
      );

      // -----------------------------------------------
      // MEDICINE 10 - INACTIVE MEDICINE
      //
      // Must be completely excluded.
      // -----------------------------------------------

      ids.inactiveMedicine =
        await insertMedicine(
          "InactiveMedicine",
          {
            isActive: 0,
          }
        );

      await insertBatch(
        ids.inactiveMedicine,
        "IM1",
        {
          stock: 100,
          expiryOffset: 1,
        }
      );

      await insertBatch(
        ids.inactiveMedicine,
        "IM2",
        {
          stock: 50,
          expiryOffset: -1,
        }
      );

      // -----------------------------------------------
      // MEDICINE 11 - INACTIVE MANUFACTURER
      //
      // Active medicine belonging to an
      // inactive manufacturer must be excluded.
      // -----------------------------------------------

      ids.inactiveManufacturerMedicine =
        await insertMedicine(
          "InactiveManufacturer",
          {
            manufacturerId:
              ids.inactiveManufacturer,
          }
        );

      await insertBatch(
        ids.inactiveManufacturerMedicine,
        "IMF1",
        {
          stock: 100,
          expiryOffset: 1,
        }
      );

      await insertBatch(
        ids.inactiveManufacturerMedicine,
        "IMF2",
        {
          stock: 50,
          expiryOffset: -1,
        }
      );
    });

    // =================================================
    // SAFE CLEANUP
    // =================================================

    afterAll(async () => {
      try {
        // Remove batches before medicines.

        for (const batchId of created.batches) {
          await db.execute(
            `DELETE FROM medicine_batches
             WHERE batch_id = ?`,
            [batchId]
          );
        }

        // Remove medicines before manufacturers.

        for (const medicineId of created.medicines) {
          await db.execute(
            `DELETE FROM medicines
             WHERE medicine_id = ?`,
            [medicineId]
          );
        }

        for (
          const manufacturerId
          of created.manufacturers
        ) {
          await db.execute(
            `DELETE FROM manufacturers
             WHERE manufacturer_id = ?`,
            [manufacturerId]
          );
        }
      } finally {
        await db.end();
      }
    });

    // =================================================
    // BASIC EXECUTION
    // =================================================

    test("Admin retrieves real stock risk analytics", async () => {
      const result = await execute();

      expect(result.tool).toBe(TOOL_NAME);

      expect(result.asOfDate)
        .toBe(databaseDate);

      expect(result.dateBasis)
        .toBe("database_session_date");

      expect(result.withinDays)
        .toBe(10);

      expect(result.summary)
        .toBeDefined();

      expect(Array.isArray(result.medicines))
        .toBe(true);
    });

    test("returns complete stock risk summary", async () => {
      const result = await execute();

      const difference = summaryDifference(
        result.summary,
        baseline[10].summary
      );

      expect(difference).toEqual(
        expectedDifference(10)
      );
    });

    test.each(WINDOWS)(
      "calculates correct full summary for expiry window %i",
      async (withinDays) => {
        const result = await execute({
          withinDays,
        });

        expect(result.asOfDate)
          .toBe(databaseDate);

        const difference = summaryDifference(
          result.summary,
          baseline[withinDays].summary
        );

        expect(difference).toEqual(
          expectedDifference(withinDays)
        );
      }
    );

    // =================================================
    // OUT-OF-STOCK CLASSIFICATION
    // =================================================

    test("medicine without batches is out of stock", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.noBatches
      );

      expect(medicine).toMatchObject({
        availableStock: 0,

        reorderLevel: 10,

        stockShortfall: 10,

        primaryRisk: "OUT_OF_STOCK",

        stockSeverity: "Critical",

        risks: [
          "OUT_OF_STOCK",
        ],
      });
    });

    test("expired-only stock is not available for sale", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.expiredOnly
      );

      expect(medicine).toMatchObject({
        availableStock: 0,

        expiredBatches: 1,

        expiredUnits: 7,

        stockShortfall: 10,

        primaryRisk: "OUT_OF_STOCK",

        stockSeverity: "Critical",

        risks: [
          "OUT_OF_STOCK",
          "EXPIRED_STOCK",
        ],
      });
    });

    test("inactive batches do not count toward available stock", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.inactiveBatchOnly
      );

      expect(medicine).toMatchObject({
        availableStock: 0,

        expiringBatches: 0,

        expiringUnits: 0,

        expiredBatches: 0,

        expiredUnits: 0,

        primaryRisk: "OUT_OF_STOCK",

        risks: [
          "OUT_OF_STOCK",
        ],
      });
    });

    test("zero-stock batches do not create expiry risks", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.zeroStockOnly
      );

      expect(medicine).toMatchObject({
        availableStock: 0,

        expiringBatches: 0,

        expiringUnits: 0,

        expiredBatches: 0,

        expiredUnits: 0,

        stockSeverity: "Critical",

        risks: [
          "OUT_OF_STOCK",
        ],
      });
    });

    // =================================================
    // LOW-STOCK CLASSIFICATION
    // =================================================

    test("aggregates stock across multiple eligible batches", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.lowStock
      );

      expect(medicine.availableStock)
        .toBe(5);
    });

    test("positive low stock receives Warning severity", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.lowStock
      );

      expect(medicine).toMatchObject({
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

    test("stock equal to reorder level is considered low", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.equalStock
      );

      expect(medicine).toMatchObject({
        availableStock: 10,

        reorderLevel: 10,

        stockShortfall: 0,

        primaryRisk: "LOW_STOCK",

        stockSeverity: "Warning",

        risks: [
          "LOW_STOCK",
        ],
      });
    });

    test("low-stock totals include out-of-stock medicines", async () => {
      const result = await execute();

      expect(
        result.summary.lowStockMedicines -
        baseline[10].summary.lowStockMedicines
      ).toBe(6);

      expect(
        result.summary.outOfStockMedicines -
        baseline[10].summary.outOfStockMedicines
      ).toBe(4);
    });

    // =================================================
    // EXPIRED STOCK
    // =================================================

    test("expired stock is reported even with sufficient available stock", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.expiredWithAvailable
      );

      expect(medicine).toMatchObject({
        availableStock: 20,

        reorderLevel: 10,

        stockShortfall: 0,

        expiredBatches: 1,

        expiredUnits: 4,

        primaryRisk: "EXPIRED_STOCK",

        stockSeverity: "Normal",

        risks: [
          "EXPIRED_STOCK",
        ],
      });
    });

    test("expired units do not inflate available inventory", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.expiredWithAvailable
      );

      expect(medicine.availableStock)
        .toBe(20);

      expect(medicine.availableStock)
        .not.toBe(24);
    });

    test("calculates correct expired stock totals", async () => {
      const result = await execute();

      const difference = summaryDifference(
        result.summary,
        baseline[10].summary
      );

      expect(
        difference.medicinesWithExpiredStock
      ).toBe(2);

      expect(difference.expiredBatches)
        .toBe(2);

      expect(difference.expiredUnits)
        .toBe(11);
    });

    // =================================================
    // EXPIRY BOUNDARIES
    // =================================================

    test("includes stock expiring today in available stock", async () => {
      const result = await execute({
        withinDays: 1,
      });

      const medicine = requireMedicine(
        result,
        ids.lowStock
      );

      expect(medicine.availableStock)
        .toBe(5);

      expect(medicine.expiringBatches)
        .toBe(1);

      expect(medicine.expiringUnits)
        .toBe(2);
    });

    test("includes stock expiring exactly at the selected window", async () => {
      const result = await execute({
        withinDays: 10,
      });

      const medicine = requireMedicine(
        result,
        ids.lowStock
      );

      expect(medicine.expiringBatches)
        .toBe(2);

      expect(medicine.expiringUnits)
        .toBe(5);
    });

    test("excludes batches outside the selected expiry window", async () => {
      const result = await execute({
        withinDays: 10,
      });

      const medicine = requireMedicine(
        result,
        ids.expiringStock
      );

      expect(medicine.availableStock)
        .toBe(15);

      expect(medicine.expiringBatches)
        .toBe(1);

      expect(medicine.expiringUnits)
        .toBe(6);
    });

    test("larger expiry window includes additional batches", async () => {
      const result = await execute({
        withinDays: 30,
      });

      const medicine = requireMedicine(
        result,
        ids.expiringStock
      );

      expect(medicine.availableStock)
        .toBe(15);

      expect(medicine.expiringBatches)
        .toBe(2);

      expect(medicine.expiringUnits)
        .toBe(10);
    });

    test("maximum 90-day window includes exact boundary", async () => {
      const result = await execute({
        withinDays: 90,
      });

      const medicine = requireMedicine(
        result,
        ids.expiringStock
      );

      expect(medicine.expiringBatches)
        .toBe(3);

      expect(medicine.expiringUnits)
        .toBe(15);
    });

    test("91-day expiry is excluded from maximum expiry window", async () => {
      const result = await execute({
        withinDays: 90,
      });

      expect(
        findMedicine(result, ids.healthy)
      ).toBeUndefined();
    });

    test("normal stock can still have expiring-stock risk", async () => {
      const result = await execute();

      const medicine = requireMedicine(
        result,
        ids.expiringStock
      );

      expect(medicine).toMatchObject({
        availableStock: 15,

        reorderLevel: 10,

        stockShortfall: 0,

        primaryRisk: "EXPIRING_STOCK",

        stockSeverity: "Normal",

        risks: [
          "EXPIRING_STOCK",
        ],
      });
    });

    // =================================================
    // ACTIVE/INACTIVE FILTERING
    // =================================================

    test("inactive medicines are excluded from risk details", async () => {
      const result = await execute();

      expect(
        findMedicine(
          result,
          ids.inactiveMedicine
        )
      ).toBeUndefined();
    });

    test("medicines of inactive manufacturers are excluded", async () => {
      const result = await execute();

      expect(
        findMedicine(
          result,
          ids.inactiveManufacturerMedicine
        )
      ).toBeUndefined();
    });

    test("inactive records are excluded from summary totals", async () => {
      const result = await execute();

      expect(
        result.summary.totalMedicines -
        baseline[10].summary.totalMedicines
      ).toBe(9);

      // 11 medicines were inserted.
      // Only nine are eligible.

      expect(created.medicines)
        .toHaveLength(11);
    });

    test("healthy medicines are counted but omitted from risk details", async () => {
      const result = await execute();

      expect(
        result.summary.healthyMedicines -
        baseline[10].summary.healthyMedicines
      ).toBe(1);

      expect(
        findMedicine(result, ids.healthy)
      ).toBeUndefined();
    });

    // =================================================
    // OVERLAPPING RISKS
    // =================================================

    test("affected medicines are counted only once", async () => {
      const result = await execute();

      const difference = summaryDifference(
        result.summary,
        baseline[10].summary
      );

      expect(difference.atRiskMedicines)
        .toBe(8);

      expect(difference.totalMedicines)
        .toBe(9);

      expect(difference.healthyMedicines)
        .toBe(1);
    });

    test("risk categories can overlap without inflating affected medicine count", async () => {
      const result = await execute();

      const difference = summaryDifference(
        result.summary,
        baseline[10].summary
      );

      const categoryTotal =
        difference.lowStockMedicines +
        difference.medicinesWithExpiringStock +
        difference.medicinesWithExpiredStock;

      expect(categoryTotal)
        .toBe(10);

      expect(difference.atRiskMedicines)
        .toBe(8);

      expect(result.note)
        .toContain("Risk categories can overlap");
    });

    // =================================================
    // ORDERING
    // =================================================

    test("prioritizes out-of-stock before other risks", async () => {
      const result = await execute();

      const fixtureIds = new Set(
        created.medicines
      );

      const fixtureRisks =
        result.medicines.filter(
          (medicine) =>
            fixtureIds.has(
              medicine.medicineId
            )
        );

      expect(
        fixtureRisks.map(
          (medicine) => medicine.primaryRisk
        )
      ).toEqual([
        "OUT_OF_STOCK",
        "OUT_OF_STOCK",
        "OUT_OF_STOCK",
        "OUT_OF_STOCK",
        "LOW_STOCK",
        "LOW_STOCK",
        "EXPIRED_STOCK",
        "EXPIRING_STOCK",
      ]);
    });

    test("lower available stock is prioritized within the same risk", async () => {
      const result = await execute();

      const lowIndex =
        result.medicines.findIndex(
          (medicine) =>
            medicine.medicineId === ids.lowStock
        );

      const equalIndex =
        result.medicines.findIndex(
          (medicine) =>
            medicine.medicineId === ids.equalStock
        );

      expect(lowIndex)
        .toBeGreaterThanOrEqual(0);

      expect(equalIndex)
        .toBeGreaterThanOrEqual(0);

      expect(lowIndex)
        .toBeLessThan(equalIndex);
    });

    test("equal-risk medicines use deterministic medicine ID ordering", async () => {
      const result = await execute();

      const fixtureIds = [
        ids.noBatches,
        ids.expiredOnly,
        ids.inactiveBatchOnly,
        ids.zeroStockOnly,
      ];

      const actualIds = result.medicines
        .filter(
          (medicine) =>
            fixtureIds.includes(
              medicine.medicineId
            )
        )
        .map(
          (medicine) => medicine.medicineId
        );

      expect(actualIds).toEqual(
        [...fixtureIds].sort(
          (a, b) => a - b
        )
      );
    });

    // =================================================
    // RESULT LIMITS
    // =================================================

    test("uses default expiry window and result limit", async () => {
      const result = await getStockRiskAnalysis({
        role: "Admin",
      });

      expect(result.withinDays)
        .toBe(10);

      expect(result.limit)
        .toBe(20);

      expect(result.count)
        .toBeLessThanOrEqual(20);

      expect(result.count)
        .toBe(result.medicines.length);
    });

    test("limit of one returns one highest-priority risk", async () => {
      const full = await execute();

      const limited = await execute({
        limit: 1,
      });

      expect(limited.count)
        .toBe(1);

      expect(limited.limit)
        .toBe(1);

      expect(limited.hasMore)
        .toBe(true);

      expect(limited.medicines)
        .toEqual(
          full.medicines.slice(0, 1)
        );
    });

    test("limited details do not truncate summary totals", async () => {
      const full = await execute();

      const limited = await execute({
        limit: 1,
      });

      expect(limited.summary)
        .toEqual(full.summary);
    });

    test("maximum limit works with real MySQL prepared statements", async () => {
      const result = await execute({
        limit: 50,
      });

      expect(result.limit)
        .toBe(50);

      expect(result.count)
        .toBeLessThanOrEqual(50);

      expect(result.count)
        .toBe(result.medicines.length);

      expect(result.hasMore)
        .toBe(false);

      expect(result.count)
        .toBe(
          result.summary.atRiskMedicines
        );
    });

    test("hasMore is false when limit equals all available risks", async () => {
      const full = await execute();

      const exact = await execute({
        limit: full.count,
      });

      expect(exact.hasMore)
        .toBe(false);

      expect(exact.count)
        .toBe(full.count);

      expect(exact.medicines)
        .toEqual(full.medicines);
    });

    // =================================================
    // REAL SECURE REGISTRY EXECUTION
    // =================================================

    test("Admin executes real stock risk analytics through secure registry", async () => {
      const direct = await execute({
        withinDays: 30,
        limit: 10,
      });

      const registered =
        await executeRegisteredTool({
          trustedAuthContext: {
            role: "Admin",
            userId: 1,
          },

          toolName: TOOL_NAME,

          toolArguments: {
            withinDays: 30,
            limit: 10,
          },
        });

      expect(registered)
        .toEqual(direct);
    });

    test.each([
      "Pharmacist",
      "Customer",
    ])(
      "%s cannot execute real stock risk through registry",
      async (role) => {
        await expect(
          executeRegisteredTool({
            trustedAuthContext: {
              role,
              userId: 2,
            },

            toolName: TOOL_NAME,

            toolArguments: {
              withinDays: 10,
              limit: 5,
            },
          })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });
      }
    );

    // =================================================
    // DIRECT TOOL ROLE SECURITY
    // =================================================

    test.each([
      "Pharmacist",
      "Customer",
      "Unknown",
      "admin",
      undefined,
      null,
    ])(
      "Unauthorized role %p cannot access stock risk analytics",
      async (role) => {
        await expect(
          execute({ role })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });
      }
    );

    // =================================================
    // ARGUMENT VALIDATION
    // =================================================

    test.each([
      0,
      -1,
      91,
      1.5,
      "10",
      null,
      "10 OR 1=1",
    ])(
      "Invalid expiry window %p is rejected",
      async (withinDays) => {
        await expect(
          execute({ withinDays })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }
    );

    test.each([
      0,
      -1,
      51,
      1.5,
      "5",
      null,
      "1 OR 1=1",
    ])(
      "Invalid result limit %p is rejected",
      async (limit) => {
        await expect(
          execute({ limit })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }
    );

    test("registry rejects model-generated role injection", async () => {
      await expect(
        executeRegisteredTool({
          trustedAuthContext: {
            role: "Admin",
            userId: 1,
          },

          toolName: TOOL_NAME,

          toolArguments: {
            withinDays: 10,
            role: "Admin",
          },
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    test("registry rejects raw SQL arguments", async () => {
      await expect(
        executeRegisteredTool({
          trustedAuthContext: {
            role: "Admin",
            userId: 1,
          },

          toolName: TOOL_NAME,

          toolArguments: {
            sql: "SELECT * FROM users",
          },
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    // =================================================
    // RESPONSE PRIVACY
    // =================================================

    test("risk records expose only approved fields", async () => {
      const result = await execute();

      for (const medicine of result.medicines) {
        expect(
          Object.keys(medicine).sort()
        ).toEqual([
          "medicineId",
          "medicineName",
          "manufacturerName",
          "availableStock",
          "reorderLevel",
          "stockShortfall",
          "expiringBatches",
          "expiringUnits",
          "expiredBatches",
          "expiredUnits",
          "primaryRisk",
          "stockSeverity",
          "risks",
        ].sort());
      }
    });

    test("does not expose private or internal price information", async () => {
      const result = await execute();

      const serialized =
        JSON.stringify(result);

      for (const forbidden of [
        "password_hash",
        "customer_id",
        "customerId",
        "pharmacist_id",
        "pharmacistId",
        "purchase_price",
        "purchasePrice",
        "selling_price",
        "sellingPrice",
        "apiKey",
      ]) {
        expect(serialized)
          .not.toContain(forbidden);
      }
    });

    test("returns normalized numeric stock quantities", async () => {
      const result = await execute();

      for (const medicine of result.medicines) {
        expect(
          Number.isSafeInteger(
            medicine.availableStock
          )
        ).toBe(true);

        expect(
          Number.isSafeInteger(
            medicine.reorderLevel
          )
        ).toBe(true);

        expect(
          Number.isSafeInteger(
            medicine.expiringUnits
          )
        ).toBe(true);

        expect(
          Number.isSafeInteger(
            medicine.expiredUnits
          )
        ).toBe(true);
      }
    });

    test("clearly distinguishes analytics from demand forecasting", async () => {
      const result = await execute();

      expect(result.note)
        .toContain("not a demand forecast");

      expect(result.note)
        .toContain(
          "Expired stock is reported separately"
        );
    });

    // =================================================
    // READ-ONLY DATA PROTECTION
    // =================================================

    test("stock risk analysis does not modify medicine batches", async () => {
      const placeholders =
        created.batches
          .map(() => "?")
          .join(", ");

      const sql = `
        SELECT
          batch_id,
          medicine_id,
          stock_quantity,
          is_active,
          expiry_date

        FROM medicine_batches

        WHERE batch_id IN (${placeholders})

        ORDER BY batch_id
      `;

      const [before] = await db.execute(
        sql,
        created.batches
      );

      await execute();

      const [after] = await db.execute(
        sql,
        created.batches
      );

      expect(after)
        .toEqual(before);
    });

    test("repeated analytics calls return consistent results", async () => {
      const first = await execute();

      const second = await execute();

      expect(second)
        .toEqual(first);
    });
  }
);
