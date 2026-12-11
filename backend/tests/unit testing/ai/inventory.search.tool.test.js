
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  searchInventory,
} = require(
  "../../../ai/tools/inventory.search.tool"
);

const sampleBatch = {
  medicine_id: 5,
  medicine_name: "Paracetamol 500mg",
  category: "Tablet",
  reorder_level: "15",

  manufacturer_id: 3,
  manufacturer_name: "Demo Health Labs",

  batch_id: 10,
  batch_number: "PARA-001",
  stock_quantity: "24",

  expiry_date: "2027-05-20",
  days_to_expire: 190,

  purchase_price: "10.00",
  internal_secret: "never-return",
};

describe("Phase 5 - Inventory Search Tool", () => {

  beforeEach(() => {
    jest.clearAllMocks();
    db.execute.mockResolvedValue([[]]);
  });

  test("Admin can search available inventory", async () => {
    db.execute.mockResolvedValue([
      [sampleBatch],
    ]);

    const result = await searchInventory({
      role: "Admin",
      searchTerm: "Para",
    });

    expect(result.tool).toBe("search_inventory");
    expect(result.count).toBe(1);

    expect(result.inventory[0].medicineName)
      .toBe("Paracetamol 500mg");

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Pharmacist can search inventory", async () => {
    await searchInventory({
      role: "Pharmacist",
      searchTerm: "PARA-001",
    });

    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  test("Customer cannot access internal inventory", async () => {
    await expect(
      searchInventory({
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
    "CUSTOMER",
    undefined,
    null,
  ])("Invalid role %s is denied", async (role) => {
    await expect(
      searchInventory({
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
    null,
    undefined,
    123,
  ])("Invalid search term %s is rejected", async (searchTerm) => {
    await expect(
      searchInventory({
        role: "Admin",
        searchTerm,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Search terms over 100 characters are rejected", async () => {
    await expect(
      searchInventory({
        role: "Admin",
        searchTerm: "A".repeat(101),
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
    NaN,
    Infinity,
  ])("Invalid limit %s is rejected", async (limit) => {
    await expect(
      searchInventory({
        role: "Admin",
        searchTerm: "Para",
        limit,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(db.execute).not.toHaveBeenCalled();
  });

  test("Default limit fetches 21 rows", async () => {
    await searchInventory({
      role: "Admin",
      searchTerm: "Para",
    });

    expect(db.execute.mock.calls[0][1]).toEqual([
      "Para",
      "Para",
      "Para",
    ]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
  });

  test("Maximum limit of 50 is supported", async () => {
    await searchInventory({
      role: "Admin",
      searchTerm: "Para",
      limit: 50,
    });

    expect(db.execute.mock.calls[0][1]).toEqual([
      "Para",
      "Para",
      "Para",
    ]);
    expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
  });

  test("Search term is trimmed", async () => {
    const result = await searchInventory({
      role: "Admin",
      searchTerm: "  Para  ",
    });

    expect(result.query).toBe("Para");

    expect(db.execute.mock.calls[0][1][0])
      .toBe("Para");
  });

  test("SQL searches medicine, manufacturer and batch", async () => {
    await searchInventory({
      role: "Admin",
      searchTerm: "Para",
    });

    const [sql] = db.execute.mock.calls[0];

    expect(sql).toMatch(
      /LOCATE\(LOWER\(\?\), LOWER\(m\.name\)\)/i
    );

    expect(sql).toMatch(
      /LOCATE\(LOWER\(\?\), LOWER\(mf\.name\)\)/i
    );

    expect(sql).toMatch(
      /LOCATE\(LOWER\(\?\), LOWER\(b\.batch_number\)\)/i
    );
  });

  test("SQL excludes inactive and expired stock", async () => {
    await searchInventory({
      role: "Admin",
      searchTerm: "Para",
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

    expect(sql).toMatch(
      /b\.expiry_date\s*>=\s*CURDATE\(\)/i
    );
  });

  test("SQL is read-only and bounded", async () => {
    await searchInventory({
      role: "Admin",
      searchTerm: "Para",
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

    expect(sql).toMatch(/\bLIMIT\s+21\b/i);

    expect(sql).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
    );

    expect(params).toEqual([
      "Para",
      "Para",
      "Para",
    ]);
  });

  test("SQL injection text remains parameterized", async () => {
    const searchTerm = "Para' OR 1=1 --";

    await searchInventory({
      role: "Admin",
      searchTerm,
    });

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).not.toContain(searchTerm);

    expect(params.slice(0, 3)).toEqual([
      searchTerm,
      searchTerm,
      searchTerm,
    ]);
  });

  test("Wildcard characters remain literal search input", async () => {
    await searchInventory({
      role: "Pharmacist",
      searchTerm: "PARA%_",
    });

    const [sql, params] = db.execute.mock.calls[0];

    expect(sql).toContain("LOCATE");
    expect(params[0]).toBe("PARA%_");
  });

  test("Approved inventory fields are returned", async () => {
    db.execute.mockResolvedValue([
      [sampleBatch],
    ]);

    const result = await searchInventory({
      role: "Admin",
      searchTerm: "Para",
    });

    expect(result.inventory[0]).toEqual({
      medicineId: 5,
      medicineName: "Paracetamol 500mg",
      category: "Tablet",
      reorderLevel: 15,

      manufacturerId: 3,
      manufacturerName: "Demo Health Labs",

      batchId: 10,
      batchNumber: "PARA-001",
      stockQuantity: 24,
      expiryDate: "2027-05-20",
      daysToExpire: 190,
    });

    expect(result.inventory[0])
      .not.toHaveProperty("purchase_price");

    expect(result.inventory[0])
      .not.toHaveProperty("internal_secret");
  });

  test("Batch quantities are normalized to numbers", async () => {
    db.execute.mockResolvedValue([
      [sampleBatch],
    ]);

    const result = await searchInventory({
      role: "Pharmacist",
      searchTerm: "Para",
    });

    expect(
      typeof result.inventory[0].stockQuantity
    ).toBe("number");

    expect(result.inventory[0].stockQuantity)
      .toBe(24);

    expect(
      typeof result.inventory[0].daysToExpire
    ).toBe("number");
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

    const result = await searchInventory({
      role: "Admin",
      searchTerm: "Para",
      limit: 2,
    });

    expect(result.count).toBe(2);
    expect(result.inventory).toHaveLength(2);
    expect(result.hasMore).toBe(true);
  });

  test("Empty database results are handled", async () => {
    const result = await searchInventory({
      role: "Admin",
      searchTerm: "Unknown Medicine",
    });

    expect(result.count).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.inventory).toEqual([]);
  });

  test("Invalid stock quantities are rejected", async () => {
    db.execute.mockResolvedValue([[
      {
        ...sampleBatch,
        stock_quantity: "invalid",
      },
    ]]);

    await expect(
      searchInventory({
        role: "Admin",
        searchTerm: "Para",
      })
    ).rejects.toThrow(
      "Invalid inventory search result."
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
      searchInventory({
        role: "Admin",
        searchTerm: "Para",
      })
    ).rejects.toThrow(
      "Invalid inventory search result."
    );
  });

  test("Database errors propagate to caller", async () => {
    db.execute.mockRejectedValue(
      new Error("Database unavailable")
    );

    await expect(
      searchInventory({
        role: "Admin",
        searchTerm: "Para",
      })
    ).rejects.toThrow("Database unavailable");
  });

});
