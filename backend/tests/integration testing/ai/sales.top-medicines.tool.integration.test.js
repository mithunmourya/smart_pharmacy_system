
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
// PHASE 7 - TOP-SELLING MEDICINES INTEGRATION TESTS
//
// REAL MySQL test database only.
//
// Tests:
// - Historical medicine sales
// - Quantity ranking
// - Revenue ranking
// - Sale counts
// - Recorded sale item subtotals
// - UTC date boundaries
// - Result limits
// - Inactive medicine history
// - Walk-in sales
// - Admin-only permissions
// - Secure tool registry
// - Invalid arguments
// - Data privacy
//
// Test records are created and cleaned up.
//
// Never run against production.
// ==================================================

const db = require("../../../config/db");

const {
  getTopSellingMedicines,
} = require(
  "../../../ai/tools/sales.top-medicines.tool"
);

const {
  executeRegisteredTool,
} = require("../../../ai/tools/tool.registry");

// ==================================================
// TEST CONSTANTS
// ==================================================

const ADMIN = {
  role: "Admin",
  userId: 1,
};

const START_DATE = "2033-06-14";
const END_DATE = "2033-06-16";

const DEFAULT_INPUT = {
  role: "Admin",
  startDate: START_DATE,
  endDate: END_DATE,
};

function utcSeconds(value) {
  return Date.parse(value) / 1000;
}

// ==================================================
// INTEGRATION SUITE
// ==================================================

