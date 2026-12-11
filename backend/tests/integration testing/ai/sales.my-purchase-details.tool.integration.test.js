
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


// ==========================================
// PHASE 5 - STEP 15C
// Customer Purchase Details Integration Tests
// ==========================================

// Uses REAL MySQL.
// Never mock config/db in this file.
// Database: smart_pharmacy_test ONLY.

const { randomUUID } = require("node:crypto");

const db = require("../../../config/db");

const {
  getMyPurchaseDetails,
} = require(
  "../../../ai/tools/sales.my-purchase-details.tool"
);

const TEST_DATABASE = "smart_pharmacy_test";

jest.setTimeout(30000);

const token = randomUUID()
  .replace(/-/g, "")
  .slice(0, 16);

const created = {
  users: [],
  manufacturers: [],
  medicines: [],
  batches: [],
  sales: [],
  saleItems: [],
};

let pharmacistId;
let customerAId;
let customerBId;
let emptyCustomerId;

let manufacturerId;
let medicineAId;
let medicineBId;
let batchAId;
let batchBId;

let saleAId;
let saleBId;
let walkInSaleId;

let databaseVerified = false;

// ==========================================
// TEST FIXTURE HELPERS
// ==========================================

function customerAuth(userId) {
  return {
    role: "Customer",
    userId,
  };
}

async function createUser(role, label) {
  const [result] = await db.execute(
    `
      INSERT INTO users
        (name, email, password_hash, role)
      VALUES (?, ?, ?, ?)
    `,
    [
      `AI Details ${label}`,
      `ai-details-${token}-${label}@example.test`,
      "integration-test-only-not-a-real-password",
      role,
    ]
  );

  created.users.push(result.insertId);

  return result.insertId;
}

async function createManufacturer() {
  const [result] = await db.execute(
    `
      INSERT INTO manufacturers
        (name, is_active)
      VALUES (?, 1)
    `,
    [`AI Details Manufacturer ${token}`]
  );

  created.manufacturers.push(
    result.insertId
  );

  return result.insertId;
}

async function createMedicine(
  name,
  category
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
      VALUES (?, ?, ?, ?, 1)
    `,
    [
      manufacturerId,
      name,
      category,
      10,
    ]
  );

  created.medicines.push(result.insertId);

  return result.insertId;
}

async function createBatch(
  medicineId,
  batchNumber,
  sellingPrice
) {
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
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `,
    [
      medicineId,
      batchNumber,
      "10.00",
      sellingPrice,
      100,
      "2030-12-31",
    ]
  );

  created.batches.push(result.insertId);

  return result.insertId;
}

