
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "search_manufacturer_medicines";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_SEARCH_LENGTH = 100;

function invalidArguments(message) {
  const error = new Error(message);

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

async function searchManufacturerMedicines({
  role,
  manufacturerName,
  limit = DEFAULT_LIMIT,
} = {}) {
  // 1. Authorization before any database access.
  requireToolAllowed(role, TOOL_NAME);

  // 2. Validate manufacturer search input.
  if (typeof manufacturerName !== "string") {
    throw invalidArguments(
      "Manufacturer name must be a string."
    );
  }

  const searchTerm = manufacturerName.trim();

  if (
    searchTerm.length === 0 ||
    searchTerm.length > MAX_SEARCH_LENGTH
  ) {
    throw invalidArguments(
      "Manufacturer name must contain 1 to 100 characters."
    );
  }

  // 3. Validate result limit.
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw invalidArguments(
      "Result limit must be an integer from 1 to 50."
    );
  }

  // 4. Read-only, parameterized manufacturer search.
  // LOCATE treats % and _ as literal characters.
  const sql = `
    SELECT
      m.medicine_id,
      m.name AS medicine_name,
      m.category,
      m.reorder_level,
      m.is_active AS medicine_is_active,

      mf.manufacturer_id,
      mf.name AS manufacturer_name,
      mf.is_active AS manufacturer_is_active

    FROM manufacturers mf

    INNER JOIN medicines m
      ON m.manufacturer_id = mf.manufacturer_id

    WHERE LOCATE(
      LOWER(?),
      LOWER(mf.name)
    ) > 0

    ORDER BY
      mf.name ASC,
      m.name ASC,
      m.medicine_id ASC

    LIMIT ?
  `;

  // Fetch one extra row to detect additional results.
  // String avoids the prepared LIMIT parameter issue
  // discovered during the medicine search integration test.
  const [rows] = await db.execute(sql, [
    searchTerm,
    String(limit + 1),
  ]);

  // 5. Return only approved catalog fields.
  const medicines = rows
    .slice(0, limit)
    .map((row) => ({
      medicineId: row.medicine_id,
      medicineName: row.medicine_name,
      category: row.category,
      reorderLevel: row.reorder_level,

      manufacturerId: row.manufacturer_id,
      manufacturerName: row.manufacturer_name,

      medicineIsActive:
        Number(row.medicine_is_active) === 1,

      manufacturerIsActive:
        Number(row.manufacturer_is_active) === 1,
    }));

  return {
    tool: TOOL_NAME,
    query: searchTerm,
    count: medicines.length,
    hasMore: rows.length > limit,
    medicines,

    note:
      "Manufacturer and medicine catalog information only. " +
      "Actual stock quantities, batch expiry and " +
      "medicine availability have not been verified.",
  };
}

module.exports = {
  searchManufacturerMedicines,
};
