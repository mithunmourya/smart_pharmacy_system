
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
  searchMedicines,
} = require("../../../ai/tools/medicine.search.tool");

describe("Phase 5 - Medicine Search Integration", () => {
  const runId = `AIT-${process.pid}-${Date.now().toString(36)}`;

  let manufacturerId = null;

  const medicineIds = [];

  const names = {
    tablet: `${runId} Para 500mg`,
    suspension: `${runId} Para Suspension`,
    special: `${runId} Vita%_ C`,
    other: `${runId} VitaXX C`,
  };

  async function insertMedicine(name, isActive = 1) {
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
        isActive,
      ]
    );

    medicineIds.push(result.insertId);

    return result.insertId;
  }

  beforeAll(async () => {
    // Confirm the ACTUAL connected database
    // before inserting any test data.
    const [rows] = await db.execute(
      "SELECT DATABASE() AS db_name"
    );

    const databaseName = rows[0]?.db_name;

    if (databaseName !== "smart_pharmacy_test") {
      throw new Error(
        `Unsafe database: ${databaseName}. ` +
        "Expected smart_pharmacy_test."
      );
    }

    const [result] = await db.execute(
      "INSERT INTO manufacturers (name) VALUES (?)",
      [`AI Search Manufacturer ${runId}`]
    );

    manufacturerId = result.insertId;

    await insertMedicine(names.tablet);
    await insertMedicine(names.suspension, 0);
    await insertMedicine(names.special);
    await insertMedicine(names.other);
  });

  afterAll(async () => {
    try {
      // Delete only records created by this test.
      for (const id of medicineIds) {
        await db.execute(
          "DELETE FROM medicines WHERE medicine_id = ?",
          [id]
        );
      }

      if (manufacturerId !== null) {
        await db.execute(
          "DELETE FROM manufacturers WHERE manufacturer_id = ?",
          [manufacturerId]
        );
      }
    } finally {
      await db.end();
    }
  });

  test("Admin searches real medicine records", async () => {
    const result = await searchMedicines({
      role: "Admin",
      searchTerm: `${runId} Para`,
    });

    expect(result.count).toBe(2);

    expect(
      result.medicines.map((item) => item.name)
    ).toEqual(
      expect.arrayContaining([
        names.tablet,
        names.suspension,
      ])
    );

    expect(result.hasMore).toBe(false);
  });

  test("Pharmacist can search real medicine records", async () => {
    const result = await searchMedicines({
      role: "Pharmacist",
      searchTerm: names.tablet,
    });

    expect(result.count).toBe(1);
    expect(result.medicines[0].name)
      .toBe(names.tablet);
  });

  test("Customer cannot execute internal search", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        searchMedicines({
          role: "Customer",
          searchTerm: names.tablet,
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "AI_TOOL_FORBIDDEN",
      });

      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("Medicine name matching is case-insensitive", async () => {
    const result = await searchMedicines({
      role: "Admin",
      searchTerm: names.tablet.toLowerCase(),
    });

    expect(result.count).toBe(1);
    expect(result.medicines[0].name)
      .toBe(names.tablet);
  });

  test("SQL wildcard characters are treated literally", async () => {
    const result = await searchMedicines({
      role: "Admin",
      searchTerm: `${runId} Vita%_`,
    });

    expect(result.count).toBe(1);
    expect(result.medicines[0].name)
      .toBe(names.special);
  });

  test("Result limits work against real MySQL", async () => {
    const result = await searchMedicines({
      role: "Admin",
      searchTerm: `${runId} Para`,
      limit: 1,
    });

    expect(result.count).toBe(1);
    expect(result.medicines).toHaveLength(1);
    expect(result.hasMore).toBe(true);
  });

  test("Inactive medicine is correctly identified", async () => {
    const result = await searchMedicines({
      role: "Pharmacist",
      searchTerm: names.suspension,
    });

    expect(result.count).toBe(1);
    expect(result.medicines[0].medicineIsActive)
      .toBe(false);
  });

  test("SQL injection text does not expose records", async () => {
    const result = await searchMedicines({
      role: "Admin",
      searchTerm: "' OR 1=1 --",
    });

    expect(result.count).toBe(0);
    expect(result.medicines).toEqual([]);
  });

  test("Search does not claim live stock availability", async () => {
    const result = await searchMedicines({
      role: "Admin",
      searchTerm: names.tablet,
    });

    expect(result.note).toContain(
      "availability have not been verified"
    );

    expect(result.medicines[0])
      .not.toHaveProperty("stockQuantity");
  });
});
