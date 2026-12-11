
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
// PHASE 7 - MEDICINE SALES HISTORY INTEGRATION TESTS
//
// Real MySQL database.
//
// Verifies:
// - Historical sales accuracy
// - Distinct sale counts
// - Multiple batches of one medicine
// - UTC date boundaries
// - Daily sales aggregation
// - Medicine isolation
// - Inactive medicine history
// - History limits and truncation
// - Admin-only access
// - Privacy protection
// - Safe test-data cleanup
// =====================================================

const db = require("../../../config/db");

const {
  getMedicineSalesHistory,
} = require(
  "../../../ai/tools/sales.medicine-history.tool"
);

jest.setTimeout(30000);

describe(
  "Phase 7 - Medicine Sales History MySQL Integration",
  () => {
    const runId =
      `AI-MH-${process.pid}-${Date.now().toString(36)}`;

    const START_DATE = "2034-05-14";
    const END_DATE = "2034-05-16";

    const ids = {
      manufacturer: null,
      targetMedicine: null,
      otherMedicine: null,
      firstBatch: null,
      secondBatch: null,
      otherBatch: null,
      pharmacist: null,
      customer: null,
    };

    const created = {
      manufacturers: [],
      medicines: [],
      batches: [],
      users: [],
      sales: [],
    };

    const names = {
      manufacturer: `${runId} Manufacturer`,
      targetMedicine: `${runId} Target Tablet`,
      otherMedicine: `${runId} Other Tablet`,
      pharmacist: `${runId} Pharmacist`,
      customer: `${runId} Customer`,
    };

    // ===========================================
    // TEST FIXTURE HELPERS
    // ===========================================

    async function insertManufacturer() {
      const [result] = await db.execute(
        `INSERT INTO manufacturers
         (
           name,
           is_active
         )
         VALUES (?, ?)`,
        [
          names.manufacturer,
          0,
        ]
      );

      created.manufacturers.push(
        result.insertId
      );

      return result.insertId;
    }

    async function insertMedicine(
      name,
      isActive = 1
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
          ids.manufacturer,
          name,
          "Tablet",
          10,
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
      suffix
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
          "99.00",
          100,
          "2036-12-31",
          1,
        ]
      );

      created.batches.push(
        result.insertId
      );

      return result.insertId;
    }

    async function insertUser(
      role,
      name,
      suffix
    ) {
      const [result] = await db.execute(
        `INSERT INTO users
         (
           name,
           email,
           password_hash,
           role
         )
         VALUES (?, ?, ?, ?)`,
        [
          name,
          `${runId}-${suffix}@example.test`,
          "integration-test-placeholder-hash",
          role,
        ]
      );

      created.users.push(
        result.insertId
      );

      return result.insertId;
    }

    async function insertSale(
      timestamp,
      totalAmount
    ) {
      const epoch =
        Date.parse(timestamp) / 1000;

      const [result] = await db.execute(
        `INSERT INTO sales
         (
           customer_id,
           pharmacist_id,
           total_amount,
           payment_mode,
           created_at
         )
         VALUES (?, ?, ?, ?, FROM_UNIXTIME(?))`,
        [
          ids.customer,
          ids.pharmacist,
          totalAmount,
          "Cash",
          epoch,
        ]
      );

      created.sales.push(
        result.insertId
      );

      return result.insertId;
    }

    async function insertSaleItem({
      saleId,
      medicineId,
      batchId,
      quantity,
      sellingPrice,
      subtotal,
    }) {
      await db.execute(
        `INSERT INTO sale_items
         (
           sale_id,
           medicine_id,
           batch_id,
           quantity,
           selling_price,
           subtotal
         )
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          saleId,
          medicineId,
          batchId,
          quantity,
          sellingPrice,
          subtotal,
        ]
      );
    }

    function execute(overrides = {}) {
      return getMedicineSalesHistory({
        role: "Admin",
        medicineId: ids.targetMedicine,
        startDate: START_DATE,
        endDate: END_DATE,
        ...overrides,
      });
    }

    // ===========================================
    // CREATE REAL TEST DATA
    // ===========================================

    beforeAll(async () => {
      // SAFETY:
      // Verify actual connected database
      // before performing any INSERT operations.

      const [databaseRows] =
        await db.execute(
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

      // ---------------------------------------
      // 1. Manufacturer and medicines
      // ---------------------------------------

      ids.manufacturer =
        await insertManufacturer();

      // Target medicine is intentionally inactive.
      ids.targetMedicine =
        await insertMedicine(
          names.targetMedicine,
          0
        );

      ids.otherMedicine =
        await insertMedicine(
          names.otherMedicine,
          1
        );

      // ---------------------------------------
      // 2. Medicine batches
      // ---------------------------------------

      ids.firstBatch =
        await insertBatch(
          ids.targetMedicine,
          "A"
        );

      ids.secondBatch =
        await insertBatch(
          ids.targetMedicine,
          "B"
        );

      ids.otherBatch =
        await insertBatch(
          ids.otherMedicine,
          "C"
        );

      // ---------------------------------------
      // 3. Users
      // ---------------------------------------

      ids.pharmacist =
        await insertUser(
          "Pharmacist",
          names.pharmacist,
          "pharmacist"
        );

      ids.customer =
        await insertUser(
          "Customer",
          names.customer,
          "customer"
        );

      // ---------------------------------------
      // SALE 1
      // Exact start boundary.
      //
      // Target:
      // Batch A: 2 units = 20.00
      // Batch B: 3 units = 37.50
      //
      // Other medicine:
      // 4 units = 32.00
      //
      // Sale total = 89.50
      // Target total = 57.50
      // ---------------------------------------

      const sale1 = await insertSale(
        "2034-05-14T00:00:00Z",
        "89.50"
      );

      await insertSaleItem({
        saleId: sale1,
        medicineId: ids.targetMedicine,
        batchId: ids.firstBatch,
        quantity: 2,
        sellingPrice: "10.00",
        subtotal: "20.00",
      });

      await insertSaleItem({
        saleId: sale1,
        medicineId: ids.targetMedicine,
        batchId: ids.secondBatch,
        quantity: 3,
        sellingPrice: "12.50",
        subtotal: "37.50",
      });

      await insertSaleItem({
        saleId: sale1,
        medicineId: ids.otherMedicine,
        batchId: ids.otherBatch,
        quantity: 4,
        sellingPrice: "8.00",
        subtotal: "32.00",
      });

      // ---------------------------------------
      // SALE 2
      // Same UTC day, separate sale.
      //
      // Target: 1 unit = 10.00
      // ---------------------------------------

      const sale2 = await insertSale(
        "2034-05-14T18:30:00Z",
        "10.00"
      );

      await insertSaleItem({
        saleId: sale2,
        medicineId: ids.targetMedicine,
        batchId: ids.firstBatch,
        quantity: 1,
        sellingPrice: "10.00",
        subtotal: "10.00",
      });

      // ---------------------------------------
      // SALE 3
      // Middle day: only another medicine.
      //
      // Other medicine: 2 units = 16.00
      // ---------------------------------------

      const sale3 = await insertSale(
        "2034-05-15T12:00:00Z",
        "16.00"
      );

      await insertSaleItem({
        saleId: sale3,
        medicineId: ids.otherMedicine,
        batchId: ids.otherBatch,
        quantity: 2,
        sellingPrice: "8.00",
        subtotal: "16.00",
      });

      // ---------------------------------------
      // SALE 4
      // Exact final second of end date.
      //
      // Target: 4 units = 50.00
      // ---------------------------------------

      const sale4 = await insertSale(
        "2034-05-16T23:59:59Z",
        "50.00"
      );

      await insertSaleItem({
        saleId: sale4,
        medicineId: ids.targetMedicine,
        batchId: ids.secondBatch,
        quantity: 4,
        sellingPrice: "12.50",
        subtotal: "50.00",
      });

      // ---------------------------------------
      // SALE 5 - BEFORE RANGE
      //
      // Must be excluded.
      // Target: 9 units = 90.00
      // ---------------------------------------

      const sale5 = await insertSale(
        "2034-05-13T23:59:59Z",
        "90.00"
      );

      await insertSaleItem({
        saleId: sale5,
        medicineId: ids.targetMedicine,
        batchId: ids.firstBatch,
        quantity: 9,
        sellingPrice: "10.00",
        subtotal: "90.00",
      });

      // ---------------------------------------
      // SALE 6 - AFTER RANGE
      //
      // Must be excluded.
      // Target: 8 units = 100.00
      // ---------------------------------------

      const sale6 = await insertSale(
        "2034-05-17T00:00:00Z",
        "100.00"
      );

      await insertSaleItem({
        saleId: sale6,
        medicineId: ids.targetMedicine,
        batchId: ids.secondBatch,
        quantity: 8,
        sellingPrice: "12.50",
        subtotal: "100.00",
      });
    });

    // ===========================================
    // CLEANUP
    //
    // Delete ONLY records created by this suite.
    // Foreign-key-safe deletion order.
    // ===========================================

    afterAll(async () => {
      try {
        for (const saleId of created.sales) {
          await db.execute(
            "DELETE FROM sale_items WHERE sale_id = ?",
            [saleId]
          );
        }

        for (const saleId of created.sales) {
          await db.execute(
            "DELETE FROM sales WHERE sale_id = ?",
            [saleId]
          );
        }

        for (const batchId of created.batches) {
          await db.execute(
            "DELETE FROM medicine_batches WHERE batch_id = ?",
            [batchId]
          );
        }

        for (const medicineId of created.medicines) {
          await db.execute(
            "DELETE FROM medicines WHERE medicine_id = ?",
            [medicineId]
          );
        }

        for (const manufacturerId of created.manufacturers) {
          await db.execute(
            "DELETE FROM manufacturers WHERE manufacturer_id = ?",
            [manufacturerId]
          );
        }

        for (const userId of created.users) {
          await db.execute(
            "DELETE FROM users WHERE user_id = ?",
            [userId]
          );
        }
      } finally {
        await db.end();
      }
    });

    // ===========================================
    // MEDICINE METADATA
    // ===========================================

    test("Admin retrieves real medicine history", async () => {
      const result = await execute();

      expect(result.tool).toBe(
        "get_medicine_sales_history"
      );

      expect(result.medicine).toEqual({
        medicineId: ids.targetMedicine,
        medicineName: names.targetMedicine,
        manufacturerName: names.manufacturer,
      });
    });

    test("returns correct UTC reporting period", async () => {
      const result = await execute();

      expect(result.period).toEqual({
        startDate: START_DATE,
        endDate: END_DATE,
        timeZone: "UTC",
        dayCount: 3,
      });
    });

    test("includes inactive medicine history", async () => {
      const [rows] = await db.execute(
        `SELECT is_active
         FROM medicines
         WHERE medicine_id = ?`,
        [ids.targetMedicine]
      );

      expect(
        Number(rows[0].is_active)
      ).toBe(0);

      const result = await execute();

      expect(result.summary.totalUnitsSold)
        .toBe(10);
    });

    test("includes inactive manufacturer history", async () => {
      const [rows] = await db.execute(
        `SELECT is_active
         FROM manufacturers
         WHERE manufacturer_id = ?`,
        [ids.manufacturer]
      );

      expect(
        Number(rows[0].is_active)
      ).toBe(0);

      const result = await execute();

      expect(
        result.medicine.manufacturerName
      ).toBe(names.manufacturer);

      expect(
        result.summary.grossSalesAmount
      ).toBe("117.50");
    });

    // ===========================================
    // SUMMARY ACCURACY
    // ===========================================

    test("returns exact full-period sales totals", async () => {
      const result = await execute();

      expect(result.summary).toEqual({
        saleCount: 3,
        totalUnitsSold: 10,
        grossSalesAmount: "117.50",
      });
    });

    test("counts distinct sales instead of sale items", async () => {
      const result = await execute();

      // Four target sale item rows,
      // but only three distinct sales.

      expect(result.summary.saleCount)
        .toBe(3);
    });

    test("aggregates quantities across medicine batches", async () => {
      const result = await execute();

      expect(
        result.summary.totalUnitsSold
      ).toBe(10);
    });

    test("uses historical subtotals instead of current batch prices", async () => {
      const result = await execute();

      // Current batch price is 99.00.
      // Historical prices were 10.00 and 12.50.

      expect(
        result.summary.grossSalesAmount
      ).toBe("117.50");

      expect(
        result.summary.grossSalesAmount
      ).not.toBe("990.00");
    });

    test("excludes other medicines from mixed sales", async () => {
      const result = await execute();

      expect(result.summary.totalUnitsSold)
        .toBe(10);

      expect(result.summary.grossSalesAmount)
        .toBe("117.50");

      // Other medicine generated 48.00.
      // It must not be included.

      expect(result.summary.grossSalesAmount)
        .not.toBe("165.50");
    });

    // ===========================================
    // DAILY HISTORY
    // ===========================================

    test("returns correct daily sales aggregates", async () => {
      const result = await execute();

      expect(result.history.days).toEqual([
        {
          date: "2034-05-16",
          saleCount: 1,
          unitsSold: 4,
          grossSalesAmount: "50.00",
        },
        {
          date: "2034-05-14",
          saleCount: 2,
          unitsSold: 6,
          grossSalesAmount: "67.50",
        },
      ]);
    });

    test("daily history is ordered newest first", async () => {
      const result = await execute();

      expect(
        result.history.days.map(
          (day) => day.date
        )
      ).toEqual([
        "2034-05-16",
        "2034-05-14",
      ]);

      expect(result.history.order)
        .toBe("newest_first");
    });

    test("aggregates multiple sales on the same UTC day", async () => {
      const result = await execute();

      const day = result.history.days.find(
        (item) =>
          item.date === "2034-05-14"
      );

      expect(day).toEqual({
        date: "2034-05-14",
        saleCount: 2,
        unitsSold: 6,
        grossSalesAmount: "67.50",
      });
    });

    test("omits days with no sales of the selected medicine", async () => {
      const result = await execute();

      expect(result.history.count)
        .toBe(2);

      expect(
        result.history.days.map(
          (day) => day.date
        )
      ).not.toContain("2034-05-15");
    });

    // ===========================================
    // UTC DATE BOUNDARIES
    // ===========================================

    test("includes the exact start date boundary", async () => {
      const result = await execute({
        startDate: "2034-05-14",
        endDate: "2034-05-14",
      });

      expect(result.summary).toEqual({
        saleCount: 2,
        totalUnitsSold: 6,
        grossSalesAmount: "67.50",
      });
    });

    test("includes the final second of the end date", async () => {
      const result = await execute({
        startDate: "2034-05-16",
        endDate: "2034-05-16",
      });

      expect(result.summary).toEqual({
        saleCount: 1,
        totalUnitsSold: 4,
        grossSalesAmount: "50.00",
      });
    });

    test("excludes sales immediately before the start date", async () => {
      const result = await execute();

      expect(
        result.history.days.map(
          (day) => day.date
        )
      ).not.toContain("2034-05-13");

      expect(result.summary.totalUnitsSold)
        .toBe(10);
    });

    test("excludes midnight immediately after the end date", async () => {
      const result = await execute();

      expect(
        result.history.days.map(
          (day) => day.date
        )
      ).not.toContain("2034-05-17");

      expect(result.summary.totalUnitsSold)
        .toBe(10);
    });

    test("earlier sale is included when its date is requested", async () => {
      const result = await execute({
        startDate: "2034-05-13",
        endDate: "2034-05-13",
      });

      expect(result.summary).toEqual({
        saleCount: 1,
        totalUnitsSold: 9,
        grossSalesAmount: "90.00",
      });
    });

    test("later sale is included when its date is requested", async () => {
      const result = await execute({
        startDate: "2034-05-17",
        endDate: "2034-05-17",
      });

      expect(result.summary).toEqual({
        saleCount: 1,
        totalUnitsSold: 8,
        grossSalesAmount: "100.00",
      });
    });

    // ===========================================
    // MEDICINE ISOLATION
    // ===========================================

    test("another medicine returns its own history", async () => {
      const result = await execute({
        medicineId: ids.otherMedicine,
      });

      expect(result.medicine.medicineId)
        .toBe(ids.otherMedicine);

      expect(result.summary).toEqual({
        saleCount: 2,
        totalUnitsSold: 6,
        grossSalesAmount: "48.00",
      });

      expect(result.history.days).toEqual([
        {
          date: "2034-05-15",
          saleCount: 1,
          unitsSold: 2,
          grossSalesAmount: "16.00",
        },
        {
          date: "2034-05-14",
          saleCount: 1,
          unitsSold: 4,
          grossSalesAmount: "32.00",
        },
      ]);
    });

    // ===========================================
    // LIMIT AND TRUNCATION
    // ===========================================

    test("uses default history limit of 20", async () => {
      const result = await execute();

      expect(result.history.limit)
        .toBe(20);

      expect(result.history.count)
        .toBe(2);

      expect(result.history.hasMore)
        .toBe(false);
    });

    test("limit of one returns only the latest day", async () => {
      const result = await execute({
        limit: 1,
      });

      expect(result.history).toEqual({
        count: 1,
        limit: 1,
        hasMore: true,
        order: "newest_first",
        days: [
          {
            date: "2034-05-16",
            saleCount: 1,
            unitsSold: 4,
            grossSalesAmount: "50.00",
          },
        ],
      });
    });

    test("history limit does not truncate full-period totals", async () => {
      const result = await execute({
        limit: 1,
      });

      expect(result.summary).toEqual({
        saleCount: 3,
        totalUnitsSold: 10,
        grossSalesAmount: "117.50",
      });

      expect(result.history.count)
        .toBe(1);

      expect(result.history.hasMore)
        .toBe(true);
    });

    test("hasMore is false when limit equals available days", async () => {
      const result = await execute({
        limit: 2,
      });

      expect(result.history.count)
        .toBe(2);

      expect(result.history.hasMore)
        .toBe(false);
    });

    test("maximum limit works against real MySQL", async () => {
      const result = await execute({
        limit: 50,
      });

      expect(result.history.limit)
        .toBe(50);

      expect(result.history.count)
        .toBe(2);

      expect(result.history.hasMore)
        .toBe(false);
    });

    // ===========================================
    // EMPTY AND NOT-FOUND RESULTS
    // ===========================================

    test("existing medicine without sales returns zero totals", async () => {
      const result = await execute({
        startDate: "2034-05-18",
        endDate: "2034-05-20",
      });

      expect(result.summary).toEqual({
        saleCount: 0,
        totalUnitsSold: 0,
        grossSalesAmount: "0.00",
      });

      expect(result.history.days)
        .toEqual([]);

      expect(result.history.count)
        .toBe(0);

      expect(result.history.hasMore)
        .toBe(false);
    });

    test("unknown medicine returns not-found error", async () => {
      await expect(
        execute({
          medicineId: Number.MAX_SAFE_INTEGER,
        })
      ).rejects.toMatchObject({
        status: 404,
        code: "AI_MEDICINE_NOT_FOUND",
      });
    });

    // ===========================================
    // ROLE SECURITY
    // ===========================================

    test.each([
      "Pharmacist",
      "Customer",
      "Unknown",
      "admin",
      undefined,
    ])(
      "Unauthorized role %p cannot access medicine sales",
      async (role) => {
        await expect(
          execute({ role })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });
      }
    );

    // ===========================================
    // INPUT VALIDATION
    // ===========================================

    test.each([
      0,
      -1,
      "5",
      1.5,
      null,
    ])(
      "Invalid medicine ID %p is rejected",
      async (medicineId) => {
        await expect(
          execute({ medicineId })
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
      "5",
      1.5,
      null,
    ])(
      "Invalid history limit %p is rejected",
      async (limit) => {
        await expect(
          execute({ limit })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }
    );

    test("rejects an invalid calendar date", async () => {
      await expect(
        execute({
          startDate: "2034-02-30",
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    test("rejects reversed reporting dates", async () => {
      await expect(
        execute({
          startDate: END_DATE,
          endDate: START_DATE,
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    test("rejects reporting periods longer than 366 days", async () => {
      await expect(
        execute({
          startDate: "2032-01-01",
          endDate: "2034-05-16",
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    test("rejects SQL injection in medicine ID", async () => {
      await expect(
        execute({
          medicineId: "1 OR 1=1",
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    test("rejects SQL injection in reporting dates", async () => {
      await expect(
        execute({
          startDate: "2034-05-14' OR 1=1 --",
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    // ===========================================
    // PRIVACY AND RESPONSE CONTRACT
    // ===========================================

    test("never exposes private customer or pharmacist information", async () => {
      const result = await execute();

      const serialized =
        JSON.stringify(result);

      for (const forbidden of [
        "customerId",
        "customer_id",
        "customerName",
        "pharmacistId",
        "pharmacist_id",
        "pharmacistName",
        "password_hash",
        "sale_item_id",
        "batch_id",
        names.customer,
        names.pharmacist,
        "@example.test",
      ]) {
        expect(serialized)
          .not.toContain(forbidden);
      }
    });

    test("daily rows expose only approved fields", async () => {
      const result = await execute();

      for (const day of result.history.days) {
        expect(
          Object.keys(day).sort()
        ).toEqual([
          "date",
          "grossSalesAmount",
          "saleCount",
          "unitsSold",
        ]);
      }
    });

    test("returns money values as decimal strings", async () => {
      const result = await execute();

      expect(
        typeof result.summary.grossSalesAmount
      ).toBe("string");

      expect(
        result.summary.grossSalesAmount
      ).toMatch(/^\d+\.\d{2}$/);

      for (const day of result.history.days) {
        expect(
          day.grossSalesAmount
        ).toMatch(/^\d+\.\d{2}$/);
      }
    });

    test("does not describe gross sales as profit", async () => {
      const result = await execute();

      expect(result.note)
        .toContain("Gross revenue is not profit.");
    });

    test("truncated history explains that earlier sales may be omitted", async () => {
      const result = await execute({
        limit: 1,
      });

      expect(result.history.hasMore)
        .toBe(true);

      expect(result.note)
        .toContain(
          "Omitted dates may include earlier sales"
        );
    });

    // ===========================================
    // READ-ONLY DATA PROTECTION
    // ===========================================

    test("analytics execution does not modify batch stock", async () => {
      const [before] = await db.execute(
        `SELECT batch_id, stock_quantity
         FROM medicine_batches
         WHERE medicine_id = ?
         ORDER BY batch_id`,
        [ids.targetMedicine]
      );

      await execute();

      const [after] = await db.execute(
        `SELECT batch_id, stock_quantity
         FROM medicine_batches
         WHERE medicine_id = ?
         ORDER BY batch_id`,
        [ids.targetMedicine]
      );

      expect(after).toEqual(before);
    });

    test("repeated analytics requests return consistent results", async () => {
      const first = await execute();

      const second = await execute();

      expect(second).toEqual(first);
    });
  }
);
