"use strict";

// SQL contract regression: no live database, Gemini or MongoDB connections.
jest.mock("../../../config/db", () => ({ execute: jest.fn() }));
const db = require("../../../config/db");

const START = Date.UTC(2026, 10, 1) / 1000;
const END = Date.UTC(2026, 11, 1) / 1000;
const DATES = { startDate: "2026-11-01", endDate: "2026-11-30" };
const TEXT = "Demo' OR 1=1 -- %_";
const STOP = new Error("SQL captured; do not normalize mock results");

// Each row states the binding contract independently of the implementation.
const cases = [
  ["inventory.lowstock", "getLowStockMedicines", {}, [], 50, 20],
  ["inventory.expiring", "getExpiringBatches", { withinDays: 30 }, ["30"], 50, 20],
  ["inventory.public-availability", "checkPublicAvailability", { searchTerm: TEXT }, [TEXT], 50, 20],
  ["medicine.search", "searchMedicines", { searchTerm: TEXT }, [TEXT], 50, 20],
  ["medicine.public-search", "searchPublicMedicines", { searchTerm: TEXT }, [TEXT], 50, 20],
  ["medicine.batches", "getMedicineBatches", { medicineId: 5 }, [5], 50, 20],
  ["manufacturer.list", "listManufacturers", {}, [], 50, 20],
  ["manufacturer.medicines", "searchManufacturerMedicines", { manufacturerName: TEXT }, [TEXT], 50, 20],
  ["sales.my-purchases", "getMyPurchases", {}, [101], 50, 20],
  ["sales.top-medicines", "getTopSellingMedicines", DATES, [START, END], 20, 10],
  ["sales.manufacturer", "getSalesByManufacturer", DATES, [START, END], 20, 10],
  ["sales.medicine-history", "getMedicineSalesHistory", { ...DATES, medicineId: 5 }, [5, START, END], 50, 20],
  ["inventory.stock-risk", "getStockRiskAnalysis", { withinDays: 30 }, [30, 30], 50, 20],
  ["sales.my-purchase-details", "getMyPurchaseDetails", { saleId: 25 }, [25, 101], null, null],
];

for (const [file, name, args, bindings, max, defaultLimit] of cases) {
  const handler = require(`../../../ai/tools/${file}.tool`)[name];
  const isCustomer = file.startsWith("sales.my-");
  const fixed = max === null;
  const skip = file === "sales.medicine-history" ? 2 : fixed ? 1 : 0;
  const auth = { role: isCustomer || file === "medicine.public-search" ? "Customer" : "Admin", userId: 101 };
  const invoke = (extra = {}) => isCustomer
    ? handler(auth, { ...args, ...extra })
    : handler({ ...auth, ...args, ...extra });

  describe(`${name}: prepared SQL compatibility`, () => {
    beforeEach(() => {
      db.execute.mockReset();
      db.execute.mockRejectedValue(STOP);
      if (file === "sales.medicine-history") {
        db.execute
          .mockResolvedValueOnce([[{ medicine_id: 5, medicine_name: "Demo", manufacturer_name: "Lab" }]])
          .mockResolvedValueOnce([[{ sale_count: "3", units_sold: "7", gross_sales_amount: "110.50" }]]);
      } else if (fixed) {
        db.execute.mockResolvedValueOnce([[{ payment_mode: "UPI" }]]);
      }
    });

    test.each(fixed ? [undefined] : [undefined, 1, 5, max])(
      "uses the exact bounded integer for limit %p and preserves binding order",
      async (limit) => {
        await expect(invoke(limit === undefined ? {} : { limit })).rejects.toBe(STOP);
        expect(db.execute).toHaveBeenCalledTimes(skip + 1);
        const [sql, params] = db.execute.mock.calls[skip];
        const count = fixed ? 51 : (limit ?? defaultLimit) + (max === 20 ? 0 : 1);
        expect(sql).toMatch(new RegExp(`\\bLIMIT\\s+${count}\\b`, "i"));
        expect(sql).not.toMatch(/\b(?:LIMIT|OFFSET)\s+\?/i);
        expect((sql.match(/\?/g) || []).length).toBe(bindings.length);
        expect(params).toEqual(bindings);
        expect(sql).not.toContain(TEXT);
        expect(sql).toMatch(/^\s*(?:SELECT|WITH)\b/i);
        expect(sql).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|REPLACE|CALL|INTO\s+OUTFILE|FOR\s+UPDATE)\b/i);
        if (isCustomer) expect(sql).toMatch(/s\.customer_id\s*=\s*\?/i);
      }
    );

    if (!fixed) {
      test.each([
        "1", "1; DROP TABLE medicines", 0, -1, 1.5, NaN, Infinity,
        null, true, {}, [], max + 1, Number.MAX_SAFE_INTEGER + 1,
        { valueOf: () => 1, toString: () => "1" },
      ])("rejects unsafe limit %p before executing SQL", async (limit) => {
        await expect(invoke({ limit })).rejects.toMatchObject({ code: "AI_TOOL_INVALID_ARGUMENTS" });
        expect(db.execute).not.toHaveBeenCalled();
      });
    } else {
      test("rejects a caller-supplied limit for the fixed purchase-item cap", async () => {
        await expect(invoke({ limit: "1; DROP TABLE sales" })).rejects.toMatchObject({ code: "AI_TOOL_INVALID_ARGUMENTS" });
        expect(db.execute).not.toHaveBeenCalled();
      });
    }
  });
}
