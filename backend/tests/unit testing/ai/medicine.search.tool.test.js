
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  searchMedicines,
} = require("../../../ai/tools/medicine.search.tool");

const sampleMedicine = {
  medicine_id: 5,
  name: "Paracetamol 500mg",
  manufacturer_id: 3,
  manufacturer: "Demo Health Labs",
  category: "Tablet",
  reorder_level: 15,
  medicine_is_active: 1,
  manufacturer_is_active: 1,
  created_at: "2026-10-17",
  internal_secret: "never-return",
};

describe("Phase 5 - Medicine Search Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.execute.mockResolvedValue([[]]);
  });

  test("Admin can search medicines", async () => {
    db.execute.mockResolvedValue([[sampleMedicine]]);

    const result = await searchMedicines({
      role: "Admin",
      searchTerm: "Para",
    });

    expect(result.count).toBe(1);
    expect(result.medicines[0].name)
      .toBe("Paracetamol 500mg");
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Pharmacist can search medicines", async () => {
    await searchMedicines({
      role: "Pharmacist",
      searchTerm: "Para",
    });

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Customer cannot use internal medicine search", async () => {
    await expect(
      searchMedicines({
        role: "Customer",
        searchTerm: "Para",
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
  ])("Unknown or invalid role %s is denied", async (role) => {
    await expect(
      searchMedicines({
        role,
        searchTerm: "Para",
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
  ])("Invalid search term %s is rejected", async (searchTerm) => {
    await expect(
      searchMedicines({
        role: "Admin",
        searchTerm,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Search terms longer than 100 characters are denied", async () => {
    await expect(
      searchMedicines({
        role: "Admin",
        searchTerm: "A".repeat(101),
      })
    ).rejects.toMatchObject({
      status: 400,
    });
  });

  test.each([
    0,
    -1,
    51,
    1.5,
    "20",
    null,
  ])("Invalid result limit %s is rejected", async (limit) => {
    await expect(
      searchMedicines({
        role: "Admin",
        searchTerm: "Para",
        limit,
      })
    ).rejects.toMatchObject({
      status: 400,
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Default limit is 20 plus one extra row", async () => {
    await searchMedicines({
      role: "Admin",
      searchTerm: "Para",
    });

    expect(db.execute.mock.calls[0][1])
      .toEqual(["Para"]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Maximum limit of 50 is accepted", async () => {
    await searchMedicines({
      role: "Admin",
      searchTerm: "Para",
      limit: 50,
    });

    expect(db.execute.mock.calls[0][1])
      .toEqual(["Para"]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
  });

  test("Search term is trimmed", async () => {
    const result = await searchMedicines({
      role: "Admin",
      searchTerm: "  Para  ",
    });

    expect(result.query).toBe("Para");
    expect(db.execute.mock.calls[0][1][0])
      .toBe("Para");
  });

  test("SQL remains read-only and parameterized", async () => {
    const searchTerm = "Para%' OR 1=1 --";

    await searchMedicines({
      role: "Admin",
      searchTerm,
    });

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).toMatch(/\bSELECT\b/i);
    expect(sql).toMatch(/\bFROM medicines m\b/i);
    expect(sql).toContain(
      "LOCATE(LOWER(?), LOWER(m.name))"
    );

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
    );

    expect(sql).not.toContain(searchTerm);
    expect(params).toEqual([searchTerm]);
    expect(sql).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Only approved medicine fields are returned", async () => {
    db.execute.mockResolvedValue([[sampleMedicine]]);

    const result = await searchMedicines({
      role: "Admin",
      searchTerm: "Para",
    });

    expect(result.medicines[0]).toEqual({
      medicineId: 5,
      name: "Paracetamol 500mg",
      manufacturerId: 3,
      manufacturer: "Demo Health Labs",
      category: "Tablet",
      reorderLevel: 15,
      medicineIsActive: true,
      manufacturerIsActive: true,
    });

    expect(result.medicines[0])
      .not.toHaveProperty("internal_secret");
    expect(result.medicines[0])
      .not.toHaveProperty("created_at");
  });

  test("Inactive medicine status is preserved", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleMedicine,
        medicine_is_active: 0,
        manufacturer_is_active: 0,
      },
    ]]);

    const result = await searchMedicines({
      role: "Pharmacist",
      searchTerm: "Para",
    });

    expect(result.medicines[0].medicineIsActive)
      .toBe(false);
    expect(result.medicines[0].manufacturerIsActive)
      .toBe(false);
  });

  test("Results are limited and hasMore is accurate", async () => {
    db.execute.mockResolvedValue([[
      sampleMedicine,
      { ...sampleMedicine, medicine_id: 6 },
      { ...sampleMedicine, medicine_id: 7 },
    ]]);

    const result = await searchMedicines({
      role: "Admin",
      searchTerm: "Para",
      limit: 2,
    });

    expect(result.count).toBe(2);
    expect(result.medicines).toHaveLength(2);
    expect(result.hasMore).toBe(true);
  });

  test("Empty database result is handled correctly", async () => {
    const result = await searchMedicines({
      role: "Admin",
      searchTerm: "Nonexistent",
    });

    expect(result.count).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.medicines).toEqual([]);
  });

  test("Tool does not claim medicine availability", async () => {
    db.execute.mockResolvedValue([[sampleMedicine]]);

    const result = await searchMedicines({
      role: "Admin",
      searchTerm: "Para",
    });

    expect(result.note).toContain(
      "availability have not been verified"
    );

    expect(result.medicines[0])
      .not.toHaveProperty("stockQuantity");
  });

  test("Database errors are not mistaken for empty results", async () => {
    db.execute.mockRejectedValue(
      new Error("Database connection failed")
    );

    await expect(
      searchMedicines({
        role: "Admin",
        searchTerm: "Para",
      })
    ).rejects.toThrow("Database connection failed");
  });
});
