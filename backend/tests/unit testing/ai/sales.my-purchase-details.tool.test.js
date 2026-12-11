
"use strict";

// ==========================================
// PHASE 5 - STEP 15B
// Customer Purchase Details Unit Tests
// ==========================================

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  getMyPurchaseDetails,
} = require(
  "../../../ai/tools/sales.my-purchase-details.tool"
);

// ==========================================
// TEST DATA
// ==========================================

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

  // Internal fields must never be returned.
  customer_id: 101,
  customer_name: "Private Customer",
  pharmacist_id: 7,
  internal_secret: "never-return",
};

const sampleItem = {
  sale_item_id: 9,
  quantity: 2,
  selling_price: "72.75",
  subtotal: "145.50",
  medicine_name: "Paracetamol 500mg",
  manufacturer_name: "Demo Health Labs",
  batch_number: "BATCH-001",

  // Internal fields must never be returned.
  customer_id: 101,
  purchase_price: "40.00",
  stock_quantity: 500,
  internal_secret: "never-return",
};

// ==========================================
// MOCK HELPER
// ==========================================

function mockQueryResults(
  purchaseRows = [{ ...samplePurchase }],
  itemRows = [{ ...sampleItem }]
) {
  db.execute.mockReset();

  db.execute
    .mockResolvedValueOnce([purchaseRows])
    .mockResolvedValueOnce([itemRows]);
}

// ==========================================
// UNIT TESTS
// ==========================================

