
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_medicine_batches";
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function invalidArguments(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";
  return error;
}

function safeInteger(value, allowNegative = false) {
  const validType =
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint";

  if (
    !validType ||
    (typeof value === "string" &&
      !/^-?\d+$/.test(value))
  ) {
    throw new Error("Invalid medicine batches result.");
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    (!allowNegative && number < 0)
  ) {
    throw new Error("Invalid medicine batches result.");
  }

  return number;
}

async function getMedicineBatches({
  role,
  medicineId,
  limit = DEFAULT_LIMIT,
} = {}) {
  // 1. Check authorization before SQL.
  requireToolAllowed(role, TOOL_NAME);

  // 2. Validate the medicine ID.
  if (
    !Number.isSafeInteger(medicineId) ||
    medicineId <= 0
  ) {
    throw invalidArguments(
      "Medicine ID must be a positive safe integer."
    );
  }

  // 3. Bound the returned batch list.
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw invalidArguments(
      "Batch limit must be an integer from 1 to 50."
    );
  }

  // 4. Read-only, parameterized query.
  // LEFT JOIN allows medicines with no batches
  // to return a valid, empty batch list.
  const sql = `
    SELECT
      m.medicine_id,
      m.name AS medicine_name,
      m.is_active AS medicine_is_active,

      mf.manufacturer_id,
      mf.name AS manufacturer_name,
      mf.is_active AS manufacturer_is_active,

      b.batch_id,
      b.batch_number,
      b.stock_quantity,
      b.is_active AS batch_is_active,

      DATE_FORMAT(
        b.expiry_date,
        '%Y-%m-%d'
      ) AS expiry_date,

      DATEDIFF(
        b.expiry_date,
        CURDATE()
      ) AS days_to_expire,

      CASE
        WHEN b.batch_id IS NOT NULL
          AND m.is_active = 1
          AND mf.is_active = 1
          AND b.is_active = 1
          AND b.stock_quantity > 0
          AND b.expiry_date >= CURDATE()
        THEN 1
        ELSE 0
      END AS is_available

    FROM medicines m

    INNER JOIN manufacturers mf
      ON m.manufacturer_id = mf.manufacturer_id

    LEFT JOIN medicine_batches b
      ON b.medicine_id = m.medicine_id

    WHERE m.medicine_id = ?

    ORDER BY
      b.expiry_date ASC,
      b.batch_id ASC

    LIMIT ?
  `;

  // Fetch one extra row for hasMore.
  const [rows] = await db.execute(sql, [
    medicineId,
    String(limit + 1),
  ]);

  // 5. Distinguish missing medicine from no batches.
  if (rows.length === 0) {
    return {
      tool: TOOL_NAME,
      found: false,
      medicine: null,
      count: 0,
      hasMore: false,
      batches: [],
      note: "Medicine not found.",
    };
  }

  const first = rows[0];

  const medicine = {
    medicineId: first.medicine_id,
    medicineName: first.medicine_name,

    medicineIsActive:
      Number(first.medicine_is_active) === 1,

    manufacturerId: first.manufacturer_id,
    manufacturerName: first.manufacturer_name,

    manufacturerIsActive:
      Number(first.manufacturer_is_active) === 1,
  };

  // 6. Return approved batch fields only.
  const batches = rows
    .slice(0, limit)
    .filter((row) => row.batch_id !== null)
    .map((row) => ({
      batchId: row.batch_id,
      batchNumber: row.batch_number,

      stockQuantity:
        safeInteger(row.stock_quantity),

      expiryDate: row.expiry_date,

      // Negative values represent expired batches.
      daysToExpire:
        safeInteger(row.days_to_expire, true),

      isActive:
        Number(row.batch_is_active) === 1,

      // Calculated in MySQL using its current date.
      isAvailable:
        Number(row.is_available) === 1,
    }));

  return {
    tool: TOOL_NAME,
    found: true,
    medicine,
    count: batches.length,
    hasMore: rows.length > limit,
    batches,

    note:
      "Includes active, inactive, expired, and " +
      "zero-stock batches. isAvailable is true " +
      "only when the medicine, manufacturer, and " +
      "batch are active, stock is positive, and " +
      "expiry is on or after the database's " +
      "current date. Quantities are per batch. " +
      "Purchase and selling prices are excluded.",
  };
}

module.exports = {
  getMedicineBatches,
};