describe(
  "Phase 7 - Top-Selling Medicines Integration",
  () => {
    const runId =
      `AI-TOP-${process.pid}-${Date.now().toString(36)}`;

    let verifiedTestDatabase = false;

    let manufacturerId = null;
    let pharmacistId = null;

    const medicineIds = [];
    const batchIds = [];
    const saleIds = [];
    const saleItemIds = [];

    const medicines = {
      alpha: null,
      beta: null,
      gamma: null,
    };

    const batches = {
      alpha: null,
      beta: null,
      gamma: null,
    };

    const names = {
      alpha: `${runId} Alpha Tablet`,
      beta: `${runId} Beta Capsule`,
      gamma: `${runId} Gamma Tablet`,
    };

    // ============================================
    // DATABASE FIXTURE HELPERS
    // ============================================

    async function createMedicine(
      name,
      isActive = 1
    ) {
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

      medicineIds.push(result.insertId);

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
          "2035-12-31",
          1,
        ]
      );

      batchIds.push(result.insertId);

      return result.insertId;
    }

    async function createSale({
      amount,
      paymentMode,
      timestamp,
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
          VALUES
          (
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

      saleItemIds.push(result.insertId);

      return result.insertId;
    }

    async function readTopMedicines(
      overrides = {}
    ) {
      return getTopSellingMedicines({
        ...DEFAULT_INPUT,
        ...overrides,
      });
    }

    // ============================================
    // SETUP
    // ============================================

    beforeAll(async () => {
      // Confirm the ACTUAL connected database
      // before inserting any records.

      const [databaseRows] = await db.execute(
        "SELECT DATABASE() AS db_name"
      );

      const databaseName =
        databaseRows[0]?.db_name;

      if (
        databaseName !== "smart_pharmacy_test"
      ) {
        throw new Error(
          `UNSAFE DATABASE: ${databaseName}. ` +
          "Expected smart_pharmacy_test."
        );
      }

      verifiedTestDatabase = true;

      // Use an isolated future date range.
      // Refuse to mix fixtures with existing sales.

      const [existingRows] = await db.execute(
        `
          SELECT COUNT(*) AS existing_count
          FROM sales
          WHERE created_at >= FROM_UNIXTIME(?)
            AND created_at < FROM_UNIXTIME(?)
        `,
        [
          utcSeconds(
            "2033-06-01T00:00:00Z"
          ),
          utcSeconds(
            "2033-07-01T00:00:00Z"
          ),
        ]
      );

      if (
        Number(existingRows[0].existing_count) !== 0
      ) {
        throw new Error(
          "TEST_DATE_RANGE_ALREADY_CONTAINS_SALES"
        );
      }

      // ----------------------------------------
      // CREATE TEMPORARY MANUFACTURER
      // ----------------------------------------

      const [manufacturerResult] =
        await db.execute(
          `
            INSERT INTO manufacturers (name)
            VALUES (?)
          `,
          [`Top Medicines Test ${runId}`]
        );

      manufacturerId =
        manufacturerResult.insertId;

      // ----------------------------------------
      // CREATE THREE MEDICINES
      // ----------------------------------------

      medicines.alpha = await createMedicine(
        names.alpha
      );

      medicines.beta = await createMedicine(
        names.beta
      );

      // Inactive medicines should still be
      // included in historical sales analytics.
      medicines.gamma = await createMedicine(
        names.gamma,
        0
      );

      // ----------------------------------------
      // CREATE MEDICINE BATCHES
      // ----------------------------------------

      batches.alpha = await createBatch({
        medicineId: medicines.alpha,
        batchNumber: `${runId}-A`,
        sellingPrice: "25.00",
      });

      batches.beta = await createBatch({
        medicineId: medicines.beta,
        batchNumber: `${runId}-B`,
        sellingPrice: "30.00",
      });

      batches.gamma = await createBatch({
        medicineId: medicines.gamma,
        batchNumber: `${runId}-C`,
        sellingPrice: "10.00",
      });

      // ----------------------------------------
      // CREATE TEMPORARY PHARMACIST USER
      // ----------------------------------------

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
          `Top Medicines Pharmacist ${runId}`,
          `${runId.toLowerCase()}@example.test`,
          "INTEGRATION_TEST_NOT_FOR_LOGIN",
          "Pharmacist",
        ]
      );

      pharmacistId = userResult.insertId;

      // ========================================
      // SALE 1: FIRST DAY
      //
      // Alpha: 3 units, 30.00 revenue
      // Beta: 2 units, 60.00 revenue
      // ========================================

      const sale1 = await createSale({
        amount: "90.00",
        paymentMode: "Cash",
        timestamp:
          "2033-06-14T00:00:00Z",
      });

      await createSaleItem({
        saleId: sale1,
        medicineId: medicines.alpha,
        batchId: batches.alpha,
        quantity: 3,
        sellingPrice: "10.00",
        subtotal: "30.00",
      });

      await createSaleItem({
        saleId: sale1,
        medicineId: medicines.beta,
        batchId: batches.beta,
        quantity: 2,
        sellingPrice: "30.00",
        subtotal: "60.00",
      });

      // ========================================
      // SALE 2: MIDDLE DAY
      //
      // Alpha: 1 unit, 10.00 revenue
      // ========================================

      const sale2 = await createSale({
        amount: "10.00",
        paymentMode: "Card",
        timestamp:
          "2033-06-15T12:30:00Z",
      });

      await createSaleItem({
        saleId: sale2,
        medicineId: medicines.alpha,
        batchId: batches.alpha,
        quantity: 1,
        sellingPrice: "10.00",
        subtotal: "10.00",
      });

      // ========================================
      // SALE 3: FINAL DAY
      //
      // Gamma: 1 unit, 10.00 revenue
      // ========================================

      const sale3 = await createSale({
        amount: "10.00",
        paymentMode: "UPI",
        timestamp:
          "2033-06-16T23:59:59Z",
      });

      await createSaleItem({
        saleId: sale3,
        medicineId: medicines.gamma,
        batchId: batches.gamma,
        quantity: 1,
        sellingPrice: "10.00",
        subtotal: "10.00",
      });

      // ========================================
      // SALE 4: OUTSIDE RANGE, BEFORE
      //
      // Gamma: 10 units, 100.00 revenue
      // Must be excluded.
      // ========================================

      const sale4 = await createSale({
        amount: "100.00",
        paymentMode: "Cash",
        timestamp:
          "2033-06-13T23:59:59Z",
      });

      await createSaleItem({
        saleId: sale4,
        medicineId: medicines.gamma,
        batchId: batches.gamma,
        quantity: 10,
        sellingPrice: "10.00",
        subtotal: "100.00",
      });

      // ========================================
      // SALE 5: OUTSIDE RANGE, AFTER
      //
      // Beta: 10 units, 300.00 revenue
      // Must be excluded.
      // ========================================

      const sale5 = await createSale({
        amount: "300.00",
        paymentMode: "Card",
        timestamp:
          "2033-06-17T00:00:00Z",
      });

      await createSaleItem({
        saleId: sale5,
        medicineId: medicines.beta,
        batchId: batches.beta,
        quantity: 10,
        sellingPrice: "30.00",
        subtotal: "300.00",
      });
    });

    // ============================================
    // CLEANUP
    // ============================================

    afterAll(async () => {
      try {
        if (verifiedTestDatabase) {
          // Delete child records before parents.

          for (
            const itemId of [...saleItemIds].reverse()
          ) {
            await db.execute(
              `
                DELETE FROM sale_items
                WHERE sale_item_id = ?
              `,
              [itemId]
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
            const batchId of [...batchIds].reverse()
          ) {
            await db.execute(
              `
                DELETE FROM medicine_batches
                WHERE batch_id = ?
              `,
              [batchId]
            );
          }

          for (
            const medicineId of [...medicineIds].reverse()
          ) {
            await db.execute(
              `
                DELETE FROM medicines
                WHERE medicine_id = ?
                  AND manufacturer_id = ?
              `,
              [
                medicineId,
                manufacturerId,
              ]
            );
          }

          if (manufacturerId !== null) {
            await db.execute(
              `
                DELETE FROM manufacturers
                WHERE manufacturer_id = ?
              `,
              [manufacturerId]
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

    // ============================================
    // QUANTITY RANKING
    // ============================================

    test(
      "Admin retrieves top medicines by quantity",
      async () => {
        const result =
          await readTopMedicines();

        expect(result.tool).toBe(
          "get_top_selling_medicines"
        );

        expect(result.ranking).toEqual({
          rankBy: "quantity",
          limit: 10,
        });

        expect(result.count).toBe(3);

        expect(
          result.medicines.map(
            (medicine) => medicine.medicineId
          )
        ).toEqual([
          medicines.alpha,
          medicines.beta,
          medicines.gamma,
        ]);
      }
    );

    test(
      "Correctly calculates units sold",
      async () => {
        const result =
          await readTopMedicines();

        expect(
          result.medicines.map(
            (medicine) => medicine.unitsSold
          )
        ).toEqual([4, 2, 1]);
      }
    );

    test(
      "Correctly counts distinct sales",
      async () => {
        const result =
          await readTopMedicines();

        expect(
          result.medicines.map(
            (medicine) => medicine.saleCount
          )
        ).toEqual([2, 1, 1]);
      }
    );

    // ============================================
    // REVENUE RANKING
    // ============================================

    test(
      "Admin ranks medicines by gross revenue",
      async () => {
        const result =
          await readTopMedicines({
            rankBy: "revenue",
          });

        expect(
          result.ranking.rankBy
        ).toBe("revenue");

        expect(
          result.medicines.map(
            (medicine) => medicine.medicineId
          )
        ).toEqual([
          medicines.beta,
          medicines.alpha,
          medicines.gamma,
        ]);
      }
    );

    test(
      "Revenue uses historical item subtotals",
      async () => {
        const result =
          await readTopMedicines({
            rankBy: "revenue",
          });

        expect(
          result.medicines.map(
            (medicine) => medicine.grossSalesAmount
          )
        ).toEqual([
          "60.00",
          "40.00",
          "10.00",
        ]);
      }
    );

    test(
      "Current batch price does not replace recorded sale price",
      async () => {
        const result =
          await readTopMedicines();

        const alpha = result.medicines.find(
          (medicine) =>
            medicine.medicineId === medicines.alpha
        );

        // Batch selling price is 25.00,
        // but recorded sales used 10.00.
        expect(
          alpha.grossSalesAmount
        ).toBe("40.00");
      }
    );

    // ============================================
    // DATE FILTERING
    // ============================================

    test(
      "Returns the correct UTC reporting period",
      async () => {
        const result =
          await readTopMedicines();

        expect(result.period).toEqual({
          startDate: START_DATE,
          endDate: END_DATE,
          timeZone: "UTC",
          dayCount: 3,
        });
      }
    );

    test(
      "Includes sales at the first UTC midnight",
      async () => {
        const result =
          await readTopMedicines({
            startDate: "2033-06-14",
            endDate: "2033-06-14",
          });

        expect(result.count).toBe(2);

        expect(
          result.medicines.map(
            (medicine) => medicine.medicineId
          )
        ).toEqual([
          medicines.alpha,
          medicines.beta,
        ]);
      }
    );

    test(
      "Includes sales on the final UTC date",
      async () => {
        const result =
          await readTopMedicines({
            startDate: "2033-06-16",
            endDate: "2033-06-16",
          });

        expect(result.count).toBe(1);

        expect(result.medicines[0])
          .toMatchObject({
            medicineId: medicines.gamma,
            unitsSold: 1,
            grossSalesAmount: "10.00",
          });
      }
    );

    test(
      "Excludes sales immediately before and after the range",
      async () => {
        const result =
          await readTopMedicines();

        const beta = result.medicines.find(
          (medicine) =>
            medicine.medicineId === medicines.beta
        );

        const gamma = result.medicines.find(
          (medicine) =>
            medicine.medicineId === medicines.gamma
        );

        expect(beta.unitsSold).toBe(2);
        expect(gamma.unitsSold).toBe(1);

        expect(
          beta.grossSalesAmount
        ).toBe("60.00");

        expect(
          gamma.grossSalesAmount
        ).toBe("10.00");
      }
    );

    test(
      "Returns empty results when no sales exist",
      async () => {
        const result =
          await readTopMedicines({
            startDate: "2033-06-12",
            endDate: "2033-06-12",
          });

        expect(result.count).toBe(0);

        expect(result.medicines).toEqual([]);
      }
    );

    // ============================================
    // LIMITS
    // ============================================

    test(
      "Returns only the top one medicine",
      async () => {
        const result =
          await readTopMedicines({
            limit: 1,
          });

        expect(result.count).toBe(1);

        expect(result.medicines)
          .toHaveLength(1);

        expect(result.medicines[0])
          .toMatchObject({
            rank: 1,
            medicineId: medicines.alpha,
            unitsSold: 4,
          });
      }
    );

    test(
      "Supports revenue ranking with limit two",
      async () => {
        const result =
          await readTopMedicines({
            rankBy: "revenue",
            limit: 2,
          });

        expect(result.count).toBe(2);

        expect(
          result.medicines.map(
            (medicine) => medicine.medicineId
          )
        ).toEqual([
          medicines.beta,
          medicines.alpha,
        ]);
      }
    );

    // ============================================
    // HISTORICAL SALES
    // ============================================

    test(
      "Includes inactive medicines in historical ranking",
      async () => {
        const result =
          await readTopMedicines();

        const gamma = result.medicines.find(
          (medicine) =>
            medicine.medicineId === medicines.gamma
        );

        expect(gamma).toBeDefined();

        expect(gamma).toMatchObject({
          medicineId: medicines.gamma,
          medicineName: names.gamma,
          unitsSold: 1,
        });
      }
    );

    test(
      "Includes walk-in customer sales",
      async () => {
        const result =
          await readTopMedicines();

        // All five test sales have NULL customer_id.
        // Three are inside the selected range.
        expect(result.count).toBe(3);

        expect(
          result.medicines.reduce(
            (sum, medicine) =>
              sum + medicine.unitsSold,
            0
          )
        ).toBe(7);
      }
    );

    // ============================================
    // SECURE REGISTRY
    // ============================================

    test(
      "Executes through the secure Admin registry",
      async () => {
        const result =
          await executeRegisteredTool({
            trustedAuthContext: ADMIN,

            toolName:
              "get_top_selling_medicines",

            toolArguments: {
              startDate: START_DATE,
              endDate: END_DATE,
              rankBy: "revenue",
              limit: 2,
            },
          });

        expect(result.tool).toBe(
          "get_top_selling_medicines"
        );

        expect(result.count).toBe(2);

        expect(result.medicines[0])
          .toMatchObject({
            medicineId: medicines.beta,
            grossSalesAmount: "60.00",
          });
      }
    );

    // ============================================
    // ROLE SECURITY
    // ============================================

    test.each([
      "Pharmacist",
      "Customer",
    ])(
      "%s cannot directly access top-selling medicines",
      async (role) => {
        const spy =
          jest.spyOn(db, "execute");

        try {
          await expect(
            getTopSellingMedicines({
              ...DEFAULT_INPUT,
              role,
            })
          ).rejects.toMatchObject({
            status: 403,
            code: "AI_TOOL_FORBIDDEN",
          });

          expect(spy)
            .not.toHaveBeenCalled();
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

            toolName:
              "get_top_selling_medicines",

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

    // ============================================
    // INPUT VALIDATION
    // ============================================

    test(
      "Rejects inverted date ranges",
      async () => {
        await expect(
          readTopMedicines({
            startDate: "2033-06-16",
            endDate: "2033-06-14",
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }
    );

    test(
      "Rejects unsupported ranking",
      async () => {
        await expect(
          readTopMedicines({
            rankBy: "profit",
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }
    );

    test(
      "Rejects invalid result limit",
      async () => {
        await expect(
          readTopMedicines({
            limit: 21,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }
    );

    test(
      "Rejects SQL injection attempts",
      async () => {
        const spy =
          jest.spyOn(db, "execute");

        try {
          await expect(
            readTopMedicines({
              startDate:
                "2033-06-14' OR 1=1 --",
            })
          ).rejects.toMatchObject({
            status: 400,
            code: "AI_TOOL_INVALID_ARGUMENTS",
          });

          expect(spy)
            .not.toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
      }
    );

    test(
      "Rejects attempts to override user identity",
      async () => {
        await expect(
          executeRegisteredTool({
            trustedAuthContext: ADMIN,

            toolName:
              "get_top_selling_medicines",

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
      }
    );

    // ============================================
    // DATA PRIVACY
    // ============================================

    test(
      "Never exposes customer or pharmacist identities",
      async () => {
        const result =
          await readTopMedicines();

        const serialized =
          JSON.stringify(result);

        expect(serialized)
          .not.toContain("customer_id");

        expect(serialized)
          .not.toContain("pharmacist_id");

        expect(serialized)
          .not.toContain("password_hash");

        expect(serialized)
          .not.toContain("customerId");

        expect(serialized)
          .not.toContain("pharmacistId");

        expect(serialized)
          .not.toContain("sale_item_id");
      }
    );

    test(
      "Returns only permitted ranking fields",
      async () => {
        const result =
          await readTopMedicines();

        for (
          const medicine of result.medicines
        ) {
          expect(
            Object.keys(medicine).sort()
          ).toEqual([
            "grossSalesAmount",
            "medicineId",
            "medicineName",
            "rank",
            "saleCount",
            "unitsSold",
          ]);

          expect(medicine.rank)
            .toBeGreaterThan(0);

          expect(medicine.unitsSold)
            .toBeGreaterThanOrEqual(0);

          expect(
            medicine.grossSalesAmount
          ).toMatch(/^\d+\.\d{2}$/);
        }
      }
    );
  }
);
