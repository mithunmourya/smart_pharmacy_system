
"use strict";

// Phase 7 - Sales by Manufacturer Unit Tests
// Mock database only. No MySQL or Gemini calls.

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
  getSalesByManufacturer,
} = require(
  "../../../ai/tools/sales.manufacturer.tool"
);

const VALID_INPUT = {
  role: "Admin",
  startDate: "2026-11-01",
  endDate: "2026-11-30",
};

function exampleRows() {
  return [
    {
      manufacturer_id: 11,
      manufacturer_name: "Demo Health Labs",
      units_sold: "25",
      sale_count: "12",
      medicine_count: "4",
      gross_sales_amount: "420.70",
    },
    {
      manufacturer_id: 7,
      manufacturer_name: "Demo Pharma",
      units_sold: "10",
      sale_count: "7",
      medicine_count: "2",
      gross_sales_amount: "880.50",
    },
  ];
}

function mockRows(rows) {
  db.execute.mockResolvedValue([rows]);
}

describe("Phase 7 - Sales by Manufacturer Tool", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockRows(exampleRows());
  });

  test("exposes correct configuration", () => {
    expect(TOOL_NAME).toBe(
      "get_sales_by_manufacturer"
    );

    expect(MAX_RANGE_DAYS).toBe(366);
    expect(DEFAULT_LIMIT).toBe(10);
    expect(MAX_LIMIT).toBe(20);
  });

  test("Admin receives manufacturer sales data", async () => {
    mockRows([
      exampleRows()[1],
      exampleRows()[0],
    ]);

    const result = await getSalesByManufacturer(
      VALID_INPUT
    );

    expect(result.tool).toBe(TOOL_NAME);

    expect(result.period).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      timeZone: "UTC",
      dayCount: 30,
    });

    expect(result.ranking).toEqual({
      rankBy: "revenue",
      limit: 10,
    });

    expect(result.count).toBe(2);

    expect(result.manufacturers).toEqual([
      {
        rank: 1,
        manufacturerId: 7,
        manufacturerName: "Demo Pharma",
        unitsSold: 10,
        saleCount: 7,
        medicineCount: 2,
        grossSalesAmount: "880.50",
      },
      {
        rank: 2,
        manufacturerId: 11,
        manufacturerName: "Demo Health Labs",
        unitsSold: 25,
        saleCount: 12,
        medicineCount: 4,
        grossSalesAmount: "420.70",
      },
    ]);
  });

  test("defaults to revenue ranking", async () => {
    const result = await getSalesByManufacturer(
      VALID_INPUT
    );

    expect(result.ranking).toEqual({
      rankBy: "revenue",
      limit: 10,
    });
  });

  test("supports quantity ranking", async () => {
    const result = await getSalesByManufacturer({
      ...VALID_INPUT,
      rankBy: "quantity",
      limit: 5,
    });

    expect(result.ranking).toEqual({
      rankBy: "quantity",
      limit: 5,
    });

    expect(result.manufacturers[0].manufacturerId)
      .toBe(11);
  });

  test("returns empty results when no sales exist", async () => {
    mockRows([]);

    const result = await getSalesByManufacturer(
      VALID_INPUT
    );

    expect(result.count).toBe(0);
    expect(result.manufacturers).toEqual([]);
  });

  test("normalizes financial decimal strings", async () => {
    mockRows([
      {
        manufacturer_id: 2,
        manufacturer_name: "Demo Manufacturer",
        units_sold: "1",
        sale_count: "1",
        medicine_count: "1",
        gross_sales_amount: "0.1",
      },
    ]);

    const result = await getSalesByManufacturer(
      VALID_INPUT
    );

    expect(
      result.manufacturers[0].grossSalesAmount
    ).toBe("0.10");
  });

  test("uses parameterized read-only SQL", async () => {
    await getSalesByManufacturer(VALID_INPUT);

    expect(db.execute).toHaveBeenCalledTimes(1);

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).toMatch(/^\s*SELECT\b/i);
    expect(sql).toMatch(/FROM sale_items si/i);
    expect(sql).toMatch(/INNER JOIN sales s/i);
    expect(sql).toMatch(/INNER JOIN medicines m/i);
    expect(sql).toMatch(/INNER JOIN manufacturers mf/i);

    expect(sql).toMatch(/SUM\(si.quantity\)/i);
    expect(sql).toMatch(/SUM\(si.subtotal\)/i);
    expect(sql).toMatch(/COUNT\(\s*DISTINCT si.sale_id/i);
    expect(sql).toMatch(/COUNT\(\s*DISTINCT si.medicine_id/i);

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/i
    );

    expect(params).toEqual([
      Date.UTC(2026, 10, 1) / 1000,
      Date.UTC(2026, 11, 1) / 1000]);
    expect(sql).toMatch(/\bLIMIT\s+10\b/i);
  });

  test("revenue ranking uses fixed SQL order", async () => {
    await getSalesByManufacturer(VALID_INPUT);

    const sql = db.execute.mock.calls[0][0];

    expect(sql).toMatch(
      /ORDER BY\s+gross_sales_amount DESC/i
    );
  });

  test("quantity ranking uses fixed SQL order", async () => {
    await getSalesByManufacturer({
      ...VALID_INPUT,
      rankBy: "quantity",
    });

    const sql = db.execute.mock.calls[0][0];

    expect(sql).toMatch(
      /ORDER BY\s+units_sold DESC/i
    );
  });

  test("passes validated limit as a string", async () => {
    await getSalesByManufacturer({
      ...VALID_INPUT,
      limit: 5,
    });

    const params = db.execute.mock.calls[0][1];

    expect(params).toHaveLength(2);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+5\b/i);
  });

  test.each([
    "Pharmacist",
    "Customer",
    "Unknown",
    undefined,
  ])("rejects unauthorized role %s", async (role) => {
    await expect(
      getSalesByManufacturer({
        ...VALID_INPUT,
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
      getSalesByManufacturer({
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
      getSalesByManufacturer({
        ...VALID_INPUT,
        startDate: "2024-01-01",
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("accepts a 366-day range", () => {
    expect(() => validateArguments({
      startDate: "2024-01-01",
      endDate: "2024-12-31",
    })).not.toThrow();
  });

  test("accepts leap-year February 29", () => {
    expect(() => validateArguments({
      startDate: "2024-02-28",
      endDate: "2024-02-29",
    })).not.toThrow();
  });

  test.each([
    "2026-02-30",
    "2026-13-01",
    "2026-1-01",
    "not-a-date",
    "2026-11-01' OR 1=1",
  ])("rejects invalid date %s", async (startDate) => {
    await expect(
      getSalesByManufacturer({
        ...VALID_INPUT,
        startDate,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("rejects missing dates", async () => {
    await expect(
      getSalesByManufacturer({
        role: "Admin",
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test.each([
    "profit",
    "REVENUE",
    "QUANTITY",
    "",
    null,
    123,
  ])("rejects invalid ranking %p", async (rankBy) => {
    await expect(
      getSalesByManufacturer({
        ...VALID_INPUT,
        rankBy,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test.each([
    0,
    -1,
    21,
    1.5,
    "5",
    null,
  ])("rejects invalid limit %p", async (limit) => {
    await expect(
      getSalesByManufacturer({
        ...VALID_INPUT,
        limit,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("rejects malformed database response", async () => {
    mockRows(null);

    await expect(
      getSalesByManufacturer(VALID_INPUT)
    ).rejects.toMatchObject({
      status: 503,
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects invalid manufacturer IDs", async () => {
    mockRows([
      {
        ...exampleRows()[0],
        manufacturer_id: 0,
      },
    ]);

    await expect(
      getSalesByManufacturer(VALID_INPUT)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects duplicate manufacturer IDs", async () => {
    mockRows([
      exampleRows()[0],
      exampleRows()[0],
    ]);

    await expect(
      getSalesByManufacturer(VALID_INPUT)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects empty manufacturer names", async () => {
    mockRows([
      {
        ...exampleRows()[0],
        manufacturer_name: "  ",
      },
    ]);

    await expect(
      getSalesByManufacturer(VALID_INPUT)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test.each([
    ["units_sold", "-1"],
    ["sale_count", "-2"],
    ["medicine_count", "invalid"],
  ])(
    "rejects invalid %s value",
    async (field, value) => {
      mockRows([
        {
          ...exampleRows()[0],
          [field]: value,
        },
      ]);

      await expect(
        getSalesByManufacturer(VALID_INPUT)
      ).rejects.toMatchObject({
        code: "AI_TOOL_INVALID_RESULT",
      });
    }
  );

  test("rejects malformed revenue", async () => {
    mockRows([
      {
        ...exampleRows()[0],
        gross_sales_amount: "invalid",
      },
    ]);

    await expect(
      getSalesByManufacturer(VALID_INPUT)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects more rows than requested", async () => {
    await expect(
      getSalesByManufacturer({
        ...VALID_INPUT,
        limit: 1,
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("propagates database errors", async () => {
    const error = new Error("Database unavailable");

    db.execute.mockRejectedValueOnce(error);

    await expect(
      getSalesByManufacturer(VALID_INPUT)
    ).rejects.toBe(error);
  });

  test("does not expose personal information", async () => {
    mockRows([
      {
        ...exampleRows()[0],
        customer_id: 999,
        customer_name: "Private Customer",
        pharmacist_id: 55,
      },
    ]);

    const result = await getSalesByManufacturer(
      VALID_INPUT
    );

    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain(
      "Private Customer"
    );
    expect(serialized).not.toContain(
      "customer_id"
    );
    expect(serialized).not.toContain(
      "pharmacist_id"
    );
  });

  test("returns only expected manufacturer fields", async () => {
    const result = await getSalesByManufacturer(
      VALID_INPUT
    );

    for (const item of result.manufacturers) {
      expect(Object.keys(item).sort()).toEqual([
        "grossSalesAmount",
        "manufacturerId",
        "manufacturerName",
        "medicineCount",
        "rank",
        "saleCount",
        "unitsSold",
      ]);
    }
  });
});
