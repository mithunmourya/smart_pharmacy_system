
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
  getMedicineBatches,
} = require(
  "../../../ai/tools/medicine.batches.tool"
);

describe("Phase 5 - Medicine Batches Integration", () => {
  const runId =
    `AI-B9-${process.pid}-${Date.now().toString(36)}`;

  let databaseVerified = false;
  let dates;
  let missingMedicineId;

  const manufacturerIds = [];
  const medicineIds = [];
  const batchIds = [];

  const ids = {};

  async function insertManufacturer(name, active = 1) {
    const [result] = await db.execute(
      `INSERT INTO manufacturers
       (name, is_active)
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

  async function getBatches(
    medicineId,
    role = "Admin",
    limit = 20
  ) {
    return getMedicineBatches({
      role,
      medicineId,
      limit,
    });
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
        "Unsafe database configuration. " +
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

    // Use MySQL's current date so expiry tests
    // match the tool's CURDATE() calculations.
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
          DATE_ADD(CURDATE(), INTERVAL 5 DAY),
          '%Y-%m-%d'
        ) AS in5Days,

        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 30 DAY),
          '%Y-%m-%d'
        ) AS in30Days
    `);

    dates = dateRows[0];

    // Create active and inactive manufacturers.
    ids.activeManufacturer =
      await insertManufacturer("Active Labs");

    ids.inactiveManufacturer =
      await insertManufacturer("Inactive Labs", 0);

    // Create four medicines.
    ids.activeMedicine = await insertMedicine(
      "Active Medicine",
      ids.activeManufacturer
    );

    ids.inactiveMedicine = await insertMedicine(
      "Inactive Medicine",
      ids.activeManufacturer,
      0
    );

    ids.inactiveManufacturerMedicine =
      await insertMedicine(
        "Inactive Manufacturer Medicine",
        ids.inactiveManufacturer
      );

    ids.emptyMedicine = await insertMedicine(
      "Medicine Without Batches",
      ids.activeManufacturer
    );

    // Five batches belonging to active medicine.

    ids.expiredBatch = await insertBatch(
      ids.activeMedicine,
      "EXPIRED",
      30,
      dates.yesterday
    );

    ids.todayBatch = await insertBatch(
      ids.activeMedicine,
      "TODAY",
      3,
      dates.today
    );

    ids.futureBatch = await insertBatch(
      ids.activeMedicine,
      "FUTURE",
      12,
      dates.in5Days
    );

    ids.zeroStockBatch = await insertBatch(
      ids.activeMedicine,
      "ZERO",
      0,
      dates.in30Days
    );

    ids.inactiveBatch = await insertBatch(
      ids.activeMedicine,
      "INACTIVE",
      20,
      dates.in30Days,
      0
    );

    // Active batch belonging to inactive medicine.
    ids.inactiveMedicineBatch = await insertBatch(
      ids.inactiveMedicine,
      "INACTIVE-MEDICINE",
      7,
      dates.in5Days
    );

    // Active batch belonging to inactive manufacturer.
    ids.inactiveManufacturerBatch =
      await insertBatch(
        ids.inactiveManufacturerMedicine,
        "INACTIVE-MANUFACTURER",
        8,
        dates.in5Days
      );

    // Choose a positive medicine ID that doesn't exist.
    const [maxRows] = await db.execute(
      `SELECT MAX(medicine_id) AS max_id
       FROM medicines`
    );

    missingMedicineId =
      Number(maxRows[0].max_id) + 1000;
  }, 30000);

  // ==========================================
  // CLEANUP
  // ==========================================

  afterAll(async () => {
    try {
      if (databaseVerified) {
        // Delete batches before medicines,
        // and medicines before manufacturers.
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
  // ROLE AUTHORIZATION
  // ==========================================

  test("Admin retrieves real medicine batches", async () => {
    const result = await getBatches(
      ids.activeMedicine
    );

    expect(result.tool).toBe(
      "get_medicine_batches"
    );

    expect(result.found).toBe(true);
    expect(result.count).toBe(5);
    expect(result.hasMore).toBe(false);

    expect(result.medicine).toMatchObject({
      medicineId: ids.activeMedicine,
      medicineIsActive: true,
      manufacturerId: ids.activeManufacturer,
      manufacturerIsActive: true,
    });

    expect(
      result.batches.map((batch) => batch.batchId)
    ).toEqual(
      expect.arrayContaining([
        ids.expiredBatch,
        ids.todayBatch,
        ids.futureBatch,
        ids.zeroStockBatch,
        ids.inactiveBatch,
      ])
    );
  });

  test("Pharmacist retrieves real medicine batches", async () => {
    const result = await getBatches(
      ids.activeMedicine,
      "Pharmacist"
    );

    expect(result.found).toBe(true);
    expect(result.count).toBe(5);
  });

  test("Customer is denied before SQL execution", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        getBatches(
          ids.activeMedicine,
          "Customer"
        )
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Unknown role is denied", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        getBatches(
          ids.activeMedicine,
          "Unknown"
        )
      ).rejects.toMatchObject({
        status: 403,
      });

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  // ==========================================
  // BATCH AVAILABILITY
  // ==========================================

  test("Expired batch is marked unavailable", async () => {
    const result = await getBatches(
      ids.activeMedicine
    );

    const batch = result.batches.find(
      (item) => item.batchId === ids.expiredBatch
    );

    expect(batch).toMatchObject({
      stockQuantity: 30,
      expiryDate: dates.yesterday,
      daysToExpire: -1,
      isActive: true,
      isAvailable: false,
    });
  });

  test("Batch expiring today is available", async () => {
    const result = await getBatches(
      ids.activeMedicine
    );

    const batch = result.batches.find(
      (item) => item.batchId === ids.todayBatch
    );

    expect(batch).toMatchObject({
      stockQuantity: 3,
      expiryDate: dates.today,
      daysToExpire: 0,
      isActive: true,
      isAvailable: true,
    });
  });

  test("Active future batch with stock is available", async () => {
    const result = await getBatches(
      ids.activeMedicine
    );

    const batch = result.batches.find(
      (item) => item.batchId === ids.futureBatch
    );

    expect(batch).toMatchObject({
      stockQuantity: 12,
      expiryDate: dates.in5Days,
      daysToExpire: 5,
      isActive: true,
      isAvailable: true,
    });
  });

  test("Zero-stock batch is marked unavailable", async () => {
    const result = await getBatches(
      ids.activeMedicine
    );

    const batch = result.batches.find(
      (item) => item.batchId === ids.zeroStockBatch
    );

    expect(batch).toMatchObject({
      stockQuantity: 0,
      isActive: true,
      isAvailable: false,
    });
  });

  test("Inactive batch is marked unavailable", async () => {
    const result = await getBatches(
      ids.activeMedicine
    );

    const batch = result.batches.find(
      (item) => item.batchId === ids.inactiveBatch
    );

    expect(batch).toMatchObject({
      stockQuantity: 20,
      isActive: false,
      isAvailable: false,
    });
  });

  test("Inactive medicine makes its batches unavailable", async () => {
    const result = await getBatches(
      ids.inactiveMedicine
    );

    expect(result.found).toBe(true);
    expect(result.count).toBe(1);

    expect(
      result.medicine.medicineIsActive
    ).toBe(false);

    expect(
      result.batches[0].isAvailable
    ).toBe(false);
  });

  test("Inactive manufacturer makes its batches unavailable", async () => {
    const result = await getBatches(
      ids.inactiveManufacturerMedicine
    );

    expect(result.found).toBe(true);
    expect(result.count).toBe(1);

    expect(
      result.medicine.manufacturerIsActive
    ).toBe(false);

    expect(
      result.batches[0].isAvailable
    ).toBe(false);
  });

  // ==========================================
  // EMPTY AND MISSING RECORDS
  // ==========================================

  test("Medicine without batches returns an empty list", async () => {
    const result = await getBatches(
      ids.emptyMedicine
    );

    expect(result.found).toBe(true);
    expect(result.medicine.medicineId)
      .toBe(ids.emptyMedicine);

    expect(result.count).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.batches).toEqual([]);
  });

  test("Nonexistent medicine returns a safe response", async () => {
    const result = await getBatches(
      missingMedicineId
    );

    expect(result).toEqual({
      tool: "get_medicine_batches",
      found: false,
      medicine: null,
      count: 0,
      hasMore: false,
      batches: [],
      note: "Medicine not found.",
    });
  });

  // ==========================================
  // RESULT LIMIT AND ORDERING
  // ==========================================

  test("Batches are ordered by expiry date", async () => {
    const result = await getBatches(
      ids.activeMedicine
    );

    expect(
      result.batches.map((batch) => batch.batchId)
    ).toEqual([
      ids.expiredBatch,
      ids.todayBatch,
      ids.futureBatch,
      ids.zeroStockBatch,
      ids.inactiveBatch,
    ]);
  });

  test("Custom limit and hasMore work", async () => {
    const result = await getBatches(
      ids.activeMedicine,
      "Admin",
      2
    );

    expect(result.count).toBe(2);
    expect(result.batches).toHaveLength(2);
    expect(result.hasMore).toBe(true);

    expect(
      result.batches.map((batch) => batch.batchId)
    ).toEqual([
      ids.expiredBatch,
      ids.todayBatch,
    ]);
  });

  // ==========================================
  // RESPONSE SECURITY
  // ==========================================

  test("Only approved batch fields are returned", async () => {
    const result = await getBatches(
      ids.activeMedicine
    );

    const expectedFields = [
      "batchId",
      "batchNumber",
      "stockQuantity",
      "expiryDate",
      "daysToExpire",
      "isActive",
      "isAvailable",
    ].sort();

    for (const batch of result.batches) {
      expect(Object.keys(batch).sort())
        .toEqual(expectedFields);

      expect(batch).not.toHaveProperty(
        "purchasePrice"
      );

      expect(batch).not.toHaveProperty(
        "sellingPrice"
      );

      expect(batch).not.toHaveProperty(
        "purchase_price"
      );

      expect(batch).not.toHaveProperty(
        "selling_price"
      );
    }
  });

  test("Invalid medicine IDs are rejected before SQL", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const medicineId of [
        0,
        -1,
        1.5,
        "5",
        null,
        undefined,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        await expect(
          getBatches(medicineId)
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
      ]) {
        await expect(
          getBatches(
            ids.activeMedicine,
            "Admin",
            limit
          )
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

  test("Tool executes only a parameterized SELECT", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await getBatches(
        ids.activeMedicine
      );

      expect(spy).toHaveBeenCalledTimes(1);

      const [sql, params] = spy.mock.calls[0];

      expect(sql.trim()).toMatch(/^SELECT\b/i);

      expect(sql).toMatch(
        /\bFROM medicines m\b/i
      );

      expect(sql).toMatch(
        /\bLEFT JOIN medicine_batches b\b/i
      );

      expect(sql).toMatch(
        /\bWHERE m\.medicine_id = \?/i
      );

      expect(sql).toMatch(
        /\bLIMIT\s+\d+\b/i
      );

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
      );

      expect(params).toEqual([
        ids.activeMedicine]);
      expect(sql).toMatch(/\bLIMIT\s+21\b/i);
    } finally {
      spy.mockRestore();
    }
  });
});
