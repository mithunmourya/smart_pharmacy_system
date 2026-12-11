
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  listManufacturers,
} = require(
  "../../../ai/tools/manufacturer.list.tool"
);

const sampleManufacturer = {
  manufacturer_id: 3,
  name: "Demo Health Labs",
  is_active: 1,
  created_at: "2026-10-17",
  internal_secret: "never-return",
};

describe("Phase 5 - Manufacturer Listing Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.execute.mockResolvedValue([[]]);
  });

  test("Admin can list manufacturers", async () => {
    db.execute.mockResolvedValue([
      [sampleManufacturer],
    ]);

    const result = await listManufacturers({
      role: "Admin",
    });

    expect(result.tool).toBe("list_manufacturers");
    expect(result.count).toBe(1);
    expect(result.manufacturers[0].name)
      .toBe("Demo Health Labs");

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Pharmacist can list manufacturers", async () => {
    await listManufacturers({
      role: "Pharmacist",
    });

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Customer cannot list internal manufacturers", async () => {
    await expect(
      listManufacturers({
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
      listManufacturers({ role })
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
      listManufacturers({
        role: "Admin",
        limit,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Default limit is 20 plus one extra row", async () => {
    await listManufacturers({
      role: "Admin",
    });

    expect(db.execute.mock.calls[0][1])
      .toEqual([]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Maximum limit of 50 is accepted", async () => {
    await listManufacturers({
      role: "Admin",
      limit: 50,
    });

    expect(db.execute.mock.calls[0][1])
      .toEqual([]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
  });

  test("Custom limit is applied", async () => {
    await listManufacturers({
      role: "Pharmacist",
      limit: 5,
    });

    expect(db.execute.mock.calls[0][1])
      .toEqual([]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+6\b/i);
  });

  test("SQL is read-only and bounded", async () => {
    await listManufacturers({
      role: "Admin",
    });

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).toMatch(/\bSELECT\b/i);
    expect(sql).toMatch(/\bFROM manufacturers\b/i);
    expect(sql).toMatch(/\bORDER BY\b/i);
    expect(sql).toMatch(/\bLIMIT\s+\d+\b/i);

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
    );

    expect(params).toEqual([]);
    expect(sql).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Only approved manufacturer fields are returned", async () => {
    db.execute.mockResolvedValue([
      [sampleManufacturer],
    ]);

    const result = await listManufacturers({
      role: "Admin",
    });

    expect(result.manufacturers[0]).toEqual({
      manufacturerId: 3,
      name: "Demo Health Labs",
      isActive: true,
    });

    expect(result.manufacturers[0])
      .not.toHaveProperty("created_at");

    expect(result.manufacturers[0])
      .not.toHaveProperty("internal_secret");
  });

  test("Inactive manufacturer status is preserved", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleManufacturer,
        is_active: 0,
      },
    ]]);

    const result = await listManufacturers({
      role: "Pharmacist",
    });

    expect(result.manufacturers[0].isActive)
      .toBe(false);
  });

  test("Result limit and hasMore work correctly", async () => {
    db.execute.mockResolvedValue([[
      sampleManufacturer,
      {
        ...sampleManufacturer,
        manufacturer_id: 4,
        name: "Another Manufacturer",
      },
      {
        ...sampleManufacturer,
        manufacturer_id: 5,
        name: "Third Manufacturer",
      },
    ]]);

    const result = await listManufacturers({
      role: "Admin",
      limit: 2,
    });

    expect(result.count).toBe(2);
    expect(result.manufacturers).toHaveLength(2);
    expect(result.hasMore).toBe(true);
  });

  test("Empty database results are handled", async () => {
    const result = await listManufacturers({
      role: "Admin",
    });

    expect(result.count).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.manufacturers).toEqual([]);
  });

  test("Does not claim stock availability", async () => {
    db.execute.mockResolvedValue([
      [sampleManufacturer],
    ]);

    const result = await listManufacturers({
      role: "Admin",
    });

    expect(result.note).toContain(
      "stock availability have not been verified"
    );

    expect(result.manufacturers[0])
      .not.toHaveProperty("stockQuantity");
  });

  test("Database errors propagate", async () => {
    db.execute.mockRejectedValue(
      new Error("Database unavailable")
    );

    await expect(
      listManufacturers({
        role: "Admin",
      })
    ).rejects.toThrow("Database unavailable");
  });
});
