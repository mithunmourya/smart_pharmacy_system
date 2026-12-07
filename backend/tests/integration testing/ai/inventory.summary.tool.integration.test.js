
"use strict";

const db = require("../../../config/db");

const {
  getInventorySummary,
} = require(
  "../../../ai/tools/inventory.summary.tool"
);

describe("Phase 5 - Inventory Summary Integration", () => {
  const runId =
    `AI-INV-${process.pid}-${Date.now().toString(36)}`;

  let databaseVerified = false;
  let beforeSummary;

  const manufacturerIds = [];
  const medicineIds = [];
  const batchIds = [];

  // Expected additional inventory from our fixtures.
  const expectedDelta = {
    activeMedicineCount: 4,
    medicinesWithStock: 3,
    availableBatchCount: 4,
    totalAvailableUnits: 17,
    lowStockMedicines: 3,
    outOfStockMedicines: 1,
    expiringSoonBatches: 2,
  };

  async function insertManufacturer(name, active = 1) {
    const [result] = await db.execute(
      `INSERT INTO manufacturers (name, is_active)
       VALUES (?, ?)`,
      [`${runId} ${name}`, active]
    );

    manufacturerIds.push(result.insertId);
    return result.insertId;
  }

  async function insertMedicine(
    name,
    manufacturerId,
    reorderLevel = 10,
    active = 1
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
        `${runId} ${name}`,
        "Tablet",
        reorderLevel,
        active,
      ]
    );

    medicineIds.push(result.insertId);
    return result.insertId;
  }

  async function insertBatch(
    medicineId,
    label,
    stock,
    expiryDate,
    active = 1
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
        `${runId}-${label}`,
        5,
        8,
        stock,
        expiryDate,
        active,
      ]
    );

    batchIds.push(result.insertId);
    return result.insertId;
  }

  async function currentSummary(role = "Admin") {
    const result = await getInventorySummary({
      role,
    });

    return result.summary;
  }

  function difference(after, field) {
    return after[field] - beforeSummary[field];
  }

  // ==========================================
  // SETUP
  // ==========================================

  beforeAll(async () => {
    // Never insert fixtures into production.
    const allowedHosts = [
      "127.0.0.1",
      "localhost",
      "::1",
    ];

    if (
      process.env.DB_NAME !== "smart_pharmacy_test" ||
      !allowedHosts.includes(process.env.DB_HOST)
    ) {
      throw new Error(
        "Unsafe test configuration. Expected a local " +
        "smart_pharmacy_test database."
      );
    }

    const [databaseRows] = await db.execute(
      "SELECT DATABASE() AS db_name"
    );

    if (
      databaseRows[0]?.db_name !==
      "smart_pharmacy_test"
    ) {
      throw new Error(
        "Unsafe database connection. " +
        "Expected smart_pharmacy_test."
      );
    }

    databaseVerified = true;

    // Record the existing inventory totals.
    beforeSummary = await currentSummary();

    // Generate dates using the DATABASE clock,
    // matching the tool's CURDATE() logic.
    const [dateRows] = await db.execute(`
      SELECT
        DATE_FORMAT(
          CURDATE(), '%Y-%m-%d'
        ) AS today,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 5 DAY),
          '%Y-%m-%d'
        ) AS in5Days,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 20 DAY),
          '%Y-%m-%d'
        ) AS in20Days,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 45 DAY),
          '%Y-%m-%d'
        ) AS in45Days,

        DATE_FORMAT(
          DATE_SUB(CURDATE(), INTERVAL 1 DAY),
          '%Y-%m-%d'
        ) AS yesterday
    `);

    const dates = dateRows[0];

    const activeManufacturer =
      await insertManufacturer("Active", 1);

    const inactiveManufacturer =
      await insertManufacturer("Inactive", 0);

    // Four eligible medicines:
    // stocked, low stock, out of stock,
    // and one expiring today.
    const stockedMedicine = await insertMedicine(
      "Stocked",
      activeManufacturer,
      10
    );

    const lowStockMedicine = await insertMedicine(
      "Low Stock",
      activeManufacturer,
      10
    );

    const emptyMedicine = await insertMedicine(
      "Out of Stock",
      activeManufacturer,
      10
    );

    const todayMedicine = await insertMedicine(
      "Expiry Today",
      activeManufacturer,
      3
    );

    // These medicines must not contribute
    // to the inventory summary.
    const inactiveMedicine = await insertMedicine(
      "Inactive Medicine",
      activeManufacturer,
      10,
      0
    );

    const inactiveManufacturerMedicine =
      await insertMedicine(
        "Inactive Manufacturer Medicine",
        inactiveManufacturer,
        10
      );

    // Stocked medicine:
    // 7 + 5 = 12 available units across 2 batches.
    await insertBatch(
      stockedMedicine,
      "STOCK-1",
      7,
      dates.in5Days
    );

    await insertBatch(
      stockedMedicine,
      "STOCK-2",
      5,
      dates.in20Days
    );

    // Excluded: expired, inactive and zero stock.
    await insertBatch(
      stockedMedicine,
      "EXPIRED",
      99,
      dates.yesterday
    );

    await insertBatch(
      stockedMedicine,
      "INACTIVE",
      50,
      dates.in45Days,
      0
    );

    await insertBatch(
      stockedMedicine,
      "ZERO",
      0,
      dates.in45Days
    );

    // Low-stock medicine: 2 <= reorder level 10.
    await insertBatch(
      lowStockMedicine,
      "LOW",
      2,
      dates.in45Days
    );

    // Out-of-stock medicine has no eligible stock.
    await insertBatch(
      emptyMedicine,
      "EMPTY-EXPIRED",
      8,
      dates.yesterday
    );

    await insertBatch(
      emptyMedicine,
      "EMPTY-INACTIVE",
      9,
      dates.in45Days,
      0
    );

    // Today is included by expiry_date >= CURDATE().
    // 3 units, equal to reorder level 3.
    await insertBatch(
      todayMedicine,
      "TODAY",
      3,
      dates.today
    );

    // Both of these batches must be excluded.
    await insertBatch(
      inactiveMedicine,
      "INACTIVE-MED",
      60,
      dates.in20Days
    );

    await insertBatch(
      inactiveManufacturerMedicine,
      "INACTIVE-MF",
      70,
      dates.in20Days
    );
  }, 30000);

  // ==========================================
  // CLEANUP
  // ==========================================

  afterAll(async () => {
    try {
      if (databaseVerified) {
        // Child records must be removed first.
        for (const id of batchIds.reverse()) {
          await db.execute(
            "DELETE FROM medicine_batches WHERE batch_id = ?",
            [id]
          );
        }

        for (const id of medicineIds.reverse()) {
          await db.execute(
            "DELETE FROM medicines WHERE medicine_id = ?",
            [id]
          );
        }

        for (const id of manufacturerIds.reverse()) {
          await db.execute(
            "DELETE FROM manufacturers WHERE manufacturer_id = ?",
            [id]
          );
        }
      }
    } finally {
      await db.end();
    }
  }, 30000);

  // ==========================================
  // REAL INVENTORY CALCULATIONS
  // ==========================================

  test("Counts only active eligible medicines", async () => {
    const after = await currentSummary();

    expect(
      difference(after, "activeMedicineCount")
    ).toBe(expectedDelta.activeMedicineCount);
  });

  test("Correctly counts stocked medicines and batches", async () => {
    const after = await currentSummary();

    expect(
      difference(after, "medicinesWithStock")
    ).toBe(expectedDelta.medicinesWithStock);

    expect(
      difference(after, "availableBatchCount")
    ).toBe(expectedDelta.availableBatchCount);
  });

  test("Excludes expired and inactive stock from available units", async () => {
    const after = await currentSummary();

    // 7 + 5 + 2 + 3 = 17.
    // Excluded quantities must not contribute.
    expect(
      difference(after, "totalAvailableUnits")
    ).toBe(expectedDelta.totalAvailableUnits);
  });

  test("Calculates low-stock and out-of-stock medicines", async () => {
    const after = await currentSummary();

    // Low-stock:
    //   2 units <= 10
    //   0 units <= 10
    //   3 units <= 3
    expect(
      difference(after, "lowStockMedicines")
    ).toBe(expectedDelta.lowStockMedicines);

    expect(
      difference(after, "outOfStockMedicines")
    ).toBe(expectedDelta.outOfStockMedicines);
  });

  test("Counts eligible batches expiring within 10 days", async () => {
    const after = await currentSummary();

    // One batch expires in 5 days.
    // One batch expires today.
    expect(
      difference(after, "expiringSoonBatches")
    ).toBe(expectedDelta.expiringSoonBatches);

    const result = await getInventorySummary({
      role: "Admin",
    });

    expect(result.expiryWindowDays).toBe(10);
  });

  // ==========================================
  // ROLE PERMISSIONS
  // ==========================================

  test("Pharmacist receives the same verified summary", async () => {
    const admin = await currentSummary("Admin");

    const pharmacist =
      await currentSummary("Pharmacist");

    expect(pharmacist).toEqual(admin);
  });

  test("Customer cannot access internal inventory", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        getInventorySummary({
          role: "Customer",
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Unknown roles are denied before database access", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const role of [
        "Unknown",
        "admin",
        undefined,
      ]) {
        await expect(
          getInventorySummary({ role })
        ).rejects.toMatchObject({
          status: 403,
        });
      }

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  // ==========================================
  // SQL SAFETY AND RESPONSE CONTRACT
  // ==========================================

  test("Tool executes a read-only SQL query", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await getInventorySummary({
        role: "Admin",
      });

      expect(spy).toHaveBeenCalledTimes(1);

      const [sql] = spy.mock.calls[0];

      expect(sql.trim()).toMatch(/^SELECT\b/i);

      expect(sql).toMatch(
        /\bFROM medicines m\b/i
      );

      expect(sql).toMatch(
        /\bJOIN manufacturers mf\b/i
      );

      expect(sql).toMatch(
        /\bJOIN medicine_batches b\b/i
      );

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
      );
    } finally {
      spy.mockRestore();
    }
  });

  test("Returns correctly structured non-negative integer counts", async () => {
    const result = await getInventorySummary({
      role: "Admin",
    });

    expect(result.tool).toBe(
      "get_inventory_summary"
    );

    expect(Object.keys(result.summary).sort()).toEqual(
      Object.keys(expectedDelta).sort()
    );

    for (const [key, value] of Object.entries(
      result.summary
    )) {
      expect(typeof value).toBe("number");
      expect(Number.isSafeInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);

      // Confirm the temporary fixtures contribute
      // the expected amount to each field.
      expect(
        value - beforeSummary[key]
      ).toBe(expectedDelta[key]);
    }

    expect(result.note).toContain(
      "Low stock includes out-of-stock medicines"
    );
  });
});
