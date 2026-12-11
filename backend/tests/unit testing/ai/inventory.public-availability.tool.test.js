
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  checkPublicAvailability,
} = require(
  "../../../ai/tools/inventory.public-availability.tool"
);

const availableMedicine = {
  medicine_name: "Paracetamol 500mg",
  category: "Tablet",
  manufacturer_name: "Demo Health Labs",
  is_available: 1,

  medicine_id: 5,
  stock_quantity: 80,
  batch_number: "SECRET-BATCH",
  reorder_level: 10,
  purchase_price: "5.00",
};

const unavailableMedicine = {
  ...availableMedicine,
  manufacturer_name: "Other Labs",
  is_available: "0",
};

describe(
  "Phase 5 - Customer-Safe Public Availability Tool",
  () => {
    beforeEach(() => {
      jest.clearAllMocks();
      db.execute.mockResolvedValue([[]]);
    });

    // ========================================
    // ROLE PERMISSIONS
    // ========================================

    test.each([
      "Customer",
      "Admin",
      "Pharmacist",
    ])("%s can check public availability", async (role) => {
      db.execute.mockResolvedValue([
        [availableMedicine],
      ]);

      const result = await checkPublicAvailability({
        role,
        searchTerm: "Para",
      });

      expect(result.tool).toBe(
        "check_public_availability"
      );

      expect(result.count).toBe(1);

      expect(result.medicines[0].availability)
        .toBe("Available");

      expect(db.execute)
        .toHaveBeenCalledTimes(1);
    });

    test.each([
      "Unknown",
      "customer",
      undefined,
      null,
    ])("Invalid role %s is denied", async (role) => {
      await expect(
        checkPublicAvailability({
          role,
          searchTerm: "Para",
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(db.execute).not.toHaveBeenCalled();
    });

    // ========================================
    // INPUT VALIDATION
    // ========================================

    test.each([
      "",
      "   ",
      undefined,
      null,
      123,
      "A".repeat(101),
    ])("Invalid search term %s is rejected", async (searchTerm) => {
      await expect(
        checkPublicAvailability({
          role: "Customer",
          searchTerm,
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
      Infinity,
    ])("Invalid limit %s is rejected", async (limit) => {
      await expect(
        checkPublicAvailability({
          role: "Customer",
          searchTerm: "Para",
          limit,
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "AI_TOOL_INVALID_ARGUMENTS",
      });

      expect(db.execute).not.toHaveBeenCalled();
    });

    test("Search term is trimmed", async () => {
      const result = await checkPublicAvailability({
        role: "Customer",
        searchTerm: "  Para  ",
      });

      expect(result.query).toBe("Para");

      expect(db.execute.mock.calls[0][1])
        .toEqual(["Para"]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("Maximum result limit is 50", async () => {
      await checkPublicAvailability({
        role: "Customer",
        searchTerm: "Para",
        limit: 50,
      });

      expect(db.execute.mock.calls[0][1])
        .toEqual(["Para"]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
    });

    // ========================================
    // DATABASE QUERY SECURITY
    // ========================================

    test("SQL is read-only and bounded", async () => {
      await checkPublicAvailability({
        role: "Customer",
        searchTerm: "Para",
      });

      const [sql, params] =
        db.execute.mock.calls[0];

      expect(sql.trim()).toMatch(/^SELECT\b/i);

      expect(sql).toMatch(
        /\bFROM medicines m\b/i
      );

      expect(sql).toMatch(
        /\bINNER JOIN manufacturers mf\b/i
      );

      expect(sql).toMatch(
        /\bEXISTS\s*\(/i
      );

      expect(sql).toMatch(
        /\bFROM medicine_batches b\b/i
      );

      expect(sql).toMatch(
        /\bLIMIT\s+\d+\b/i
      );

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
      );

      expect(params).toEqual([
        "Para"]);
      expect(sql).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("SQL checks all inventory eligibility conditions", async () => {
      await checkPublicAvailability({
        role: "Customer",
        searchTerm: "Para",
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

    test("Wildcard characters remain literal", async () => {
      await checkPublicAvailability({
        role: "Customer",
        searchTerm: "Para%_",
      });

      const [sql, params] =
        db.execute.mock.calls[0];

      expect(sql).toMatch(
        /LOCATE\s*\(/i
      );

      expect(params[0]).toBe("Para%_");
    });

    test("SQL injection text stays parameterized", async () => {
      const searchTerm = "Para' OR 1=1 --";

      await checkPublicAvailability({
        role: "Customer",
        searchTerm,
      });

      const [sql, params] =
        db.execute.mock.calls[0];

      expect(sql).not.toContain(searchTerm);
      expect(params[0]).toBe(searchTerm);
    });

    // ========================================
    // PUBLIC RESPONSE PRIVACY
    // ========================================

    test("Only public-safe medicine fields are returned", async () => {
      db.execute.mockResolvedValue([
        [availableMedicine],
      ]);

      const result = await checkPublicAvailability({
        role: "Customer",
        searchTerm: "Para",
      });

      expect(result.medicines[0]).toEqual({
        medicineName: "Paracetamol 500mg",
        category: "Tablet",
        manufacturerName: "Demo Health Labs",
        availability: "Available",
      });

      expect(result.medicines[0])
        .not.toHaveProperty("medicine_id");

      expect(result.medicines[0])
        .not.toHaveProperty("stock_quantity");

      expect(result.medicines[0])
        .not.toHaveProperty("batch_number");

      expect(result.medicines[0])
        .not.toHaveProperty("reorder_level");

      expect(result.medicines[0])
        .not.toHaveProperty("purchase_price");
    });

    test("Unavailable medicine has correct status", async () => {
      db.execute.mockResolvedValue([
        [unavailableMedicine],
      ]);

      const result = await checkPublicAvailability({
        role: "Customer",
        searchTerm: "Para",
      });

      expect(result.count).toBe(1);

      expect(result.medicines[0].availability)
        .toBe("Unavailable");
    });

    test("Different manufacturers have separate availability", async () => {
      db.execute.mockResolvedValue([[
        availableMedicine,
        unavailableMedicine,
      ]]);

      const result = await checkPublicAvailability({
        role: "Customer",
        searchTerm: "Para",
      });

      expect(result.count).toBe(2);

      expect(
        result.medicines.map(
          (medicine) => medicine.availability
        )
      ).toEqual([
        "Available",
        "Unavailable",
      ]);
    });

    test("No matching medicine does not imply Unavailable", async () => {
      const result = await checkPublicAvailability({
        role: "Customer",
        searchTerm: "Unknown",
      });

      expect(result.count).toBe(0);
      expect(result.hasMore).toBe(false);
      expect(result.medicines).toEqual([]);

      expect(result.note).toContain(
        "Availability is unknown"
      );
    });

    test("Limit and hasMore work", async () => {
      db.execute.mockResolvedValue([[
        availableMedicine,
        unavailableMedicine,
        availableMedicine,
      ]]);

      const result = await checkPublicAvailability({
        role: "Customer",
        searchTerm: "Para",
        limit: 2,
      });

      expect(result.count).toBe(2);
      expect(result.medicines).toHaveLength(2);
      expect(result.hasMore).toBe(true);
    });

    // ========================================
    // ERROR HANDLING
    // ========================================

    test("Invalid availability flags are rejected", async () => {
      db.execute.mockResolvedValue([[
        {
          ...availableMedicine,
          is_available: null,
        },
      ]]);

      await expect(
        checkPublicAvailability({
          role: "Customer",
          searchTerm: "Para",
        })
      ).rejects.toThrow(
        "Invalid public availability result."
      );
    });

    test("Database errors propagate", async () => {
      db.execute.mockRejectedValue(
        new Error("Database unavailable")
      );

      await expect(
        checkPublicAvailability({
          role: "Customer",
          searchTerm: "Para",
        })
      ).rejects.toThrow(
        "Database unavailable"
      );
    });
  }
);
