
"use strict";

const db = require("../../../config/db");

const {
  getMedicineDetails,
} = require("../../../ai/tools/medicine.details.tool");

describe("Phase 5 - Medicine Details Integration", () => {
  const runId =
    `AI-DETAILS-${process.pid}-${Date.now()}`;

  let databaseVerified = false;
  let manufacturerId = null;
  let activeMedicineId = null;
  let inactiveMedicineId = null;

  const medicineIds = [];

  const manufacturerName =
    `AI Details Manufacturer ${runId}`;

  const activeMedicineName =
    `AI Details Active ${runId}`;

  const inactiveMedicineName =
    `AI Details Inactive ${runId}`;

  beforeAll(async () => {
    // Verify the actual connected database.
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

    // Create temporary manufacturer.
    const [manufacturerResult] = await db.execute(
      "INSERT INTO manufacturers (name) VALUES (?)",
      [manufacturerName]
    );

    manufacturerId = manufacturerResult.insertId;

    // Create active medicine.
    const [activeResult] = await db.execute(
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
        activeMedicineName,
        "Tablet",
        15,
        1,
      ]
    );

    activeMedicineId = activeResult.insertId;
    medicineIds.push(activeMedicineId);

    // Create inactive medicine.
    const [inactiveResult] = await db.execute(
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
        inactiveMedicineName,
        "Capsule",
        10,
        0,
      ]
    );

    inactiveMedicineId = inactiveResult.insertId;
    medicineIds.push(inactiveMedicineId);
  });

  afterAll(async () => {
    try {
      // Never clean up unless database safety
      // was successfully verified.
      if (databaseVerified) {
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
      }
    } finally {
      await db.end();
    }
  });

  test("Admin retrieves medicine details", async () => {
    const result = await getMedicineDetails({
      role: "Admin",
      medicineId: activeMedicineId,
    });

    expect(result.tool).toBe(
      "get_medicine_details"
    );

    expect(result.found).toBe(true);

    expect(result.medicine).toMatchObject({
      medicineId: activeMedicineId,
      name: activeMedicineName,
      manufacturerId,
      manufacturer: manufacturerName,
      category: "Tablet",
      reorderLevel: 15,
      medicineIsActive: true,
      manufacturerIsActive: true,
    });
  });

  test("Pharmacist retrieves medicine details", async () => {
    const result = await getMedicineDetails({
      role: "Pharmacist",
      medicineId: activeMedicineId,
    });

    expect(result.found).toBe(true);

    expect(result.medicine.name).toBe(
      activeMedicineName
    );
  });

  test("Customer cannot retrieve internal medicine details", async () => {
    const spy = jest.spyOn(db, "execute");

    try {
      await expect(
        getMedicineDetails({
          role: "Customer",
          medicineId: activeMedicineId,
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
    await expect(
      getMedicineDetails({
        role: "Unknown",
        medicineId: activeMedicineId,
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });
  });

  test("Invalid medicine ID is rejected", async () => {
    await expect(
      getMedicineDetails({
        role: "Admin",
        medicineId: -1,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });
  });

  test("Nonexistent medicine returns safe not-found result", async () => {
    // ID 0 is invalid, so use a positive ID
    // well outside our temporary fixtures.
    const missingId = 2147483647;

    const result = await getMedicineDetails({
      role: "Admin",
      medicineId: missingId,
    });

    expect(result).toMatchObject({
      tool: "get_medicine_details",
      found: false,
      medicine: null,
      note: "Medicine not found.",
    });
  });

  test("Inactive medicine status is preserved", async () => {
    const result = await getMedicineDetails({
      role: "Pharmacist",
      medicineId: inactiveMedicineId,
    });

    expect(result.found).toBe(true);

    expect(
      result.medicine.medicineIsActive
    ).toBe(false);

    expect(
      result.medicine.manufacturerIsActive
    ).toBe(true);
  });

  test("Inactive manufacturer status is preserved", async () => {
    await db.execute(
      `UPDATE manufacturers
       SET is_active = 0
       WHERE manufacturer_id = ?`,
      [manufacturerId]
    );

    try {
      const result = await getMedicineDetails({
        role: "Admin",
        medicineId: activeMedicineId,
      });

      expect(result.found).toBe(true);

      expect(
        result.medicine.medicineIsActive
      ).toBe(true);

      expect(
        result.medicine.manufacturerIsActive
      ).toBe(false);
    } finally {
      // Restore fixture state even if the assertion fails.
      await db.execute(
        `UPDATE manufacturers
         SET is_active = 1
         WHERE manufacturer_id = ?`,
        [manufacturerId]
      );
    }
  });

  test("Only approved catalog fields are returned", async () => {
    const result = await getMedicineDetails({
      role: "Admin",
      medicineId: activeMedicineId,
    });

    expect(Object.keys(result.medicine).sort()).toEqual(
      [
        "medicineId",
        "name",
        "manufacturerId",
        "manufacturer",
        "category",
        "reorderLevel",
        "medicineIsActive",
        "manufacturerIsActive",
      ].sort()
    );

    expect(result.medicine)
      .not.toHaveProperty("stockQuantity");

    expect(result.medicine)
      .not.toHaveProperty("purchasePrice");

    expect(result.note).toContain(
      "availability have not been verified"
    );
  });
});
