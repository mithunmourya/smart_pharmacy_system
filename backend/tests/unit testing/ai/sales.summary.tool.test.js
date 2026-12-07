"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn()
}));

const db = require("../../../config/db");

const {
  getSalesSummary,
  validateDateRange
} = require("../../../ai/tools/sales.summary.tool");

const validInput = {
  role: "Admin",
  startDate: "2026-10-01",
  endDate: "2026-10-31"
};

describe("Phase 7 - Admin Sales Summary Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    db.execute.mockResolvedValue([[
      {
        sale_count: "3",
        total_revenue: "310.20",
        cash_sales: "1",
        card_sales: "1",
        upi_sales: "1"
      }
    ]]);
  });

  test("Admin retrieves sales summary", async () => {
    const result = await getSalesSummary(validInput);

    expect(result.tool).toBe("get_sales_summary");

    expect(result.summary).toEqual({
      saleCount: 3,
      grossSalesAmount: "310.20",
      paymentModeCounts: {
        Cash: 1,
        Card: 1,
        UPI: 1
      }
    });

    expect(result.period.timeZone).toBe("UTC");
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test.each([
    "Pharmacist",
    "Customer",
    "Unknown",
    undefined
  ])("Rejects unauthorized role %s", async (role) => {
    await expect(
      getSalesSummary({ ...validInput, role })
    ).rejects.toMatchObject({
      code: "AI_TOOL_FORBIDDEN",
      status: 403
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Uses a read-only parameterized query", async () => {
    await getSalesSummary(validInput);

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).toMatch(/SELECT/i);
    expect(sql).toMatch(/FROM sales s/i);
    expect(sql).toMatch(/FROM_UNIXTIME\(\?\)/i);

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP)\b/i
    );

    expect(params).toEqual([
      Date.UTC(2026, 9, 1) / 1000,
      Date.UTC(2026, 10, 1) / 1000
    ]);
  });

  test("Rejects an inverted date range", async () => {
    await expect(getSalesSummary({
      ...validInput,
      startDate: "2026-11-01",
      endDate: "2026-10-01"
    })).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS"
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Rejects a range longer than 366 days", async () => {
    await expect(getSalesSummary({
      ...validInput,
      startDate: "2024-01-01",
      endDate: "2025-01-01"
    })).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS"
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Accepts a 366-day leap-year range", () => {
    expect(() => validateDateRange(
      "2024-01-01",
      "2024-12-31"
    )).not.toThrow();
  });

  test.each([
    "2026-02-30",
    "2026-13-01",
    "2026-1-01",
    "not-a-date",
    "2026-10-01' OR 1=1"
  ])("Rejects invalid date %s", async (date) => {
    await expect(getSalesSummary({
      ...validInput,
      startDate: date
    })).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS"
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Rejects missing dates", async () => {
    await expect(getSalesSummary({
      role: "Admin"
    })).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS"
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Handles zero sales correctly", async () => {
    db.execute.mockResolvedValueOnce([[
      {
        sale_count: 0,
        total_revenue: "0.00",
        cash_sales: 0,
        card_sales: 0,
        upi_sales: 0
      }
    ]]);

    const result = await getSalesSummary(validInput);

    expect(result.summary.saleCount).toBe(0);
    expect(result.summary.grossSalesAmount).toBe("0.00");
  });

  test("Rejects invalid database money values", async () => {
    db.execute.mockResolvedValueOnce([[
      {
        sale_count: 1,
        total_revenue: "invalid",
        cash_sales: 1,
        card_sales: 0,
        upi_sales: 0
      }
    ]]);

    await expect(
      getSalesSummary(validInput)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT"
    });
  });

  test("Does not expose customer identity", async () => {
    db.execute.mockResolvedValueOnce([[
      {
        sale_count: 1,
        total_revenue: "50.00",
        cash_sales: 1,
        card_sales: 0,
        upi_sales: 0,
        customer_name: "Private Customer",
        customer_id: 999
      }
    ]]);

    const result = await getSalesSummary(validInput);

    expect(JSON.stringify(result))
      .not.toContain("Private Customer");

    expect(JSON.stringify(result))
      .not.toContain("customer_id");
  });
});
