
"use strict";

jest.mock("../../../models/medicine.model", () => ({
  getMedicineById: jest.fn(),
}));

const medicineModel = require(
  "../../../models/medicine.model"
);

const {
  getMedicineDetails,
} = require(
  "../../../ai/tools/medicine.details.tool"
);

const sampleMedicine = {
  medicine_id: 5,
  name: "Demo Capsule B",
  manufacturer_id: 3,
  manufacturer: "Demo Health Labs",
  category: "Capsule",
  reorder_level: 15,
  medicine_is_active: 1,
  manufacturer_is_active: 1,
  created_at: "2026-10-17",
  internal_secret: "must-not-return",
};

describe("Phase 5 - Medicine Details Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    medicineModel.getMedicineById
      .mockResolvedValue(sampleMedicine);
  });

  test("Admin can retrieve medicine details", async () => {
    const result = await getMedicineDetails({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.found).toBe(true);
    expect(result.medicine.name)
      .toBe("Demo Capsule B");

    expect(
      medicineModel.getMedicineById
    ).toHaveBeenCalledWith(5);
  });

  test("Pharmacist can retrieve medicine details", async () => {
    const result = await getMedicineDetails({
      role: "Pharmacist",
      medicineId: 5,
    });

    expect(result.found).toBe(true);
    expect(
      medicineModel.getMedicineById
    ).toHaveBeenCalledTimes(1);
  });

  test("Customer is denied access", async () => {
    await expect(
      getMedicineDetails({
        role: "Customer",
        medicineId: 5,
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });

    expect(
      medicineModel.getMedicineById
    ).not.toHaveBeenCalled();
  });

  test.each([
    "admin",
    "Unknown",
    undefined,
  ])("Invalid role %s is denied", async (role) => {
    await expect(
      getMedicineDetails({
        role,
        medicineId: 5,
      })
    ).rejects.toMatchObject({
      status: 403,
    });

    expect(
      medicineModel.getMedicineById
    ).not.toHaveBeenCalled();
  });

  test.each([
    0,
    -1,
    1.5,
    "5",
    null,
    undefined,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])("Invalid medicine ID %s is rejected", async (medicineId) => {
    await expect(
      getMedicineDetails({
        role: "Admin",
        medicineId,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(
      medicineModel.getMedicineById
    ).not.toHaveBeenCalled();
  });

  test("Medicine not found returns a safe result", async () => {
    medicineModel.getMedicineById
      .mockResolvedValue(undefined);

    const result = await getMedicineDetails({
      role: "Admin",
      medicineId: 999999,
    });

    expect(result).toEqual({
      tool: "get_medicine_details",
      found: false,
      medicine: null,
      note: "Medicine not found.",
    });
  });

  test("Only approved medicine fields are returned", async () => {
    const result = await getMedicineDetails({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.medicine).toEqual({
      medicineId: 5,
      name: "Demo Capsule B",
      manufacturerId: 3,
      manufacturer: "Demo Health Labs",
      category: "Capsule",
      reorderLevel: 15,
      medicineIsActive: true,
      manufacturerIsActive: true,
    });

    expect(result.medicine)
      .not.toHaveProperty("created_at");

    expect(result.medicine)
      .not.toHaveProperty("internal_secret");
  });

  test("Inactive medicine and manufacturer flags are preserved", async () => {
    medicineModel.getMedicineById
      .mockResolvedValue({
        ...sampleMedicine,
        medicine_is_active: 0,
        manufacturer_is_active: 0,
      });

    const result = await getMedicineDetails({
      role: "Pharmacist",
      medicineId: 5,
    });

    expect(
      result.medicine.medicineIsActive
    ).toBe(false);

    expect(
      result.medicine.manufacturerIsActive
    ).toBe(false);
  });

  test("Does not claim live medicine availability", async () => {
    const result = await getMedicineDetails({
      role: "Admin",
      medicineId: 5,
    });

    expect(result.note).toContain(
      "availability have not been verified"
    );

    expect(result.medicine)
      .not.toHaveProperty("stockQuantity");
  });

  test("Database errors are propagated", async () => {
    medicineModel.getMedicineById
      .mockRejectedValue(
        new Error("Database unavailable")
      );

    await expect(
      getMedicineDetails({
        role: "Admin",
        medicineId: 5,
      })
    ).rejects.toThrow(
      "Database unavailable"
    );
  });
});
