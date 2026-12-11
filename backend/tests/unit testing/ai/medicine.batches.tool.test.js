
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  getMedicineBatches,
} = require(
  "../../../ai/tools/medicine.batches.tool"
);

const sampleBatch = {
  medicine_id: 5,
  medicine_name: "Demo Capsule B",
  medicine_is_active: 1,

  manufacturer_id: 3,
  manufacturer_name: "Demo Health Labs",
  manufacturer_is_active: 1,

  batch_id: 10,
  batch_number: "DEMO-B001",
  stock_quantity: "25",
  batch_is_active: 1,

  expiry_date: "2027-05-20",
  days_to_expire: 190,
  is_available: 1,

  purchase_price: "5.00",
  selling_price: "8.00",
  internal_secret: "never-return",
};

describe("Phase 5 - Medicine Batches Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    db.execute.mockResolvedValue([
      [{ ...sampleBatch }],
    ]);
  });

  test("Admin retrieves medicine batches", async () => {
    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.tool).toBe(
      "get_medicine_batches"
    );

    expect(result.found).toBe(true);
    expect(result.count).toBe(1);

    expect(result.medicine.medicineId).toBe(5);
    expect(result.batches[0].batchId).toBe(10);

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Pharmacist retrieves medicine batches", async () => {
    const result = await getMedicineBatches({
      role: "Pharmacist",
      medicineId: 5,
    });

    expect(result.found).toBe(true);
    expect(result.batches).toHaveLength(1);
  });

  test("Customer cannot access internal batch details", async () => {
    await expect(
      getMedicineBatches({
        role: "Customer",
        medicineId: 5,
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
    undefined,
    null,
  ])("Invalid role %s is denied", async (role) => {
    await expect(
      getMedicineBatches({
        role,
        medicineId: 5,
      })
    ).rejects.toMatchObject({
      status: 403,
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test.each([
    0,
    -1,
    1.5,
    "5",
    null,
    undefined,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])("Invalid medicine ID %s is rejected", async (medicineId) => {
    await expect(
      getMedicineBatches({
        role: "Admin",
        medicineId,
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
    51,
    1.5,
    "20",
    null,
    NaN,
  ])("Invalid limit %s is rejected", async (limit) => {
    await expect(
      getMedicineBatches({
        role: "Admin",
        medicineId: 5,
        limit,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Default limit fetches 21 rows", async () => {
    await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    expect(db.execute.mock.calls[0][1])
      .toEqual([5]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Maximum limit of 50 is accepted", async () => {
    await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
      limit: 50,
    });

    expect(db.execute.mock.calls[0][1])
      .toEqual([5]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
  });

  test("SQL is read-only and parameterized", async () => {
    await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql.trim()).toMatch(/^SELECT\b/i);

    expect(sql).toMatch(
      /\bFROM medicines m\b/i
    );

    expect(sql).toMatch(
      /\bINNER JOIN manufacturers mf\b/i
    );

    expect(sql).toMatch(
      /\bLEFT JOIN medicine_batches b\b/i
    );

    expect(sql).toMatch(
      /\bWHERE m\.medicine_id = \?/i
    );

    expect(sql).toMatch(/\bLIMIT\s+\d+\b/i);

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
    );

    expect(params).toEqual([5]);
    expect(sql).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Availability checks all required conditions", async () => {
    await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /m\.is_active\s*=\s*1/i
    );

    expect(sql).toMatch(
      /mf\.is_active\s*=\s*1/i
    );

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

  test("Batch fields are normalized correctly", async () => {
    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.medicine).toEqual({
      medicineId: 5,
      medicineName: "Demo Capsule B",
      medicineIsActive: true,

      manufacturerId: 3,
      manufacturerName: "Demo Health Labs",
      manufacturerIsActive: true,
    });

    expect(result.batches[0]).toEqual({
      batchId: 10,
      batchNumber: "DEMO-B001",
      stockQuantity: 25,
      expiryDate: "2027-05-20",
      daysToExpire: 190,
      isActive: true,
      isAvailable: true,
    });
  });

  test("Purchase and selling prices are never returned", async () => {
    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.batches[0])
      .not.toHaveProperty("purchase_price");

    expect(result.batches[0])
      .not.toHaveProperty("selling_price");

    expect(result.batches[0])
      .not.toHaveProperty("internal_secret");

    expect(Object.keys(result.batches[0]).sort())
      .toEqual([
        "batchId",
        "batchNumber",
        "stockQuantity",
        "expiryDate",
        "daysToExpire",
        "isActive",
        "isAvailable",
      ].sort());
  });

  test("Expired batches retain negative days", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        expiry_date: "2026-10-15",
        days_to_expire: -27,
        is_available: 0,
      },
    ]]);

    const result = await getMedicineBatches({
      role: "Pharmacist",
      medicineId: 5,
    });

    expect(result.batches[0].daysToExpire)
      .toBe(-27);

    expect(result.batches[0].isAvailable)
      .toBe(false);
  });

  test("Inactive batches are marked unavailable", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        batch_is_active: 0,
        is_available: 0,
      },
    ]]);

    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.batches[0].isActive)
      .toBe(false);

    expect(result.batches[0].isAvailable)
      .toBe(false);
  });

  test("Zero-stock batches are marked unavailable", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        stock_quantity: 0,
        is_available: 0,
      },
    ]]);

    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.batches[0].stockQuantity)
      .toBe(0);

    expect(result.batches[0].isAvailable)
      .toBe(false);
  });

  test("Inactive medicine status is preserved", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        medicine_is_active: 0,
        is_available: 0,
      },
    ]]);

    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.medicine.medicineIsActive)
      .toBe(false);

    expect(result.batches[0].isAvailable)
      .toBe(false);
  });

  test("Inactive manufacturer status is preserved", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        manufacturer_is_active: 0,
        is_available: 0,
      },
    ]]);

    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.medicine.manufacturerIsActive)
      .toBe(false);

    expect(result.batches[0].isAvailable)
      .toBe(false);
  });

  test("Missing medicine returns a safe response", async () => {
    db.execute.mockResolvedValue([[]]);

    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 999999,
    });

    expect(result).toEqual({
      tool: "get_medicine_batches",
      found: false,
      medicine: null,
      count: 0,
      hasMore: false,
      batches: [],
      note: "Medicine not found.",
    });
  });

  test("Medicine with no batches is handled", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        batch_id: null,
        batch_number: null,
        stock_quantity: null,
        expiry_date: null,
        days_to_expire: null,
      },
    ]]);

    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.found).toBe(true);
    expect(result.medicine.medicineId).toBe(5);
    expect(result.count).toBe(0);
    expect(result.batches).toEqual([]);
    expect(result.hasMore).toBe(false);
  });

  test("Limit and hasMore work correctly", async () => {
    db.execute.mockResolvedValue([[
      sampleBatch,
      {
        ...sampleBatch,
        batch_id: 11,
        batch_number: "DEMO-B002",
      },
      {
        ...sampleBatch,
        batch_id: 12,
        batch_number: "DEMO-B003",
      },
    ]]);

    const result = await getMedicineBatches({
      role: "Admin",
      medicineId: 5,
      limit: 2,
    });

    expect(result.count).toBe(2);
    expect(result.batches).toHaveLength(2);
    expect(result.hasMore).toBe(true);
  });

  test("Invalid stock quantity is rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        stock_quantity: "invalid",
      },
    ]]);

    await expect(
      getMedicineBatches({
        role: "Admin",
        medicineId: 5,
      })
    ).rejects.toThrow(
      "Invalid medicine batches result."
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
      getMedicineBatches({
        role: "Admin",
        medicineId: 5,
      })
    ).rejects.toThrow(
      "Invalid medicine batches result."
    );
  });

  test("Database errors are propagated", async () => {
    db.execute.mockRejectedValue(
      new Error("Database unavailable")
    );

    await expect(
      getMedicineBatches({
        role: "Admin",
        medicineId: 5,
      })
    ).rejects.toThrow("Database unavailable");
  });
});
