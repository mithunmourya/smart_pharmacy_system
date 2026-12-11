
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
  searchManufacturerMedicines,
} = require(
  "../../../ai/tools/manufacturer.medicines.tool"
);

describe(
  "Phase 5 - Manufacturer Medicine Search Integration",
  () => {
    const runId =
      `AI-MF-${process.pid}-${Date.now()}`;

    let databaseVerified = false;

    const manufacturerIds = [];
    const medicineIds = [];

    let manufacturerAId;
    let manufacturerBId;

    const manufacturerAName =
      `${runId} Acme%_Labs`;

    const manufacturerBName =
      `${runId} AcmeXXLabs`;

    const medicineAName =
      `${runId} Tablet A`;

    const medicineBName =
      `${runId} Capsule B`;

    const medicineCName =
      `${runId} Syrup C`;

    async function insertManufacturer(
      name,
      active = 1
    ) {
      const [result] = await db.execute(
        `INSERT INTO manufacturers
         (name, is_active)
         VALUES (?, ?)`,
        [name, active]
      );

      manufacturerIds.push(result.insertId);

      return result.insertId;
    }

    async function insertMedicine({
      manufacturerId,
      name,
      category = "Tablet",
      active = 1,
    }) {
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
          category,
          10,
          active,
        ]
      );

      medicineIds.push(result.insertId);

      return result.insertId;
    }

    beforeAll(async () => {
      // Verify the ACTUAL connected database
      // before inserting temporary records.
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

      databaseVerified = true;

      // Manufacturer A: active.
      manufacturerAId =
        await insertManufacturer(
          manufacturerAName,
          1
        );

      // Manufacturer B: inactive.
      manufacturerBId =
        await insertManufacturer(
          manufacturerBName,
          0
        );

      // Active medicine from manufacturer A.
      await insertMedicine({
        manufacturerId: manufacturerAId,
        name: medicineAName,
      });

      // Inactive medicine from manufacturer A.
      await insertMedicine({
        manufacturerId: manufacturerAId,
        name: medicineBName,
        category: "Capsule",
        active: 0,
      });

      // Active medicine from inactive manufacturer B.
      await insertMedicine({
        manufacturerId: manufacturerBId,
        name: medicineCName,
        category: "Syrup",
      });
    });

    afterAll(async () => {
      try {
        // Never delete records unless the database
        // safety check completed successfully.
        if (databaseVerified) {
          for (const id of medicineIds) {
            await db.execute(
              "DELETE FROM medicines WHERE medicine_id = ?",
              [id]
            );
          }

          for (const id of manufacturerIds) {
            await db.execute(
              "DELETE FROM manufacturers WHERE manufacturer_id = ?",
              [id]
            );
          }
        }
      } finally {
        await db.end();
      }
    });

    test(
      "Admin can search real manufacturer medicines",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Admin",
            manufacturerName: manufacturerAName,
          });

        expect(result.tool).toBe(
          "search_manufacturer_medicines"
        );

        expect(result.count).toBe(2);

        expect(
          result.medicines.map(
            (item) => item.medicineName
          )
        ).toEqual(
          expect.arrayContaining([
            medicineAName,
            medicineBName,
          ])
        );

        expect(result.hasMore).toBe(false);
      }
    );

    test(
      "Pharmacist can search real manufacturer medicines",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Pharmacist",
            manufacturerName: manufacturerBName,
          });

        expect(result.count).toBe(1);

        expect(
          result.medicines[0].medicineName
        ).toBe(medicineCName);
      }
    );

    test(
      "Customer cannot execute internal manufacturer search",
      async () => {
        const spy = jest.spyOn(db, "execute");

        try {
          await expect(
            searchManufacturerMedicines({
              role: "Customer",
              manufacturerName: manufacturerAName,
            })
          ).rejects.toMatchObject({
            status: 403,
            code: "AI_TOOL_FORBIDDEN",
          });

          expect(spy).not.toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
      }
    );

    test(
      "Unknown role cannot search manufacturer medicines",
      async () => {
        await expect(
          searchManufacturerMedicines({
            role: "Unknown",
            manufacturerName: manufacturerAName,
          })
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });
      }
    );

    test(
      "Manufacturer search is case-insensitive",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Admin",
            manufacturerName:
              manufacturerAName.toLowerCase(),
          });

        expect(result.count).toBe(2);

        expect(
          result.medicines.every(
            (item) =>
              item.manufacturerName ===
              manufacturerAName
          )
        ).toBe(true);
      }
    );

    test(
      "SQL wildcard characters are treated literally",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Admin",
            manufacturerName:
              `${runId} Acme%_`,
          });

        expect(result.count).toBe(2);

        expect(
          result.medicines.every(
            (item) =>
              item.manufacturerName ===
              manufacturerAName
          )
        ).toBe(true);

        // Manufacturer B uses XX instead of %_.
        expect(
          result.medicines.some(
            (item) =>
              item.manufacturerId ===
              manufacturerBId
          )
        ).toBe(false);
      }
    );

    test(
      "Result limit and hasMore work against real MySQL",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Admin",
            manufacturerName: manufacturerAName,
            limit: 1,
          });

        expect(result.count).toBe(1);
        expect(result.medicines).toHaveLength(1);
        expect(result.hasMore).toBe(true);
      }
    );

    test(
      "Inactive manufacturer status is preserved",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Pharmacist",
            manufacturerName: manufacturerBName,
          });

        expect(result.count).toBe(1);

        expect(
          result.medicines[0].manufacturerIsActive
        ).toBe(false);

        expect(
          result.medicines[0].medicineIsActive
        ).toBe(true);
      }
    );

    test(
      "Inactive medicine status is preserved",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Admin",
            manufacturerName: manufacturerAName,
          });

        const medicine = result.medicines.find(
          (item) =>
            item.medicineName === medicineBName
        );

        expect(medicine).toBeDefined();

        expect(
          medicine.medicineIsActive
        ).toBe(false);

        expect(
          medicine.manufacturerIsActive
        ).toBe(true);
      }
    );

    test(
      "Unknown manufacturer returns an empty result",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Admin",
            manufacturerName:
              `${runId} Nonexistent`,
          });

        expect(result.count).toBe(0);
        expect(result.hasMore).toBe(false);
        expect(result.medicines).toEqual([]);
      }
    );

    test(
      "SQL injection text cannot expose unrelated records",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Admin",
            manufacturerName:
              "' OR 1=1 --",
          });

        expect(result.count).toBe(0);
        expect(result.medicines).toEqual([]);
      }
    );

    test(
      "Only approved catalog information is returned",
      async () => {
        const result =
          await searchManufacturerMedicines({
            role: "Admin",
            manufacturerName: manufacturerAName,
          });

        expect(result.count).toBe(2);

        const expectedFields = [
          "medicineId",
          "medicineName",
          "category",
          "reorderLevel",
          "manufacturerId",
          "manufacturerName",
          "medicineIsActive",
          "manufacturerIsActive",
        ].sort();

        for (const medicine of result.medicines) {
          expect(
            Object.keys(medicine).sort()
          ).toEqual(expectedFields);

          expect(medicine)
            .not.toHaveProperty("stockQuantity");

          expect(medicine)
            .not.toHaveProperty("purchasePrice");

          expect(medicine)
            .not.toHaveProperty("sellingPrice");
        }

        expect(result.note).toContain(
          "availability have not been verified"
        );
      }
    );
  }
);
