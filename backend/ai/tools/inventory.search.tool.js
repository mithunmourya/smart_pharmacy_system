
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "search_inventory";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_SEARCH_LENGTH = 100;

function invalidArguments(message) {
  const error = new Error(message);

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

function safeNonNegativeInteger(value) {
  const validType =
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint";

  if (
    !validType ||
    (
      typeof value === "string" &&
      !/^\d+$/.test(value)
    )
  ) {
    throw new Error(
      "Invalid inventory search result."
    );
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    throw new Error(
      "Invalid inventory search result."
    );
  }

  return number;
}

async function searchInventory({
  role,
  searchTerm,
  limit = DEFAULT_LIMIT,
} = {}) {

  // ==========================================
  // 1. ROLE AUTHORIZATION
  // ==========================================

  requireToolAllowed(role, TOOL_NAME);

  // ==========================================
  // 2. SEARCH VALIDATION
  // ==========================================

  if (typeof searchTerm !== "string") {
    throw invalidArguments(
      "Inventory search term must be a string."
    );
  }

  const term = searchTerm.trim();

  if (
    term.length === 0 ||
    term.length > MAX_SEARCH_LENGTH
  ) {
    throw invalidArguments(
      "Inventory search term must contain 1 to 100 characters."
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
      "Inventory search limit must be an integer from 1 to 50."
    );
  }

  // ==========================================
  // 4. READ-ONLY INVENTORY QUERY
  // ==========================================

  const sql = `
    SELECT
      m.medicine_id,
      m.name AS medicine_name,
      m.category,
      m.reorder_level,

      mf.manufacturer_id,
      mf.name AS manufacturer_name,

      b.batch_id,
      b.batch_number,
      b.stock_quantity,

      DATE_FORMAT(
        b.expiry_date,
        '%Y-%m-%d'
      ) AS expiry_date,

      DATEDIFF(
        b.expiry_date,
        CURDATE()
      ) AS days_to_expire

    FROM medicine_batches b

    INNER JOIN medicines m
      ON b.medicine_id = m.medicine_id

    INNER JOIN manufacturers mf
      ON m.manufacturer_id = mf.manufacturer_id

    WHERE
      b.is_active = 1
      AND m.is_active = 1
      AND mf.is_active = 1
      AND b.stock_quantity > 0
      AND b.expiry_date >= CURDATE()

      AND (
        LOCATE(LOWER(?), LOWER(m.name)) > 0
        OR LOCATE(LOWER(?), LOWER(mf.name)) > 0
        OR LOCATE(LOWER(?), LOWER(b.batch_number)) > 0
      )

    ORDER BY
      m.name ASC,
      mf.name ASC,
      b.expiry_date ASC,
      b.batch_id ASC

    LIMIT ${limit + 1}
  `;

  // The LIMIT value is safe to inline because it is strictly
  // validated as an integer from 1 to 50 above. This avoids
  // MySQL/TiDB prepared-statement parameter type conflicts for LIMIT.
  // Search terms remain bound parameters, never interpolated into SQL.
  // Fetch one extra row to detect whether more matches exist.
  const [rows] = await db.execute(sql, [
    term,
    term,
    term,
  ]);

  // ==========================================
  // 5. NORMALIZE DATABASE RESULTS
  // ==========================================

  const inventory = rows
    .slice(0, limit)
    .map((row) => ({
      medicineId: row.medicine_id,
      medicineName: row.medicine_name,
      category: row.category,

      reorderLevel:
        safeNonNegativeInteger(row.reorder_level),

      manufacturerId: row.manufacturer_id,
      manufacturerName: row.manufacturer_name,

      batchId: row.batch_id,
      batchNumber: row.batch_number,

      stockQuantity:
        safeNonNegativeInteger(row.stock_quantity),

      expiryDate: row.expiry_date,

      daysToExpire:
        safeNonNegativeInteger(row.days_to_expire),
    }));

  // ==========================================
  // 6. RETURN SAFE TOOL RESPONSE
  // ==========================================

  return {
    tool: TOOL_NAME,

    query: term,

    count: inventory.length,

    hasMore: rows.length > limit,

    inventory,

    note:
      "Results contain individual eligible batches. " +
      "Only active medicines, active manufacturers, " +
      "and active batches with positive stock and " +
      "expiry dates on or after the database's " +
      "current date are included. " +
      "Stock quantities are per batch, not " +
      "medicine-level totals.",
  };
}

module.exports = {
  searchInventory,
};
