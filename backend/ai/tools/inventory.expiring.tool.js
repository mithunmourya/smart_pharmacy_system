
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_expiring_batches";

const DEFAULT_DAYS = 10;
const MAX_DAYS = 90;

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
      "Invalid expiring batches result."
    );
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    throw new Error(
      "Invalid expiring batches result."
    );
  }

  return number;
}

async function getExpiringBatches({
  role,
  withinDays = DEFAULT_DAYS,
  limit = DEFAULT_LIMIT,
} = {}) {

  // ==========================================
  // 1. ROLE AUTHORIZATION
  // ==========================================

  requireToolAllowed(role, TOOL_NAME);

  // ==========================================
  // 2. EXPIRY WINDOW VALIDATION
  // ==========================================

  if (
    !Number.isSafeInteger(withinDays) ||
    withinDays < 1 ||
    withinDays > MAX_DAYS
  ) {
    throw invalidArguments(
      "Expiry window must be an integer from 1 to 90 days."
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
  // 4. READ-ONLY DATABASE QUERY
  // ==========================================

  const sql = `
    SELECT
      m.medicine_id,
      m.name AS medicine_name,
      m.category,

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

      AND b.expiry_date <=
        DATE_ADD(
          CURDATE(),
          INTERVAL ? DAY
        )

    ORDER BY
      b.expiry_date ASC,
      m.name ASC,
      b.batch_id ASC

    LIMIT ${limit + 1}
  `;

  // Keep the validated expiry window bound. Only the bounded, validated
  // LIMIT integer is inlined to avoid LIMIT parameter type conflicts.
  // Fetch one extra row to determine hasMore.
  const [rows] = await db.execute(sql, [
    String(withinDays),
  ]);

  // ==========================================
  // 5. NORMALIZE DATABASE RESULTS
  // ==========================================

  const batches = rows
    .slice(0, limit)
    .map((row) => {

      const stockQuantity =
        safeNonNegativeInteger(
          row.stock_quantity
        );

      const daysToExpire =
        safeNonNegativeInteger(
          row.days_to_expire
        );

      // Reject inconsistent data instead of
      // giving Gemini an incorrect stock report.
      if (
        stockQuantity === 0 ||
        daysToExpire > withinDays
      ) {
        throw new Error(
          "Invalid expiring batches result."
        );
      }

      return {
        medicineId: row.medicine_id,
        medicineName: row.medicine_name,
        category: row.category,

        manufacturerId: row.manufacturer_id,
        manufacturerName: row.manufacturer_name,

        batchId: row.batch_id,
        batchNumber: row.batch_number,

        stockQuantity,
        expiryDate: row.expiry_date,
        daysToExpire,
      };
    });

  // ==========================================
  // 6. RETURN APPROVED TOOL RESPONSE
  // ==========================================

  return {
    tool: TOOL_NAME,

    expiryWindowDays: withinDays,

    count: batches.length,

    hasMore: rows.length > limit,

    batches,

    note:
      "Returns currently eligible batches expiring " +
      "between today and the selected expiry window, " +
      "inclusive. Only active medicines, active " +
      "manufacturers, and active batches with positive " +
      "stock are included. Quantities are per batch. " +
      "Results are limited and may not include every " +
      "matching batch. Purchase and selling prices " +
      "are excluded.",
  };
}

module.exports = {
  getExpiringBatches,
};
