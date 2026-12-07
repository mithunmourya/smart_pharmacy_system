
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  TOOL_NAME,
  MAX_RANGE_DAYS,
  validateDateRange,
  getSalesTrends,
} = require("../../../ai/tools/sales.trends.tool");

const input = {
  role: "Admin",
  startDate: "2026-11-01",
  endDate: "2026-11-03",
};

function dayNumber(date) {
  return Date.parse(
    `${date}T00:00:00.000Z`
  ) / (24 * 60 * 60 * 1000);
}

function mockRows(rows) {
  db.execute.mockResolvedValue([rows]);
}

describe("Phase 7 - Admin Sales Trends Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockRows([
      {
        utc_day_number: dayNumber("2026-11-01"),
        sale_count: "2",
        gross_sales_amount: "150.25",
      },
      {
        utc_day_number: dayNumber("2026-11-03"),
        sale_count: "1",
        gross_sales_amount: "49.75",
      },
    ]);
  });

  test("exposes correct tool configuration", () => {
    expect(TOOL_NAME).toBe("get_sales_trends");
    expect(MAX_RANGE_DAYS).toBe(31);
  });

  test("Admin receives daily sales trends", async () => {
    const result = await getSalesTrends(input);

    expect(result.tool).toBe("get_sales_trends");

    expect(result.period).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-03",
      timeZone: "UTC",
      granularity: "day",
      dayCount: 3,
    });

    expect(result.days).toEqual([
      {
        date: "2026-11-01",
        saleCount: 2,
        grossSalesAmount: "150.25",
      },
      {
        date: "2026-11-02",
        saleCount: 0,
        grossSalesAmount: "0.00",
      },
      {
        date: "2026-11-03",
        saleCount: 1,
        grossSalesAmount: "49.75",
      },
    ]);
  });

  test("calculates correct sales totals", async () => {
    const result = await getSalesTrends(input);

    expect(result.summary).toEqual({
      saleCount: 3,
      grossSalesAmount: "200.00",
    });
  });

  test("fills dates without sales with zero", async () => {
    const result = await getSalesTrends(input);

    expect(result.days[1]).toEqual({
      date: "2026-11-02",
      saleCount: 0,
      grossSalesAmount: "0.00",
    });
  });

  test("returns zero for an empty period", async () => {
    mockRows([]);

    const result = await getSalesTrends(input);

    expect(result.summary).toEqual({
      saleCount: 0,
      grossSalesAmount: "0.00",
    });

    expect(result.days).toHaveLength(3);

    expect(
      result.days.every(day => day.saleCount === 0)
    ).toBe(true);
  });

  test("uses parameterized read-only SQL", async () => {
    await getSalesTrends(input);

    expect(db.execute).toHaveBeenCalledTimes(1);

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).toMatch(/^\s*SELECT\b/i);
    expect(sql).toMatch(/FROM sales s/i);
    expect(sql).toMatch(/GROUP BY utc_day_number/i);
    expect(sql).toMatch(/UNIX_TIMESTAMP/i);

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/i
    );

    expect(params).toEqual([
      Date.UTC(2026, 10, 1) / 1000,
      Date.UTC(2026, 10, 4) / 1000,
    ]);
  });

  test.each([
    "Pharmacist",
    "Customer",
    "Unknown",
    undefined,
  ])("rejects unauthorized role %s", async role => {
    await expect(
      getSalesTrends({
        ...input,
        role,
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("rejects inverted date ranges", async () => {
    await expect(
      getSalesTrends({
        ...input,
        startDate: "2026-11-03",
        endDate: "2026-11-01",
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("rejects ranges over 31 days", async () => {
    await expect(
      getSalesTrends({
        ...input,
        startDate: "2026-10-01",
        endDate: "2026-11-03",
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });
  });

  test("accepts a 31-day range", () => {
    expect(() => validateDateRange(
      "2026-10-01",
      "2026-10-31"
    )).not.toThrow();
  });

  test("handles leap-year dates correctly", () => {
    expect(() => validateDateRange(
      "2024-02-28",
      "2024-02-29"
    )).not.toThrow();
  });

  test.each([
    "2026-02-30",
    "2026-13-01",
    "2026-1-01",
    "not-a-date",
    "2026-11-01' OR 1=1",
  ])("rejects invalid date %s", async date => {
    await expect(
      getSalesTrends({
        ...input,
        startDate: date,
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("rejects missing dates", async () => {
    await expect(
      getSalesTrends({ role: "Admin" })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });
  });

  test("rejects malformed database money", async () => {
    mockRows([
      {
        utc_day_number: dayNumber("2026-11-01"),
        sale_count: "1",
        gross_sales_amount: "invalid",
      },
    ]);

    await expect(
      getSalesTrends(input)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects invalid database counts", async () => {
    mockRows([
      {
        utc_day_number: dayNumber("2026-11-01"),
        sale_count: "-2",
        gross_sales_amount: "20.00",
      },
    ]);

    await expect(
      getSalesTrends(input)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects duplicate database days", async () => {
    const day = dayNumber("2026-11-01");

    mockRows([
      {
        utc_day_number: day,
        sale_count: 1,
        gross_sales_amount: "10.00",
      },
      {
        utc_day_number: day,
        sale_count: 2,
        gross_sales_amount: "20.00",
      },
    ]);

    await expect(
      getSalesTrends(input)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects records outside selected dates", async () => {
    mockRows([
      {
        utc_day_number: dayNumber("2026-10-31"),
        sale_count: 1,
        gross_sales_amount: "10.00",
      },
    ]);

    await expect(
      getSalesTrends(input)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("calculates money without floating-point errors", async () => {
    mockRows([
      {
        utc_day_number: dayNumber("2026-11-01"),
        sale_count: 1,
        gross_sales_amount: "0.10",
      },
      {
        utc_day_number: dayNumber("2026-11-02"),
        sale_count: 1,
        gross_sales_amount: "0.20",
      },
    ]);

    const result = await getSalesTrends(input);

    expect(result.summary.grossSalesAmount)
      .toBe("0.30");
  });

  test("does not expose customer information", async () => {
    mockRows([
      {
        utc_day_number: dayNumber("2026-11-01"),
        sale_count: 1,
        gross_sales_amount: "50.00",
        customer_name: "Private Customer",
        customer_id: 999,
      },
    ]);

    const result = await getSalesTrends(input);

    const serialized = JSON.stringify(result);

    expect(serialized)
      .not.toContain("Private Customer");

    expect(serialized)
      .not.toContain("customer_id");
  });
});
