
"use strict";

jest.mock(
  "../../../models/manufacturer.model",
  () => ({
    getManufacturerById: jest.fn(),
  })
);

const manufacturerModel = require(
  "../../../models/manufacturer.model"
);

const {
  getManufacturerDetails,
} = require(
  "../../../ai/tools/manufacturer.details.tool"
);

const sampleManufacturer = {
  manufacturer_id: 3,
  name: "Demo Health Labs",
  is_active: 1,
  created_at: "2026-10-17",
  internal_secret: "must-not-return",
};

describe("Phase 5 - Manufacturer Details Tool", () => {
  beforeEach(() => {
    jest.clearAllMocks();

    manufacturerModel.getManufacturerById
      .mockResolvedValue(sampleManufacturer);
  });

  test("Admin can retrieve manufacturer details", async () => {
    const result = await getManufacturerDetails({
      role: "Admin",
      manufacturerId: 3,
    });

    expect(result.tool).toBe(
      "get_manufacturer_details"
    );

    expect(result.found).toBe(true);

    expect(result.manufacturer.name)
      .toBe("Demo Health Labs");

    expect(
      manufacturerModel.getManufacturerById
    ).toHaveBeenCalledWith(3);
  });

  test("Pharmacist can retrieve manufacturer details", async () => {
    const result = await getManufacturerDetails({
      role: "Pharmacist",
      manufacturerId: 3,
    });

    expect(result.found).toBe(true);

    expect(
      manufacturerModel.getManufacturerById
    ).toHaveBeenCalledTimes(1);
  });

  test("Customer is denied access", async () => {
    await expect(
      getManufacturerDetails({
        role: "Customer",
        manufacturerId: 3,
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });

    expect(
      manufacturerModel.getManufacturerById
    ).not.toHaveBeenCalled();
  });

  test.each([
    "admin",
    "PHARMACIST",
    "Unknown",
    undefined,
    null,
  ])("Invalid role %s is denied", async (role) => {
    await expect(
      getManufacturerDetails({
        role,
        manufacturerId: 3,
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "AI_TOOL_FORBIDDEN",
    });

    expect(
      manufacturerModel.getManufacturerById
    ).not.toHaveBeenCalled();
  });

  test.each([
    0,
    -1,
    1.5,
    "3",
    null,
    undefined,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])("Invalid manufacturer ID %s is rejected", async (manufacturerId) => {
    await expect(
      getManufacturerDetails({
        role: "Admin",
        manufacturerId,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "AI_TOOL_INVALID_ARGUMENTS",
    });

    expect(
      manufacturerModel.getManufacturerById
    ).not.toHaveBeenCalled();
  });

  test("Valid positive ID is passed to the model", async () => {
    await getManufacturerDetails({
      role: "Admin",
      manufacturerId: 15,
    });

    expect(
      manufacturerModel.getManufacturerById
    ).toHaveBeenCalledWith(15);
  });

  test("Missing manufacturer returns safe result", async () => {
    manufacturerModel.getManufacturerById
      .mockResolvedValue(undefined);

    const result = await getManufacturerDetails({
      role: "Admin",
      manufacturerId: 999999,
    });

    expect(result).toEqual({
      tool: "get_manufacturer_details",
      found: false,
      manufacturer: null,
      note: "Manufacturer not found.",
    });
  });

  test("Only approved manufacturer fields are returned", async () => {
    const result = await getManufacturerDetails({
      role: "Admin",
      manufacturerId: 3,
    });

    expect(result.manufacturer).toEqual({
      manufacturerId: 3,
      name: "Demo Health Labs",
      isActive: true,
    });

    expect(result.manufacturer)
      .not.toHaveProperty("created_at");

    expect(result.manufacturer)
      .not.toHaveProperty("internal_secret");

    expect(result.manufacturer)
      .not.toHaveProperty("stockQuantity");
  });

  test("Inactive manufacturer status is preserved", async () => {
    manufacturerModel.getManufacturerById
      .mockResolvedValue({
        ...sampleManufacturer,
        is_active: 0,
      });

    const result = await getManufacturerDetails({
      role: "Pharmacist",
      manufacturerId: 3,
    });

    expect(result.found).toBe(true);

    expect(result.manufacturer.isActive)
      .toBe(false);
  });

  test("Numeric active status is normalized to boolean", async () => {
    const result = await getManufacturerDetails({
      role: "Admin",
      manufacturerId: 3,
    });

    expect(result.manufacturer.isActive)
      .toBe(true);

    expect(
      typeof result.manufacturer.isActive
    ).toBe("boolean");
  });

  test("Does not claim medicine stock availability", async () => {
    const result = await getManufacturerDetails({
      role: "Admin",
      manufacturerId: 3,
    });

    expect(result.note).toContain(
      "availability have not been verified"
    );

    expect(result.manufacturer)
      .not.toHaveProperty("stockQuantity");

    expect(result.manufacturer)
      .not.toHaveProperty("medicineCount");
  });

  test("Database errors propagate to the caller", async () => {
    manufacturerModel.getManufacturerById
      .mockRejectedValue(
        new Error("Database unavailable")
      );

    await expect(
      getManufacturerDetails({
        role: "Admin",
        manufacturerId: 3,
      })
    ).rejects.toThrow(
      "Database unavailable"
    );
  });
});
