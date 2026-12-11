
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
  checkPublicAvailability,
} = require(
  "../../../ai/tools/inventory.public-availability.tool"
);

describe(
  "Phase 5 - Public Availability Integration",
  () => {
    const runId =
      `AI-PUB-${process.pid}-${Date.now().toString(36)}`;

    let databaseVerified = false;

    const manufacturerIds = [];
    const medicineIds = [];
    const batchIds = [];

    const ids = {};
    let dates;

    const names = {
      shared: `${runId} Shared Tablet`,
      today: `${runId} Today Tablet`,
      expired: `${runId} Expired Tablet`,
      inactiveBatch: `${runId} Inactive Batch Tablet`,
      zeroStock: `${runId} Zero Stock Tablet`,
      noBatches: `${runId} No Batches Tablet`,
      inactiveMedicine: `${runId} Hidden Medicine`,
      inactiveManufacturer: `${runId} Hidden Manufacturer`,
      special: `${runId} Vita%_ C`,
      lookalike: `${runId} VitaXX C`,
    };

    const manufacturers = {
      alpha: `${runId} Alpha Labs`,
      beta: `${runId} Beta Labs`,
      inactive: `${runId} Inactive Labs`,
    };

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

    async function check(
      searchTerm,
      role = "Customer",
      limit = 20
    ) {
      return checkPublicAvailability({
        role,
        searchTerm,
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

      // Use MySQL's date rather than the system clock.
      const [dateRows] = await db.execute(`
        SELECT
          DATE_FORMAT(
            CURDATE(), '%Y-%m-%d'
          ) AS today,

          DATE_FORMAT(
            DATE_ADD(CURDATE(), INTERVAL 30 DAY),
            '%Y-%m-%d'
          ) AS futureDate,

          DATE_FORMAT(
            DATE_SUB(CURDATE(), INTERVAL 1 DAY),
            '%Y-%m-%d'
          ) AS yesterday
      `);

      dates = dateRows[0];

      ids.alphaManufacturer =
        await insertManufacturer(manufacturers.alpha);

      ids.betaManufacturer =
        await insertManufacturer(manufacturers.beta);

      ids.inactiveManufacturer =
        await insertManufacturer(
          manufacturers.inactive,
          0
        );

      // Same medicine name, different manufacturers.
      // Alpha has eligible stock; Beta does not.
      ids.sharedAlpha = await insertMedicine(
        names.shared,
        ids.alphaManufacturer
      );

      ids.sharedBeta = await insertMedicine(
        names.shared,
        ids.betaManufacturer
      );

      ids.today = await insertMedicine(
        names.today,
        ids.alphaManufacturer
      );

      ids.expired = await insertMedicine(
        names.expired,
        ids.alphaManufacturer
      );

      ids.inactiveBatchMedicine = await insertMedicine(
        names.inactiveBatch,
        ids.alphaManufacturer
      );

      ids.zeroStock = await insertMedicine(
        names.zeroStock,
        ids.alphaManufacturer
      );

      ids.noBatches = await insertMedicine(
        names.noBatches,
        ids.alphaManufacturer
      );

      ids.inactiveMedicine = await insertMedicine(
        names.inactiveMedicine,
        ids.alphaManufacturer,
        0
      );

      ids.inactiveManufacturerMedicine =
        await insertMedicine(
          names.inactiveManufacturer,
          ids.inactiveManufacturer
        );

      ids.special = await insertMedicine(
        names.special,
        ids.alphaManufacturer
      );

      ids.lookalike = await insertMedicine(
        names.lookalike,
        ids.alphaManufacturer
      );

      // ========================================
      // AVAILABLE MEDICINES
      // ========================================

      ids.availableBatch = await insertBatch(
        ids.sharedAlpha,
        "AVAILABLE",
        8,
        dates.futureDate
      );

      // An expired batch must not invalidate
      // the separate eligible batch above.
      await insertBatch(
        ids.sharedAlpha,
        "OLD-EXPIRED",
        22,
        dates.yesterday
      );

      // A batch expiring today is eligible.
      await insertBatch(
        ids.today,
        "TODAY",
        3,
        dates.today
      );

      await insertBatch(
        ids.special,
        "SPECIAL",
        5,
        dates.futureDate
      );

      await insertBatch(
        ids.lookalike,
        "LOOKALIKE",
        6,
        dates.futureDate
      );

      // ========================================
      // UNAVAILABLE MEDICINES
      // ========================================

      // Beta manufacturer: only expired stock.
      await insertBatch(
        ids.sharedBeta,
        "BETA-EXPIRED",
        15,
        dates.yesterday
      );

      await insertBatch(
        ids.expired,
        "EXPIRED-ONLY",
        7,
        dates.yesterday
      );

      await insertBatch(
        ids.inactiveBatchMedicine,
        "INACTIVE-ONLY",
        20,
        dates.futureDate,
        0
      );

      await insertBatch(
        ids.zeroStock,
        "ZERO",
        0,
        dates.futureDate
      );

      // ids.noBatches deliberately gets no batch.

      // ========================================
      // HIDDEN CATALOG RECORDS
      // ========================================

      await insertBatch(
        ids.inactiveMedicine,
        "HIDDEN-MEDICINE",
        9,
        dates.futureDate
      );

      await insertBatch(
        ids.inactiveManufacturerMedicine,
        "HIDDEN-MANUFACTURER",
        11,
        dates.futureDate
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
    // PUBLIC AVAILABILITY
    // ==========================================

    test("Customer sees correct availability for two manufacturers", async () => {
      const result = await check(names.shared);

      expect(result.tool).toBe(
        "check_public_availability"
      );

      expect(result.count).toBe(2);
      expect(result.hasMore).toBe(false);

      expect(result.medicines).toEqual([
        {
          medicineName: names.shared,
          category: "Tablet",
          manufacturerName: manufacturers.alpha,
          availability: "Available",
        },
        {
          medicineName: names.shared,
          category: "Tablet",
          manufacturerName: manufacturers.beta,
          availability: "Unavailable",
        },
      ]);
    });

    test("Admin and Pharmacist can use public availability", async () => {
      for (const role of ["Admin", "Pharmacist"]) {
        const result = await check(
          names.shared,
          role
        );

        expect(result.count).toBe(2);

        expect(
          result.medicines[0].availability
        ).toBe("Available");
      }
    });

    test("Batch expiring today is still available", async () => {
      const result = await check(names.today);

      expect(result.count).toBe(1);

      expect(result.medicines[0].availability)
        .toBe("Available");
    });

    test("Expired-only medicine is Unavailable", async () => {
      const result = await check(names.expired);

      expect(result.count).toBe(1);

      expect(result.medicines[0].availability)
        .toBe("Unavailable");
    });

    test("Inactive-only batch is Unavailable", async () => {
      const result = await check(
        names.inactiveBatch
      );

      expect(result.count).toBe(1);

      expect(result.medicines[0].availability)
        .toBe("Unavailable");
    });

    test("Zero-stock batch is Unavailable", async () => {
      const result = await check(names.zeroStock);

      expect(result.count).toBe(1);

      expect(result.medicines[0].availability)
        .toBe("Unavailable");
    });

    test("Medicine without batches is Unavailable", async () => {
      const result = await check(names.noBatches);

      expect(result.count).toBe(1);

      expect(result.medicines[0].availability)
        .toBe("Unavailable");
    });

    test("Inactive medicines and manufacturers are hidden", async () => {
      const inactiveMedicine = await check(
        names.inactiveMedicine
      );

      const inactiveManufacturer = await check(
        names.inactiveManufacturer
      );

      expect(inactiveMedicine.count).toBe(0);
      expect(inactiveMedicine.medicines).toEqual([]);

      expect(inactiveManufacturer.count).toBe(0);
      expect(
        inactiveManufacturer.medicines
      ).toEqual([]);
    });

    test("Medicine search is case-insensitive", async () => {
      const result = await check(
        names.shared.toLowerCase()
      );

      expect(result.count).toBe(2);
    });

    test("SQL wildcard characters are treated literally", async () => {
      const result = await check(
        `${runId} Vita%_`
      );

      expect(result.count).toBe(1);

      expect(result.medicines[0].medicineName)
        .toBe(names.special);

      expect(result.medicines[0].availability)
        .toBe("Available");
    });

    // ==========================================
    // PAGINATION AND NO RESULTS
    // ==========================================

    test("Result limit and hasMore work against MySQL", async () => {
      const result = await check(
        names.shared,
        "Customer",
        1
      );

      expect(result.count).toBe(1);
      expect(result.medicines).toHaveLength(1);
      expect(result.hasMore).toBe(true);
    });

    test("Maximum limit of 50 is supported", async () => {
      const result = await check(
        runId,
        "Customer",
        50
      );

      expect(result.count)
        .toBeLessThanOrEqual(50);

      expect(result.hasMore).toBe(false);
    });

    test("Unknown medicine is not falsely marked Unavailable", async () => {
      const result = await check(
        `${runId} Never-Exists`
      );

      expect(result.count).toBe(0);
      expect(result.medicines).toEqual([]);
      expect(result.hasMore).toBe(false);

      expect(result.note).toContain(
        "Availability is unknown"
      );
    });

    test("SQL injection text cannot expose catalog records", async () => {
      const result = await check(
        `${runId}' OR 1=1 --`
      );

      expect(result.count).toBe(0);
      expect(result.medicines).toEqual([]);
    });

    // ==========================================
    // PUBLIC INFORMATION SECURITY
    // ==========================================

    test("Customer receives only approved public fields", async () => {
      const result = await check(names.shared);

      const expectedFields = [
        "medicineName",
        "category",
        "manufacturerName",
        "availability",
      ].sort();

      for (const medicine of result.medicines) {
        expect(Object.keys(medicine).sort())
          .toEqual(expectedFields);

        expect(medicine)
          .not.toHaveProperty("stockQuantity");

        expect(medicine)
          .not.toHaveProperty("batchNumber");

        expect(medicine)
          .not.toHaveProperty("batchId");

        expect(medicine)
          .not.toHaveProperty("reorderLevel");

        expect(medicine)
          .not.toHaveProperty("purchasePrice");

        expect(medicine)
          .not.toHaveProperty("sellingPrice");

        expect(medicine)
          .not.toHaveProperty("expiryDate");
      }

      expect(result.note).toContain(
        "not a stock reservation"
      );
    });

    test("Availability updates when eligible stock changes", async () => {
      // Only update this test's temporary batch.
      await db.execute(
        `UPDATE medicine_batches
         SET stock_quantity = 0
         WHERE batch_id = ?`,
        [ids.availableBatch]
      );

      try {
        const result = await check(names.shared);

        const alpha = result.medicines.find(
          (item) =>
            item.manufacturerName ===
            manufacturers.alpha
        );

        expect(alpha.availability)
          .toBe("Unavailable");
      } finally {
        // Always restore the original fixture stock.
        await db.execute(
          `UPDATE medicine_batches
           SET stock_quantity = 8
           WHERE batch_id = ?`,
          [ids.availableBatch]
        );
      }

      const restored = await check(names.shared);

      const alpha = restored.medicines.find(
        (item) =>
          item.manufacturerName ===
          manufacturers.alpha
      );

      expect(alpha.availability).toBe("Available");
    });

    // ==========================================
    // AUTHORIZATION AND VALIDATION
    // ==========================================

    test("Unknown roles are denied before database access", async () => {
      const spy = jest.spyOn(db, "execute");

      try {
        for (const role of [
          "Unknown",
          "customer",
          undefined,
          null,
        ]) {
          await expect(
            checkPublicAvailability({
              role,
              searchTerm: names.shared,
            })
          ).rejects.toMatchObject({
            status: 403,
            code: "AI_TOOL_FORBIDDEN",
          });
        }

        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    test("Invalid inputs are rejected before SQL", async () => {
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
            checkPublicAvailability({
              role: "Customer",
              searchTerm,
            })
          ).rejects.toMatchObject({
            status: 400,
            code: "AI_TOOL_INVALID_ARGUMENTS",
          });
        }

        for (const limit of [
          0,
          -1,
          51,
          1.5,
          "20",
          null,
        ]) {
          await expect(
            checkPublicAvailability({
              role: "Customer",
              searchTerm: names.shared,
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
        await checkPublicAvailability({
          role: "Customer",
          searchTerm: names.shared,
          limit: 2,
        });

        expect(spy).toHaveBeenCalledTimes(1);

        const [sql, params] = spy.mock.calls[0];

        expect(sql.trim()).toMatch(/^SELECT\b/i);

        expect(sql).toMatch(
          /\bFROM medicines m\b/i
        );

        expect(sql).toMatch(
          /\bJOIN manufacturers mf\b/i
        );

        expect(sql).toMatch(
          /\bEXISTS\s*\(/i
        );

        expect(sql).toMatch(
          /\bFROM medicine_batches b\b/i
        );

        expect(sql).toMatch(
          /\bLIMIT\s+\d+\b/i
        );

        expect(sql).not.toMatch(
          /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
        );

        expect(sql).not.toContain(names.shared);

        expect(params).toEqual([
          names.shared]);
        expect(sql).toMatch(/\bLIMIT\s+3\b/i);
      } finally {
        spy.mockRestore();
      }
    });
  }
);