async function createSale(
  customerId,
  totalAmount,
  paymentMode,
  createdAt
) {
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
      VALUES (?, ?, ?, ?, ?)
    `,
    [
      customerId,
      pharmacistId,
      totalAmount,
      paymentMode,
      createdAt,
    ]
  );

  created.sales.push(result.insertId);

  return result.insertId;
}

async function createSaleItem(
  saleId,
  medicineId,
  batchId,
  quantity,
  sellingPrice,
  subtotal
) {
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

  created.saleItems.push(
    result.insertId
  );

  return result.insertId;
}

// ==========================================
// INTEGRATION TEST SUITE
// ==========================================

describe(
  "Phase 5 - Step 15C - Customer Purchase Details Integration",
  () => {

    // ======================================
    // DATABASE SAFETY AND TEST DATA SETUP
    // ======================================

    beforeAll(async () => {
      if (
        process.env.DB_NAME !== TEST_DATABASE
      ) {
        throw new Error(
          `Unsafe database: ${process.env.DB_NAME}. ` +
          `Expected ${TEST_DATABASE}.`
        );
      }

      const [databaseRows] =
        await db.execute(
          "SELECT DATABASE() AS database_name"
        );

      if (
        databaseRows[0]?.database_name !==
        TEST_DATABASE
      ) {
        throw new Error(
          "Refusing test fixture creation: " +
          "connection is not using smart_pharmacy_test."
        );
      }

      databaseVerified = true;

      // Create test identities.

      pharmacistId = await createUser(
        "Pharmacist",
        "pharmacist"
      );

      customerAId = await createUser(
        "Customer",
        "customer-a"
      );

      customerBId = await createUser(
        "Customer",
        "customer-b"
      );

      emptyCustomerId = await createUser(
        "Customer",
        "empty-customer"
      );

      // Create medicine fixtures.

      manufacturerId =
        await createManufacturer();

      medicineAId = await createMedicine(
        `AI Details Tablet ${token}`,
        "Tablet"
      );

      medicineBId = await createMedicine(
        `AI Details Syrup ${token}`,
        "Syrup"
      );

      batchAId = await createBatch(
        medicineAId,
        `DETAIL-A-${token}`,
        "60.00"
      );

      batchBId = await createBatch(
        medicineBId,
        `DETAIL-B-${token}`,
        "20.00"
      );

      // ====================================
      // CUSTOMER A PURCHASE
      // ====================================

      saleAId = await createSale(
        customerAId,
        "145.50",
        "UPI",
        "2026-11-10 10:15:00"
      );

      // Historical prices intentionally differ
      // from the current batch selling prices.

      await createSaleItem(
        saleAId,
        medicineAId,
        batchAId,
        2,
        "50.25",
        "100.50"
      );

      await createSaleItem(
        saleAId,
        medicineBId,
        batchBId,
        3,
        "15.00",
        "45.00"
      );

      // ====================================
      // CUSTOMER B PURCHASE
      // ====================================

      saleBId = await createSale(
        customerBId,
        "50.25",
        "Card",
        "2026-11-10 11:00:00"
      );

      await createSaleItem(
        saleBId,
        medicineAId,
        batchAId,
        1,
        "50.25",
        "50.25"
      );

      // ====================================
      // WALK-IN PURCHASE
      // ====================================

      walkInSaleId = await createSale(
        null,
        "15.00",
        "Cash",
        "2026-11-10 12:00:00"
      );

      await createSaleItem(
        walkInSaleId,
        medicineBId,
        batchBId,
        1,
        "15.00",
        "15.00"
      );

    }, 30000);

    // ======================================
    // CLEANUP
    // ======================================

    afterAll(async () => {
      let cleanupError;

      try {
        if (databaseVerified) {
          // Foreign-key-safe deletion order.
          const cleanupGroups = [
            ["sale_items", "sale_item_id", created.saleItems],
            ["sales", "sale_id", created.sales],
            ["medicine_batches", "batch_id", created.batches],
            ["medicines", "medicine_id", created.medicines],
            ["manufacturers", "manufacturer_id", created.manufacturers],
            ["users", "user_id", created.users],
          ];

          for (const [table, column, ids] of cleanupGroups) {
            for (const id of [...ids].reverse()) {
              try {
                await db.execute(
                  `DELETE FROM ${table} WHERE ${column} = ?`,
                  [id]
                );
              } catch (error) {
                cleanupError ??= error;
              }
            }
          }
        }
      } finally {
        await db.end();
      }

      if (cleanupError) {
        throw cleanupError;
      }
    }, 30000);

    // ======================================
    // VERIFY REAL MYSQL FIXTURES
    // ======================================

    test(
      "Real MySQL contains the three isolated test sales",
      async () => {
        const [rows] = await db.execute(
          `
            SELECT sale_id, customer_id
            FROM sales
            WHERE sale_id IN (?, ?, ?)
          `,
          [
            saleAId,
            saleBId,
            walkInSaleId,
          ]
        );

        expect(rows).toHaveLength(3);

        expect(
          rows.find(
            (row) => row.sale_id === saleAId
          ).customer_id
        ).toBe(customerAId);

        expect(
          rows.find(
            (row) => row.sale_id === saleBId
          ).customer_id
        ).toBe(customerBId);

        expect(
          rows.find(
            (row) =>
              row.sale_id === walkInSaleId
          ).customer_id
        ).toBeNull();
      }
    );

    // ======================================
    // CUSTOMER A PURCHASE DETAILS
    // ======================================

    test(
      "Customer A retrieves their own real purchase",
      async () => {
        const result = await getMyPurchaseDetails(
          customerAuth(customerAId),
          { saleId: saleAId }
        );

        expect(result.tool).toBe(
          "get_my_purchase_details"
        );

        expect(result.purchase.saleId)
          .toBe(saleAId);

        expect(result.purchase.totalAmount)
          .toBe("145.50");

        expect(result.purchase.paymentMode)
          .toBe("UPI");

        expect(result.purchase.pharmacistName)
          .toBe("AI Details pharmacist");

        expect(result.itemCount).toBe(2);

        expect(result.hasMoreItems).toBe(false);
      }
    );

    // ======================================
    // PURCHASED MEDICINES
    // ======================================

    test(
      "Customer A receives correct medicines and quantities",
      async () => {
        const result = await getMyPurchaseDetails(
          customerAuth(customerAId),
          { saleId: saleAId }
        );

        const items = result.purchase.items;

        expect(items).toHaveLength(2);

        expect(items[0]).toEqual({
          medicineName:
            `AI Details Tablet ${token}`,

          manufacturerName:
            `AI Details Manufacturer ${token}`,

          batchNumber:
            `DETAIL-A-${token}`,

          quantity: 2,

          sellingPrice: "50.25",

          subtotal: "100.50",
        });

        expect(items[1]).toEqual({
          medicineName:
            `AI Details Syrup ${token}`,

          manufacturerName:
            `AI Details Manufacturer ${token}`,

          batchNumber:
            `DETAIL-B-${token}`,

          quantity: 3,

          sellingPrice: "15.00",

          subtotal: "45.00",
        });
      }
    );

    // ======================================
    // HISTORICAL PRICE CORRECTNESS
    // ======================================

    test(
      "Tool returns historical sale prices instead of current batch prices",
      async () => {
        const result = await getMyPurchaseDetails(
          customerAuth(customerAId),
          { saleId: saleAId }
        );

        expect(
          result.purchase.items[0].sellingPrice
        ).toBe("50.25");

        expect(
          result.purchase.items[1].sellingPrice
        ).toBe("15.00");

        // Current batch prices are different.
        const [batchRows] = await db.execute(
          `
            SELECT batch_id, selling_price
            FROM medicine_batches
            WHERE batch_id IN (?, ?)
            ORDER BY batch_id ASC
          `,
          [batchAId, batchBId]
        );

        const currentPrices = new Map(
          batchRows.map(
            (row) => [
              row.batch_id,
              row.selling_price,
            ]
          )
        );

        expect(
          currentPrices.get(batchAId)
        ).toBe("60.00");

        expect(
          currentPrices.get(batchBId)
        ).toBe("20.00");

        // The AI must use historical sale_items
        // prices, not medicine_batches prices.
        expect(
          result.purchase.totalAmount
        ).toBe("145.50");
      }
    );

    // ======================================
    // CUSTOMER B OWNERSHIP
    // ======================================

    test(
      "Customer B retrieves their own purchase",
      async () => {
        const result = await getMyPurchaseDetails(
          customerAuth(customerBId),
          { saleId: saleBId }
        );

        expect(result.purchase.saleId)
          .toBe(saleBId);

        expect(result.purchase.totalAmount)
          .toBe("50.25");

        expect(result.itemCount).toBe(1);

        expect(
          result.purchase.items[0].quantity
        ).toBe(1);
      }
    );

    // ======================================
    // CROSS-CUSTOMER SECURITY
    // ======================================

    test(
      "Customer A cannot retrieve Customer B's purchase",
      async () => {
        await expect(
          getMyPurchaseDetails(
            customerAuth(customerAId),
            { saleId: saleBId }
          )
        ).rejects.toMatchObject({
          status: 404,
          code: "AI_PURCHASE_NOT_FOUND",
          message: "Purchase not found.",
        });
      }
    );

    test(
      "Customer B cannot retrieve Customer A's purchase",
      async () => {
        await expect(
          getMyPurchaseDetails(
            customerAuth(customerBId),
            { saleId: saleAId }
          )
        ).rejects.toMatchObject({
          status: 404,
          code: "AI_PURCHASE_NOT_FOUND",
          message: "Purchase not found.",
        });
      }
    );

    // ======================================
    // WALK-IN SALES SECURITY
    // ======================================

    test(
      "Walk-in purchase cannot be accessed by registered Customers",
      async () => {
        for (
          const userId of [
            customerAId,
            customerBId,
            emptyCustomerId,
          ]
        ) {
          await expect(
            getMyPurchaseDetails(
              customerAuth(userId),
              { saleId: walkInSaleId }
            )
          ).rejects.toMatchObject({
            status: 404,
            code: "AI_PURCHASE_NOT_FOUND",
          });
        }
      }
    );

    // ======================================
    // EMPTY CUSTOMER / NONEXISTENT SALE
    // ======================================

    test(
      "Customer with no purchases cannot view another Customer's sale",
      async () => {
        await expect(
          getMyPurchaseDetails(
            customerAuth(emptyCustomerId),
            { saleId: saleAId }
          )
        ).rejects.toMatchObject({
          status: 404,
          code: "AI_PURCHASE_NOT_FOUND",
        });
      }
    );

    test(
      "Nonexistent purchase returns the same 404",
      async () => {
        await expect(
          getMyPurchaseDetails(
            customerAuth(customerAId),
            { saleId: 2147483647 }
          )
        ).rejects.toMatchObject({
          status: 404,
          code: "AI_PURCHASE_NOT_FOUND",
          message: "Purchase not found.",
        });
      }
    );

    // ======================================
    // ROLE AUTHORIZATION
    // ======================================

    test.each([
      "Admin",
      "Pharmacist",
      "Unknown",
    ])(
      "%s cannot access Customer purchase details",
      async (role) => {
        await expect(
          getMyPurchaseDetails(
            {
              role,
              userId: customerAId,
            },
            { saleId: saleAId }
          )
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });
      }
    );

    // ======================================
    // INVALID INPUTS
    // ======================================

    test.each([
      0,
      -1,
      1.5,
      "25",
      null,
      Number.MAX_SAFE_INTEGER + 1,
    ])(
      "Invalid sale ID %s is rejected",
      async (saleId) => {
        await expect(
          getMyPurchaseDetails(
            customerAuth(customerAId),
            { saleId }
          )
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }
    );

    // ======================================
    // IDENTITY OVERRIDE PROTECTION
    // ======================================

    test(
      "Gemini arguments cannot override the authenticated customer",
      async () => {
        await expect(
          getMyPurchaseDetails(
            customerAuth(customerAId),
            {
              saleId: saleBId,
              customerId: customerBId,
            }
          )
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }
    );

    // ======================================
    // RESPONSE PRIVACY
    // ======================================

    test(
      "Purchase responses expose only approved fields",
      async () => {
        const result = await getMyPurchaseDetails(
          customerAuth(customerAId),
          { saleId: saleAId }
        );

        expect(
          Object.keys(result.purchase).sort()
        ).toEqual([
          "saleId",
          "totalAmount",
          "paymentMode",
          "purchasedAt",
          "pharmacistName",
          "items",
        ].sort());

        for (
          const item of result.purchase.items
        ) {
          expect(
            Object.keys(item).sort()
          ).toEqual([
            "medicineName",
            "manufacturerName",
            "batchNumber",
            "quantity",
            "sellingPrice",
            "subtotal",
          ].sort());

          expect(item)
            .not.toHaveProperty(
              "purchase_price"
            );

          expect(item)
            .not.toHaveProperty(
              "stock_quantity"
            );

          expect(item)
            .not.toHaveProperty(
              "customer_id"
            );
        }

        expect(result.purchase)
          .not.toHaveProperty("customer_id");

        expect(result.purchase)
          .not.toHaveProperty("pharmacist_id");
      }
    );

    // ======================================
    // TIMESTAMP CORRECTNESS
    // ======================================

    test(
      "Purchase timestamp matches the real MySQL sale timestamp",
      async () => {
        const [rows] = await db.execute(
          `
            SELECT
              UNIX_TIMESTAMP(created_at) AS epoch
            FROM sales
            WHERE sale_id = ?
          `,
          [saleAId]
        );

        const expectedTimestamp =
          new Date(
            Number(rows[0].epoch) * 1000
          ).toISOString();

        const result = await getMyPurchaseDetails(
          customerAuth(customerAId),
          { saleId: saleAId }
        );

        expect(
          result.purchase.purchasedAt
        ).toBe(expectedTimestamp);
      }
    );
  }
);
