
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


// Phase 5 - Step 14B: Customer Purchase History Integration
// Uses REAL MySQL queries. Do not mock config/db.
// Run only with the Jest integration config and smart_pharmacy_test.

const { randomUUID } = require("node:crypto");
const db = require("../../../config/db");

const {
  getMyPurchases,
} = require("../../../ai/tools/sales.my-purchases.tool");

const REQUIRED_TEST_DATABASE = "smart_pharmacy_test";

const fixtureToken = randomUUID()
  .replace(/-/g, "")
  .slice(0, 16);

const usersToDelete = [];
const salesToDelete = [];

let databaseVerified = false;
let pharmacistId;
let customerAId;
let customerBId;
let emptyCustomerId;
let saleAOldest;
let saleANewer;
let saleANewest;
let saleB;
let walkInSale;

// ==========================================
// TEST DATA HELPERS
// ==========================================

async function createUser(role, label) {
  const email =
    `ai-purchases-${fixtureToken}-${label}@example.test`;

  const [result] = await db.execute(
    `INSERT INTO users
       (name, email, password_hash, role)
     VALUES (?, ?, ?, ?)`,
    [
      `AI Integration ${label}`,
      email,
      "not-a-login-password-test-only",
      role,
    ]
  );

  usersToDelete.push(result.insertId);

  return result.insertId;
}

async function createSale(
  customerId,
  amount,
  paymentMode,
  createdAt
) {
  const [result] = await db.execute(
    `INSERT INTO sales
       (
         customer_id,
         pharmacist_id,
         total_amount,
         payment_mode,
         created_at
       )
     VALUES (?, ?, ?, ?, ?)`,
    [
      customerId,
      pharmacistId,
      amount,
      paymentMode,
      createdAt,
    ]
  );

  salesToDelete.push(result.insertId);

  return result.insertId;
}

function authFor(userId, role = "Customer") {
  return {
    role,
    userId,
  };
}

// ==========================================
// INTEGRATION TESTS
// ==========================================

