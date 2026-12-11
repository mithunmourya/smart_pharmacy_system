
"use strict";

// Phase 7 - Top-Selling Medicines Unit Tests
// Mock MySQL. No external database connections.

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
  getTopSellingMedicines,
} = require(
  "../../../ai/tools/sales.top-medicines.tool"
);

const VALID_INPUT = {
  role: "Admin",
  startDate: "2026-11-01",
  endDate: "2026-11-30",
};

function mockRows(rows) {
  db.execute.mockResolvedValue([rows]);
}

function exampleRows() {
  return [
    {
      medicine_id: 5,
      medicine_name: "Demo Tablet A",
      units_sold: "30",
      gross_sales_amount: "150.25",
      sale_count: "10",
    },
    {
      medicine_id: 8,
      medicine_name: "Demo Capsule B",
      units_sold: "20",
      gross_sales_amount: "200.50",
      sale_count: "8",
    },
  ];
}

describe("Phase 7 - Top-Selling Medicines Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRows(exampleRows());
  });

  // ======================================
  // CONFIGURATION
  // ======================================

  test("exposes correct tool configuration", () => {
    expect(TOOL_NAME).toBe(
      "get_top_selling_medicines"
    );

    expect(MAX_RANGE_DAYS).toBe(366);
    expect(DEFAULT_LIMIT).toBe(10);
    expect(MAX_LIMIT).toBe(20);
  });

  // ======================================
  // RESULTS
  // ======================================

  test("Admin retrieves ranked medicines", async () => {
    const result = await getTopSellingMedicines(
      VALID_INPUT
    );

    expect(result.tool).toBe(
      "get_top_selling_medicines"
    );

    expect(result.period).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      timeZone: "UTC",
      dayCount: 30,
    });

    expect(result.ranking).toEqual({
      rankBy: "quantity",
      limit: 10,
    });

    expect(result.count).toBe(2);

    expect(result.medicines).toEqual([
      {
        rank: 1,
        medicineId: 5,
        medicineName: "Demo Tablet A",
        unitsSold: 30,
        saleCount: 10,
        grossSalesAmount: "150.25",
      },
      {
        rank: 2,
        medicineId: 8,
        medicineName: "Demo Capsule B",
        unitsSold: 20,
        saleCount: 8,
        grossSalesAmount: "200.50",
      },
    ]);
  });

  test("defaults to quantity ranking", async () => {
    const result = await getTopSellingMedicines(
      VALID_INPUT
    );

    expect(result.ranking.rankBy).toBe(
      "quantity"
    );

    expect(result.ranking.limit).toBe(10);
  });

  test("supports revenue ranking", async () => {
    mockRows([
      exampleRows()[1],
      exampleRows()[0],
    ]);

    const result = await getTopSellingMedicines({
      ...VALID_INPUT,
      rankBy: "revenue",
      limit: 5,
    });

    expect(result.ranking).toEqual({
      rankBy: "revenue",
      limit: 5,
    });

    expect(result.medicines[0].medicineId)
      .toBe(8);
  });

  test("returns empty results when no medicines were sold", async () => {
    mockRows([]);

    const result = await getTopSellingMedicines(
      VALID_INPUT
    );

    expect(result.count).toBe(0);
    expect(result.medicines).toEqual([]);
  });

  test("normalizes decimal money values", async () => {
    mockRows([
      {
        medicine_id: 1,
        medicine_name: "Medicine A",
        units_sold: "1",
        gross_sales_amount: "0.1",
        sale_count: "1",
      },
    ]);

    const result = await getTopSellingMedicines(
      VALID_INPUT
    );

    expect(
      result.medicines[0].grossSalesAmount
    ).toBe("0.10");
  });

  // ======================================
  // SQL SAFETY
  // ======================================

  test("uses read-only parameterized SQL", async () => {
    await getTopSellingMedicines(VALID_INPUT);

    expect(db.execute).toHaveBeenCalledTimes(1);

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).toMatch(/^\s*SELECT\b/i);
    expect(sql).toMatch(/FROM sale_items si/i);
    expect(sql).toMatch(/INNER JOIN sales s/i);
    expect(sql).toMatch(/INNER JOIN medicines m/i);
    expect(sql).toMatch(/SUM\(si.quantity\)/i);
    expect(sql).toMatch(/SUM\(si.subtotal\)/i);

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/i
    );

    expect(params).toEqual([
      Date.UTC(2026, 10, 1) / 1000,
      Date.UTC(2026, 11, 1) / 1000]);
    expect(sql).toMatch(/\bLIMIT\s+10\b/i);
  });

  test("quantity ranking uses allowed SQL order", async () => {
    await getTopSellingMedicines({
      ...VALID_INPUT,
      rankBy: "quantity",
    });

    const sql = db.execute.mock.calls[0][0];

    expect(sql).toMatch(
      /ORDER BY\s+units_sold DESC/i
    );
  });

  test("revenue ranking uses allowed SQL order", async () => {
    await getTopSellingMedicines({
      ...VALID_INPUT,
      rankBy: "revenue",
    });

    const sql = db.execute.mock.calls[0][0];

    expect(sql).toMatch(
      /ORDER BY\s+gross_sales_amount DESC/i
    );
  });

  test("passes the requested limit as a SQL parameter", async () => {
    await getTopSellingMedicines({
      ...VALID_INPUT,
      limit: 5,
    });

    const params = db.execute.mock.calls[0][1];

    expect(params).toHaveLength(2);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+5\b/i);
  });

  // ======================================
  // ROLE SECURITY
  // ======================================

  test.each([
    "Pharmacist",
    "Customer",
    "Unknown",
    undefined,
  ])("rejects unauthorized role %s", async role => {
    await expect(
      getTopSellingMedicines({
        ...VALID_INPUT,
        role,
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  // ======================================
  // DATE VALIDATION
  // ======================================

  test("rejects inverted date ranges", async () => {
    await expect(
      getTopSellingMedicines({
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
      getTopSellingMedicines({
        ...VALID_INPUT,
        startDate: "2024-01-01",
        endDate: "2026-11-30",
      })
    ).rejects.toMatchObject({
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
  ])("rejects invalid date %s", async startDate => {
    await expect(
      getTopSellingMedicines({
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
      getTopSellingMedicines({
        role: "Admin",
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  // ======================================
  // RANKING AND LIMIT VALIDATION
  // ======================================

  test.each([
    "unknown",
    "REVENUE",
    "",
    null,
    123,
  ])("rejects invalid rankBy %p", async rankBy => {
    await expect(
      getTopSellingMedicines({
        ...VALID_INPUT,
        rankBy,
      })
    ).rejects.toMatchObject({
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
  ])("rejects invalid limit %p", async limit => {
    await expect(
      getTopSellingMedicines({
        ...VALID_INPUT,
        limit,
      })
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  // ======================================
  // RESULT VALIDATION
  // ======================================

  test("rejects malformed database response", async () => {
    mockRows(null);

    await expect(
      getTopSellingMedicines(VALID_INPUT)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects invalid medicine IDs", async () => {
    mockRows([
      {
        ...exampleRows()[0],
        medicine_id: -1,
      },
    ]);

    await expect(
      getTopSellingMedicines(VALID_INPUT)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects duplicate medicine IDs", async () => {
    mockRows([
      exampleRows()[0],
      exampleRows()[0],
    ]);

    await expect(
      getTopSellingMedicines(VALID_INPUT)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects invalid database counts", async () => {
    mockRows([
      {
        ...exampleRows()[0],
        units_sold: "-5",
      },
    ]);

    await expect(
      getTopSellingMedicines(VALID_INPUT)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects malformed revenue", async () => {
    mockRows([
      {
        ...exampleRows()[0],
        gross_sales_amount: "invalid",
      },
    ]);

    await expect(
      getTopSellingMedicines(VALID_INPUT)
    ).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_RESULT",
    });
  });

  test("rejects results exceeding requested limit", async () => {
    await expect(
      getTopSellingMedicines({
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
      getTopSellingMedicines(VALID_INPUT)
    ).rejects.toBe(error);
  });

  // ======================================
  // DATA PRIVACY
  // ======================================

  test("does not expose customer identities", async () => {
    mockRows([
      {
        ...exampleRows()[0],
        customer_id: 999,
        customer_name: "Private Customer",
        pharmacist_id: 7,
      },
    ]);

    const result = await getTopSellingMedicines(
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
});
