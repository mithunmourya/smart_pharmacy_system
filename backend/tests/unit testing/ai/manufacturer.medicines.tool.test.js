
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  searchManufacturerMedicines,
} = require(
  "../../../ai/tools/manufacturer.medicines.tool"
);

const sampleMedicine = {
  medicine_id: 10,
  medicine_name: "Demo Tablet A",
  category: "Tablet",
  reorder_level: 15,
  medicine_is_active: 1,

  manufacturer_id: 3,
  manufacturer_name: "Demo Health Labs",
  manufacturer_is_active: 1,

  internal_secret: "do-not-return",
};

describe("Phase 5 - Manufacturer Medicine Search Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.execute.mockResolvedValue([[]]);
  });

  test("Admin can search manufacturer medicines", async () => {
    db.execute.mockResolvedValue([[sampleMedicine]]);

    const result = await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName: "Demo",
    });

    expect(result.tool).toBe(
      "search_manufacturer_medicines"
    );

    expect(result.count).toBe(1);
    expect(result.medicines[0].medicineName)
      .toBe("Demo Tablet A");

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Pharmacist can search manufacturer medicines", async () => {
    await searchManufacturerMedicines({
      role: "Pharmacist",
      manufacturerName: "Demo",
    });

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Customer cannot access internal manufacturer medicines", async () => {
    await expect(
      searchManufacturerMedicines({
        role: "Customer",
        manufacturerName: "Demo",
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
      searchManufacturerMedicines({
        role,
        manufacturerName: "Demo",
      })
    ).rejects.toMatchObject({
      status: 403,
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test.each([
    "",
    "   ",
    undefined,
    null,
    123,
  ])("Invalid manufacturer name %s is rejected", async (manufacturerName) => {
    await expect(
      searchManufacturerMedicines({
        role: "Admin",
        manufacturerName,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Manufacturer names longer than 100 characters are denied", async () => {
    await expect(
      searchManufacturerMedicines({
        role: "Admin",
        manufacturerName: "A".repeat(101),
      })
    ).rejects.toMatchObject({
      status: 400,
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
  ])("Invalid limit %s is rejected", async (limit) => {
    await expect(
      searchManufacturerMedicines({
        role: "Admin",
        manufacturerName: "Demo",
        limit,
      })
    ).rejects.toMatchObject({
      status: 400,
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Default limit is 20 plus one extra row", async () => {
    await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName: "Demo",
    });

    expect(db.execute.mock.calls[0][1])
      .toEqual(["Demo"]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Maximum limit of 50 is accepted", async () => {
    await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName: "Demo",
      limit: 50,
    });

    expect(db.execute.mock.calls[0][1])
      .toEqual(["Demo"]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
  });

  test("Manufacturer name is trimmed", async () => {
    const result = await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName: "  Demo  ",
    });

    expect(result.query).toBe("Demo");

    expect(db.execute.mock.calls[0][1][0])
      .toBe("Demo");
  });

  test("SQL is read-only and parameterized", async () => {
    const manufacturerName = "Demo' OR 1=1 --";

    await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName,
    });

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).toMatch(/\bSELECT\b/i);
    expect(sql).toMatch(/\bFROM manufacturers mf\b/i);
    expect(sql).toMatch(/\bINNER JOIN medicines m\b/i);

    expect(sql).toMatch(/LOCATE\s*\(/i);
    expect(sql).toMatch(/LIMIT\s+\d+\b/i);

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
    );

    expect(sql).not.toContain(manufacturerName);

    expect(params).toEqual([
      manufacturerName]);
    expect(sql).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("SQL wildcard characters remain parameterized", async () => {
    await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName: "Demo%_",
    });

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).toMatch(/LOCATE\s*\(/i);
    expect(params[0]).toBe("Demo%_");
  });

  test("Only approved catalog fields are returned", async () => {
    db.execute.mockResolvedValue([[sampleMedicine]]);

    const result = await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName: "Demo",
    });

    expect(result.medicines[0]).toEqual({
      medicineId: 10,
      medicineName: "Demo Tablet A",
      category: "Tablet",
      reorderLevel: 15,

      manufacturerId: 3,
      manufacturerName: "Demo Health Labs",

      medicineIsActive: true,
      manufacturerIsActive: true,
    });

    expect(result.medicines[0])
      .not.toHaveProperty("internal_secret");

    expect(result.medicines[0])
      .not.toHaveProperty("stockQuantity");
  });

  test("Inactive status flags are preserved", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleMedicine,
        medicine_is_active: 0,
        manufacturer_is_active: 0,
      },
    ]]);

    const result = await searchManufacturerMedicines({
      role: "Pharmacist",
      manufacturerName: "Demo",
    });

    expect(result.medicines[0].medicineIsActive)
      .toBe(false);

    expect(result.medicines[0].manufacturerIsActive)
      .toBe(false);
  });

  test("Result limit and hasMore work correctly", async () => {
    db.execute.mockResolvedValue([[
      sampleMedicine,
      { ...sampleMedicine, medicine_id: 11 },
      { ...sampleMedicine, medicine_id: 12 },
    ]]);

    const result = await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName: "Demo",
      limit: 2,
    });

    expect(result.count).toBe(2);
    expect(result.medicines).toHaveLength(2);
    expect(result.hasMore).toBe(true);
  });

  test("Empty database results are handled", async () => {
    const result = await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName: "Unknown Manufacturer",
    });

    expect(result.count).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.medicines).toEqual([]);
  });

  test("Does not claim stock availability", async () => {
    db.execute.mockResolvedValue([[sampleMedicine]]);

    const result = await searchManufacturerMedicines({
      role: "Admin",
      manufacturerName: "Demo",
    });

    expect(result.note).toContain(
      "availability have not been verified"
    );

    expect(result.medicines[0])
      .not.toHaveProperty("stockQuantity");
  });

  test("Database errors propagate to the caller", async () => {
    db.execute.mockRejectedValue(
      new Error("Database unavailable")
    );

    await expect(
      searchManufacturerMedicines({
        role: "Admin",
        manufacturerName: "Demo",
      })
    ).rejects.toThrow("Database unavailable");
  });
});
