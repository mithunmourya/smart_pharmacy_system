
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  getLowStockMedicines,
} = require(
  "../../../ai/tools/inventory.lowstock.tool"
);

const criticalMedicine = {
  medicine_id: 5,
  medicine_name: "Paracetamol 500mg",

  manufacturer_id: 3,
  manufacturer_name: "Demo Health Labs",

  category: "Tablet",
  reorder_level: "15",
  available_stock: "0",

  purchase_price: "5.00",
  internal_secret: "never-return",
};

const warningMedicine = {
  medicine_id: 6,
  medicine_name: "Vitamin C",

  manufacturer_id: 4,
  manufacturer_name: "Demo Pharma",

  category: "Tablet",
  reorder_level: "10",
  available_stock: "4",
};

describe("Phase 5 - Low-Stock Medicines Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.execute.mockResolvedValue([[]]);
  });

  test("Admin can retrieve low-stock medicines", async () => {
    db.execute.mockResolvedValue([
      [criticalMedicine],
    ]);

    const result = await getLowStockMedicines({
      role: "Admin",
    });

    expect(result.tool).toBe(
      "get_low_stock_medicines"
    );

    expect(result.count).toBe(1);
    expect(result.medicines[0].medicineName)
      .toBe("Paracetamol 500mg");

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Pharmacist can retrieve low-stock medicines", async () => {
    db.execute.mockResolvedValue([
      [warningMedicine],
    ]);

    const result = await getLowStockMedicines({
      role: "Pharmacist",
    });

    expect(result.count).toBe(1);
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Customer cannot access internal low-stock data", async () => {
    await expect(
      getLowStockMedicines({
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
    "CUSTOMER",
    undefined,
    null,
  ])("Invalid role %s is denied", async (role) => {
    await expect(
      getLowStockMedicines({ role })
    ).rejects.toMatchObject({
      status: 403,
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
    Infinity,
  ])("Invalid limit %s is rejected", async (limit) => {
    await expect(
      getLowStockMedicines({
        role: "Admin",
        limit,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Default limit fetches 21 rows", async () => {
    await getLowStockMedicines({
      role: "Admin",
    });

    expect(
      db.execute.mock.calls[0][1]
    ).toEqual([]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Maximum limit of 50 is accepted", async () => {
    await getLowStockMedicines({
      role: "Admin",
      limit: 50,
    });

    expect(
      db.execute.mock.calls[0][1]
    ).toEqual([]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
  });

  test("Custom limit is applied", async () => {
    await getLowStockMedicines({
      role: "Pharmacist",
      limit: 5,
    });

    expect(
      db.execute.mock.calls[0][1]
    ).toEqual([]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+6\b/i);
  });

  test("SQL uses the existing low-stock view", async () => {
    await getLowStockMedicines({
      role: "Admin",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /\bFROM low_stock_view\b/i
    );

    expect(sql).toMatch(
      /\bORDER BY\b/i
    );

    expect(sql).toMatch(
      /available_stock ASC/i
    );
  });

  test("SQL is read-only and bounded", async () => {
    await getLowStockMedicines({
      role: "Admin",
    });

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql.trim()).toMatch(/^SELECT\b/i);

    expect(sql).toMatch(
      /\bLIMIT\s+\d+\b/i
    );

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
    );

    expect(params).toEqual([]);
    expect(sql).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Zero stock is classified Critical", async () => {
    db.execute.mockResolvedValue([
      [criticalMedicine],
    ]);

    const result = await getLowStockMedicines({
      role: "Admin",
    });

    expect(result.medicines[0]).toMatchObject({
      availableStock: 0,
      reorderLevel: 15,
      shortageUnits: 15,
      severity: "Critical",
    });
  });

  test("Positive low stock is classified Warning", async () => {
    db.execute.mockResolvedValue([
      [warningMedicine],
    ]);

    const result = await getLowStockMedicines({
      role: "Pharmacist",
    });

    expect(result.medicines[0]).toMatchObject({
      availableStock: 4,
      reorderLevel: 10,
      shortageUnits: 6,
      severity: "Warning",
    });
  });

  test("Stock equal to reorder level is Warning", async () => {
    db.execute.mockResolvedValue([[
      {
        ...warningMedicine,
        available_stock: "10",
      },
    ]]);

    const result = await getLowStockMedicines({
      role: "Admin",
    });

    expect(result.medicines[0]).toMatchObject({
      availableStock: 10,
      shortageUnits: 0,
      severity: "Warning",
    });
  });

  test("Database numeric strings become numbers", async () => {
    db.execute.mockResolvedValue([
      [criticalMedicine],
    ]);

    const result = await getLowStockMedicines({
      role: "Admin",
    });

    const medicine = result.medicines[0];

    expect(typeof medicine.availableStock)
      .toBe("number");

    expect(typeof medicine.reorderLevel)
      .toBe("number");

    expect(typeof medicine.shortageUnits)
      .toBe("number");
  });

  test("Only approved low-stock fields are returned", async () => {
    db.execute.mockResolvedValue([
      [criticalMedicine],
    ]);

    const result = await getLowStockMedicines({
      role: "Admin",
    });

    expect(result.medicines[0]).toEqual({
      medicineId: 5,
      medicineName: "Paracetamol 500mg",

      manufacturerId: 3,
      manufacturerName: "Demo Health Labs",

      category: "Tablet",

      reorderLevel: 15,
      availableStock: 0,
      shortageUnits: 15,
      severity: "Critical",
    });

    expect(result.medicines[0])
      .not.toHaveProperty("purchase_price");

    expect(result.medicines[0])
      .not.toHaveProperty("internal_secret");
  });

  test("Limit and hasMore work", async () => {
    db.execute.mockResolvedValue([[
      criticalMedicine,
      warningMedicine,
      {
        ...warningMedicine,
        medicine_id: 7,
      },
    ]]);

    const result = await getLowStockMedicines({
      role: "Admin",
      limit: 2,
    });

    expect(result.count).toBe(2);
    expect(result.medicines).toHaveLength(2);
    expect(result.hasMore).toBe(true);
  });

  test("Empty low-stock results are handled", async () => {
    const result = await getLowStockMedicines({
      role: "Admin",
    });

    expect(result.count).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.medicines).toEqual([]);
  });

  test.each([
    "invalid",
    "-1",
    null,
    "9007199254740993",
  ])("Invalid stock %s is rejected", async (stock) => {
    db.execute.mockResolvedValue([[
      {
        ...warningMedicine,
        available_stock: stock,
      },
    ]]);

    await expect(
      getLowStockMedicines({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid low-stock result."
    );
  });

  test("Invalid reorder level is rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...warningMedicine,
        reorder_level: "invalid",
      },
    ]]);

    await expect(
      getLowStockMedicines({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid low-stock result."
    );
  });

  test("Non-low-stock rows are rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...warningMedicine,
        available_stock: "25",
        reorder_level: "10",
      },
    ]]);

    await expect(
      getLowStockMedicines({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Invalid low-stock result."
    );
  });

  test("Database errors propagate to caller", async () => {
    db.execute.mockRejectedValue(
      new Error("Database unavailable")
    );

    await expect(
      getLowStockMedicines({
        role: "Admin",
      })
    ).rejects.toThrow(
      "Database unavailable"
    );
  });
});
