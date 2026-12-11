
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "search_medicines";
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_SEARCH_LENGTH = 100;

function invalidArguments(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";
  return error;
}

async function searchMedicines({
  role,
  searchTerm,
  limit = DEFAULT_LIMIT,
} = {}) {
  // Authorization comes before any database operation.
  requireToolAllowed(role, TOOL_NAME);

  if (typeof searchTerm !== "string") {
    throw invalidArguments(
      "Medicine search term must be a string."
    );
  }

  const term = searchTerm.trim();

  if (!term || term.length > MAX_SEARCH_LENGTH) {
    throw invalidArguments(
      "Medicine search term must be 1 to 100 characters."
    );
  }

  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw invalidArguments(
      "Medicine search limit must be an integer from 1 to 50."
    );
  }

  // SELECT only. No stock or availability claims.
  // LOCATE treats % and _ as literal search characters.
  const sql = `
    SELECT
      m.medicine_id,
      m.name,
      mf.manufacturer_id,
      mf.name AS manufacturer,
      m.category,
      m.reorder_level,
      m.is_active AS medicine_is_active,
      mf.is_active AS manufacturer_is_active
    FROM medicines m
    INNER JOIN manufacturers mf
      ON m.manufacturer_id = mf.manufacturer_id
    WHERE LOCATE(LOWER(?), LOWER(m.name)) > 0
    ORDER BY
      m.name ASC,
      mf.name ASC,
      m.medicine_id ASC
    LIMIT ${limit + 1}
  `;

  // Fetch one extra row to determine whether more results exist.
  // Inline only the bounded, validated limit; other values remain bound.
  const [rows] = await db.execute(sql, [
    term,
  ]);

  const medicines = rows
    .slice(0, limit)
    .map((row) => ({
      medicineId: row.medicine_id,
      name: row.name,
      manufacturerId: row.manufacturer_id,
      manufacturer: row.manufacturer,
      category: row.category,
      reorderLevel: row.reorder_level,
      medicineIsActive:
        Number(row.medicine_is_active) === 1,
      manufacturerIsActive:
        Number(row.manufacturer_is_active) === 1,
    }));

  return {
    tool: TOOL_NAME,
    query: term,
    count: medicines.length,
    hasMore: rows.length > limit,
    medicines,
    note:
      "Medicine catalog data only. " +
      "Stock quantities and availability have not been verified.",
  };
}

module.exports = {
  searchMedicines,
};
