
"use strict";

const manufacturerModel = require(
  "../../models/manufacturer.model"
);

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_manufacturer_details";

function invalidArguments(message) {
  const error = new Error(message);

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

async function getManufacturerDetails({
  role,
  manufacturerId,
} = {}) {
  // 1. Verify role before database access.
  requireToolAllowed(role, TOOL_NAME);

  // 2. Validate the manufacturer ID.
  if (
    !Number.isSafeInteger(manufacturerId) ||
    manufacturerId <= 0
  ) {
    throw invalidArguments(
      "Manufacturer ID must be a positive safe integer."
    );
  }

  // 3. Reuse the existing read-only model.
  const manufacturer =
    await manufacturerModel.getManufacturerById(
      manufacturerId
    );

  // 4. Handle missing manufacturers safely.
  if (!manufacturer) {
    return {
      tool: TOOL_NAME,
      found: false,
      manufacturer: null,
      note: "Manufacturer not found.",
    };
  }

  // 5. Return only approved catalog information.
  return {
    tool: TOOL_NAME,
    found: true,

    manufacturer: {
      manufacturerId:
        manufacturer.manufacturer_id,

      name: manufacturer.name,

      isActive:
        Number(manufacturer.is_active) === 1,
    },

    note:
      "Manufacturer catalog information only. " +
      "Associated medicines, stock quantities, " +
      "and medicine availability have not been verified.",
  };
}

module.exports = {
  getManufacturerDetails,
};