describe(
  "Phase 5 - Step 14B - Customer Purchase History Integration",
  () => {

    // ========================================
    // REAL MYSQL SETUP
    // ========================================

    beforeAll(async () => {
      if (
        process.env.DB_NAME !==
        REQUIRED_TEST_DATABASE
      ) {
        throw new Error(
          `Unsafe database: expected ${REQUIRED_TEST_DATABASE}, ` +
          `received ${process.env.DB_NAME || "(unset)"}.`
        );
      }

      const [databaseRows] = await db.execute(
        "SELECT DATABASE() AS db_name"
      );

      if (
        databaseRows[0]?.db_name !==
        REQUIRED_TEST_DATABASE
      ) {
        throw new Error(
          "Refusing integration fixtures: connection points to " +
          `${databaseRows[0]?.db_name || "(unknown)"}.`
        );
      }

      databaseVerified = true;

      // Create isolated test users.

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

      // Create three purchases for Customer A.

      saleAOldest = await createSale(
        customerAId,
        "101.25",
        "Cash",
        "2026-01-10 09:00:00"
      );

      saleANewer = await createSale(
        customerAId,
        "202.50",
        "Card",
        "2026-01-11 09:00:00"
      );

      saleANewest = await createSale(
        customerAId,
        "303.75",
        "UPI",
        "2026-01-11 09:00:00"
      );

      // Create one purchase for Customer B.

      saleB = await createSale(
        customerBId,
        "404.00",
        "UPI",
        "2026-01-12 09:00:00"
      );

      // Create a walk-in sale without a customer.

      walkInSale = await createSale(
        null,
        "505.00",
        "Cash",
        "2026-01-13 09:00:00"
      );

    }, 30000);

    // ========================================
    // TEST DATA CLEANUP
    // ========================================

    afterAll(async () => {
      try {
        if (databaseVerified) {

          // Delete only sales created by this test.

          for (
            const saleId of salesToDelete.reverse()
          ) {
            await db.execute(
              "DELETE FROM sales WHERE sale_id = ?",
              [saleId]
            );
          }

          // Delete only users created by this test.

          for (
            const userId of usersToDelete.reverse()
          ) {
            await db.execute(
              "DELETE FROM users WHERE user_id = ?",
              [userId]
            );
          }
        }
      } finally {
        await db.end();
      }
    }, 30000);

    // ========================================
    // REAL MYSQL RECORD VERIFICATION
    // ========================================

    test(
      "Test records exist in real MySQL, including a NULL-customer walk-in",
      async () => {
        const [rows] = await db.execute(
          `SELECT sale_id, customer_id
           FROM sales
           WHERE sale_id IN (?, ?, ?, ?, ?)`,
          [
            saleAOldest,
            saleANewer,
            saleANewest,
            saleB,
            walkInSale,
          ]
        );

        expect(rows).toHaveLength(5);

        expect(
          rows.find(
            (row) => row.sale_id === walkInSale
          ).customer_id
        ).toBeNull();
      }
    );

    // ========================================
    // CUSTOMER A OWNERSHIP
    // ========================================

    test(
      "Customer A sees only their three purchases, newest first",
      async () => {
        const result = await getMyPurchases(
          authFor(customerAId)
        );

        expect(result.tool).toBe(
          "get_my_purchases"
        );

        expect(result.count).toBe(3);

        expect(result.hasMore).toBe(false);

        expect(
          result.purchases.map(
            (purchase) => purchase.saleId
          )
        ).toEqual([
          saleANewest,
          saleANewer,
          saleAOldest,
        ]);

        expect(
          result.purchases.map(
            (purchase) => purchase.totalAmount
          )
        ).toEqual([
          "303.75",
          "202.50",
          "101.25",
        ]);
      }
    );

    // ========================================
    // CROSS-CUSTOMER PRIVACY
    // ========================================

    test(
      "Customer A never sees Customer B's sale or the walk-in sale",
      async () => {
        const result = await getMyPurchases(
          authFor(customerAId)
        );

        const returnedIds = result.purchases.map(
          (purchase) => purchase.saleId
        );

        expect(returnedIds).not.toContain(
          saleB
        );

        expect(returnedIds).not.toContain(
          walkInSale
        );

        expect(returnedIds).toHaveLength(3);
      }
    );

    test(
      "Customer B sees their own sale but none of Customer A's",
      async () => {
        const result = await getMyPurchases(
          authFor(customerBId)
        );

        expect(result.count).toBe(1);

        expect(result.hasMore).toBe(false);

        expect(
          result.purchases.map(
            (purchase) => purchase.saleId
          )
        ).toEqual([saleB]);

        expect(
          result.purchases[0].totalAmount
        ).toBe("404.00");
      }
    );

    // ========================================
    // EMPTY PURCHASE HISTORY
    // ========================================

    test(
      "A Customer with no purchases gets a successful empty history",
      async () => {
        const result = await getMyPurchases(
          authFor(emptyCustomerId)
        );

        expect(result.count).toBe(0);

        expect(result.hasMore).toBe(false);

        expect(result.purchases).toEqual([]);

        expect(result.note).toContain(
          "No purchases found"
        );
      }
    );

    // ========================================
    // WALK-IN SALE PRIVACY
    // ========================================

    test(
      "Walk-in sales never appear in any registered customer's history",
      async () => {
        for (
          const userId of [
            customerAId,
            customerBId,
            emptyCustomerId,
          ]
        ) {
          const result = await getMyPurchases(
            authFor(userId)
          );

          expect(
            result.purchases.map(
              (purchase) => purchase.saleId
            )
          ).not.toContain(walkInSale);
        }
      }
    );

    // ========================================
    // RESULT LIMITS
    // ========================================

    test(
      "A real MySQL result respects limit and hasMore",
      async () => {
        const first = await getMyPurchases(
          authFor(customerAId),
          { limit: 1 }
        );

        expect(first.count).toBe(1);

        expect(first.hasMore).toBe(true);

        expect(
          first.purchases[0].saleId
        ).toBe(saleANewest);

        const firstTwo = await getMyPurchases(
          authFor(customerAId),
          { limit: 2 }
        );

        expect(firstTwo.count).toBe(2);

        expect(firstTwo.hasMore).toBe(true);

        expect(
          firstTwo.purchases.map(
            (purchase) => purchase.saleId
          )
        ).toEqual([
          saleANewest,
          saleANewer,
        ]);

        const allThree = await getMyPurchases(
          authFor(customerAId),
          { limit: 3 }
        );

        expect(allThree.count).toBe(3);

        expect(allThree.hasMore).toBe(false);
      }
    );

    // ========================================
    // RESPONSE FIELD SECURITY
    // ========================================

    test(
      "Real purchase results contain only approved public fields",
      async () => {
        const result = await getMyPurchases(
          authFor(customerAId)
        );

        for (const purchase of result.purchases) {

          expect(
            Object.keys(purchase).sort()
          ).toEqual([
            "saleId",
            "totalAmount",
            "paymentMode",
            "purchasedAt",
            "pharmacistName",
          ].sort());

          expect(
            typeof purchase.totalAmount
          ).toBe("string");

          expect(
            purchase.totalAmount
          ).toMatch(/^\d+\.\d{2}$/);

          expect(
            typeof purchase.pharmacistName
          ).toBe("string");

          expect(
            purchase.pharmacistName
          ).toBe("AI Integration pharmacist");

          expect(
            Number.isNaN(
              Date.parse(purchase.purchasedAt)
            )
          ).toBe(false);

          expect(
            purchase.purchasedAt
          ).toMatch(/Z$/);

          expect(purchase).not.toHaveProperty(
            "customer_id"
          );

          expect(purchase).not.toHaveProperty(
            "pharmacist_id"
          );
        }
      }
    );

    // ========================================
    // ROLE PERMISSIONS
    // ========================================

    test.each([
      "Admin",
      "Pharmacist",
      "Unknown",
    ])(
      "%s cannot execute the Customer purchase-history tool",
      async (role) => {
        await expect(
          getMyPurchases(
            authFor(customerAId, role)
          )
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });
      }
    );

    // ========================================
    // IDENTITY OVERRIDE PROTECTION
    // ========================================

    test(
      "A model-supplied customerId cannot override the authenticated user",
      async () => {
        await expect(
          getMyPurchases(
            authFor(customerAId),
            { customerId: customerBId }
          )
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        const result = await getMyPurchases(
          authFor(customerAId)
        );

        expect(
          result.purchases.map(
            (purchase) => purchase.saleId
          )
        ).not.toContain(saleB);
      }
    );

    // ========================================
    // INVALID AUTHENTICATED USER
    // ========================================

    test(
      "An invalid authenticated user ID is rejected",
      async () => {
        await expect(
          getMyPurchases({
            role: "Customer",
            userId: String(customerAId),
          })
        ).rejects.toMatchObject({
          status: 401,
          code: "AI_AUTH_CONTEXT_INVALID",
        });
      }
    );
  }
);
