
"use strict";

jest.mock("../../../config/db", () => ({
  execute: jest.fn(),
}));

const db = require("../../../config/db");

const {
  searchPublicMedicines,
} = require(
  "../../../ai/tools/medicine.public-search.tool"
);

const sampleMedicine = {
  medicine_name: "Paracetamol 500mg",
  category: "Tablet",
  manufacturer_name: "Demo Health Labs",

  // These fields must never be exposed.
  medicine_id: 5,
  manufacturer_id: 3,
  reorder_level: 15,
  stock_quantity: 80,
  batch_number: "PARA-001",
  expiry_date: "2027-05-20",
  purchase_price: "5.00",
  selling_price: "8.00",
  is_active: 1,
  internal_secret: "never-return",
};

describe(
  "Phase 5 - Customer Public Medicine Search",
  () => {

    beforeEach(() => {
      jest.clearAllMocks();

      db.execute.mockResolvedValue([[]]);
    });

    // ========================================
    // ROLE PERMISSIONS
    // ========================================

    test("Customer can search public medicines", async () => {
      db.execute.mockResolvedValue([
        [sampleMedicine],
      ]);

      const result = await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
      });

      expect(result.tool).toBe(
        "search_public_medicines"
      );

      expect(result.count).toBe(1);

      expect(result.medicines[0].medicineName)
        .toBe("Paracetamol 500mg");

      expect(db.execute)
        .toHaveBeenCalledTimes(1);
    });

    test.each([
      "Admin",
      "Pharmacist",
      "Unknown",
      "customer",
      undefined,
      null,
    ])("Role %s is denied", async (role) => {
      await expect(
        searchPublicMedicines({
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
    // SEARCH VALIDATION
    // ========================================

    test.each([
      "",
      "   ",
      undefined,
      null,
      123,
      "A".repeat(101),
    ])(
      "Invalid search term %s is rejected",
      async (searchTerm) => {
        await expect(
          searchPublicMedicines({
            role: "Customer",
            searchTerm,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute).not.toHaveBeenCalled();
      }
    );

    test.each([
      0,
      -1,
      51,
      1.5,
      "20",
      null,
      NaN,
      Infinity,
    ])(
      "Invalid limit %s is rejected",
      async (limit) => {
        await expect(
          searchPublicMedicines({
            role: "Customer",
            searchTerm: "Para",
            limit,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(db.execute).not.toHaveBeenCalled();
      }
    );

    test("Search term is trimmed", async () => {
      const result = await searchPublicMedicines({
        role: "Customer",
        searchTerm: "  Para  ",
      });

      expect(result.query).toBe("Para");

      expect(db.execute.mock.calls[0][1])
        .toEqual(["Para"]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("Maximum search length of 100 is accepted", async () => {
      const searchTerm = "A".repeat(100);

      await searchPublicMedicines({
        role: "Customer",
        searchTerm,
      });

      expect(db.execute.mock.calls[0][1])
        .toEqual([searchTerm]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
    });

    // ========================================
    // RESULT LIMITS
    // ========================================

    test("Default limit fetches 21 rows", async () => {
      await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
      });

      expect(db.execute.mock.calls[0][1])
        .toEqual(["Para"]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("Maximum limit of 50 works", async () => {
      await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
        limit: 50,
      });

      expect(db.execute.mock.calls[0][1])
        .toEqual(["Para"]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+51\b/i);
    });

    test("Custom limit is applied", async () => {
      await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
        limit: 5,
      });

      expect(db.execute.mock.calls[0][1])
        .toEqual(["Para"]);
      expect(db.execute.mock.calls[0][0]).toMatch(/\bLIMIT\s+6\b/i);
    });

    test("Limit and hasMore work", async () => {
      db.execute.mockResolvedValue([[
        sampleMedicine,
        {
          ...sampleMedicine,
          medicine_name: "Paracetamol Syrup",
        },
        {
          ...sampleMedicine,
          medicine_name: "Paracetamol Capsule",
        },
      ]]);

      const result = await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
        limit: 2,
      });

      expect(result.count).toBe(2);
      expect(result.medicines).toHaveLength(2);
      expect(result.hasMore).toBe(true);
    });

    // ========================================
    // READ-ONLY SQL SECURITY
    // ========================================

    test("SQL is read-only and parameterized", async () => {
      await searchPublicMedicines({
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
        /\bLIMIT\s+\d+\b/i
      );

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
      );

      expect(params).toEqual([
        "Para"]);
      expect(sql).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("Only active catalog records are selected", async () => {
      await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
      });

      const [sql] =
        db.execute.mock.calls[0];

      expect(sql).toMatch(
        /m\.is_active\s*=\s*1/i
      );

      expect(sql).toMatch(
        /mf\.is_active\s*=\s*1/i
      );
    });

    test("SQL searches medicine names", async () => {
      await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
      });

      const [sql] =
        db.execute.mock.calls[0];

      expect(sql).toMatch(
        /LOCATE\s*\(\s*LOWER\(\?\),\s*LOWER\(m\.name\)/i
      );
    });

    test("SQL has deterministic ordering", async () => {
      await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
      });

      const [sql] =
        db.execute.mock.calls[0];

      expect(sql).toMatch(
        /ORDER BY\s+m\.name ASC/i
      );

      expect(sql).toMatch(
        /mf\.name ASC/i
      );

      expect(sql).toMatch(
        /m\.medicine_id ASC/i
      );
    });

    test("Wildcard characters remain literal", async () => {
      const searchTerm = "Vita%_";

      await searchPublicMedicines({
        role: "Customer",
        searchTerm,
      });

      const [sql, params] =
        db.execute.mock.calls[0];

      expect(sql).toMatch(
        /LOCATE\s*\(/i
      );

      expect(params).toEqual([
        searchTerm]);
      expect(sql).toMatch(/\bLIMIT\s+21\b/i);
    });

    test("SQL injection text is parameterized", async () => {
      const searchTerm = "Para' OR 1=1 --";

      await searchPublicMedicines({
        role: "Customer",
        searchTerm,
      });

      const [sql, params] =
        db.execute.mock.calls[0];

      expect(sql).not.toContain(searchTerm);

      expect(params).toEqual([
        searchTerm]);
      expect(sql).toMatch(/\bLIMIT\s+21\b/i);
    });

    // ========================================
    // CUSTOMER DATA PRIVACY
    // ========================================

    test("Only approved public fields are returned", async () => {
      db.execute.mockResolvedValue([
        [sampleMedicine],
      ]);

      const result = await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
      });

      expect(result.medicines[0]).toEqual({
        medicineName: "Paracetamol 500mg",
        category: "Tablet",
        manufacturerName: "Demo Health Labs",
      });

      expect(Object.keys(result.medicines[0]).sort())
        .toEqual([
          "medicineName",
          "category",
          "manufacturerName",
        ].sort());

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

      expect(result.medicines[0])
        .not.toHaveProperty("internal_secret");
    });

    test("Does not claim stock availability", async () => {
      db.execute.mockResolvedValue([
        [sampleMedicine],
      ]);

      const result = await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
      });

      expect(result.medicines[0])
        .not.toHaveProperty("availability");

      expect(result.medicines[0])
        .not.toHaveProperty("isAvailable");

      expect(result.medicines[0])
        .not.toHaveProperty("stockQuantity");

      expect(result.note).toContain(
        "does not confirm current stock availability"
      );

      expect(result.note).toContain(
        "check_public_availability"
      );
    });

    test("Same medicine from different manufacturers stays separate", async () => {
      db.execute.mockResolvedValue([[
        sampleMedicine,
        {
          ...sampleMedicine,
          manufacturer_name: "Other Labs",
        },
      ]]);

      const result = await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Para",
      });

      expect(result.count).toBe(2);

      expect(
        result.medicines.map(
          (medicine) => medicine.manufacturerName
        )
      ).toEqual([
        "Demo Health Labs",
        "Other Labs",
      ]);
    });

    test("No matching medicines returns an empty result", async () => {
      const result = await searchPublicMedicines({
        role: "Customer",
        searchTerm: "Unknown",
      });

      expect(result.count).toBe(0);
      expect(result.hasMore).toBe(false);
      expect(result.medicines).toEqual([]);

      expect(result.note).toContain(
        "No matching active catalog medicines found"
      );
    });

    // ========================================
    // ERROR HANDLING
    // ========================================

    test("Malformed database rows are rejected", async () => {
      db.execute.mockResolvedValue([[
        {
          ...sampleMedicine,
          medicine_name: null,
        },
      ]]);

      await expect(
        searchPublicMedicines({
          role: "Customer",
          searchTerm: "Para",
        })
      ).rejects.toThrow(
        "Invalid public medicine search result."
      );
    });

    test("Malformed database result sets are rejected", async () => {
      db.execute.mockResolvedValue([
        null,
      ]);

      await expect(
        searchPublicMedicines({
          role: "Customer",
          searchTerm: "Para",
        })
      ).rejects.toThrow(
        "Invalid public medicine search result."
      );
    });

    test("Database errors propagate to the caller", async () => {
      db.execute.mockRejectedValue(
        new Error("Database unavailable")
      );

      await expect(
        searchPublicMedicines({
          role: "Customer",
          searchTerm: "Para",
        })
      ).rejects.toThrow(
        "Database unavailable"
      );
    });
  }
);
