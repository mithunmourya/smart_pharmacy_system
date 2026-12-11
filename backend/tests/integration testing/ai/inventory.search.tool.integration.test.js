
"use strict";

const db = require("../../../config/db");

const {
  searchInventory,
} = require(
  "../../../ai/tools/inventory.search.tool"
);

describe("Phase 5 - Inventory Search Integration", () => {
  const runId =
    `AI-SEARCH-${process.pid}-${Date.now().toString(36)}`;

  let databaseVerified = false;
  let dates;

  const manufacturerIds = [];
  const medicineIds = [];
  const batchIds = [];

  const ids = {};

  const manufacturerAName =
    `${runId} Pharma%_Labs`;

  const manufacturerBName =
    `${runId} PharmaXXLabs`;

  const inactiveManufacturerName =
    `${runId} Disabled Labs`;

  const medicineAName =
    `${runId} Para Tablet`;

  const medicineBName =
    `${runId} Vita Capsule`;

  const inactiveMedicineName =
    `${runId} Inactive Medicine`;

  const disabledManufacturerMedicineName =
    `${runId} Disabled Maker Medicine`;

  async function insertManufacturer(name, active = 1) {
    const [result] = await db.execute(
      `INSERT INTO manufacturers (name, is_active)
       VALUES (?, ?)`,
      [name, active]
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
        name,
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

  async function search(
    searchTerm,
    role = "Admin",
    limit = 20
  ) {
    return searchInventory({
      role,
      searchTerm,
      limit,
    });
  }

  // ==========================================
  // TEST DATABASE SETUP
  // ==========================================

  beforeAll(async () => {
    // Safety checks before inserting anything.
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

    // Use the database clock for expiry dates.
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
          DATE_ADD(CURDATE(), INTERVAL 40 DAY),
          '%Y-%m-%d'
        ) AS in40Days,

        DATE_FORMAT(
          DATE_SUB(CURDATE(), INTERVAL 1 DAY),
          '%Y-%m-%d'
        ) AS yesterday
    `);

    dates = dateRows[0];

    ids.manufacturerA =
      await insertManufacturer(
        manufacturerAName
      );

    ids.manufacturerB =
      await insertManufacturer(
        manufacturerBName
      );

    ids.inactiveManufacturer =
      await insertManufacturer(
        inactiveManufacturerName,
        0
      );

    ids.medicineA =
      await insertMedicine(
        medicineAName,
        ids.manufacturerA
      );

    ids.medicineB =
      await insertMedicine(
        medicineBName,
        ids.manufacturerB
      );

    ids.inactiveMedicine =
      await insertMedicine(
        inactiveMedicineName,
        ids.manufacturerA,
        0
      );

    ids.disabledManufacturerMedicine =
      await insertMedicine(
        disabledManufacturerMedicineName,
        ids.inactiveManufacturer
      );

    // Three eligible batches for medicine A.
    ids.batchA1 = await insertBatch(
      ids.medicineA,
      "A%_1",
      12,
      dates.in5Days
    );

    ids.batchA2 = await insertBatch(
      ids.medicineA,
      "AXX1",
      7,
      dates.in20Days
    );

    ids.batchToday = await insertBatch(
      ids.medicineA,
      "TODAY",
      3,
      dates.today
    );

    // These must not appear in available inventory.
    ids.expiredBatch = await insertBatch(
      ids.medicineA,
      "EXPIRED",
      90,
      dates.yesterday
    );

    ids.inactiveBatch = await insertBatch(
      ids.medicineA,
      "INACTIVE",
      80,
      dates.in40Days,
      0
    );

    ids.zeroStockBatch = await insertBatch(
      ids.medicineA,
      "ZERO",
      0,
      dates.in40Days
    );

    // One eligible batch for manufacturer B.
    ids.batchB1 = await insertBatch(
      ids.medicineB,
      "B-AVAILABLE",
      5,
      dates.in40Days
    );

    // Excluded due to inactive medicine.
    ids.inactiveMedicineBatch = await insertBatch(
      ids.inactiveMedicine,
      "DISABLED-MED",
      40,
      dates.in20Days
    );

    // Excluded due to inactive manufacturer.
    ids.inactiveManufacturerBatch =
      await insertBatch(
        ids.disabledManufacturerMedicine,
        "DISABLED-MF",
        50,
        dates.in20Days
      );
  }, 30000);

  // ==========================================
  // CLEANUP
  // ==========================================

  afterAll(async () => {
    try {
      if (databaseVerified) {
        // Delete child records before parent records.
        for (const id of batchIds.reverse()) {
          await db.execute(
            `DELETE FROM medicine_batches
             WHERE batch_id = ?`,
            [id]
          );
        }

        for (const id of medicineIds.reverse()) {
          await db.execute(
            `DELETE FROM medicines
             WHERE medicine_id = ?`,
            [id]
          );
        }

        for (const id of manufacturerIds.reverse()) {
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
  // SEARCH FUNCTIONALITY
  // ==========================================

  test("Admin searches available batches by medicine name", async () => {
    const result = await search(medicineAName);

    expect(result.tool).toBe("search_inventory");
    expect(result.count).toBe(3);
    expect(result.hasMore).toBe(false);

    expect(
      result.inventory.map((item) => item.batchId)
    ).toEqual(
      expect.arrayContaining([
        ids.batchA1,
        ids.batchA2,
        ids.batchToday,
      ])
    );
  });

  test("Pharmacist searches by manufacturer name", async () => {
    const result = await search(
      manufacturerAName,
      "Pharmacist"
    );

    expect(result.count).toBe(3);

    expect(
      result.inventory.every(
        (item) =>
          item.manufacturerId ===
          ids.manufacturerA
      )
    ).toBe(true);
  });

  test("Search by batch number finds the correct batch", async () => {
    const result = await search(
      `${runId}-B-AVAILABLE`
    );

    expect(result.count).toBe(1);
    expect(result.inventory[0]).toMatchObject({
      batchId: ids.batchB1,
      medicineId: ids.medicineB,
      stockQuantity: 5,
    });
  });

  test("Medicine search is case-insensitive", async () => {
    const result = await search(
      medicineAName.toLowerCase()
    );

    expect(result.count).toBe(3);
  });

  test("Manufacturer wildcard characters are literal", async () => {
    const result = await search(
      `${runId} Pharma%_`
    );

    expect(result.count).toBe(3);

    expect(
      result.inventory.every(
        (item) =>
          item.manufacturerId ===
          ids.manufacturerA
      )
    ).toBe(true);

    expect(
      result.inventory.some(
        (item) =>
          item.manufacturerId ===
          ids.manufacturerB
      )
    ).toBe(false);
  });

  test("Batch-number wildcard characters are literal", async () => {
    const result = await search(
      `${runId}-A%_`
    );

    expect(result.count).toBe(1);
    expect(result.inventory[0].batchId)
      .toBe(ids.batchA1);
  });

  // ==========================================
  // PAGINATION AND STOCK FILTERING
  // ==========================================

  test("Result limit and hasMore work against MySQL", async () => {
    const result = await search(
      medicineAName,
      "Admin",
      1
    );

    expect(result.count).toBe(1);
    expect(result.inventory).toHaveLength(1);
    expect(result.hasMore).toBe(true);
  });

  test("Expired, inactive and zero-stock batches are excluded", async () => {
    const result = await search(medicineAName);

    const returnedIds = result.inventory.map(
      (item) => item.batchId
    );

    expect(returnedIds.sort((a, b) => a - b))
      .toEqual(
        [
          ids.batchA1,
          ids.batchA2,
          ids.batchToday,
        ].sort((a, b) => a - b)
      );

    expect(returnedIds).not.toContain(
      ids.expiredBatch
    );

    expect(returnedIds).not.toContain(
      ids.inactiveBatch
    );

    expect(returnedIds).not.toContain(
      ids.zeroStockBatch
    );
  });

  test("Inactive medicines and manufacturers are excluded", async () => {
    const inactiveMedicineResult = await search(
      inactiveMedicineName
    );

    const inactiveManufacturerResult = await search(
      disabledManufacturerMedicineName
    );

    expect(inactiveMedicineResult.count).toBe(0);
    expect(inactiveMedicineResult.inventory).toEqual([]);

    expect(inactiveManufacturerResult.count).toBe(0);
    expect(inactiveManufacturerResult.inventory).toEqual([]);
  });

  test("Batch expiring today is still included", async () => {
    const result = await search(
      `${runId}-TODAY`
    );

    expect(result.count).toBe(1);

    expect(result.inventory[0].batchId)
      .toBe(ids.batchToday);

    expect(result.inventory[0].expiryDate)
      .toBe(dates.today);

    expect(result.inventory[0].daysToExpire)
      .toBe(0);
  });

  test("Unknown inventory search returns empty results", async () => {
    const result = await search(
      `${runId} Missing Product`
    );

    expect(result.count).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.inventory).toEqual([]);
  });

  test("SQL injection text cannot expose inventory", async () => {
    const result = await search(
      `${runId}' OR 1=1 --`
    );

    expect(result.count).toBe(0);
    expect(result.inventory).toEqual([]);
  });

  // ==========================================
  // RESPONSE VALIDATION
  // ==========================================

  test("Returns only approved and normalized fields", async () => {
    const result = await search(
      `${runId}-A%_1`
    );

    expect(result.count).toBe(1);

    expect(result.inventory[0]).toEqual({
      medicineId: ids.medicineA,
      medicineName: medicineAName,
      category: "Tablet",
      reorderLevel: 10,

      manufacturerId: ids.manufacturerA,
      manufacturerName: manufacturerAName,

      batchId: ids.batchA1,
      batchNumber: `${runId}-A%_1`,
      stockQuantity: 12,

      expiryDate: dates.in5Days,
      daysToExpire: 5,
    });

    expect(result.inventory[0])
      .not.toHaveProperty("purchasePrice");

    expect(result.inventory[0])
      .not.toHaveProperty("sellingPrice");

    expect(result.note).toContain(
      "Stock quantities are per batch"
    );
  });

  // ==========================================
  // AUTHORIZATION
  // ==========================================

  test("Customer is denied before SQL execution", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        searchInventory({
          role: "Customer",
          searchTerm: medicineAName,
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

  test("Unknown roles are denied", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const role of [
        "Unknown",
        "admin",
        undefined,
      ]) {
        await expect(
          searchInventory({
            role,
            searchTerm: medicineAName,
          })
        ).rejects.toMatchObject({
          status: 403,
        });
      }

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Invalid search terms are rejected before SQL", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const searchTerm of [
        "",
        "   ",
        null,
        123,
        "A".repeat(101),
      ]) {
        await expect(
          searchInventory({
            role: "Admin",
            searchTerm,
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

  test("Invalid result limits are rejected before SQL", async () => {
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
          searchInventory({
            role: "Admin",
            searchTerm: medicineAName,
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

  test("Tool executes a read-only parameterized SQL query", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await searchInventory({
        role: "Admin",
        searchTerm: medicineAName,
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

      expect(sql).toMatch(/\bLIMIT\s+3\b/i);
      expect((sql.match(/\?/g) || []).length).toBe(3);

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
      );

      expect(sql).not.toContain(medicineAName);

      expect(params).toEqual([
        medicineAName,
        medicineAName,
        medicineAName,
      ]);
    } finally {
      spy.mockRestore();
    }
  });
});
