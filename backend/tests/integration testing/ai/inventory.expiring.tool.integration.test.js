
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
  getExpiringBatches,
} = require(
  "../../../ai/tools/inventory.expiring.tool"
);

describe("Phase 5 - Expiring Batches Integration", () => {
  const runId =
    `AI-E11-${process.pid}-${Date.now().toString(36)}`;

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
        10,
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

  async function runTool(
    withinDays = 10,
    limit = 20,
    role = "Admin"
  ) {
    return getExpiringBatches({
      role,
      withinDays,
      limit,
    });
  }

  // Independent SQL calculation for comparison.
  // Uses DATEDIFF rather than the tool's
  // DATE_ADD expiry condition.
  async function expectedPage(withinDays, limit) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
      throw new Error("Invalid test query limit.");
    }
    const [rows] = await db.execute(
      `SELECT
         b.batch_id,
         b.stock_quantity,
         DATE_FORMAT(
           b.expiry_date, '%Y-%m-%d'
         ) AS expiry_date,
         DATEDIFF(
           b.expiry_date, CURDATE()
         ) AS days_to_expire

       FROM medicine_batches b
       JOIN medicines m
         ON b.medicine_id = m.medicine_id
       JOIN manufacturers mf
         ON m.manufacturer_id = mf.manufacturer_id

       WHERE b.is_active = 1
         AND m.is_active = 1
         AND mf.is_active = 1
         AND b.stock_quantity > 0
         AND DATEDIFF(
           b.expiry_date, CURDATE()
         ) BETWEEN 0 AND ?

       ORDER BY
         b.expiry_date ASC,
         m.name ASC,
         b.batch_id ASC

       LIMIT ${limit + 1}`,
      [
        withinDays,
      ]
    );

    return {
      rows: rows.slice(0, limit),
      hasMore: rows.length > limit,
    };
  }

  // Check all our own fixture batches without
  // being affected by the tool's 50-row limit.
  async function eligibleFixtureIds(withinDays) {
    const placeholders =
      batchIds.map(() => "?").join(", ");

    const [rows] = await db.execute(
      `SELECT b.batch_id
       FROM medicine_batches b
       JOIN medicines m
         ON b.medicine_id = m.medicine_id
       JOIN manufacturers mf
         ON m.manufacturer_id = mf.manufacturer_id

       WHERE b.batch_id IN (${placeholders})
         AND b.is_active = 1
         AND m.is_active = 1
         AND mf.is_active = 1
         AND b.stock_quantity > 0
         AND DATEDIFF(
           b.expiry_date, CURDATE()
         ) BETWEEN 0 AND ?`,
      [...batchIds, withinDays]
    );

    return rows
      .map((row) => row.batch_id)
      .sort((a, b) => a - b);
  }

  async function expectMatchingPage(
    withinDays,
    limit = 50,
    role = "Admin"
  ) {
    const expected = await expectedPage(
      withinDays,
      limit
    );

    const result = await runTool(
      withinDays,
      limit,
      role
    );

    expect(
      result.batches.map((batch) => batch.batchId)
    ).toEqual(
      expected.rows.map((row) => row.batch_id)
    );

    expect(result.count).toBe(
      expected.rows.length
    );

    expect(result.hasMore).toBe(
      expected.hasMore
    );

    for (let i = 0; i < result.batches.length; i++) {
      expect(result.batches[i]).toMatchObject({
        stockQuantity:
          Number(expected.rows[i].stock_quantity),
        expiryDate:
          expected.rows[i].expiry_date,
        daysToExpire:
          Number(expected.rows[i].days_to_expire),
      });
    }

    return result;
  }

  // ==========================================
  // DATABASE SAFETY AND SETUP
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

    const [dbRows] = await db.execute(
      "SELECT DATABASE() AS db_name"
    );

    if (
      dbRows[0]?.db_name !== "smart_pharmacy_test"
    ) {
      throw new Error(
        "Unsafe database connection."
      );
    }

    databaseVerified = true;

    // All dates are generated by MySQL.
    const [dateRows] = await db.execute(`
      SELECT
        DATE_FORMAT(
          CURDATE(), '%Y-%m-%d'
        ) AS today,

        DATE_FORMAT(
          DATE_SUB(CURDATE(), INTERVAL 1 DAY),
          '%Y-%m-%d'
        ) AS yesterday,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 1 DAY),
          '%Y-%m-%d'
        ) AS day1,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 5 DAY),
          '%Y-%m-%d'
        ) AS day5,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 10 DAY),
          '%Y-%m-%d'
        ) AS day10,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 11 DAY),
          '%Y-%m-%d'
        ) AS day11,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 30 DAY),
          '%Y-%m-%d'
        ) AS day30,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 31 DAY),
          '%Y-%m-%d'
        ) AS day31,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 90 DAY),
          '%Y-%m-%d'
        ) AS day90,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 91 DAY),
          '%Y-%m-%d'
        ) AS day91
    `);

    dates = dateRows[0];

    ids.activeManufacturer =
      await insertManufacturer("Active Labs");

    ids.inactiveManufacturer =
      await insertManufacturer(
        "Inactive Labs",
        0
      );

    ids.medicineA = await insertMedicine(
      "Medicine A",
      ids.activeManufacturer
    );

    ids.medicineB = await insertMedicine(
      "Medicine B",
      ids.activeManufacturer
    );

    ids.inactiveMedicine =
      await insertMedicine(
        "Inactive Medicine",
        ids.activeManufacturer,
        0
      );

    ids.inactiveManufacturerMedicine =
      await insertMedicine(
        "Inactive Manufacturer Medicine",
        ids.inactiveManufacturer
      );

    // Eligible batches at different boundaries.
    ids.today = await insertBatch(
      ids.medicineA, "TODAY", 11, dates.today
    );

    ids.day1 = await insertBatch(
      ids.medicineB, "DAY-1", 12, dates.day1
    );

    ids.day10 = await insertBatch(
      ids.medicineA, "DAY-10", 13, dates.day10
    );

    ids.day11 = await insertBatch(
      ids.medicineA, "DAY-11", 14, dates.day11
    );

    ids.day30 = await insertBatch(
      ids.medicineB, "DAY-30", 15, dates.day30
    );

    ids.day31 = await insertBatch(
      ids.medicineA, "DAY-31", 16, dates.day31
    );

    ids.day90 = await insertBatch(
      ids.medicineB, "DAY-90", 17, dates.day90
    );

    ids.day91 = await insertBatch(
      ids.medicineA, "DAY-91", 18, dates.day91
    );

    // These batches must never be returned.
    ids.expired = await insertBatch(
      ids.medicineA,
      "EXPIRED",
      19,
      dates.yesterday
    );

    ids.zeroStock = await insertBatch(
      ids.medicineA,
      "ZERO",
      0,
      dates.day5
    );

    ids.inactiveBatch = await insertBatch(
      ids.medicineA,
      "INACTIVE-BATCH",
      20,
      dates.day5,
      0
    );

    ids.inactiveMedicineBatch = await insertBatch(
      ids.inactiveMedicine,
      "INACTIVE-MEDICINE",
      21,
      dates.day5
    );

    ids.inactiveManufacturerBatch =
      await insertBatch(
        ids.inactiveManufacturerMedicine,
        "INACTIVE-MANUFACTURER",
        22,
        dates.day5
      );
  }, 30000);

  // ==========================================
  // CLEANUP
  // ==========================================

  afterAll(async () => {
    try {
      if (databaseVerified) {
        // Delete child records before parents.
        for (const id of [...batchIds].reverse()) {
          await db.execute(
            "DELETE FROM medicine_batches WHERE batch_id = ?",
            [id]
          );
        }

        for (const id of [...medicineIds].reverse()) {
          await db.execute(
            "DELETE FROM medicines WHERE medicine_id = ?",
            [id]
          );
        }

        for (const id of [...manufacturerIds].reverse()) {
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
  // REAL MYSQL RESULTS
  // ==========================================

  test("Admin gets correctly ordered 10-day results", async () => {
    const result = await expectMatchingPage(
      10, 50, "Admin"
    );

    expect(result.tool).toBe(
      "get_expiring_batches"
    );

    expect(result.expiryWindowDays).toBe(10);
  });

  test("Pharmacist gets the same verified results", async () => {
    const admin = await runTool(10, 50, "Admin");

    const pharmacist = await expectMatchingPage(
      10, 50, "Pharmacist"
    );

    expect(pharmacist).toEqual(admin);
  });

  // ==========================================
  // EXPIRY WINDOW BOUNDARIES
  // ==========================================

  test("One-day window includes today and tomorrow", async () => {
    const eligible = await eligibleFixtureIds(1);

    expect(eligible).toEqual(
      [ids.today, ids.day1].sort((a, b) => a - b)
    );

    await expectMatchingPage(1);
  });

  test("Ten-day window includes day 10 but not day 11", async () => {
    const eligible = await eligibleFixtureIds(10);

    expect(eligible).toEqual(
      [
        ids.today,
        ids.day1,
        ids.day10,
      ].sort((a, b) => a - b)
    );

    await expectMatchingPage(10);
  });

  test("Thirty-day window includes day 30 but not day 31", async () => {
    const eligible = await eligibleFixtureIds(30);

    expect(eligible).toEqual(
      [
        ids.today,
        ids.day1,
        ids.day10,
        ids.day11,
        ids.day30,
      ].sort((a, b) => a - b)
    );

    await expectMatchingPage(30);
  });

  test("Ninety-day window includes day 90 but not day 91", async () => {
    const eligible = await eligibleFixtureIds(90);

    expect(eligible).toEqual(
      [
        ids.today,
        ids.day1,
        ids.day10,
        ids.day11,
        ids.day30,
        ids.day31,
        ids.day90,
      ].sort((a, b) => a - b)
    );

    await expectMatchingPage(90);
  });

  // ==========================================
  // INVENTORY ELIGIBILITY
  // ==========================================

  test("Expired and ineligible batches are excluded", async () => {
    const eligible = await eligibleFixtureIds(90);

    const excluded = [
      ids.expired,
      ids.zeroStock,
      ids.inactiveBatch,
      ids.inactiveMedicineBatch,
      ids.inactiveManufacturerBatch,
      ids.day91,
    ];

    for (const id of excluded) {
      expect(eligible).not.toContain(id);
    }

    const result = await expectMatchingPage(90);

    for (const id of excluded) {
      expect(
        result.batches.some(
          (batch) => batch.batchId === id
        )
      ).toBe(false);
    }
  });

  test("Multiple batches remain separate records", async () => {
    const eligible = await eligibleFixtureIds(30);

    expect(eligible).toContain(ids.today);
    expect(eligible).toContain(ids.day10);
    expect(eligible).toContain(ids.day11);

    const result = await expectMatchingPage(30);

    const returnedIds = result.batches.map(
      (batch) => batch.batchId
    );

    expect(new Set(returnedIds).size).toBe(
      returnedIds.length
    );
  });

  test("Returned stock and remaining days are valid", async () => {
    const result = await expectMatchingPage(30);

    for (const batch of result.batches) {
      expect(
        Number.isSafeInteger(batch.stockQuantity)
      ).toBe(true);

      expect(batch.stockQuantity)
        .toBeGreaterThan(0);

      expect(batch.daysToExpire)
        .toBeGreaterThanOrEqual(0);

      expect(batch.daysToExpire)
        .toBeLessThanOrEqual(30);

      expect(batch.expiryDate)
        .toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  // ==========================================
  // RESULT LIMITS
  // ==========================================

  test("Default arguments use 10 days and 20 results", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      const result = await getExpiringBatches({
        role: "Admin",
      });

      expect(result.expiryWindowDays).toBe(10);

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1])
        .toEqual(["10"]);
      expect(spy.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
      expect(spy.mock.calls[0][0]).not.toMatch(/\bLIMIT\s+\?/i);
    } finally {
      spy.mockRestore();
    }
  });

  test("Custom limit and hasMore match real MySQL", async () => {
    await expectMatchingPage(30, 2);
  });

  test("Maximum limit of 50 works", async () => {
    const result = await expectMatchingPage(
      90, 50
    );

    expect(result.count)
      .toBeLessThanOrEqual(50);
  });

  // ==========================================
  // RESPONSE SECURITY
  // ==========================================

  test("Only approved fields are returned", async () => {
    const result = await runTool(10, 50);

    const expectedFields = [
      "medicineId",
      "medicineName",
      "category",
      "manufacturerId",
      "manufacturerName",
      "batchId",
      "batchNumber",
      "stockQuantity",
      "expiryDate",
      "daysToExpire",
    ].sort();

    expect(result.count).toBeGreaterThan(0);

    for (const batch of result.batches) {
      expect(Object.keys(batch).sort())
        .toEqual(expectedFields);

      expect(batch)
        .not.toHaveProperty("purchasePrice");

      expect(batch)
        .not.toHaveProperty("sellingPrice");

      expect(batch)
        .not.toHaveProperty("purchase_price");

      expect(batch)
        .not.toHaveProperty("selling_price");
    }
  });

  // ==========================================
  // ROLE AUTHORIZATION
  // ==========================================

  test("Customer is denied before SQL execution", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        getExpiringBatches({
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

  test("Unknown roles are denied before SQL", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const role of [
        "Unknown",
        "admin",
        undefined,
        null,
      ]) {
        await expect(
          getExpiringBatches({ role })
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
  // ARGUMENT VALIDATION
  // ==========================================

  test("Invalid expiry windows are rejected", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const withinDays of [
        0,
        -1,
        91,
        1.5,
        "10",
        null,
        NaN,
        Infinity,
      ]) {
        await expect(
          getExpiringBatches({
            role: "Admin",
            withinDays,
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

  test("Invalid result limits are rejected", async () => {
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
        Infinity,
      ]) {
        await expect(
          getExpiringBatches({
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

  // ==========================================
  // READ-ONLY SQL
  // ==========================================

  test("Tool executes one parameterized SELECT", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await getExpiringBatches({
        role: "Admin",
        withinDays: 30,
        limit: 2,
      });

      expect(spy).toHaveBeenCalledTimes(1);

      const [sql, params] = spy.mock.calls[0];

      expect(sql.trim()).toMatch(/^SELECT\b/i);

      expect(sql).toMatch(
        /\bFROM medicine_batches b\b/i
      );

      expect(sql).toMatch(
        /\bINNER JOIN medicines m\b/i
      );

      expect(sql).toMatch(
        /\bINNER JOIN manufacturers mf\b/i
      );

      expect(sql).toMatch(
        /INTERVAL\s+\?\s+DAY/i
      );

      expect(sql).toMatch(
        /\bLIMIT\s+\d+\b/i
      );

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
      );

      expect(params).toEqual([
        "30"]);
      expect(sql).toMatch(/\bLIMIT\s+3\b/i);
    } finally {
      spy.mockRestore();
    }
  });
});
