
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_low_stock_medicines";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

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
      "Invalid low-stock result."
    );
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    throw new Error(
      "Invalid low-stock result."
    );
  }

  return number;
}

async function getLowStockMedicines({
  role,
  limit = DEFAULT_LIMIT,
} = {}) {

  // ==========================================
  // 1. ROLE AUTHORIZATION
  // ==========================================

  requireToolAllowed(role, TOOL_NAME);

  // ==========================================
  // 2. LIMIT VALIDATION
  // ==========================================

  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw invalidArguments(
      "Low-stock limit must be an integer from 1 to 50."
    );
  }

  // ==========================================
  // 3. READ-ONLY LOW-STOCK QUERY
  // ==========================================

  // Reuse the pharmacy's existing low_stock_view.
  // Its business rules determine eligible stock.
  //
  // Zero-stock medicines appear first.
  // A unique ID makes the ordering deterministic.

  const sql = `
    SELECT
      medicine_id,
      medicine_name,
      manufacturer_id,
      manufacturer_name,
      category,
      reorder_level,
      available_stock

    FROM low_stock_view

    ORDER BY
      available_stock ASC,
      medicine_name ASC,
      medicine_id ASC

    LIMIT ?
  `;

  // Fetch one additional row to determine hasMore.
  // String LIMIT parameter matches the working
  // prepared-statement approach in this project.

  const [rows] = await db.execute(sql, [
    String(limit + 1),
  ]);

  // ==========================================
  // 4. NORMALIZE RESULTS
  // ==========================================

  const medicines = rows
    .slice(0, limit)
    .map((row) => {

      const availableStock =
        safeNonNegativeInteger(
          row.available_stock
        );

      const reorderLevel =
        safeNonNegativeInteger(
          row.reorder_level
        );

      // Every row returned by low_stock_view
      // should satisfy this condition.
      if (availableStock > reorderLevel) {
        throw new Error(
          "Invalid low-stock result."
        );
      }

      // Numeric comparison prevents the
      // string "0" severity classification bug.
      const severity =
        availableStock === 0
          ? "Critical"
          : "Warning";

      // Units below the configured reorder level.
      // This is a threshold gap, not a purchase order.
      const shortageUnits =
        reorderLevel - availableStock;

      return {
        medicineId: row.medicine_id,
        medicineName: row.medicine_name,

        manufacturerId:
          row.manufacturer_id,

        manufacturerName:
          row.manufacturer_name,

        category: row.category,

        reorderLevel,
        availableStock,
        shortageUnits,
        severity,
      };
    });

  // ==========================================
  // 5. RETURN APPROVED TOOL RESPONSE
  // ==========================================

  return {
    tool: TOOL_NAME,

    count: medicines.length,

    hasMore: rows.length > limit,

    medicines,

    note:
      "Low-stock medicines are identified using " +
      "the pharmacy's low_stock_view. " +
      "Available stock is compared with the " +
      "configured reorder level. Zero stock is " +
      "Critical; positive stock at or below " +
      "reorder level is Warning. Shortage units " +
      "represent the gap to the reorder level, " +
      "not a recommended purchase quantity. " +
      "Results are limited and may not include " +
      "all low-stock medicines.",
  };
}

module.exports = {
  getLowStockMedicines,
};
