
"use strict";

const medicineModel = require(
  "../../models/medicine.model"
);

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_medicine_details";

function invalidArguments(message) {
  const error = new Error(message);

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

async function getMedicineDetails({
  role,
  medicineId,
} = {}) {
  // Check authorization before accessing the database.
  requireToolAllowed(role, TOOL_NAME);

  // Only valid positive safe-integer IDs are accepted.
  if (
    !Number.isSafeInteger(medicineId) ||
    medicineId <= 0
  ) {
    throw invalidArguments(
      "Medicine ID must be a positive safe integer."
    );
  }

  // Reuse the existing read-only medicine model.
  const medicine =
    await medicineModel.getMedicineById(
      medicineId
    );

  if (!medicine) {
    return {
      tool: TOOL_NAME,
      found: false,
      medicine: null,
      note: "Medicine not found.",
    };
  }

  // Return an explicitly approved subset of fields.
  return {
    tool: TOOL_NAME,
    found: true,

    medicine: {
      medicineId: medicine.medicine_id,
      name: medicine.name,
      manufacturerId: medicine.manufacturer_id,
      manufacturer: medicine.manufacturer,
      category: medicine.category,
      reorderLevel: medicine.reorder_level,

      medicineIsActive:
        Number(medicine.medicine_is_active) === 1,

      manufacturerIsActive:
        Number(medicine.manufacturer_is_active) === 1,
    },

    note:
      "Medicine catalog information only. " +
      "Stock quantities, expiry dates and " +
      "medicine availability have not been verified.",
  };
}

module.exports = {
  getMedicineDetails,
};
