
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  getExpiringBatches,
} = require(
  "../../../ai/tools/inventory.expiring.tool"
);

const sampleBatch = {
  medicine_id: 5,
  medicine_name: "Paracetamol 500mg",
  category: "Tablet",

  manufacturer_id: 3,
  manufacturer_name: "Demo Health Labs",

  batch_id: 10,
  batch_number: "PARA-001",
  stock_quantity: "25",

  expiry_date: "2026-11-16",
  days_to_expire: "5",

  purchase_price: "5.00",
  selling_price: "8.00",
  internal_secret: "never-return",
};

describe("Phase 5 - Expiring Batches Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    db.execute.mockResolvedValue([
      [{ ...sampleBatch }],
    ]);
  });

  test("Admin retrieves expiring batches", async () => {
    const result = await getExpiringBatches({
      role: "Admin",
    });

    expect(result.tool).toBe(
      "get_expiring_batches"
    );

    expect(result.count).toBe(1);

    expect(result.batches[0].batchNumber)
      .toBe("PARA-001");

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Pharmacist retrieves expiring batches", async () => {
    const result = await getExpiringBatches({
      role: "Pharmacist",
    });

    expect(result.count).toBe(1);

    expect(result.batches[0].stockQuantity)
      .toBe(25);
  });

  test("Customer cannot access internal expiry data", async () => {
    await expect(
      getExpiringBatches({
        role: "Customer",
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Unknown roles are denied before SQL", async () => {
    for (const role of [
      "Unknown",
      "admin",
      undefined,
      null,
    ]) {
      await expect(
        getExpiringBatches({ role })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });
    }

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Invalid expiry windows are rejected", async () => {
    for (const withinDays of [
      0,
      -1,
      91,
      1.5,
      "10",
      null,
      NaN,
      Infinity,
    ]) {
      await expect(
        getExpiringBatches({
          role: "Admin",
          withinDays,
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    }

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Invalid limits are rejected", async () => {
    for (const limit of [
      0,
      -1,
      51,
      1.5,
      "20",
      null,
      NaN,
      Infinity,
    ]) {
      await expect(
        getExpiringBatches({
          role: "Admin",
          limit,
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });
    }

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Default expiry window is 10 days", async () => {
    const result = await getExpiringBatches({
      role: "Admin",
    });

    expect(result.expiryWindowDays).toBe(10);

    expect(db.execute.mock.calls[0][1])
      .toEqual(["10"]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Custom expiry window is applied", async () => {
    const result = await getExpiringBatches({
      role: "Admin",
      withinDays: 30,
    });

    expect(result.expiryWindowDays).toBe(30);

    expect(db.execute.mock.calls[0][1])
      .toEqual(["30"]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Maximum expiry window of 90 days works", async () => {
    const result = await getExpiringBatches({
      role: "Pharmacist",
      withinDays: 90,
      limit: 50,
    });

    expect(result.expiryWindowDays).toBe(90);

    expect(db.execute.mock.calls[0][1])
      .toEqual(["90"]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
  });

  test("Minimum expiry window of 1 day works", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        days_to_expire: "1",
      },
    ]]);

    const result = await getExpiringBatches({
      role: "Admin",
      withinDays: 1,
    });

    expect(result.count).toBe(1);

    expect(db.execute.mock.calls[0][1])
      .toEqual(["1"]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("SQL is read-only and parameterized", async () => {
    await getExpiringBatches({
      role: "Admin",
    });

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql.trim()).toMatch(/^SELECT\b/i);

    expect(sql).toMatch(
      /\bFROM medicine_batches b\b/i
    );

    expect(sql).toMatch(
      /\bINNER JOIN medicines m\b/i
    );

    expect(sql).toMatch(
      /\bINNER JOIN manufacturers mf\b/i
    );

    expect(sql).toMatch(
      /INTERVAL\s+\?\s+DAY/i
    );

    expect(sql).toMatch(
      /\bLIMIT\s+\d+\b/i
    );

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
    );

    expect(params).toEqual(["10"]);
    expect(sql).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("SQL excludes inactive inventory", async () => {
    await getExpiringBatches({
      role: "Admin",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /b\.is_active\s*=\s*1/i
    );

    expect(sql).toMatch(
      /m\.is_active\s*=\s*1/i
    );

    expect(sql).toMatch(
      /mf\.is_active\s*=\s*1/i
    );

    expect(sql).toMatch(
      /b\.stock_quantity\s*>\s*0/i
    );
  });

  test("SQL uses inclusive expiry boundaries", async () => {
    await getExpiringBatches({
      role: "Admin",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /b\.expiry_date\s*>=\s*CURDATE\(\)/i
    );

    expect(sql).toMatch(
      /b\.expiry_date\s*<=\s*DATE_ADD/i
    );

    expect(sql).toMatch(
      /DATEDIFF\s*\(/i
    );
  });

  test("SQL orders earliest expiry first", async () => {
    await getExpiringBatches({
      role: "Admin",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /ORDER BY\s+b\.expiry_date ASC/i
    );

    expect(sql).toMatch(
      /b\.batch_id ASC/i
    );
  });

  test("Database fields are normalized correctly", async () => {
    const result = await getExpiringBatches({
      role: "Admin",
    });

    expect(result.batches[0]).toEqual({
      medicineId: 5,
      medicineName: "Paracetamol 500mg",
      category: "Tablet",

      manufacturerId: 3,
      manufacturerName: "Demo Health Labs",

      batchId: 10,
      batchNumber: "PARA-001",

      stockQuantity: 25,
      expiryDate: "2026-11-16",
      daysToExpire: 5,
    });

    expect(
      typeof result.batches[0].stockQuantity
    ).toBe("number");

    expect(
      typeof result.batches[0].daysToExpire
    ).toBe("number");
  });

  test("Purchase prices and secrets are excluded", async () => {
    const result = await getExpiringBatches({
      role: "Admin",
    });

    const batch = result.batches[0];

    expect(batch).not.toHaveProperty(
      "purchase_price"
    );

    expect(batch).not.toHaveProperty(
      "selling_price"
    );

    expect(batch).not.toHaveProperty(
      "internal_secret"
    );
  });

  test("Batch expiring today is included", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        days_to_expire: "0",
      },
    ]]);

    const result = await getExpiringBatches({
      role: "Admin",
    });

    expect(result.batches[0].daysToExpire)
      .toBe(0);
  });

  test("Batch at expiry window boundary is included", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        days_to_expire: "10",
      },
    ]]);

    const result = await getExpiringBatches({
      role: "Admin",
      withinDays: 10,
    });

    expect(result.batches[0].daysToExpire)
      .toBe(10);
  });

  test("Result limit and hasMore work", async () => {
    db.execute.mockResolvedValue([[
      sampleBatch,
      {
        ...sampleBatch,
        batch_id: 11,
        batch_number: "PARA-002",
      },
      {
        ...sampleBatch,
        batch_id: 12,
        batch_number: "PARA-003",
      },
    ]]);

    const result = await getExpiringBatches({
      role: "Admin",
      limit: 2,
    });

    expect(result.count).toBe(2);
    expect(result.batches).toHaveLength(2);
    expect(result.hasMore).toBe(true);
  });

  test("Empty expiry results are handled", async () => {
    db.execute.mockResolvedValue([[]]);

    const result = await getExpiringBatches({
      role: "Admin",
    });

    expect(result.count).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.batches).toEqual([]);
  });

  test("Invalid stock quantity is rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        stock_quantity: "invalid",
      },
    ]]);

    await expect(
      getExpiringBatches({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid expiring batches result."
    );
  });

  test("Zero-stock rows are rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        stock_quantity: "0",
      },
    ]]);

    await expect(
      getExpiringBatches({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid expiring batches result."
    );
  });

  test("Expired batches are rejected if returned unexpectedly", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        days_to_expire: "-1",
      },
    ]]);

    await expect(
      getExpiringBatches({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid expiring batches result."
    );
  });

  test("Batches outside requested window are rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        days_to_expire: "31",
      },
    ]]);

    await expect(
      getExpiringBatches({
        role: "Admin",
        withinDays: 30,
      })
    ).rejects.toThrow(
      "Invalid expiring batches result."
    );
  });

  test("Unsafe numeric values are rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        stock_quantity: "9007199254740993",
      },
    ]]);

    await expect(
      getExpiringBatches({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid expiring batches result."
    );
  });

  test("Database errors propagate to caller", async () => {
    db.execute.mockRejectedValue(
      new Error("Database unavailable")
    );

    await expect(
      getExpiringBatches({
        role: "Admin",
      })
    ).rejects.toThrow("Database unavailable");
  });
});
