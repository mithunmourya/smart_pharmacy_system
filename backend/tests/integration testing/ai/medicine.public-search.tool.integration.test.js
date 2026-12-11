
"use strict";

// Fail before loading database configuration; existing database-identity and
// fixture-cleanup guards below remain in force. Run with the supplied local
// Jest driver guard to also validate the effective MySQL connection settings.
if (
  process.env.DB_NAME !== "smart_pharmacy_test" ||
  !["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST)
) {
  throw new Error("Integration tests require local smart_pharmacy_test.");
}


const db = require("../../../config/db");

const {
  searchPublicMedicines,
} = require(
  "../../../ai/tools/medicine.public-search.tool"
);

describe("Phase 5 - Public Medicine Search Integration", () => {
  const runId =
    `AI-P13-${process.pid}-${Date.now().toString(36)}`;

  let databaseVerified = false;

  const manufacturerIds = [];
  const medicineIds = [];
  const batchIds = [];

  const ids = {};

  const names = {
    shared: `${runId} Shared Tablet`,
    catalogOnly: `${runId} Catalog Only`,
    expiredOnly: `${runId} Expired Only`,
    special: `${runId} Vita%_ C`,
    lookalike: `${runId} VitaXX C`,
    inactiveMedicine: `${runId} Hidden Medicine`,
    inactiveManufacturer: `${runId} Hidden Maker`,
  };

  const manufacturers = {
    alpha: `${runId} Alpha Labs`,
    beta: `${runId} Beta Labs`,
    inactive: `${runId} Inactive Labs`,
  };

  async function insertManufacturer(name, active = 1) {
    const [result] = await db.execute(
      `INSERT INTO manufacturers
       (name, is_active)
       VALUES (?, ?)`,
      [name, active]
    );

    manufacturerIds.push(result.insertId);
    return result.insertId;
  }

  async function insertMedicine(
    name,
    manufacturerId,
    active = 1
  ) {
    const [result] = await db.execute(
      `INSERT INTO medicines
       (
         manufacturer_id,
         name,
         category,
         reorder_level,
         is_active
       )
       VALUES (?, ?, ?, ?, ?)`,
      [
        manufacturerId,
        name,
        "Tablet",
        10,
        active,
      ]
    );

    medicineIds.push(result.insertId);
    return result.insertId;
  }

  async function insertBatch(
    medicineId,
    label,
    quantity,
    expiryDate
  ) {
    const [result] = await db.execute(
      `INSERT INTO medicine_batches
       (
         medicine_id,
         batch_number,
         purchase_price,
         selling_price,
         stock_quantity,
         expiry_date
       )
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        medicineId,
        `${runId}-${label}`,
        5,
        8,
        quantity,
        expiryDate,
      ]
    );

    batchIds.push(result.insertId);
    return result.insertId;
  }

  async function search(
    searchTerm,
    limit = 20,
    role = "Customer"
  ) {
    return searchPublicMedicines({
      role,
      searchTerm,
      limit,
    });
  }

  // ==========================================
  // DATABASE SAFETY AND FIXTURE SETUP
  // ==========================================

  beforeAll(async () => {
    const allowedHosts = [
      "localhost",
      "127.0.0.1",
      "::1",
    ];

    if (
      process.env.DB_NAME !== "smart_pharmacy_test" ||
      !allowedHosts.includes(process.env.DB_HOST)
    ) {
      throw new Error(
        "Unsafe test configuration. " +
        "Expected local smart_pharmacy_test."
      );
    }

    const [dbRows] = await db.execute(
      "SELECT DATABASE() AS db_name"
    );

    if (
      dbRows[0]?.db_name !== "smart_pharmacy_test"
    ) {
      throw new Error(
        "Unsafe database connection."
      );
    }

    databaseVerified = true;

    const [dateRows] = await db.execute(`
      SELECT
        DATE_FORMAT(
          DATE_ADD(CURDATE(), INTERVAL 30 DAY),
          '%Y-%m-%d'
        ) AS futureDate,

        DATE_FORMAT(
          DATE_SUB(CURDATE(), INTERVAL 1 DAY),
          '%Y-%m-%d'
        ) AS yesterday
    `);

    const dates = dateRows[0];

    ids.alphaManufacturer =
      await insertManufacturer(
        manufacturers.alpha
      );

    ids.betaManufacturer =
      await insertManufacturer(
        manufacturers.beta
      );

    ids.inactiveManufacturer =
      await insertManufacturer(
        manufacturers.inactive,
        0
      );

    // Same medicine name from two manufacturers.
    ids.sharedAlpha = await insertMedicine(
      names.shared,
      ids.alphaManufacturer
    );

    ids.sharedBeta = await insertMedicine(
      names.shared,
      ids.betaManufacturer
    );

    // No batches: should still be in the catalog.
    ids.catalogOnly = await insertMedicine(
      names.catalogOnly,
      ids.alphaManufacturer
    );

    // Expired stock: should still be in the catalog.
    ids.expiredOnly = await insertMedicine(
      names.expiredOnly,
      ids.alphaManufacturer
    );

    // Check literal % and _ handling.
    ids.special = await insertMedicine(
      names.special,
      ids.alphaManufacturer
    );

    ids.lookalike = await insertMedicine(
      names.lookalike,
      ids.alphaManufacturer
    );

    // These must never appear in public search.
    ids.inactiveMedicine = await insertMedicine(
      names.inactiveMedicine,
      ids.alphaManufacturer,
      0
    );

    ids.inactiveManufacturerMedicine =
      await insertMedicine(
        names.inactiveManufacturer,
        ids.inactiveManufacturer
      );

    // Stocked medicine.
    await insertBatch(
      ids.sharedAlpha,
      "AVAILABLE",
      20,
      dates.futureDate
    );

    // Expired stock.
    await insertBatch(
      ids.expiredOnly,
      "EXPIRED",
      15,
      dates.yesterday
    );
  }, 30000);

  // ==========================================
  // CLEANUP
  // ==========================================

  afterAll(async () => {
    try {
      if (databaseVerified) {
        // Delete child records before parent records.
        for (const id of [...batchIds].reverse()) {
          await db.execute(
            `DELETE FROM medicine_batches
             WHERE batch_id = ?`,
            [id]
          );
        }

        for (const id of [...medicineIds].reverse()) {
          await db.execute(
            `DELETE FROM medicines
             WHERE medicine_id = ?`,
            [id]
          );
        }

        for (const id of [...manufacturerIds].reverse()) {
          await db.execute(
            `DELETE FROM manufacturers
             WHERE manufacturer_id = ?`,
            [id]
          );
        }
      }
    } finally {
      await db.end();
    }
  }, 30000);

  // ==========================================
  // PUBLIC CATALOG SEARCH
  // ==========================================

  test("Customer finds same medicine from two manufacturers", async () => {
    const result = await search(names.shared);

    expect(result.tool).toBe(
      "search_public_medicines"
    );

    expect(result.count).toBe(2);
    expect(result.hasMore).toBe(false);

    expect(result.medicines).toEqual([
      {
        medicineName: names.shared,
        category: "Tablet",
        manufacturerName: manufacturers.alpha,
      },
      {
        medicineName: names.shared,
        category: "Tablet",
        manufacturerName: manufacturers.beta,
      },
    ]);
  });

  test("Medicine search is case-insensitive", async () => {
    const result = await search(
      names.shared.toLowerCase()
    );

    expect(result.count).toBe(2);
  });

  test("SQL wildcard characters are treated literally", async () => {
    const result = await search(
      `${runId} Vita%_`
    );

    expect(result.count).toBe(1);

    expect(result.medicines[0]).toMatchObject({
      medicineName: names.special,
      manufacturerName: manufacturers.alpha,
    });
  });

  test("Only active medicines and manufacturers are listed", async () => {
    const result = await search(runId, 50);

    // Six active catalog medicines:
    // Shared Alpha, Shared Beta, Catalog Only,
    // Expired Only, Vita%_ C and VitaXX C.
    expect(result.count).toBe(6);

    const returnedNames = result.medicines.map(
      (medicine) => medicine.medicineName
    );

    expect(returnedNames).not.toContain(
      names.inactiveMedicine
    );

    expect(returnedNames).not.toContain(
      names.inactiveManufacturer
    );

    expect(returnedNames).toContain(
      names.catalogOnly
    );

    expect(returnedNames).toContain(
      names.expiredOnly
    );
  });

  test("Medicine with no batches remains in catalog", async () => {
    const result = await search(
      names.catalogOnly
    );

    expect(result.count).toBe(1);

    expect(result.medicines[0].medicineName)
      .toBe(names.catalogOnly);

    expect(result.medicines[0])
      .not.toHaveProperty("availability");
  });

  test("Medicine with expired stock remains in catalog", async () => {
    const result = await search(
      names.expiredOnly
    );

    expect(result.count).toBe(1);

    expect(result.medicines[0].medicineName)
      .toBe(names.expiredOnly);

    // Catalog search must not infer live stock.
    expect(result.medicines[0])
      .not.toHaveProperty("isAvailable");

    expect(result.medicines[0])
      .not.toHaveProperty("stockQuantity");
  });

  test("Results use deterministic manufacturer ordering", async () => {
    const result = await search(names.shared);

    expect(
      result.medicines.map(
        (medicine) => medicine.manufacturerName
      )
    ).toEqual([
      manufacturers.alpha,
      manufacturers.beta,
    ]);
  });

  // ==========================================
  // RESULT LIMITS
  // ==========================================

  test("Custom limit and hasMore work", async () => {
    const result = await search(
      names.shared,
      1
    );

    expect(result.count).toBe(1);
    expect(result.medicines).toHaveLength(1);
    expect(result.hasMore).toBe(true);

    expect(
      result.medicines[0].manufacturerName
    ).toBe(manufacturers.alpha);
  });

  test("Maximum limit of 50 works", async () => {
    const result = await search(
      runId,
      50
    );

    expect(result.count).toBe(6);
    expect(result.medicines.length)
      .toBeLessThanOrEqual(50);

    expect(result.hasMore).toBe(false);
  });

  test("Unknown medicine returns an empty result", async () => {
    const result = await search(
      `${runId} Never Exists`
    );

    expect(result.count).toBe(0);
    expect(result.hasMore).toBe(false);
    expect(result.medicines).toEqual([]);

    expect(result.note).toContain(
      "No matching active catalog medicines found"
    );
  });

  test("SQL injection text cannot expose unrelated medicines", async () => {
    const result = await search(
      `${runId}' OR 1=1 --`
    );

    expect(result.count).toBe(0);
    expect(result.medicines).toEqual([]);
  });

  // ==========================================
  // CUSTOMER DATA PRIVACY
  // ==========================================

  test("Customer receives only public catalog fields", async () => {
    const result = await search(
      names.shared
    );

    const expectedFields = [
      "medicineName",
      "category",
      "manufacturerName",
    ].sort();

    for (const medicine of result.medicines) {
      expect(Object.keys(medicine).sort())
        .toEqual(expectedFields);

      expect(medicine)
        .not.toHaveProperty("medicineId");

      expect(medicine)
        .not.toHaveProperty("manufacturerId");

      expect(medicine)
        .not.toHaveProperty("stockQuantity");

      expect(medicine)
        .not.toHaveProperty("reorderLevel");

      expect(medicine)
        .not.toHaveProperty("batchNumber");

      expect(medicine)
        .not.toHaveProperty("expiryDate");

      expect(medicine)
        .not.toHaveProperty("purchasePrice");

      expect(medicine)
        .not.toHaveProperty("sellingPrice");

      expect(medicine)
        .not.toHaveProperty("availability");
    }

    expect(result.note).toContain(
      "does not confirm current stock availability"
    );
  });

  // ==========================================
  // AUTHORIZATION
  // ==========================================

  test("Admin and Pharmacist are denied by the public-search allowlist", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const role of [
        "Admin",
        "Pharmacist",
      ]) {
        await expect(
          searchPublicMedicines({
            role,
            searchTerm: names.shared,
          })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });
      }

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Unknown roles are denied before SQL", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const role of [
        "Unknown",
        "customer",
        undefined,
        null,
      ]) {
        await expect(
          searchPublicMedicines({
            role,
            searchTerm: names.shared,
          })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });
      }

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  // ==========================================
  // INPUT VALIDATION
  // ==========================================

  test("Invalid search terms are rejected before SQL", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      for (const searchTerm of [
        "",
        "   ",
        undefined,
        null,
        123,
        "A".repeat(101),
      ]) {
        await expect(
          searchPublicMedicines({
            role: "Customer",
            searchTerm,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Invalid limits are rejected before SQL", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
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
          searchPublicMedicines({
            role: "Customer",
            searchTerm: names.shared,
            limit,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });
      }

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Search term is trimmed", async () => {
    const result = await search(
      `  ${names.shared}  `
    );

    expect(result.query).toBe(
      names.shared
    );

    expect(db.execute).toBeDefined();
  });

  // ==========================================
  // READ-ONLY SQL
  // ==========================================

  test("Tool executes one bounded parameterized SELECT", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await searchPublicMedicines({
        role: "Customer",
        searchTerm: names.shared,
        limit: 2,
      });

      expect(spy).toHaveBeenCalledTimes(1);

      const [sql, params] = spy.mock.calls[0];

      expect(sql.trim()).toMatch(/^SELECT\b/i);

      expect(sql).toMatch(
        /\bFROM medicines m\b/i
      );

      expect(sql).toMatch(
        /\bINNER JOIN manufacturers mf\b/i
      );

      expect(sql).toMatch(
        /m\.is_active\s*=\s*1/i
      );

      expect(sql).toMatch(
        /mf\.is_active\s*=\s*1/i
      );

      expect(sql).toMatch(
        /LOCATE\s*\(/i
      );

      expect(sql).toMatch(
        /\bLIMIT\s+\d+\b/i
      );

      expect(sql).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
      );

      // Public catalog search must not query batches.
      expect(sql).not.toMatch(
        /\bFROM medicine_batches\b/i
      );

      expect(sql).not.toContain(
        names.shared
      );

      expect(params).toEqual([
        names.shared]);
      expect(sql).toMatch(/\bLIMIT\s+3\b/i);
    } finally {
      spy.mockRestore();
    }
  });
});
