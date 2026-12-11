
"use strict";

// =====================================================
// PHASE 7 - MEDICINE SALES HISTORY UNIT TESTS
//
// MySQL is mocked.
// No database connection.
// No Gemini requests.
// =====================================================

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  TOOL_NAME,
  MAX_RANGE_DAYS,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  validateArguments,
  getMedicineSalesHistory,
} = require(
  "../../../ai/tools/sales.medicine-history.tool"
);

const VALID_INPUT = {
  role: "Admin",
  medicineId: 5,
  startDate: "2026-11-01",
  endDate: "2026-11-30",
};

function utcDayNumber(date) {
  return (
    Date.parse(`${date}T00:00:00Z`) /
    86400000
  );
}

function exampleMedicine() {
  return {
    medicine_id: 5,
    medicine_name: "Demo Tablet A",
    manufacturer_name: "Demo Health Labs",
  };
}

function exampleSummary() {
  return {
    sale_count: "3",
    units_sold: "7",
    gross_sales_amount: "110.50",
  };
}

function exampleDays() {
  return [
    {
      utc_day_number: utcDayNumber("2026-11-12"),
      sale_count: "1",
      units_sold: "4",
      gross_sales_amount: "80.25",
    },
    {
      utc_day_number: utcDayNumber("2026-11-10"),
      sale_count: "2",
      units_sold: "3",
      gross_sales_amount: "30.25",
    },
  ];
}

function mockDatabase({
  medicines = [exampleMedicine()],
  summaries = [exampleSummary()],
  days = exampleDays(),
} = {}) {
  db.execute
    .mockResolvedValueOnce([medicines])
    .mockResolvedValueOnce([summaries])
    .mockResolvedValueOnce([days]);
}

