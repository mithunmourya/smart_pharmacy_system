
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "search_public_medicines";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_SEARCH_LENGTH = 100;

function invalidArguments(message) {
  const error = new Error(message);

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

async function searchPublicMedicines({
  role,
  searchTerm,
  limit = DEFAULT_LIMIT,
} = {}) {

  // ==========================================
  // 1. ROLE AUTHORIZATION
  // ==========================================

  // Only the Customer role is allowed by
  // the Phase 5 tool-permissions matrix.
  requireToolAllowed(role, TOOL_NAME);

  // ==========================================
  // 2. SEARCH TERM VALIDATION
  // ==========================================

  if (typeof searchTerm !== "string") {
    throw invalidArguments(
      "Medicine search term must be a string."
    );
  }

  const term = searchTerm.trim();

  if (
    term.length === 0 ||
    term.length > MAX_SEARCH_LENGTH
  ) {
    throw invalidArguments(
      "Medicine search term must contain 1 to 100 characters."
    );
  }

  // ==========================================
  // 3. RESULT LIMIT VALIDATION
  // ==========================================

  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw invalidArguments(
      "Result limit must be an integer from 1 to 50."
    );
  }

  // ==========================================
  // 4. READ-ONLY PUBLIC CATALOG QUERY
  // ==========================================

  const sql = `
    SELECT
      m.name AS medicine_name,
      m.category,
      mf.name AS manufacturer_name

    FROM medicines m

    INNER JOIN manufacturers mf
      ON m.manufacturer_id = mf.manufacturer_id

    WHERE
      m.is_active = 1
      AND mf.is_active = 1

      AND LOCATE(
        LOWER(?),
        LOWER(m.name)
      ) > 0

    ORDER BY
      m.name ASC,
      mf.name ASC,
      m.medicine_id ASC

    LIMIT ?
  `;

  // Fetch one additional row to detect
  // whether more matches exist.
  const [rows] = await db.execute(sql, [
    term,
    String(limit + 1),
  ]);

  if (!Array.isArray(rows)) {
    throw new Error(
      "Invalid public medicine search result."
    );
  }

  // ==========================================
  // 5. RETURN ONLY PUBLIC-SAFE FIELDS
  // ==========================================

  const medicines = rows
    .slice(0, limit)
    .map((row) => {

      if (
        !row ||
        typeof row.medicine_name !== "string" ||
        typeof row.category !== "string" ||
        typeof row.manufacturer_name !== "string"
      ) {
        throw new Error(
          "Invalid public medicine search result."
        );
      }

      return {
        medicineName: row.medicine_name,
        category: row.category,
        manufacturerName: row.manufacturer_name,
      };
    });

  // ==========================================
  // 6. SAFE RESPONSE
  // ==========================================

  return {
    tool: TOOL_NAME,

    query: term,

    count: medicines.length,

    hasMore: rows.length > limit,

    medicines,

    note:
      medicines.length === 0
        ? "No matching active catalog medicines found. " +
          "This does not establish whether another " +
          "medicine or alternative is available."
        : "These medicines are listed in the active " +
          "pharmacy catalog. Catalog listing does " +
          "not confirm current stock availability. " +
          "Use check_public_availability to verify " +
          "current availability. Internal stock " +
          "quantities, batch details and prices " +
          "are not provided.",
  };
}

module.exports = {
  searchPublicMedicines,
};