describe(
  "Phase 5 - Step 15B - Customer Purchase Details Tool",
  () => {

    beforeEach(() => {
      jest.resetAllMocks();
      mockQueryResults();
    });

    // ========================================
    // ROLE PERMISSIONS
    // ========================================

    test(
      "Customer retrieves own purchase details",
      async () => {
        const result = await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        expect(result.tool).toBe(
          "get_my_purchase_details"
        );

        expect(result.purchase.saleId).toBe(25);

        expect(result.itemCount).toBe(1);

        expect(result.hasMoreItems).toBe(false);

        expect(db.execute)
          .toHaveBeenCalledTimes(2);
      }
    );

    test.each([
      "Admin",
      "Pharmacist",
      "Unknown",
      "customer",
      undefined,
      null,
    ])(
      "Role %s cannot access purchase details",
      async (role) => {
        await expect(
          getMyPurchaseDetails(
            {
              role,
              userId: 101,
            },
            { saleId: 25 }
          )
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Missing authentication is denied",
      async () => {
        await expect(
          getMyPurchaseDetails(
            undefined,
            { saleId: 25 }
          )
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    // ========================================
    // AUTHENTICATED CUSTOMER ID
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
          getMyPurchaseDetails(
            {
              role: "Customer",
              userId,
            },
            { saleId: 25 }
          )
        ).rejects.toMatchObject({
          status: 401,
          code: "AI_AUTH_CONTEXT_INVALID",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    // ========================================
    // TOOL ARGUMENT VALIDATION
    // ========================================

    test.each([
      undefined,
      null,
      {},
      [],
      "25",
      { saleId: 0 },
      { saleId: -1 },
      { saleId: 1.5 },
      { saleId: "25" },
      { saleId: NaN },
      { saleId: Infinity },
      { saleId: Number.MAX_SAFE_INTEGER + 1 },
    ])(
      "Invalid tool arguments %p are rejected",
      async (args) => {
        await expect(
          getMyPurchaseDetails(
            customerAuth,
            args
          )
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      { saleId: 25, customerId: 202 },
      { saleId: 25, userId: 202 },
      { saleId: 25, role: "Admin" },
      { saleId: 25, limit: 100 },
    ])(
      "Unsupported argument %p is rejected",
      async (args) => {
        await expect(
          getMyPurchaseDetails(
            customerAuth,
            args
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
    // PURCHASE OWNERSHIP
    // ========================================

    test(
      "Purchase query uses authenticated customer ID",
      async () => {
        await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        const [sql, params] =
          db.execute.mock.calls[0];

        expect(sql).toMatch(
          /s\.sale_id\s*=\s*\?/i
        );

        expect(sql).toMatch(
          /s\.customer_id\s*=\s*\?/i
        );

        expect(params).toEqual([
          25,
          101,
        ]);
      }
    );

    test(
      "Another authenticated customer uses their own user ID",
      async () => {
        await getMyPurchaseDetails(
          {
            role: "Customer",
            userId: 202,
          },
          { saleId: 25 }
        );

        expect(
          db.execute.mock.calls[0][1]
        ).toEqual([
          25,
          202,
        ]);

        expect(
          db.execute.mock.calls[1][1]
        ).toEqual([
          25,
          202]);
        expect(db.execute.mock.calls[1][0]).toMatch(/\bLIMIT\s+51\b/i);
      }
    );

    test(
      "Missing purchase returns 404",
      async () => {
        mockQueryResults([]);

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 999 }
          )
        ).rejects.toMatchObject({
          status: 404,
          code: "AI_PURCHASE_NOT_FOUND",
        });

        expect(db.execute)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Another customer's purchase returns the same 404",
      async () => {
        // A correctly ownership-filtered SQL query
        // returns no rows for an unowned sale.
        mockQueryResults([]);

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 26 }
          )
        ).rejects.toMatchObject({
          status: 404,
          code: "AI_PURCHASE_NOT_FOUND",
          message: "Purchase not found.",
        });

        // Never fetch items after ownership fails.
        expect(db.execute)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Purchase items are queried only after ownership verification",
      async () => {
        await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        expect(db.execute)
          .toHaveBeenCalledTimes(2);

        const firstCall =
          db.execute.mock.calls[0];

        const secondCall =
          db.execute.mock.calls[1];

        expect(firstCall[1]).toEqual([
          25,
          101,
        ]);

        expect(secondCall[1]).toEqual([25, 101]);
        expect(secondCall[0]).toMatch(/\bLIMIT\s+51\b/i);
      }
    );

    // ========================================
    // READ-ONLY SQL SECURITY
    // ========================================

    test(
      "Purchase SQL is read-only and ownership-bound",
      async () => {
        await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        const [sql, params] =
          db.execute.mock.calls[0];

        expect(sql.trim()).toMatch(
          /^SELECT\b/i
        );

        expect(sql).toMatch(
          /\bFROM sales s\b/i
        );

        expect(sql).toMatch(
          /s\.customer_id\s*=\s*\?/i
        );

        expect(sql).toMatch(
          /\bLIMIT 1\b/i
        );

        expect(sql).not.toMatch(
          /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
        );

        expect(params).toEqual([
          25,
          101,
        ]);
      }
    );

    test(
      "Purchase items SQL is read-only and ownership-bound",
      async () => {
        await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        const [sql, params] =
          db.execute.mock.calls[1];

        expect(sql.trim()).toMatch(
          /^SELECT\b/i
        );

        expect(sql).toMatch(
          /\bFROM sale_items si\b/i
        );

        expect(sql).toMatch(
          /\bINNER JOIN sales s\b/i
        );

        expect(sql).toMatch(
          /si\.sale_id\s*=\s*\?/i
        );

        expect(sql).toMatch(
          /s\.customer_id\s*=\s*\?/i
        );

        expect(sql).toMatch(
          /\bLIMIT\s+\d+\b/i
        );

        expect(sql).not.toMatch(
          /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
        );

        expect(params).toEqual([
          25,
          101]);
        expect(sql).toMatch(/\bLIMIT\s+51\b/i);
      }
    );

    test(
      "Purchase items are ordered consistently",
      async () => {
        await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        const [sql] =
          db.execute.mock.calls[1];

        expect(sql).toMatch(
          /ORDER BY si\.sale_item_id ASC/i
        );
      }
    );

    // ========================================
    // RESPONSE DATA VALIDATION
    // ========================================

    test(
      "Only approved purchase fields are returned",
      async () => {
        const result = await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        expect(result.purchase).toMatchObject({
          saleId: 25,
          totalAmount: "145.50",
          paymentMode: "UPI",
          purchasedAt: "2026-11-11T09:30:00.000Z",
          pharmacistName: "Demo Pharmacist",
        });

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

        expect(result.purchase)
          .not.toHaveProperty("customer_id");

        expect(result.purchase)
          .not.toHaveProperty("customer_name");

        expect(result.purchase)
          .not.toHaveProperty("pharmacist_id");

        expect(result.purchase)
          .not.toHaveProperty("internal_secret");
      }
    );

    test(
      "Only approved medicine item fields are returned",
      async () => {
        const result = await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        expect(result.purchase.items[0]).toEqual({
          medicineName: "Paracetamol 500mg",
          manufacturerName: "Demo Health Labs",
          batchNumber: "BATCH-001",
          quantity: 2,
          sellingPrice: "72.75",
          subtotal: "145.50",
        });

        const item = result.purchase.items[0];

        expect(item)
          .not.toHaveProperty("purchase_price");

        expect(item)
          .not.toHaveProperty("stock_quantity");

        expect(item)
          .not.toHaveProperty("customer_id");

        expect(item)
          .not.toHaveProperty("internal_secret");

        expect(item)
          .not.toHaveProperty("sale_item_id");
      }
    );

    test(
      "Historical monetary values remain exact strings",
      async () => {
        const result = await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        expect(
          result.purchase.totalAmount
        ).toBe("145.50");

        expect(
          result.purchase.items[0].sellingPrice
        ).toBe("72.75");

        expect(
          result.purchase.items[0].subtotal
        ).toBe("145.50");

        expect(
          typeof result.purchase.totalAmount
        ).toBe("string");

        expect(
          typeof result.purchase.items[0].sellingPrice
        ).toBe("string");
      }
    );

    test(
      "Valid purchase with no items returns an empty items array",
      async () => {
        mockQueryResults(
          [{ ...samplePurchase }],
          []
        );

        const result = await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        expect(result.purchase.items).toEqual([]);

        expect(result.itemCount).toBe(0);

        expect(result.hasMoreItems).toBe(false);
      }
    );

    // ========================================
    // ITEM LIMITS
    // ========================================

    test(
      "Purchase item count is limited to 50",
      async () => {
        const items = Array.from(
          { length: 51 },
          (_, index) => ({
            ...sampleItem,
            sale_item_id: index + 1,
          })
        );

        mockQueryResults(
          [{ ...samplePurchase }],
          items
        );

        const result = await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        expect(
          result.purchase.items
        ).toHaveLength(50);

        expect(result.itemCount).toBe(50);

        expect(result.hasMoreItems).toBe(true);

        expect(
          db.execute.mock.calls[1][1]
        ).toEqual([
          25,
          101]);
        expect(db.execute.mock.calls[1][0]).toMatch(/\bLIMIT\s+51\b/i);
      }
    );

    test(
      "Exactly 50 items do not report extra items",
      async () => {
        const items = Array.from(
          { length: 50 },
          (_, index) => ({
            ...sampleItem,
            sale_item_id: index + 1,
          })
        );

        mockQueryResults(
          [{ ...samplePurchase }],
          items
        );

        const result = await getMyPurchaseDetails(
          customerAuth,
          { saleId: 25 }
        );

        expect(result.itemCount).toBe(50);

        expect(result.hasMoreItems).toBe(false);
      }
    );

    // ========================================
    // INVALID DATABASE RESULTS
    // ========================================

    test(
      "Invalid purchase amount is rejected",
      async () => {
        mockQueryResults([
          {
            ...samplePurchase,
            total_amount: "invalid",
          },
        ]);

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 25 }
          )
        ).rejects.toThrow(
          "Invalid customer purchase details result."
        );
      }
    );

    test(
      "Invalid payment mode is rejected",
      async () => {
        mockQueryResults([
          {
            ...samplePurchase,
            payment_mode: "Unknown",
          },
        ]);

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 25 }
          )
        ).rejects.toThrow(
          "Invalid customer purchase details result."
        );
      }
    );

    test(
      "Invalid purchase timestamp is rejected",
      async () => {
        mockQueryResults([
          {
            ...samplePurchase,
            created_at_epoch: null,
          },
        ]);

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 25 }
          )
        ).rejects.toThrow(
          "Invalid customer purchase details result."
        );
      }
    );

    test.each([
      ["quantity", "quantity", 0],
      ["selling price", "selling_price", "invalid"],
      ["subtotal", "subtotal", "-10.00"],
      ["medicine name", "medicine_name", ""],
      ["manufacturer name", "manufacturer_name", ""],
      ["batch number", "batch_number", ""],
    ])(
      "Invalid item %s is rejected",
      async (_label, field, value) => {
        mockQueryResults(
          [{ ...samplePurchase }],
          [
            {
              ...sampleItem,
              [field]: value,
            },
          ]
        );

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 25 }
          )
        ).rejects.toThrow(
          "Invalid customer purchase details result."
        );
      }
    );

    test(
      "Malformed purchase result set is rejected",
      async () => {
        mockQueryResults(null);

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 25 }
          )
        ).rejects.toThrow(
          "Invalid customer purchase details result."
        );
      }
    );

    test(
      "Malformed item result set is rejected",
      async () => {
        mockQueryResults(
          [{ ...samplePurchase }],
          null
        );

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 25 }
          )
        ).rejects.toThrow(
          "Invalid customer purchase details result."
        );
      }
    );

    // ========================================
    // DATABASE ERROR HANDLING
    // ========================================

    test(
      "Purchase query database failure propagates",
      async () => {
        db.execute.mockReset();

        db.execute.mockRejectedValueOnce(
          new Error("Database unavailable")
        );

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 25 }
          )
        ).rejects.toThrow(
          "Database unavailable"
        );

        expect(db.execute)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Purchase items database failure propagates",
      async () => {
        db.execute.mockReset();

        db.execute
          .mockResolvedValueOnce([
            [{ ...samplePurchase }],
          ])
          .mockRejectedValueOnce(
            new Error("Items query failed")
          );

        await expect(
          getMyPurchaseDetails(
            customerAuth,
            { saleId: 25 }
          )
        ).rejects.toThrow(
          "Items query failed"
        );

        expect(db.execute)
          .toHaveBeenCalledTimes(2);
      }
    );
  }
);
