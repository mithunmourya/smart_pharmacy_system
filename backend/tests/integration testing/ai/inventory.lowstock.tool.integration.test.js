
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


const db = require("../../../config/db");

const {
  getLowStockMedicines,
} = require(
  "../../../ai/tools/inventory.lowstock.tool"
);

describe("Phase 5 - Low-Stock Integration", () => {
  const runId =
    `AI-LS-${process.pid}-${Date.now().toString(36)}`;

  let databaseVerified = false;
  let dates;

  const manufacturerIds = [];
  const medicineIds = [];
  const batchIds = [];
  const ids = {};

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
        `00 ${runId} ${name}`,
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
    quantity,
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
        quantity,
        expiryDate,
        active,
      ]
    );

    batchIds.push(result.insertId);
    return result.insertId;
  }

  async function getLowStock(
    role = "Admin",
    limit = 50
  ) {
    return getLowStockMedicines({
      role,
      limit,
    });
  }

  // Read a particular fixture directly from the view.
  // This remains reliable even if the test database
  // already contains more than 50 low-stock medicines.
  async function getViewRow(medicineId) {
    const [rows] = await db.execute(
      `SELECT
         medicine_id,
         medicine_name,
         manufacturer_id,
         manufacturer_name,
         category,
         reorder_level,
         available_stock
       FROM low_stock_view
       WHERE medicine_id = ?`,
      [medicineId]
    );

    return rows[0] || null;
  }

  async function getExpectedPage(limit) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
      throw new Error("Invalid test query limit.");
    }
    const [rows] = await db.execute(
      `SELECT
         medicine_id,
         medicine_name,
         manufacturer_id,
         manufacturer_name,
         category,
         reorder_level,
         available_stock
       FROM low_stock_view
       ORDER BY
         available_stock ASC,
         medicine_name ASC,
         medicine_id ASC
       LIMIT ${limit + 1}`,
      []
    );

    const medicines = rows
      .slice(0, limit)
      .map((row) => {
        const availableStock =
          Number(row.available_stock);

        const reorderLevel =
          Number(row.reorder_level);

        return {
          medicineId: row.medicine_id,
          medicineName: row.medicine_name,
          manufacturerId: row.manufacturer_id,
          manufacturerName: row.manufacturer_name,
          category: row.category,
          reorderLevel,
          availableStock,
          shortageUnits:
            reorderLevel - availableStock,
          severity:
            availableStock === 0
              ? "Critical"
              : "Warning",
        };
      });

    return {
      medicines,
      hasMore: rows.length > limit,
    };
  }

  // ==========================================
  // SETUP
  // ==========================================

  beforeAll(async () => {
    const allowedHosts = [
      "localhost",
      "127.0.0.1",
      "::1",
    ];

    if (
      process.env.DB_NAME !== "smart_pharmacy_test" ||
      !allowedHosts.includes(process.env.DB_HOST)
    ) {
      throw new Error(
        "Unsafe test configuration. " +
        "Expected local smart_pharmacy_test."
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
        "Unsafe database connection."
      );
    }

    databaseVerified = true;

    // Use the database clock for expiry calculations.
    const [dateRows] = await db.execute(`
      SELECT
        DATE_FORMAT(
          CURDATE(), '%Y-%m-%d'
        ) AS today,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 20 DAY),
          '%Y-%m-%d'
        ) AS in20Days,

        DATE_FORMAT(
          DATE_SUB(CURDATE(), INTERVAL 1 DAY),
          '%Y-%m-%d'
        ) AS yesterday
    `);

    dates = dateRows[0];

    ids.activeManufacturer =
      await insertManufacturer("Active Labs");

    ids.inactiveManufacturer =
      await insertManufacturer(
        "Inactive Labs",
        0
      );

    // Critical: medicine without any batches.
    ids.zeroMedicine = await insertMedicine(
      "Zero Stock",
      ids.activeManufacturer,
      10
    );

    // Warning: valid stock is 3 + 4 = 7.
    // Reorder level is 8.
    ids.warningMedicine = await insertMedicine(
      "Warning Stock",
      ids.activeManufacturer,
      8
    );

    // Critical: the only batch has expired.
    ids.expiredMedicine = await insertMedicine(
      "Expired Stock",
      ids.activeManufacturer,
      5
    );

    // Warning: stock equals reorder level.
    ids.thresholdMedicine = await insertMedicine(
      "Threshold Stock",
      ids.activeManufacturer,
      10
    );

    // Should not appear in low_stock_view.
    ids.healthyMedicine = await insertMedicine(
      "Healthy Stock",
      ids.activeManufacturer,
      10
    );

    // Inactive medicine should be excluded.
    ids.inactiveMedicine = await insertMedicine(
      "Inactive Medicine",
      ids.activeManufacturer,
      10,
      0
    );

    // Active medicine, inactive manufacturer.
    ids.inactiveManufacturerMedicine =
      await insertMedicine(
        "Inactive Manufacturer Medicine",
        ids.inactiveManufacturer,
        10
      );

    // ========================================
    // WARNING MEDICINE BATCHES
    // ========================================

    await insertBatch(
      ids.warningMedicine,
      "WARNING-TODAY",
      3,
      dates.today
    );

    await insertBatch(
      ids.warningMedicine,
      "WARNING-FUTURE",
      4,
      dates.in20Days
    );

    // Must NOT contribute to stock.
    await insertBatch(
      ids.warningMedicine,
      "WARNING-EXPIRED",
      90,
      dates.yesterday
    );

    // Must NOT contribute to stock.
    await insertBatch(
      ids.warningMedicine,
      "WARNING-INACTIVE",
      50,
      dates.in20Days,
      0
    );

    // Zero-stock batch contributes nothing.
    await insertBatch(
      ids.warningMedicine,
      "WARNING-ZERO",
      0,
      dates.in20Days
    );

    // ========================================
    // OTHER BATCHES
    // ========================================

    await insertBatch(
      ids.expiredMedicine,
      "EXPIRED-ONLY",
      14,
      dates.yesterday
    );

    await insertBatch(
      ids.thresholdMedicine,
      "EXACT-THRESHOLD",
      10,
      dates.in20Days
    );

    await insertBatch(
      ids.healthyMedicine,
      "HEALTHY",
      12,
      dates.in20Days
    );

    await insertBatch(
      ids.inactiveMedicine,
      "INACTIVE-MEDICINE",
      1,
      dates.in20Days
    );

    await insertBatch(
      ids.inactiveManufacturerMedicine,
      "INACTIVE-MANUFACTURER",
      2,
      dates.in20Days
    );
  }, 30000);

  // ==========================================
  // CLEANUP
  // ==========================================

  afterAll(async () => {
    try {
      if (databaseVerified) {
        for (const id of [...batchIds].reverse()) {
          await db.execute(
            `DELETE FROM medicine_batches
             WHERE batch_id = ?`,
            [id]
          );
        }

        for (const id of [...medicineIds].reverse()) {
          await db.execute(
            `DELETE FROM medicines
             WHERE medicine_id = ?`,
            [id]
          );
        }

        for (const id of [...manufacturerIds].reverse()) {
          await db.execute(
            `DELETE FROM manufacturers
             WHERE manufacturer_id = ?`,
            [id]
          );
        }
      }
    } finally {
      await db.end();
    }
  }, 30000);

  // ==========================================
  // TOOL RESULTS
  // ==========================================

  test("Admin retrieves correctly ordered low-stock records", async () => {
    const expected = await getExpectedPage(50);

    const result = await getLowStock("Admin", 50);

    expect(result.tool).toBe(
      "get_low_stock_medicines"
    );

    expect(result.medicines).toEqual(
      expected.medicines
    );

    expect(result.count).toBe(
      expected.medicines.length
    );

    expect(result.hasMore).toBe(
      expected.hasMore
    );
  });

  test("Pharmacist receives the same low-stock records", async () => {
    const admin = await getLowStock(
      "Admin",
      50
    );

    const pharmacist = await getLowStock(
      "Pharmacist",
      50
    );

    expect(pharmacist).toEqual(admin);
  });

  // ==========================================
  // LOW-STOCK CALCULATIONS
  // ==========================================

  test("Medicine without batches has Critical zero stock", async () => {
    const row = await getViewRow(
      ids.zeroMedicine
    );

    expect(row).not.toBeNull();

    expect(Number(row.available_stock)).toBe(0);
    expect(Number(row.reorder_level)).toBe(10);

    const result = await getLowStock();

    const medicine = result.medicines.find(
      (item) =>
        item.medicineId === ids.zeroMedicine
    );

    // Verify the tool response when this fixture is
    // within the first 50 low-stock records.
    if (medicine) {
      expect(medicine).toMatchObject({
        availableStock: 0,
        reorderLevel: 10,
        shortageUnits: 10,
        severity: "Critical",
      });
    }
  });

  test("Expired-only stock is classified Critical", async () => {
    const row = await getViewRow(
      ids.expiredMedicine
    );

    expect(row).not.toBeNull();

    // The expired batch contains 14 recorded units,
    // but none qualify as available stock.
    expect(Number(row.available_stock)).toBe(0);

    const result = await getLowStock();

    const medicine = result.medicines.find(
      (item) =>
        item.medicineId === ids.expiredMedicine
    );

    if (medicine) {
      expect(medicine).toMatchObject({
        availableStock: 0,
        reorderLevel: 5,
        shortageUnits: 5,
        severity: "Critical",
      });
    }
  });

  test("Multiple eligible batches are summed correctly", async () => {
    const row = await getViewRow(
      ids.warningMedicine
    );

    expect(row).not.toBeNull();

    // Only 3 + 4 count.
    // Expired 90 and inactive 50 are excluded.
    expect(Number(row.available_stock)).toBe(7);
    expect(Number(row.reorder_level)).toBe(8);

    const result = await getLowStock();

    const medicine = result.medicines.find(
      (item) =>
        item.medicineId === ids.warningMedicine
    );

    if (medicine) {
      expect(medicine).toMatchObject({
        availableStock: 7,
        reorderLevel: 8,
        shortageUnits: 1,
        severity: "Warning",
      });
    }
  });

  test("Stock equal to reorder level remains Warning", async () => {
    const row = await getViewRow(
      ids.thresholdMedicine
    );

    expect(row).not.toBeNull();

    expect(Number(row.available_stock)).toBe(10);
    expect(Number(row.reorder_level)).toBe(10);

    const result = await getLowStock();

    const medicine = result.medicines.find(
      (item) =>
        item.medicineId === ids.thresholdMedicine
    );

    if (medicine) {
      expect(medicine).toMatchObject({
        availableStock: 10,
        reorderLevel: 10,
        shortageUnits: 0,
        severity: "Warning",
      });
    }
  });

  test("Healthy stock above reorder level is excluded", async () => {
    const row = await getViewRow(
      ids.healthyMedicine
    );

    expect(row).toBeNull();

    const result = await getLowStock();

    expect(
      result.medicines.some(
        (item) =>
          item.medicineId === ids.healthyMedicine
      )
    ).toBe(false);
  });

  test("Inactive medicines and manufacturers are excluded", async () => {
    const inactiveMedicine = await getViewRow(
      ids.inactiveMedicine
    );

    const inactiveManufacturer = await getViewRow(
      ids.inactiveManufacturerMedicine
    );

    expect(inactiveMedicine).toBeNull();
    expect(inactiveManufacturer).toBeNull();

    const result = await getLowStock();

    expect(
      result.medicines.some(
        (item) =>
          item.medicineId === ids.inactiveMedicine
      )
    ).toBe(false);

    expect(
      result.medicines.some(
        (item) =>
          item.medicineId ===
          ids.inactiveManufacturerMedicine
      )
    ).toBe(false);
  });

  // ==========================================
  // RESULT LIMITS
  // ==========================================

  test("Custom limit and hasMore work", async () => {
    const expected = await getExpectedPage(1);

    const result = await getLowStock(
      "Admin",
      1
    );

    expect(result.count).toBe(1);
    expect(result.medicines).toHaveLength(1);

    expect(result.medicines).toEqual(
      expected.medicines
    );

    expect(result.hasMore).toBe(true);
  });

  test("Maximum limit of 50 is enforced", async () => {
    const result = await getLowStock(
      "Pharmacist",
      50
    );

    expect(result.count).toBeLessThanOrEqual(50);

    expect(result.medicines.length)
      .toBeLessThanOrEqual(50);
  });

  // ==========================================
  // RESPONSE SECURITY
  // ==========================================

  test("Only approved fields are returned", async () => {
    const result = await getLowStock();

    expect(result.count).toBeGreaterThan(0);

    const expectedFields = [
      "medicineId",
      "medicineName",
      "manufacturerId",
      "manufacturerName",
      "category",
      "reorderLevel",
      "availableStock",
      "shortageUnits",
      "severity",
    ].sort();

    for (const medicine of result.medicines) {
      expect(Object.keys(medicine).sort())
        .toEqual(expectedFields);

      expect(medicine)
        .not.toHaveProperty("purchasePrice");

      expect(medicine)
        .not.toHaveProperty("sellingPrice");

      expect(medicine)
        .not.toHaveProperty("batchNumber");

      expect(
        Number.isSafeInteger(medicine.availableStock)
      ).toBe(true);

      expect(
        medicine.availableStock
      ).toBeGreaterThanOrEqual(0);

      expect(
        medicine.availableStock
      ).toBeLessThanOrEqual(
        medicine.reorderLevel
      );
    }
  });

  test("Customer is denied before database access", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        getLowStockMedicines({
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
          getLowStockMedicines({ role })
        ).rejects.toMatchObject({
          status: 403,
        });
      }

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Invalid limits are rejected before SQL", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const limit of [
        0,
        -1,
        51,
        1.5,
        "20",
        null,
        NaN,
      ]) {
        await expect(
          getLowStockMedicines({
            role: "Admin",
            limit,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Tool executes only a bounded SELECT", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await getLowStockMedicines({
        role: "Admin",
        limit: 5,
      });

      expect(spy).toHaveBeenCalledTimes(1);

      const [sql, params] = spy.mock.calls[0];

      expect(sql.trim()).toMatch(/^SELECT\b/i);

      expect(sql).toMatch(
        /\bFROM low_stock_view\b/i
      );

      expect(sql).toMatch(
        /\bORDER BY\b/i
      );

      expect(sql).toMatch(
        /\bLIMIT\s+\d+\b/i
      );

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
      );

      expect(params).toEqual([]);
      expect(sql).toMatch(/\bLIMIT\s+6\b/i);
    } finally {
      spy.mockRestore();
    }
  });

  test("Severity and shortage calculations are consistent", async () => {
    const result = await getLowStock();

    for (const medicine of result.medicines) {
      const expectedSeverity =
        medicine.availableStock === 0
          ? "Critical"
          : "Warning";

      expect(medicine.severity).toBe(
        expectedSeverity
      );

      expect(medicine.shortageUnits).toBe(
        medicine.reorderLevel -
        medicine.availableStock
      );

      expect(medicine.shortageUnits)
        .toBeGreaterThanOrEqual(0);
    }
  });
});
