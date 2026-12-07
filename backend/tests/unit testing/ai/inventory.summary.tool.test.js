
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  getInventorySummary,
} = require(
  "../../../ai/tools/inventory.summary.tool"
);

const sampleSummary = {
  active_medicine_count: "6",
  medicines_with_stock: "4",
  available_batch_count: "7",
  total_available_units: "125",
  low_stock_medicines: "3",
  out_of_stock_medicines: "2",
  expiring_soon_batches: "1",
};

describe("Phase 5 - Inventory Summary Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    db.execute.mockResolvedValue([
      [{ ...sampleSummary }],
    ]);
  });

  test("Admin can retrieve inventory summary", async () => {
    const result = await getInventorySummary({
      role: "Admin",
    });

    expect(result.tool).toBe(
      "get_inventory_summary"
    );

    expect(result.summary).toEqual({
      activeMedicineCount: 6,
      medicinesWithStock: 4,
      availableBatchCount: 7,
      totalAvailableUnits: 125,
      lowStockMedicines: 3,
      outOfStockMedicines: 2,
      expiringSoonBatches: 1,
    });

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Pharmacist can retrieve inventory summary", async () => {
    const result = await getInventorySummary({
      role: "Pharmacist",
    });

    expect(result.summary.totalAvailableUnits)
      .toBe(125);

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Customer cannot access internal inventory", async () => {
    await expect(
      getInventorySummary({
        role: "Customer",
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test.each([
    "Unknown",
    "admin",
    "PHARMACIST",
    undefined,
    null,
  ])("Invalid role %s is denied", async (role) => {
    await expect(
      getInventorySummary({ role })
    ).rejects.toMatchObject({
      status: 403,
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("SQL is read-only", async () => {
    await getInventorySummary({
      role: "Admin",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql.trim()).toMatch(/^SELECT\b/i);

    expect(sql).toMatch(
      /\bFROM medicines m\b/i
    );

    expect(sql).toMatch(
      /\bJOIN manufacturers mf\b/i
    );

    expect(sql).toMatch(
      /\bJOIN medicine_batches b\b/i
    );

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
    );
  });

  test("Inactive medicines and manufacturers are excluded", async () => {
    await getInventorySummary({
      role: "Admin",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /m\.is_active\s*=\s*1/i
    );

    expect(sql).toMatch(
      /mf\.is_active\s*=\s*1/i
    );
  });

  test("Only eligible batches contribute to stock", async () => {
    await getInventorySummary({
      role: "Pharmacist",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /b\.is_active\s*=\s*1/i
    );

    expect(sql).toMatch(
      /b\.stock_quantity\s*>\s*0/i
    );

    expect(sql).toMatch(
      /b\.expiry_date\s*>=\s*CURDATE\(\)/i
    );
  });

  test("Stock is grouped by medicine before aggregation", async () => {
    await getInventorySummary({
      role: "Admin",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /GROUP BY\s+m\.medicine_id/i
    );

    expect(sql).toMatch(
      /SUM\(b\.stock_quantity\)/i
    );

    expect(sql).toMatch(
      /COUNT\(b\.batch_id\)/i
    );
  });

  test("Low-stock calculation includes zero stock", async () => {
    await getInventorySummary({
      role: "Admin",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /s\.available_units\s*<=\s*s\.reorder_level/i
    );

    expect(sql).toMatch(
      /s\.available_units\s*=\s*0/i
    );
  });

  test("Expiring-soon window is 10 days", async () => {
    const result = await getInventorySummary({
      role: "Admin",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /DATE_ADD\(CURDATE\(\), INTERVAL 10 DAY\)/i
    );

    expect(result.expiryWindowDays).toBe(10);
  });

  test("Empty inventory produces zero counts", async () => {
    const emptySummary = Object.fromEntries(
      Object.keys(sampleSummary).map(
        (key) => [key, "0"]
      )
    );

    db.execute.mockResolvedValue([
      [emptySummary],
    ]);

    const result = await getInventorySummary({
      role: "Admin",
    });

    expect(result.summary).toEqual({
      activeMedicineCount: 0,
      medicinesWithStock: 0,
      availableBatchCount: 0,
      totalAvailableUnits: 0,
      lowStockMedicines: 0,
      outOfStockMedicines: 0,
      expiringSoonBatches: 0,
    });
  });

  test("All counts are JavaScript numbers", async () => {
    const result = await getInventorySummary({
      role: "Pharmacist",
    });

    for (const value of Object.values(result.summary)) {
      expect(typeof value).toBe("number");
      expect(Number.isSafeInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
  });

  test("Invalid aggregate values are rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleSummary,
        total_available_units: "not-a-number",
      },
    ]]);

    await expect(
      getInventorySummary({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid inventory summary result."
    );
  });

  test("Unsafe large aggregate values are rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleSummary,
        total_available_units: "9007199254740993",
      },
    ]]);

    await expect(
      getInventorySummary({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid inventory summary result."
    );
  });

  test("Missing database summary is rejected", async () => {
    db.execute.mockResolvedValue([[]]);

    await expect(
      getInventorySummary({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid inventory summary result."
    );
  });

  test("Database errors propagate to the caller", async () => {
    db.execute.mockRejectedValue(
      new Error("Database unavailable")
    );

    await expect(
      getInventorySummary({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Database unavailable"
    );
  });
});
