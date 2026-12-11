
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
  listManufacturers,
} = require(
  "../../../ai/tools/manufacturer.list.tool"
);

describe(
  "Phase 5 - Manufacturer Listing Integration",
  () => {
    const runId =
      `AI-LIST-${process.pid}-${Date.now()}`;

    let databaseVerified = false;

    const manufacturerIds = [];

    // Query the actual test database to get
    // the expected sorted records.
    async function getExpectedRows(limit = 20) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
      throw new Error("Invalid test query limit.");
    }
      const [rows] = await db.execute(
        `SELECT
           manufacturer_id,
           name,
           is_active
         FROM manufacturers
         ORDER BY
           name ASC,
           manufacturer_id ASC
         LIMIT ${limit + 1}`,
        []
      );

      return rows;
    }

    function mapExpectedRows(rows, limit) {
      return rows.slice(0, limit).map((row) => ({
        manufacturerId: row.manufacturer_id,
        name: row.name,
        isActive: Number(row.is_active) === 1,
      }));
    }

    beforeAll(async () => {
      // Safety check before creating fixtures.
      const [rows] = await db.execute(
        "SELECT DATABASE() AS db_name"
      );

      const databaseName = rows[0]?.db_name;

      if (
        process.env.DB_NAME !== "smart_pharmacy_test" ||
        databaseName !== "smart_pharmacy_test"
      ) {
        throw new Error(
          `Unsafe integration database: ${databaseName}. ` +
          "Expected smart_pharmacy_test."
        );
      }

      databaseVerified = true;

      // Create two isolated test manufacturers.
      for (const [name, active] of [
        [`00 AI List Active ${runId}`, 1],
        [`00 AI List Inactive ${runId}`, 0],
      ]) {
        const [result] = await db.execute(
          `INSERT INTO manufacturers
           (name, is_active)
           VALUES (?, ?)`,
          [name, active]
        );

        manufacturerIds.push(result.insertId);
      }
    });

    afterAll(async () => {
      try {
        if (databaseVerified) {
          // Delete only fixtures created by this test.
          for (const id of manufacturerIds) {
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
    });

    test("Admin lists real manufacturers", async () => {
      const expectedRows = await getExpectedRows(20);

      const result = await listManufacturers({
        role: "Admin",
      });

      expect(result.tool).toBe(
        "list_manufacturers"
      );

      expect(result.manufacturers).toEqual(
        mapExpectedRows(expectedRows, 20)
      );

      expect(result.count).toBe(
        Math.min(expectedRows.length, 20)
      );

      expect(result.hasMore).toBe(
        expectedRows.length > 20
      );
    });

    test("Pharmacist lists real manufacturers", async () => {
      const expectedRows = await getExpectedRows(20);

      const result = await listManufacturers({
        role: "Pharmacist",
      });

      expect(result.manufacturers).toEqual(
        mapExpectedRows(expectedRows, 20)
      );
    });

    test("Customer cannot access internal manufacturer list", async () => {
      const spy = jest.spyOn(db, "execute");

      try {
        await expect(
          listManufacturers({
            role: "Customer",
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

    test("Unknown role is denied", async () => {
      const spy = jest.spyOn(db, "execute");

      try {
        await expect(
          listManufacturers({
            role: "Unknown",
          })
        ).rejects.toMatchObject({
          status: 403,
        });

        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    test.each([
      0,
      -1,
      51,
      1.5,
      "20",
      null,
    ])("Invalid limit %s is rejected", async (limit) => {
      const spy = jest.spyOn(db, "execute");

      try {
        await expect(
          listManufacturers({
            role: "Admin",
            limit,
          })
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_INVALID_ARGUMENTS",
        });

        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    test("Custom limit and hasMore work", async () => {
      const expectedRows = await getExpectedRows(1);

      const result = await listManufacturers({
        role: "Admin",
        limit: 1,
      });

      expect(result.count).toBe(1);
      expect(result.manufacturers).toHaveLength(1);
      expect(result.hasMore).toBe(true);

      expect(result.manufacturers).toEqual(
        mapExpectedRows(expectedRows, 1)
      );
    });

    test("Maximum limit of 50 works", async () => {
      const expectedRows = await getExpectedRows(50);

      const result = await listManufacturers({
        role: "Pharmacist",
        limit: 50,
      });

      expect(result.manufacturers.length)
        .toBeLessThanOrEqual(50);

      expect(result.manufacturers).toEqual(
        mapExpectedRows(expectedRows, 50)
      );

      expect(result.hasMore).toBe(
        expectedRows.length > 50
      );
    });

    test("Manufacturer active status matches real database", async () => {
      const expectedRows = await getExpectedRows(50);

      const result = await listManufacturers({
        role: "Admin",
        limit: 50,
      });

      const expected = mapExpectedRows(
        expectedRows,
        50
      );

      expect(
        result.manufacturers.map(
          (manufacturer) => manufacturer.isActive
        )
      ).toEqual(
        expected.map(
          (manufacturer) => manufacturer.isActive
        )
      );

      // Verify the temporary fixtures directly.
      const [fixtureRows] = await db.execute(
        `SELECT manufacturer_id, is_active
         FROM manufacturers
         WHERE manufacturer_id IN (?, ?)
         ORDER BY manufacturer_id`,
        manufacturerIds
      );

      expect(fixtureRows).toHaveLength(2);

      expect(
        fixtureRows.map(
          (row) => Number(row.is_active)
        ).sort()
      ).toEqual([0, 1]);
    });

    test("Tool executes only a read-only SELECT query", async () => {
      const spy = jest.spyOn(db, "execute");

      try {
        await listManufacturers({
          role: "Admin",
          limit: 5,
        });

        expect(spy).toHaveBeenCalledTimes(1);

        const [sql, params] = spy.mock.calls[0];

        expect(sql.trim()).toMatch(/^SELECT\b/i);

        expect(sql).toMatch(
          /\bFROM manufacturers\b/i
        );

        expect(sql).toMatch(
          /\bLIMIT\s+\d+\b/i
        );

        expect(sql).not.toMatch(
          /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
        );

        expect(params).toEqual([]);
        expect(sql).toMatch(/\bLIMIT\s+6\b/i);
      } finally {
        spy.mockRestore();
      }
    });

    test("Only approved manufacturer fields are returned", async () => {
      const result = await listManufacturers({
        role: "Admin",
      });

      expect(result.count).toBeGreaterThan(0);

      for (const manufacturer of result.manufacturers) {
        expect(
          Object.keys(manufacturer).sort()
        ).toEqual([
          "manufacturerId",
          "name",
          "isActive",
        ].sort());

        expect(manufacturer)
          .not.toHaveProperty("created_at");

        expect(manufacturer)
          .not.toHaveProperty("stockQuantity");

        expect(manufacturer)
          .not.toHaveProperty("purchasePrice");
      }

      expect(result.note).toContain(
        "stock availability have not been verified"
      );
    });
  }
);
