
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "list_manufacturers";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function invalidArguments(message) {
  const error = new Error(message);

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

async function listManufacturers({
  role,
  limit = DEFAULT_LIMIT,
} = {}) {
  // Authorization must happen before database access.
  requireToolAllowed(role, TOOL_NAME);

  // Validate result limit.
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw invalidArguments(
      "Manufacturer list limit must be an integer from 1 to 50."
    );
  }

  // Read-only query with deterministic ordering.
  // Fetch one extra row to detect more results.
  const sql = `
    SELECT
      manufacturer_id,
      name,
      is_active
    FROM manufacturers
    ORDER BY
      name ASC,
      manufacturer_id ASC
    LIMIT ${limit + 1}
  `;

  // Inline only the bounded, validated integer to avoid LIMIT binding conflicts.
  const [rows] = await db.execute(sql, []);

  const manufacturers = rows
    .slice(0, limit)
    .map((row) => ({
      manufacturerId: row.manufacturer_id,
      name: row.name,
      isActive: Number(row.is_active) === 1,
    }));

  return {
    tool: TOOL_NAME,
    count: manufacturers.length,
    hasMore: rows.length > limit,
    manufacturers,

    note:
      "Manufacturer catalog information only. " +
      "Medicine associations, inventory quantities, " +
      "and stock availability have not been verified.",
  };
}

module.exports = {
  listManufacturers,
};
