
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


// ==================================================
// PHASE 7 - SALES BY MANUFACTURER INTEGRATION
//
// Real MySQL test database only.
//
// Tests:
// - Quantity and revenue ranking
// - Distinct sales and medicine counts
// - Historical sale item subtotals
// - Inactive manufacturers and medicines
// - UTC reporting boundaries
// - Result limits
// - Secure Admin registry execution
// - Role restrictions
// - Input validation
// - Data privacy
//
// Temporary fixtures are deleted after testing.
// ==================================================

const db = require("../../../config/db");

const {
  getSalesByManufacturer,
} = require(
  "../../../ai/tools/sales.manufacturer.tool"
);

const {
  executeRegisteredTool,
} = require("../../../ai/tools/tool.registry");

const TOOL_NAME = "get_sales_by_manufacturer";

const ADMIN = {
  role: "Admin",
  userId: 1,
};

const START_DATE = "2034-04-14";
const END_DATE = "2034-04-16";

const DEFAULT_INPUT = {
  role: "Admin",
  startDate: START_DATE,
  endDate: END_DATE,
};

function utcSeconds(value) {
  return Date.parse(value) / 1000;
}

describe(
  "Phase 7 - Sales by Manufacturer Integration",
  () => {
    const runId =
      `AI-MFR-${process.pid}-${Date.now().toString(36)}`;

    let verifiedTestDatabase = false;
    let pharmacistId = null;

    const manufacturerRecords = [];
    const medicineRecords = [];
    const batchRecords = [];
    const saleIds = [];
    const saleItemRecords = [];

    const makers = {
      alpha: null,
      beta: null,
      gamma: null,
    };

    const medicines = {
      alpha1: null,
      alpha2: null,
      beta1: null,
      gamma1: null,
    };

    const batches = {
      alpha1: null,
      alpha2: null,
      beta1: null,
      gamma1: null,
    };

    const names = {
      alpha: `${runId} Alpha Labs`,
      beta: `${runId} Beta Pharma`,
      gamma: `${runId} Gamma Health`,
    };

    // ==========================================
    // FIXTURE HELPERS
    // ==========================================

    async function createManufacturer(
      name,
      isActive = 1
    ) {
      const [result] = await db.execute(
        `
          INSERT INTO manufacturers
          (
            name,
            is_active
          )
          VALUES (?, ?)
        `,
        [name, isActive]
      );

      manufacturerRecords.push({
        id: result.insertId,
        name,
      });

      return result.insertId;
    }

    async function createMedicine({
      manufacturerId,
      name,
      isActive = 1,
    }) {
      const [result] = await db.execute(
        `
          INSERT INTO medicines
          (
            manufacturer_id,
            name,
            category,
            reorder_level,
            is_active
          )
          VALUES (?, ?, ?, ?, ?)
        `,
        [
          manufacturerId,
          name,
          "Tablet",
          10,
          isActive,
        ]
      );

      medicineRecords.push({
        id: result.insertId,
        manufacturerId,
      });

      return result.insertId;
    }

    async function createBatch({
      medicineId,
      batchNumber,
      sellingPrice,
    }) {
      const [result] = await db.execute(
        `
          INSERT INTO medicine_batches
          (
            medicine_id,
            batch_number,
            purchase_price,
            selling_price,
            stock_quantity,
            expiry_date,
            is_active
          )
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `,
        [
          medicineId,
          batchNumber,
          "5.00",
          sellingPrice,
          100,
          "2036-12-31",
          1,
        ]
      );

      batchRecords.push({
        id: result.insertId,
        medicineId,
      });

      return result.insertId;
    }

    async function createSale({
      amount,
      timestamp,
      paymentMode = "Cash",
    }) {
      const [result] = await db.execute(
        `
          INSERT INTO sales
          (
            customer_id,
            pharmacist_id,
            total_amount,
            payment_mode,
            created_at
          )
          VALUES (
            NULL,
            ?,
            ?,
            ?,
            FROM_UNIXTIME(?)
          )
        `,
        [
          pharmacistId,
          amount,
          paymentMode,
          utcSeconds(timestamp),
        ]
      );

      saleIds.push(result.insertId);

      return result.insertId;
    }

    async function createSaleItem({
      saleId,
      medicineId,
      batchId,
      quantity,
      sellingPrice,
      subtotal,
    }) {
      const [result] = await db.execute(
        `
          INSERT INTO sale_items
          (
            sale_id,
            medicine_id,
            batch_id,
            quantity,
            selling_price,
            subtotal
          )
          VALUES (?, ?, ?, ?, ?, ?)
        `,
        [
          saleId,
          medicineId,
          batchId,
          quantity,
          sellingPrice,
          subtotal,
        ]
      );

      saleItemRecords.push({
        id: result.insertId,
        saleId,
      });

      return result.insertId;
    }

    function readManufacturerSales(overrides = {}) {
      return getSalesByManufacturer({
        ...DEFAULT_INPUT,
        ...overrides,
      });
    }

    function findManufacturer(result, manufacturerId) {
      return result.manufacturers.find(
        (item) =>
          item.manufacturerId === manufacturerId
      );
    }

    // ==========================================
    // DATABASE SETUP
    // ==========================================

    beforeAll(async () => {
      // Absolutely no fixture writes before this check.
      const [databaseRows] = await db.execute(
        "SELECT DATABASE() AS db_name"
      );

      const databaseName =
        databaseRows[0]?.db_name;

      if (databaseName !== "smart_pharmacy_test") {
        throw new Error(
          `UNSAFE DATABASE: ${databaseName}. ` +
          "Expected smart_pharmacy_test."
        );
      }

      verifiedTestDatabase = true;

      // Use a separate month from all previous
      // Admin analytics integration tests.
      const [existingRows] = await db.execute(
        `
          SELECT COUNT(*) AS existing_count
          FROM sales
          WHERE created_at >= FROM_UNIXTIME(?)
            AND created_at < FROM_UNIXTIME(?)
        `,
        [
          utcSeconds("2034-04-01T00:00:00Z"),
          utcSeconds("2034-05-01T00:00:00Z"),
        ]
      );

      if (
        Number(existingRows[0].existing_count) !== 0
      ) {
        throw new Error(
          "TEST_DATE_RANGE_ALREADY_CONTAINS_SALES"
        );
      }

      // ========================================
      // CREATE THREE MANUFACTURERS
      // ========================================

      makers.alpha = await createManufacturer(
        names.alpha
      );

      makers.beta = await createManufacturer(
        names.beta
      );

      // Inactive manufacturer must remain
      // represented in historical analytics.
      makers.gamma = await createManufacturer(
        names.gamma,
        0
      );

      // ========================================
      // CREATE FOUR MEDICINES
      // ========================================

      medicines.alpha1 = await createMedicine({
        manufacturerId: makers.alpha,
        name: `${runId} Alpha Tablet`,
      });

      medicines.alpha2 = await createMedicine({
        manufacturerId: makers.alpha,
        name: `${runId} Alpha Capsule`,
      });

      medicines.beta1 = await createMedicine({
        manufacturerId: makers.beta,
        name: `${runId} Beta Tablet`,
      });

      medicines.gamma1 = await createMedicine({
        manufacturerId: makers.gamma,
        name: `${runId} Gamma Tablet`,
        isActive: 0,
      });

      // ========================================
      // CREATE BATCHES
      // ========================================

      batches.alpha1 = await createBatch({
        medicineId: medicines.alpha1,
        batchNumber: `${runId}-A1`,
        sellingPrice: "25.00",
      });

      batches.alpha2 = await createBatch({
        medicineId: medicines.alpha2,
        batchNumber: `${runId}-A2`,
        sellingPrice: "8.00",
      });

      batches.beta1 = await createBatch({
        medicineId: medicines.beta1,
        batchNumber: `${runId}-B1`,
        sellingPrice: "50.00",
      });

      batches.gamma1 = await createBatch({
        medicineId: medicines.gamma1,
        batchNumber: `${runId}-G1`,
        sellingPrice: "18.00",
      });

      // ========================================
      // CREATE TEST PHARMACIST
      // ========================================

      const [userResult] = await db.execute(
        `
          INSERT INTO users
          (
            name,
            email,
            password_hash,
            role
          )
          VALUES (?, ?, ?, ?)
        `,
        [
          `Manufacturer Test Pharmacist ${runId}`,
          `${runId.toLowerCase()}@example.test`,
          "TEST_ACCOUNT_NOT_FOR_LOGIN",
          "Pharmacist",
        ]
      );

      pharmacistId = userResult.insertId;

      // ========================================
      // SALE 1 - APRIL 14, UTC MIDNIGHT
      //
      // Alpha medicine 1: 3 units, 30.00
      // Alpha medicine 2: 2 units, 10.00
      // Beta medicine 1:  2 units, 80.00
      //
      // Total sale: 120.00
      // ========================================

      const sale1 = await createSale({
        amount: "120.00",
        timestamp: "2034-04-14T00:00:00Z",
        paymentMode: "Cash",
      });

      await createSaleItem({
        saleId: sale1,
        medicineId: medicines.alpha1,
        batchId: batches.alpha1,
        quantity: 3,
        sellingPrice: "10.00",
        subtotal: "30.00",
      });

      await createSaleItem({
        saleId: sale1,
        medicineId: medicines.alpha2,
        batchId: batches.alpha2,
        quantity: 2,
        sellingPrice: "5.00",
        subtotal: "10.00",
      });

      await createSaleItem({
        saleId: sale1,
        medicineId: medicines.beta1,
        batchId: batches.beta1,
        quantity: 2,
        sellingPrice: "40.00",
        subtotal: "80.00",
      });

      // ========================================
      // SALE 2 - APRIL 15
      //
      // Alpha medicine 1: 2 units, 20.00
      // Beta medicine 1:  1 unit,  40.00
      //
      // Total sale: 60.00
      // ========================================

      const sale2 = await createSale({
        amount: "60.00",
        timestamp: "2034-04-15T12:30:00Z",
        paymentMode: "Card",
      });

      await createSaleItem({
        saleId: sale2,
        medicineId: medicines.alpha1,
        batchId: batches.alpha1,
        quantity: 2,
        sellingPrice: "10.00",
        subtotal: "20.00",
      });

      await createSaleItem({
        saleId: sale2,
        medicineId: medicines.beta1,
        batchId: batches.beta1,
        quantity: 1,
        sellingPrice: "40.00",
        subtotal: "40.00",
      });

      // ========================================
      // SALE 3 - APRIL 16, 23:59:59 UTC
      //
      // Gamma: 1 unit, 15.00
      // ========================================

      const sale3 = await createSale({
        amount: "15.00",
        timestamp: "2034-04-16T23:59:59Z",
        paymentMode: "UPI",
      });

      await createSaleItem({
        saleId: sale3,
        medicineId: medicines.gamma1,
        batchId: batches.gamma1,
        quantity: 1,
        sellingPrice: "15.00",
        subtotal: "15.00",
      });

      // ========================================
      // SALE 4 - IMMEDIATELY BEFORE RANGE
      //
      // Gamma: 10 units, 150.00
      // Must be excluded.
      // ========================================

      const sale4 = await createSale({
        amount: "150.00",
        timestamp: "2034-04-13T23:59:59Z",
      });

      await createSaleItem({
        saleId: sale4,
        medicineId: medicines.gamma1,
        batchId: batches.gamma1,
        quantity: 10,
        sellingPrice: "15.00",
        subtotal: "150.00",
      });

      // ========================================
      // SALE 5 - IMMEDIATELY AFTER RANGE
      //
      // Beta: 10 units, 400.00
      // Must be excluded.
      // ========================================

      const sale5 = await createSale({
        amount: "400.00",
        timestamp: "2034-04-17T00:00:00Z",
        paymentMode: "Card",
      });

      await createSaleItem({
        saleId: sale5,
        medicineId: medicines.beta1,
        batchId: batches.beta1,
        quantity: 10,
        sellingPrice: "40.00",
        subtotal: "400.00",
      });
    });

    // ==========================================
    // CLEANUP
    // ==========================================

    afterAll(async () => {
      try {
        if (verifiedTestDatabase) {
          // Always delete children before parents.
          for (
            const item of [...saleItemRecords].reverse()
          ) {
            await db.execute(
              `
                DELETE FROM sale_items
                WHERE sale_item_id = ?
                  AND sale_id = ?
              `,
              [item.id, item.saleId]
            );
          }

          for (
            const saleId of [...saleIds].reverse()
          ) {
            await db.execute(
              `
                DELETE FROM sales
                WHERE sale_id = ?
                  AND pharmacist_id = ?
              `,
              [saleId, pharmacistId]
            );
          }

          for (
            const batch of [...batchRecords].reverse()
          ) {
            await db.execute(
              `
                DELETE FROM medicine_batches
                WHERE batch_id = ?
                  AND medicine_id = ?
              `,
              [batch.id, batch.medicineId]
            );
          }

          for (
            const medicine of [...medicineRecords].reverse()
          ) {
            await db.execute(
              `
                DELETE FROM medicines
                WHERE medicine_id = ?
                  AND manufacturer_id = ?
              `,
              [
                medicine.id,
                medicine.manufacturerId,
              ]
            );
          }

          for (
            const maker of [...manufacturerRecords].reverse()
          ) {
            await db.execute(
              `
                DELETE FROM manufacturers
                WHERE manufacturer_id = ?
                  AND name = ?
              `,
              [maker.id, maker.name]
            );
          }

          if (pharmacistId !== null) {
            await db.execute(
              `
                DELETE FROM users
                WHERE user_id = ?
              `,
              [pharmacistId]
            );
          }
        }
      } finally {
        await db.end();
      }
    });

    // ==========================================
    // REAL REPORTING RESULTS
    // ==========================================

    test("Admin retrieves manufacturer sales", async () => {
      const result = await readManufacturerSales();

      expect(result.tool).toBe(TOOL_NAME);
      expect(result.count).toBe(3);
      expect(result.manufacturers).toHaveLength(3);
    });

    test("Returns the correct UTC period", async () => {
      const result = await readManufacturerSales();

      expect(result.period).toEqual({
        startDate: START_DATE,
        endDate: END_DATE,
        timeZone: "UTC",
        dayCount: 3,
      });
    });

    test("Defaults to revenue ranking", async () => {
      const result = await readManufacturerSales();

      expect(result.ranking).toEqual({
        rankBy: "revenue",
        limit: 10,
      });
    });

    // ==========================================
    // REVENUE RANKING
    // ==========================================

    test("Ranks manufacturers by gross revenue", async () => {
      const result = await readManufacturerSales();

      expect(
        result.manufacturers.map(
          (item) => item.manufacturerId
        )
      ).toEqual([
        makers.beta,
        makers.alpha,
        makers.gamma,
      ]);
    });

    test("Calculates historical gross revenue", async () => {
      const result = await readManufacturerSales();

      expect(
        result.manufacturers.map(
          (item) => item.grossSalesAmount
        )
      ).toEqual([
        "120.00",
        "60.00",
        "15.00",
      ]);
    });

    test("Uses sale subtotals instead of batch prices", async () => {
      const result = await readManufacturerSales();

      const alpha = findManufacturer(
        result,
        makers.alpha
      );

      // Alpha's batch prices differ from the
      // actual historical selling prices.
      expect(alpha.grossSalesAmount).toBe("60.00");
    });

    // ==========================================
    // QUANTITY RANKING
    // ==========================================

    test("Ranks manufacturers by units sold", async () => {
      const result = await readManufacturerSales({
        rankBy: "quantity",
      });

      expect(result.ranking.rankBy).toBe("quantity");

      expect(
        result.manufacturers.map(
          (item) => item.manufacturerId
        )
      ).toEqual([
        makers.alpha,
        makers.beta,
        makers.gamma,
      ]);
    });

    test("Calculates correct units sold", async () => {
      const result = await readManufacturerSales({
        rankBy: "quantity",
      });

      expect(
        result.manufacturers.map(
          (item) => item.unitsSold
        )
      ).toEqual([7, 3, 1]);
    });

    // ==========================================
    // DISTINCT COUNTS
    // ==========================================

    test("Counts distinct sales per manufacturer", async () => {
      const result = await readManufacturerSales({
        rankBy: "quantity",
      });

      expect(
        result.manufacturers.map(
          (item) => item.saleCount
        )
      ).toEqual([2, 2, 1]);
    });

    test("Counts distinct medicines per manufacturer", async () => {
      const result = await readManufacturerSales({
        rankBy: "quantity",
      });

      expect(
        result.manufacturers.map(
          (item) => item.medicineCount
        )
      ).toEqual([2, 1, 1]);
    });

    test("Does not double-count a sale with two medicines", async () => {
      const result = await readManufacturerSales({
        rankBy: "quantity",
      });

      const alpha = findManufacturer(
        result,
        makers.alpha
      );

      expect(alpha.unitsSold).toBe(7);
      expect(alpha.saleCount).toBe(2);
      expect(alpha.medicineCount).toBe(2);
    });

    // ==========================================
    // UTC DATE FILTERING
    // ==========================================

    test("Includes the first day at UTC midnight", async () => {
      const result = await readManufacturerSales({
        startDate: "2034-04-14",
        endDate: "2034-04-14",
        rankBy: "quantity",
      });

      expect(result.count).toBe(2);

      expect(
        result.manufacturers.map(
          (item) => item.unitsSold
        )
      ).toEqual([5, 2]);
    });

    test("Includes the final day at 23:59:59 UTC", async () => {
      const result = await readManufacturerSales({
        startDate: "2034-04-16",
        endDate: "2034-04-16",
      });

      expect(result.count).toBe(1);

      expect(result.manufacturers[0]).toMatchObject({
        manufacturerId: makers.gamma,
        unitsSold: 1,
        grossSalesAmount: "15.00",
      });
    });

    test("Filters a single middle date", async () => {
      const result = await readManufacturerSales({
        startDate: "2034-04-15",
        endDate: "2034-04-15",
        rankBy: "quantity",
      });

      expect(result.count).toBe(2);

      expect(
        result.manufacturers.map(
          (item) => item.unitsSold
        )
      ).toEqual([2, 1]);
    });

    test("Excludes sales just before the date range", async () => {
      const result = await readManufacturerSales();

      const gamma = findManufacturer(
        result,
        makers.gamma
      );

      expect(gamma.unitsSold).toBe(1);
      expect(gamma.grossSalesAmount).toBe("15.00");
    });

    test("Excludes sales just after the date range", async () => {
      const result = await readManufacturerSales();

      const beta = findManufacturer(
        result,
        makers.beta
      );

      expect(beta.unitsSold).toBe(3);
      expect(beta.grossSalesAmount).toBe("120.00");
    });

    test("Returns empty results for a date without sales", async () => {
      const result = await readManufacturerSales({
        startDate: "2034-04-12",
        endDate: "2034-04-12",
      });

      expect(result.count).toBe(0);
      expect(result.manufacturers).toEqual([]);
    });

    // ==========================================
    // HISTORICAL DATA
    // ==========================================

    test("Includes inactive manufacturers", async () => {
      const result = await readManufacturerSales();

      const gamma = findManufacturer(
        result,
        makers.gamma
      );

      expect(gamma).toBeDefined();

      expect(gamma.manufacturerName).toBe(
        names.gamma
      );

      expect(gamma.grossSalesAmount).toBe("15.00");
    });

    test("Includes inactive medicines in historical totals", async () => {
      const result = await readManufacturerSales();

      const gamma = findManufacturer(
        result,
        makers.gamma
      );

      expect(gamma).toMatchObject({
        unitsSold: 1,
        medicineCount: 1,
        saleCount: 1,
      });
    });

    test("Includes walk-in customer sales", async () => {
      const result = await readManufacturerSales();

      // Every fixture sale has customer_id = NULL.
      expect(
        result.manufacturers.reduce(
          (sum, item) => sum + item.unitsSold,
          0
        )
      ).toBe(11);
    });

    // ==========================================
    // RESULT LIMITS
    // ==========================================

    test("Supports a limit of one manufacturer", async () => {
      const result = await readManufacturerSales({
        limit: 1,
      });

      expect(result.count).toBe(1);

      expect(result.manufacturers[0]).toMatchObject({
        rank: 1,
        manufacturerId: makers.beta,
        grossSalesAmount: "120.00",
      });
    });

    test("Supports quantity ranking with limit two", async () => {
      const result = await readManufacturerSales({
        rankBy: "quantity",
        limit: 2,
      });

      expect(result.count).toBe(2);

      expect(
        result.manufacturers.map(
          (item) => item.manufacturerId
        )
      ).toEqual([
        makers.alpha,
        makers.beta,
      ]);
    });

    test("Returns consecutive ranking positions", async () => {
      const result = await readManufacturerSales();

      expect(
        result.manufacturers.map(
          (item) => item.rank
        )
      ).toEqual([1, 2, 3]);
    });

    // ==========================================
    // SECURE REGISTRY
    // ==========================================

    test("Admin executes through the secure registry", async () => {
      const result = await executeRegisteredTool({
        trustedAuthContext: ADMIN,

        toolName: TOOL_NAME,

        toolArguments: {
          startDate: START_DATE,
          endDate: END_DATE,
          rankBy: "quantity",
          limit: 2,
        },
      });

      expect(result.tool).toBe(TOOL_NAME);
      expect(result.count).toBe(2);

      expect(result.manufacturers[0]).toMatchObject({
        manufacturerId: makers.alpha,
        unitsSold: 7,
      });
    });

    // ==========================================
    // ROLE SECURITY
    // ==========================================

    test.each([
      "Pharmacist",
      "Customer",
    ])(
      "%s cannot directly access manufacturer analytics",
      async (role) => {
        const spy = jest.spyOn(db, "execute");

        try {
          await expect(
            getSalesByManufacturer({
              ...DEFAULT_INPUT,
              role,
            })
          ).rejects.toMatchObject({
            status: 403,
            code: "AI_TOOL_FORBIDDEN",
          });

          expect(spy).not.toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
      }
    );

    test.each([
      "Pharmacist",
      "Customer",
    ])(
      "%s cannot execute the registered tool",
      async (role) => {
        await expect(
          executeRegisteredTool({
            trustedAuthContext: {
              role,
              userId: 2,
            },

            toolName: TOOL_NAME,

            toolArguments: {
              startDate: START_DATE,
              endDate: END_DATE,
            },
          })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });
      }
    );

    // ==========================================
    // INVALID INPUTS
    // ==========================================

    test("Rejects inverted dates", async () => {
      await expect(
        readManufacturerSales({
          startDate: "2034-04-16",
          endDate: "2034-04-14",
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    test("Rejects date ranges longer than 366 days", async () => {
      await expect(
        readManufacturerSales({
          startDate: "2033-01-01",
          endDate: "2034-04-16",
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    test("Rejects unsupported ranking modes", async () => {
      await expect(
        readManufacturerSales({
          rankBy: "profit",
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    test("Rejects invalid result limits", async () => {
      await expect(
        readManufacturerSales({
          limit: 21,
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    test("Rejects SQL injection in dates before querying", async () => {
      const spy = jest.spyOn(db, "execute");

      try {
        await expect(
          readManufacturerSales({
            startDate:
              "2034-04-14' OR 1=1 --",
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    test("Rejects model-provided customer identity", async () => {
      await expect(
        executeRegisteredTool({
          trustedAuthContext: ADMIN,

          toolName: TOOL_NAME,

          toolArguments: {
            startDate: START_DATE,
            endDate: END_DATE,
            customerId: 999,
          },
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    });

    // ==========================================
    // PRIVACY AND RESPONSE STRUCTURE
    // ==========================================

    test("Does not expose personal information", async () => {
      const result = await readManufacturerSales();

      const serialized = JSON.stringify(result);

      for (const forbidden of [
        "customer_id",
        "pharmacist_id",
        "customerId",
        "pharmacistId",
        "password_hash",
        "sale_item_id",
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    });

    test("Returns only the approved manufacturer fields", async () => {
      const result = await readManufacturerSales();

      for (const item of result.manufacturers) {
        expect(
          Object.keys(item).sort()
        ).toEqual([
          "grossSalesAmount",
          "manufacturerId",
          "manufacturerName",
          "medicineCount",
          "rank",
          "saleCount",
          "unitsSold",
        ]);

        expect(item.rank).toBeGreaterThan(0);

        expect(item.unitsSold)
          .toBeGreaterThanOrEqual(0);

        expect(item.grossSalesAmount)
          .toMatch(/^\d+\.\d{2}$/);
      }
    });
  }
);
