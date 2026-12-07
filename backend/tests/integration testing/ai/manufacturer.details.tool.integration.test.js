
"use strict";

const db = require("../../../config/db");

const {
  getManufacturerDetails,
} = require(
  "../../../ai/tools/manufacturer.details.tool"
);

describe(
  "Phase 5 - Manufacturer Details Integration",
  () => {
    const runId =
      `AI-MF-DETAILS-${process.pid}-${Date.now()}`;

    let databaseVerified = false;

    let activeManufacturerId;
    let inactiveManufacturerId;
    let missingManufacturerId;

    const manufacturerIds = [];

    const activeManufacturerName =
      `AI Active Manufacturer ${runId}`;

    const inactiveManufacturerName =
      `AI Inactive Manufacturer ${runId}`;

    // ==========================================
    // SETUP
    // ==========================================

    beforeAll(async () => {
      // Verify the actual database connection.
      const [rows] = await db.execute(
        "SELECT DATABASE() AS db_name"
      );

      const databaseName = rows[0]?.db_name;

      if (
        process.env.DB_NAME !== "smart_pharmacy_test" ||
        databaseName !== "smart_pharmacy_test"
      ) {
        throw new Error(
          `Unsafe database: ${databaseName}. ` +
          "Expected smart_pharmacy_test."
        );
      }

      databaseVerified = true;

      // Create active manufacturer.
      const [activeResult] = await db.execute(
        `INSERT INTO manufacturers
         (name, is_active)
         VALUES (?, ?)`,
        [activeManufacturerName, 1]
      );

      activeManufacturerId = activeResult.insertId;
      manufacturerIds.push(activeManufacturerId);

      // Create inactive manufacturer.
      const [inactiveResult] = await db.execute(
        `INSERT INTO manufacturers
         (name, is_active)
         VALUES (?, ?)`,
        [inactiveManufacturerName, 0]
      );

      inactiveManufacturerId = inactiveResult.insertId;
      manufacturerIds.push(inactiveManufacturerId);

      // Choose an ID beyond the existing records.
      const [maxRows] = await db.execute(
        `SELECT MAX(manufacturer_id) AS max_id
         FROM manufacturers`
      );

      missingManufacturerId =
        Number(maxRows[0].max_id) + 1000;
    });

    // ==========================================
    // CLEANUP
    // ==========================================

    afterAll(async () => {
      try {
        if (databaseVerified) {
          // Delete only temporary test records.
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

    // ==========================================
    // AUTHORIZATION
    // ==========================================

    test(
      "Admin retrieves real manufacturer details",
      async () => {
        const result = await getManufacturerDetails({
          role: "Admin",
          manufacturerId: activeManufacturerId,
        });

        expect(result.tool).toBe(
          "get_manufacturer_details"
        );

        expect(result.found).toBe(true);

        expect(result.manufacturer).toEqual({
          manufacturerId: activeManufacturerId,
          name: activeManufacturerName,
          isActive: true,
        });
      }
    );

    test(
      "Pharmacist retrieves real manufacturer details",
      async () => {
        const result = await getManufacturerDetails({
          role: "Pharmacist",
          manufacturerId: activeManufacturerId,
        });

        expect(result.found).toBe(true);

        expect(result.manufacturer.name).toBe(
          activeManufacturerName
        );

        expect(result.manufacturer.isActive)
          .toBe(true);
      }
    );

    test(
      "Customer cannot access manufacturer details",
      async () => {
        const spy = jest.spyOn(db, "execute");

        try {
          await expect(
            getManufacturerDetails({
              role: "Customer",
              manufacturerId: activeManufacturerId,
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
      "Unknown role is denied before database access",
      async () => {
        const spy = jest.spyOn(db, "execute");

        try {
          await expect(
            getManufacturerDetails({
              role: "Unknown",
              manufacturerId: activeManufacturerId,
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

    // ==========================================
    // VALIDATION
    // ==========================================

    test(
      "Invalid manufacturer IDs are rejected",
      async () => {
        const invalidIds = [
          0,
          -1,
          1.5,
          "3",
          null,
          undefined,
        ];

        const spy = jest.spyOn(db, "execute");

        try {
          for (const manufacturerId of invalidIds) {
            await expect(
              getManufacturerDetails({
                role: "Admin",
                manufacturerId,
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
      }
    );

    // ==========================================
    // DATABASE RESULTS
    // ==========================================

    test(
      "Nonexistent manufacturer returns safe result",
      async () => {
        const result = await getManufacturerDetails({
          role: "Admin",
          manufacturerId: missingManufacturerId,
        });

        expect(result).toEqual({
          tool: "get_manufacturer_details",
          found: false,
          manufacturer: null,
          note: "Manufacturer not found.",
        });
      }
    );

    test(
      "Inactive manufacturer status is preserved",
      async () => {
        const result = await getManufacturerDetails({
          role: "Pharmacist",
          manufacturerId: inactiveManufacturerId,
        });

        expect(result.found).toBe(true);

        expect(result.manufacturer).toEqual({
          manufacturerId: inactiveManufacturerId,
          name: inactiveManufacturerName,
          isActive: false,
        });
      }
    );

    test(
      "Only approved manufacturer fields are returned",
      async () => {
        const result = await getManufacturerDetails({
          role: "Admin",
          manufacturerId: activeManufacturerId,
        });

        expect(
          Object.keys(result.manufacturer).sort()
        ).toEqual([
          "manufacturerId",
          "name",
          "isActive",
        ].sort());

        expect(result.manufacturer)
          .not.toHaveProperty("created_at");

        expect(result.manufacturer)
          .not.toHaveProperty("medicineCount");

        expect(result.manufacturer)
          .not.toHaveProperty("stockQuantity");

        expect(result.manufacturer)
          .not.toHaveProperty("purchasePrice");
      }
    );

    // ==========================================
    // READ-ONLY SECURITY
    // ==========================================

    test(
      "Tool uses parameterized read-only SELECT",
      async () => {
        const spy = jest.spyOn(db, "execute");

        try {
          await getManufacturerDetails({
            role: "Admin",
            manufacturerId: activeManufacturerId,
          });

          expect(spy).toHaveBeenCalledTimes(1);

          const [sql, params] = spy.mock.calls[0];

          expect(sql.trim()).toMatch(/^SELECT\b/i);

          expect(sql).toMatch(
            /\bFROM manufacturers\b/i
          );

          expect(sql).toMatch(
            /\bWHERE manufacturer_id = \?/i
          );

          expect(sql).not.toMatch(
            /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i
          );

          expect(params).toEqual([
            activeManufacturerId,
          ]);
        } finally {
          spy.mockRestore();
        }
      }
    );

    test(
      "Tool does not claim stock availability",
      async () => {
        const result = await getManufacturerDetails({
          role: "Admin",
          manufacturerId: activeManufacturerId,
        });

        expect(result.note).toContain(
          "availability have not been verified"
        );

        expect(result.manufacturer)
          .not.toHaveProperty("stockQuantity");

        expect(result.manufacturer)
          .not.toHaveProperty("medicineCount");
      }
    );
  }
);