describe(
  "Phase 7 - Medicine Sales History Tool",
  () => {
    beforeEach(() => {
      jest.resetAllMocks();
      mockDatabase();
    });

    // ============================================
    // CONFIGURATION
    // ============================================

    test("exports the correct tool configuration", () => {
      expect(TOOL_NAME).toBe(
        "get_medicine_sales_history"
      );

      expect(MAX_RANGE_DAYS).toBe(366);
      expect(DEFAULT_LIMIT).toBe(20);
      expect(MAX_LIMIT).toBe(50);
    });

    // ============================================
    // ADMIN RESULTS
    // ============================================

    test("Admin retrieves medicine sales history", async () => {
      const result = await getMedicineSalesHistory(
        VALID_INPUT
      );

      expect(result.tool).toBe(TOOL_NAME);

      expect(result.medicine).toEqual({
        medicineId: 5,
        medicineName: "Demo Tablet A",
        manufacturerName: "Demo Health Labs",
      });

      expect(result.period).toEqual({
        startDate: "2026-11-01",
        endDate: "2026-11-30",
        timeZone: "UTC",
        dayCount: 30,
      });

      expect(result.summary).toEqual({
        saleCount: 3,
        totalUnitsSold: 7,
        grossSalesAmount: "110.50",
      });

      expect(result.history).toEqual({
        count: 2,
        limit: 20,
        hasMore: false,
        order: "newest_first",
        days: [
          {
            date: "2026-11-12",
            saleCount: 1,
            unitsSold: 4,
            grossSalesAmount: "80.25",
          },
          {
            date: "2026-11-10",
            saleCount: 2,
            unitsSold: 3,
            grossSalesAmount: "30.25",
          },
        ],
      });
    });

    test("returns dates in newest-first order", async () => {
      const result = await getMedicineSalesHistory(
        VALID_INPUT
      );

      expect(
        result.history.days.map((day) => day.date)
      ).toEqual([
        "2026-11-12",
        "2026-11-10",
      ]);
    });

    test("preserves distinct sales counts", async () => {
      const result = await getMedicineSalesHistory(
        VALID_INPUT
      );

      expect(result.summary.saleCount).toBe(3);

      expect(
        result.history.days[0].saleCount
      ).toBe(1);
    });

    test("normalizes monetary values", async () => {
      jest.resetAllMocks();

      mockDatabase({
        summaries: [{
          sale_count: "1",
          units_sold: "1",
          gross_sales_amount: "0.1",
        }],
        days: [{
          utc_day_number:
            utcDayNumber("2026-11-10"),
          sale_count: "1",
          units_sold: "1",
          gross_sales_amount: "0.1",
        }],
      });

      const result = await getMedicineSalesHistory(
        VALID_INPUT
      );

      expect(
        result.summary.grossSalesAmount
      ).toBe("0.10");

      expect(
        result.history.days[0].grossSalesAmount
      ).toBe("0.10");
    });

    test("handles an existing medicine with no sales", async () => {
      jest.resetAllMocks();

      mockDatabase({
        summaries: [{
          sale_count: "0",
          units_sold: "0",
          gross_sales_amount: "0.00",
        }],
        days: [],
      });

      const result = await getMedicineSalesHistory(
        VALID_INPUT
      );

      expect(result.summary).toEqual({
        saleCount: 0,
        totalUnitsSold: 0,
        grossSalesAmount: "0.00",
      });

      expect(result.history.days).toEqual([]);
      expect(result.history.count).toBe(0);
      expect(result.history.hasMore).toBe(false);
    });

    test("returns not found for unknown medicine", async () => {
      jest.resetAllMocks();

      db.execute.mockResolvedValueOnce([[]]);

      await expect(
        getMedicineSalesHistory(VALID_INPUT)
      ).rejects.toMatchObject({
        status: 404,
        code: "AI_MEDICINE_NOT_FOUND",
      });

      expect(db.execute).toHaveBeenCalledTimes(1);
    });

    test("does not filter out inactive medicine history", async () => {
      await getMedicineSalesHistory(
        VALID_INPUT
      );

      const sql = db.execute.mock.calls[0][0];

      expect(sql).not.toMatch(
        /\bis_active\s*=\s*1\b/i
      );
    });

    // ============================================
    // SQL VALIDATION
    // ============================================

    test("uses only read-only database queries", async () => {
      await getMedicineSalesHistory(VALID_INPUT);

      expect(db.execute).toHaveBeenCalledTimes(3);

      for (const [sql] of db.execute.mock.calls) {
        expect(sql).toMatch(/^\s*SELECT\b/i);

        expect(sql).not.toMatch(
          /\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/i
        );
      }
    });

    test("uses parameterized medicine lookup", async () => {
      await getMedicineSalesHistory(VALID_INPUT);

      const [sql, params] = db.execute.mock.calls[0];

      expect(sql).toMatch(/FROM medicines m/i);
      expect(sql).toMatch(/JOIN manufacturers mf/i);
      expect(sql).toMatch(/m.medicine_id = \?/i);

      expect(params).toEqual([5]);
    });

    test("uses historical sale item totals", async () => {
      await getMedicineSalesHistory(VALID_INPUT);

      const sql = db.execute.mock.calls[1][0];

      expect(sql).toMatch(/FROM sale_items si/i);
      expect(sql).toMatch(/JOIN sales s/i);
      expect(sql).toMatch(/SUM\(si.quantity\)/i);
      expect(sql).toMatch(/SUM\(si.subtotal\)/i);
      expect(sql).toMatch(/DISTINCT si.sale_id/i);
    });

    test("binds medicine ID and UTC dates", async () => {
      await getMedicineSalesHistory(VALID_INPUT);

      const params = db.execute.mock.calls[1][1];

      expect(params).toEqual([
        5,
        Date.UTC(2026, 10, 1) / 1000,
        Date.UTC(2026, 11, 1) / 1000,
      ]);
    });

    test("groups daily history using UTC epoch days", async () => {
      await getMedicineSalesHistory(VALID_INPUT);

      const sql = db.execute.mock.calls[2][0];

      expect(sql).toMatch(
        /UNIX_TIMESTAMP\(s.created_at\)/
      );

      expect(sql).toMatch(
        /GROUP BY\s+utc_day_number/i
      );

      expect(sql).toMatch(
        /ORDER BY\s+utc_day_number DESC/i
      );
    });

    test("inlines the validated limit and preserves other bindings", async () => {
      await getMedicineSalesHistory({
        ...VALID_INPUT,
        limit: 5,
      });

      const params = db.execute.mock.calls[2][1];

      expect(params).toHaveLength(3);
      expect(db.execute.mock.calls[2][0]).toMatch(/\bLIMIT\s+6\b/i);
    });

    test("reports hasMore without truncating summary totals", async () => {
      jest.resetAllMocks();

      mockDatabase();

      const result = await getMedicineSalesHistory({
        ...VALID_INPUT,
        limit: 1,
      });

      expect(result.history.count).toBe(1);
      expect(result.history.hasMore).toBe(true);

      expect(result.summary).toEqual({
        saleCount: 3,
        totalUnitsSold: 7,
        grossSalesAmount: "110.50",
      });
    });

    // ============================================
    // ROLE PERMISSIONS
    // ============================================

    test.each([
      "Pharmacist",
      "Customer",
      "Unknown",
      undefined,
    ])(
      "rejects unauthorized role %s",
      async (role) => {
        await expect(
          getMedicineSalesHistory({
            ...VALID_INPUT,
            role,
          })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(db.execute).not.toHaveBeenCalled();
      }
    );

    // ============================================
    // MEDICINE ID VALIDATION
    // ============================================

    test.each([
      0,
      -1,
      1.5,
      "5",
      null,
      undefined,
      Number.MAX_SAFE_INTEGER + 1,
    ])(
      "rejects invalid medicine ID %p",
      async (medicineId) => {
        await expect(
          getMedicineSalesHistory({
            ...VALID_INPUT,
            medicineId,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute).not.toHaveBeenCalled();
      }
    );

    // ============================================
    // DATE VALIDATION
    // ============================================

    test("rejects inverted dates", async () => {
      await expect(
        getMedicineSalesHistory({
          ...VALID_INPUT,
          startDate: "2026-11-30",
          endDate: "2026-11-01",
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });

      expect(db.execute).not.toHaveBeenCalled();
    });

    test("rejects ranges longer than 366 days", async () => {
      await expect(
        getMedicineSalesHistory({
          ...VALID_INPUT,
          startDate: "2024-01-01",
        })
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });

      expect(db.execute).not.toHaveBeenCalled();
    });

    test("accepts a 366-day leap-year range", () => {
      expect(() => validateArguments({
        medicineId: 5,
        startDate: "2024-01-01",
        endDate: "2024-12-31",
      })).not.toThrow();
    });

    test.each([
      "2026-02-30",
      "2026-13-01",
      "2026-1-01",
      "not-a-date",
      "2026-11-01' OR 1=1 --",
    ])(
      "rejects invalid date %s",
      async (startDate) => {
        await expect(
          getMedicineSalesHistory({
            ...VALID_INPUT,
            startDate,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute).not.toHaveBeenCalled();
      }
    );

    test("rejects missing dates", async () => {
      await expect(
        getMedicineSalesHistory({
          role: "Admin",
          medicineId: 5,
        })
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });

      expect(db.execute).not.toHaveBeenCalled();
    });

    // ============================================
    // HISTORY LIMIT VALIDATION
    // ============================================

    test.each([
      0,
      -1,
      51,
      1.5,
      "5",
      null,
    ])(
      "rejects invalid history limit %p",
      async (limit) => {
        await expect(
          getMedicineSalesHistory({
            ...VALID_INPUT,
            limit,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute).not.toHaveBeenCalled();
      }
    );

    test("accepts maximum history limit", () => {
      expect(() => validateArguments({
        ...VALID_INPUT,
        limit: 50,
      })).not.toThrow();
    });

    // ============================================
    // DATABASE RESULT VALIDATION
    // ============================================

    test("rejects invalid medicine metadata", async () => {
      jest.resetAllMocks();

      mockDatabase({
        medicines: [{
          ...exampleMedicine(),
          medicine_name: "",
        }],
      });

      await expect(
        getMedicineSalesHistory(VALID_INPUT)
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects malformed summary results", async () => {
      jest.resetAllMocks();

      mockDatabase({
        summaries: null,
      });

      await expect(
        getMedicineSalesHistory(VALID_INPUT)
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects invalid sales quantities", async () => {
      jest.resetAllMocks();

      mockDatabase({
        summaries: [{
          ...exampleSummary(),
          units_sold: "-5",
        }],
      });

      await expect(
        getMedicineSalesHistory(VALID_INPUT)
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects malformed monetary values", async () => {
      jest.resetAllMocks();

      mockDatabase({
        summaries: [{
          ...exampleSummary(),
          gross_sales_amount: "invalid",
        }],
      });

      await expect(
        getMedicineSalesHistory(VALID_INPUT)
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects malformed daily history", async () => {
      jest.resetAllMocks();

      mockDatabase({
        days: null,
      });

      await expect(
        getMedicineSalesHistory(VALID_INPUT)
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects duplicate daily dates", async () => {
      jest.resetAllMocks();

      const day = exampleDays()[0];

      mockDatabase({
        days: [day, day],
      });

      await expect(
        getMedicineSalesHistory(VALID_INPUT)
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("rejects days outside the requested range", async () => {
      jest.resetAllMocks();

      mockDatabase({
        days: [{
          ...exampleDays()[0],
          utc_day_number:
            utcDayNumber("2026-12-05"),
        }],
      });

      await expect(
        getMedicineSalesHistory(VALID_INPUT)
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    });

    test("propagates database errors", async () => {
      jest.resetAllMocks();

      const error = new Error(
        "Database unavailable"
      );

      db.execute.mockRejectedValueOnce(error);

      await expect(
        getMedicineSalesHistory(VALID_INPUT)
      ).rejects.toBe(error);
    });

    // ============================================
    // PRIVACY
    // ============================================

    test("never exposes customer identities", async () => {
      const result = await getMedicineSalesHistory(
        VALID_INPUT
      );

      const serialized = JSON.stringify(result);

      for (const forbidden of [
        "customerId",
        "customer_id",
        "pharmacistId",
        "pharmacist_id",
        "password_hash",
        "sale_item_id",
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    });

    test("returns only approved daily fields", async () => {
      const result = await getMedicineSalesHistory(
        VALID_INPUT
      );

      for (const day of result.history.days) {
        expect(Object.keys(day).sort()).toEqual([
          "date",
          "grossSalesAmount",
          "saleCount",
          "unitsSold",
        ]);
      }
    });
  }
);
