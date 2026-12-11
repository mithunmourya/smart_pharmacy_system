
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  getMyPurchases,
} = require(
  "../../../ai/tools/sales.my-purchases.tool"
);

const customerAuth = {
  role: "Customer",
  userId: 101,
};

const samplePurchase = {
  sale_id: 25,
  total_amount: "145.50",
  payment_mode: "UPI",
  created_at_epoch: 1794389400,
  pharmacist_name: "Demo Pharmacist",

  // Must not be returned.
  customer_id: 101,
  customer_name: "Private Customer",
  pharmacist_id: 7,
  internal_secret: "never-return",
};

describe(
  "Phase 5 - Customer Purchase History Tool",
  () => {
    beforeEach(() => {
      jest.clearAllMocks();

      db.execute.mockResolvedValue([
        [{ ...samplePurchase }],
      ]);
    });

    // ========================================
    // ROLE PERMISSIONS
    // ========================================

    test("Customer retrieves own purchases", async () => {
      const result = await getMyPurchases(
        customerAuth
      );

      expect(result.tool).toBe(
        "get_my_purchases"
      );

      expect(result.count).toBe(1);
      expect(result.hasMore).toBe(false);

      expect(result.purchases[0].saleId)
        .toBe(25);

      expect(db.execute)
        .toHaveBeenCalledTimes(1);
    });

    test.each([
      "Admin",
      "Pharmacist",
      "Unknown",
      "customer",
      undefined,
      null,
    ])(
      "Role %s cannot access Customer purchase history",
      async (role) => {
        await expect(
          getMyPurchases({
            role,
            userId: 101,
          })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    test("Missing authentication is denied", async () => {
      await expect(
        getMyPurchases()
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(db.execute).not.toHaveBeenCalled();
    });

    // ========================================
    // AUTHENTICATED OWNERSHIP
    // ========================================

    test.each([
      undefined,
      null,
      0,
      -1,
      1.5,
      "101",
      Number.MAX_SAFE_INTEGER + 1,
    ])(
      "Invalid authenticated userId %s is rejected",
      async (userId) => {
        await expect(
          getMyPurchases({
            role: "Customer",
            userId,
          })
        ).rejects.toMatchObject({
          status: 401,
          code: "AI_AUTH_CONTEXT_INVALID",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    test("SQL uses the authenticated customer ID", async () => {
      await getMyPurchases(
        customerAuth
      );

      const [sql, params] =
        db.execute.mock.calls[0];

      expect(sql).toMatch(
        /WHERE s\.customer_id = \?/i
      );

      expect(params).toEqual([
        101]);
      expect(sql).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("Another authenticated customer uses their own ID", async () => {
      await getMyPurchases({
        role: "Customer",
        userId: 202,
      });

      expect(
        db.execute.mock.calls[0][1]
      ).toEqual([
        202]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
    });

    test.each([
      { customerId: 202 },
      { userId: 202 },
      { role: "Admin" },
      { saleId: 25 },
    ])(
      "Identity or ownership override %p is rejected",
      async (toolArguments) => {
        await expect(
          getMyPurchases(
            customerAuth,
            toolArguments
          )
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    // ========================================
    // RESULT LIMITS
    // ========================================

    test("Default limit fetches 21 rows", async () => {
      await getMyPurchases(
        customerAuth
      );

      expect(
        db.execute.mock.calls[0][1]
      ).toEqual([
        101]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("Maximum limit of 50 is accepted", async () => {
      await getMyPurchases(
        customerAuth,
        { limit: 50 }
      );

      expect(
        db.execute.mock.calls[0][1]
      ).toEqual([
        101]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
    });

    test("Custom limit is applied", async () => {
      await getMyPurchases(
        customerAuth,
        { limit: 5 }
      );

      expect(
        db.execute.mock.calls[0][1]
      ).toEqual([
        101]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+6\b/i);
    });

    test.each([
      0,
      -1,
      51,
      1.5,
      "20",
      null,
      NaN,
      Infinity,
    ])(
      "Invalid limit %s is rejected",
      async (limit) => {
        await expect(
          getMyPurchases(
            customerAuth,
            { limit }
          )
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    test("Limit and hasMore work", async () => {
      db.execute.mockResolvedValue([[
        samplePurchase,
        {
          ...samplePurchase,
          sale_id: 24,
        },
        {
          ...samplePurchase,
          sale_id: 23,
        },
      ]]);

      const result = await getMyPurchases(
        customerAuth,
        { limit: 2 }
      );

      expect(result.count).toBe(2);
      expect(result.purchases).toHaveLength(2);
      expect(result.hasMore).toBe(true);

      expect(
        result.purchases.map(
          (purchase) => purchase.saleId
        )
      ).toEqual([25, 24]);
    });

    // ========================================
    // SQL SECURITY
    // ========================================

    test("SQL is read-only and bounded", async () => {
      await getMyPurchases(
        customerAuth
      );

      const [sql, params] =
        db.execute.mock.calls[0];

      expect(sql.trim())
        .toMatch(/^SELECT\b/i);

      expect(sql).toMatch(
        /\bFROM sales s\b/i
      );

      expect(sql).toMatch(
        /\bINNER JOIN users p\b/i
      );

      expect(sql).toMatch(
        /\bWHERE s\.customer_id = \?/i
      );

      expect(sql).toMatch(
        /\bLIMIT\s+\d+\b/i
      );

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
      );

      expect(params).toEqual([
        101]);
      expect(sql).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("SQL orders purchases newest first", async () => {
      await getMyPurchases(
        customerAuth
      );

      const [sql] =
        db.execute.mock.calls[0];

      expect(sql).toMatch(
        /s\.created_at DESC/i
      );

      expect(sql).toMatch(
        /s\.sale_id DESC/i
      );
    });

    test("Does not query global sales history", async () => {
      await getMyPurchases(
        customerAuth
      );

      const [sql] =
        db.execute.mock.calls[0];

      expect(sql).toMatch(
        /\bWHERE s\.customer_id = \?/i
      );

      expect(sql).not.toMatch(
        /\bOR s\.customer_id\b/i
      );
    });

    // ========================================
    // RESPONSE PRIVACY
    // ========================================

    test("Only approved purchase fields are returned", async () => {
      const result = await getMyPurchases(
        customerAuth
      );

      expect(result.purchases[0]).toEqual({
        saleId: 25,
        totalAmount: "145.50",
        paymentMode: "UPI",
        purchasedAt: "2026-11-11T09:30:00.000Z",
        pharmacistName: "Demo Pharmacist",
      });

      expect(
        Object.keys(result.purchases[0]).sort()
      ).toEqual([
        "saleId",
        "totalAmount",
        "paymentMode",
        "purchasedAt",
        "pharmacistName",
      ].sort());

      expect(result.purchases[0])
        .not.toHaveProperty("customer_id");

      expect(result.purchases[0])
        .not.toHaveProperty("customer_name");

      expect(result.purchases[0])
        .not.toHaveProperty("pharmacist_id");

      expect(result.purchases[0])
        .not.toHaveProperty("internal_secret");
    });

    test("Historical money remains an exact decimal string", async () => {
      const result = await getMyPurchases(
        customerAuth
      );

      expect(result.purchases[0].totalAmount)
        .toBe("145.50");

      expect(
        typeof result.purchases[0].totalAmount
      ).toBe("string");
    });

    test("Empty purchase history is successful", async () => {
      db.execute.mockResolvedValue([[]]);

      const result = await getMyPurchases(
        customerAuth
      );

      expect(result.count).toBe(0);
      expect(result.hasMore).toBe(false);
      expect(result.purchases).toEqual([]);

      expect(result.note).toContain(
        "No purchases found"
      );
    });

    // ========================================
    // ERROR HANDLING
    // ========================================

    test("Invalid historical amount is rejected", async () => {
      db.execute.mockResolvedValue([[
        {
          ...samplePurchase,
          total_amount: "invalid",
        },
      ]]);

      await expect(
        getMyPurchases(customerAuth)
      ).rejects.toThrow(
        "Invalid customer purchase history result."
      );
    });

    test("Invalid payment mode is rejected", async () => {
      db.execute.mockResolvedValue([[
        {
          ...samplePurchase,
          payment_mode: "Unknown",
        },
      ]]);

      await expect(
        getMyPurchases(customerAuth)
      ).rejects.toThrow(
        "Invalid customer purchase history result."
      );
    });

    test("Invalid purchase timestamp is rejected", async () => {
      db.execute.mockResolvedValue([[
        {
          ...samplePurchase,
          created_at_epoch: null,
        },
      ]]);

      await expect(
        getMyPurchases(customerAuth)
      ).rejects.toThrow(
        "Invalid customer purchase history result."
      );
    });

    test("Malformed result sets are rejected", async () => {
      db.execute.mockResolvedValue([
        null,
      ]);

      await expect(
        getMyPurchases(customerAuth)
      ).rejects.toThrow(
        "Invalid customer purchase history result."
      );
    });

    test("Database errors propagate", async () => {
      db.execute.mockRejectedValue(
        new Error("Database unavailable")
      );

      await expect(
        getMyPurchases(customerAuth)
      ).rejects.toThrow(
        "Database unavailable"
      );
    });
  }
);
