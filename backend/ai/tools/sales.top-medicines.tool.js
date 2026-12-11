
"use strict";

// Phase 7 - Admin Top-Selling Medicines Analytics
//
// Read-only SQL aggregation.
// Admin access only.
// Supports ranking by quantity or gross revenue.
// Does not expose customer identities or stock details.

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_top_selling_medicines";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 366;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 20;

function invalidArguments() {
  const error = new Error(
    "Invalid top-selling medicines arguments."
  );

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

function invalidResult() {
  const error = new Error(
    "Invalid top-selling medicines result."
  );

  error.status = 503;
  error.code = "AI_TOOL_INVALID_RESULT";

  return error;
}

function parseUtcDate(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    throw invalidArguments();
  }

  const timestamp = Date.parse(
    `${value}T00:00:00.000Z`
  );

  if (
    !Number.isFinite(timestamp) ||
    timestamp < 0 ||
    new Date(timestamp).toISOString().slice(0, 10) !== value
  ) {
    throw invalidArguments();
  }

  return timestamp;
}

function validateArguments({
  startDate,
  endDate,
  rankBy = "quantity",
  limit = DEFAULT_LIMIT,
} = {}) {
  const start = parseUtcDate(startDate);
  const end = parseUtcDate(endDate);

  const dayCount = (end - start) / DAY_MS + 1;

  if (
    !Number.isSafeInteger(dayCount) ||
    dayCount < 1 ||
    dayCount > MAX_RANGE_DAYS
  ) {
    throw invalidArguments();
  }

  if (
    rankBy !== "quantity" &&
    rankBy !== "revenue"
  ) {
    throw invalidArguments();
  }

  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw invalidArguments();
  }

  return {
    startEpoch: start / 1000,
    endExclusiveEpoch: (end + DAY_MS) / 1000,
    dayCount,
    rankBy,
    limit,
  };
}

function safeNonNegativeInteger(value) {
  if (
    !["number", "string", "bigint"]
      .includes(typeof value) ||
    !/^\d+$/.test(String(value))
  ) {
    throw invalidResult();
  }

  const parsed = Number(value);

  if (
    !Number.isSafeInteger(parsed) ||
    parsed < 0
  ) {
    throw invalidResult();
  }

  return parsed;
}

function safePositiveInteger(value) {
  const parsed = safeNonNegativeInteger(value);

  if (parsed < 1) {
    throw invalidResult();
  }

  return parsed;
}

function moneyToCents(value) {
  if (
    !["number", "string", "bigint"]
      .includes(typeof value)
  ) {
    throw invalidResult();
  }

  if (
    typeof value === "number" &&
    !Number.isFinite(value)
  ) {
    throw invalidResult();
  }

  const text = String(value);

  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) {
    throw invalidResult();
  }

  const [whole, fraction = ""] = text.split(".");

  return (
    BigInt(whole) * 100n +
    BigInt(fraction.padEnd(2, "0"))
  );
}

function centsToMoney(cents) {
  return (
    `${cents / 100n}.` +
    String(cents % 100n).padStart(2, "0")
  );
}

async function getTopSellingMedicines({
  role,
  startDate,
  endDate,
  rankBy = "quantity",
  limit = DEFAULT_LIMIT,
} = {}) {
  // Always authorize before reading the database.
  requireToolAllowed(role, TOOL_NAME);

  const validated = validateArguments({
    startDate,
    endDate,
    rankBy,
    limit,
  });

  // rankBy is strictly validated above.
  // Only these two fixed SQL identifiers are used.
  // No model-generated SQL is allowed.
  const orderBy =
    validated.rankBy === "revenue"
      ? "gross_sales_amount"
      : "units_sold";

  // Historical sales include inactive medicines.
  // Sale item subtotals are used for revenue instead
  // of current medicine prices.
  //
  // FROM_UNIXTIME boundaries use the same approach
  // as the existing sales-summary tools.
  const sql = `
    SELECT
      si.medicine_id AS medicine_id,
      m.name AS medicine_name,

      SUM(si.quantity) AS units_sold,

      COALESCE(
        SUM(si.subtotal),
        0
      ) AS gross_sales_amount,

      COUNT(
        DISTINCT si.sale_id
      ) AS sale_count

    FROM sale_items si

    INNER JOIN sales s
      ON s.sale_id = si.sale_id

    INNER JOIN medicines m
      ON m.medicine_id = si.medicine_id

    WHERE s.created_at >= FROM_UNIXTIME(?)
      AND s.created_at < FROM_UNIXTIME(?)

    GROUP BY
      si.medicine_id,
      m.name

    ORDER BY
      ${orderBy} DESC,
      si.medicine_id ASC

    LIMIT ${validated.limit}
  `;

  // Inline only the bounded, validated limit; other values remain bound.
  const [rows] = await db.execute(sql, [
    validated.startEpoch,
    validated.endExclusiveEpoch,
  ]);

  if (!Array.isArray(rows)) {
    throw invalidResult();
  }

  if (rows.length > validated.limit) {
    throw invalidResult();
  }

  const seenMedicineIds = new Set();

  const medicines = rows.map((row, index) => {
    if (
      row === null ||
      typeof row !== "object"
    ) {
      throw invalidResult();
    }

    const medicineId = safePositiveInteger(
      row.medicine_id
    );

    if (seenMedicineIds.has(medicineId)) {
      throw invalidResult();
    }

    seenMedicineIds.add(medicineId);

    if (
      typeof row.medicine_name !== "string" ||
      !row.medicine_name.trim()
    ) {
      throw invalidResult();
    }

    const unitsSold = safeNonNegativeInteger(
      row.units_sold
    );

    const saleCount = safeNonNegativeInteger(
      row.sale_count
    );

    const grossSalesAmount = centsToMoney(
      moneyToCents(row.gross_sales_amount)
    );

    return {
      rank: index + 1,
      medicineId,
      medicineName: row.medicine_name.trim(),
      unitsSold,
      saleCount,
      grossSalesAmount,
    };
  });

  return {
    tool: TOOL_NAME,

    period: {
      startDate,
      endDate,
      timeZone: "UTC",
      dayCount: validated.dayCount,
    },

    ranking: {
      rankBy: validated.rankBy,
      limit: validated.limit,
    },

    count: medicines.length,

    medicines,

    note:
      "Ranks medicines using recorded historical " +
      "sales. Revenue is calculated from sale item " +
      "subtotals, not current prices. Gross revenue " +
      "is not profit. Results are limited to the " +
      "requested number of medicines.",
  };
}

module.exports = {
  TOOL_NAME,
  MAX_RANGE_DAYS,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  validateArguments,
  getTopSellingMedicines,
};
