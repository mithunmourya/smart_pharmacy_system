
"use strict";

// Phase 7 - Admin Sales by Manufacturer Analytics
//
// Read-only, Admin-only reporting.
// Uses historical sale item quantities and subtotals.
// Includes inactive medicines and manufacturers
// when they have historical sales.
// No customer or pharmacist personal data.

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_sales_by_manufacturer";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 366;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 20;

function invalidArguments() {
  const error = new Error(
    "Invalid sales by manufacturer arguments."
  );

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

function invalidResult() {
  const error = new Error(
    "Invalid manufacturer sales result."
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
    new Date(timestamp)
      .toISOString()
      .slice(0, 10) !== value
  ) {
    throw invalidArguments();
  }

  return timestamp;
}

function validateArguments({
  startDate,
  endDate,
  rankBy = "revenue",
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
    rankBy !== "revenue" &&
    rankBy !== "quantity"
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

  const result = Number(value);

  if (
    !Number.isSafeInteger(result) ||
    result < 0
  ) {
    throw invalidResult();
  }

  return result;
}

function safePositiveInteger(value) {
  const result = safeNonNegativeInteger(value);

  if (result < 1) {
    throw invalidResult();
  }

  return result;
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

function centsToMoney(value) {
  return (
    `${value / 100n}.` +
    String(value % 100n).padStart(2, "0")
  );
}

async function getSalesByManufacturer({
  role,
  startDate,
  endDate,
  rankBy = "revenue",
  limit = DEFAULT_LIMIT,
} = {}) {
  // Authorization before SQL access.
  requireToolAllowed(role, TOOL_NAME);

  const validated = validateArguments({
    startDate,
    endDate,
    rankBy,
    limit,
  });

  // Strictly selected SQL identifiers.
  // Never interpolate arbitrary model input.
  const orderBy =
    validated.rankBy === "quantity"
      ? "units_sold"
      : "gross_sales_amount";

  const sql = `
    SELECT
      mf.manufacturer_id AS manufacturer_id,
      mf.name AS manufacturer_name,

      COALESCE(
        SUM(si.quantity),
        0
      ) AS units_sold,

      COUNT(
        DISTINCT si.sale_id
      ) AS sale_count,

      COUNT(
        DISTINCT si.medicine_id
      ) AS medicine_count,

      COALESCE(
        SUM(si.subtotal),
        0
      ) AS gross_sales_amount

    FROM sale_items si

    INNER JOIN sales s
      ON s.sale_id = si.sale_id

    INNER JOIN medicines m
      ON m.medicine_id = si.medicine_id

    INNER JOIN manufacturers mf
      ON mf.manufacturer_id = m.manufacturer_id

    WHERE s.created_at >= FROM_UNIXTIME(?)
      AND s.created_at < FROM_UNIXTIME(?)

    GROUP BY
      mf.manufacturer_id,
      mf.name

    ORDER BY
      ${orderBy} DESC,
      mf.manufacturer_id ASC

    LIMIT ?
  `;

  // MySQL2 prepared-statement compatibility:
  // pass the validated LIMIT integer as a string.
  const [rows] = await db.execute(sql, [
    validated.startEpoch,
    validated.endExclusiveEpoch,
    String(validated.limit),
  ]);

  if (!Array.isArray(rows)) {
    throw invalidResult();
  }

  if (rows.length > validated.limit) {
    throw invalidResult();
  }

  const seenIds = new Set();

  const manufacturers = rows.map((row, index) => {
    if (
      row === null ||
      typeof row !== "object" ||
      Array.isArray(row)
    ) {
      throw invalidResult();
    }

    const manufacturerId = safePositiveInteger(
      row.manufacturer_id
    );

    if (seenIds.has(manufacturerId)) {
      throw invalidResult();
    }

    seenIds.add(manufacturerId);

    if (
      typeof row.manufacturer_name !== "string" ||
      !row.manufacturer_name.trim()
    ) {
      throw invalidResult();
    }

    const unitsSold = safeNonNegativeInteger(
      row.units_sold
    );

    const saleCount = safeNonNegativeInteger(
      row.sale_count
    );

    const medicineCount = safeNonNegativeInteger(
      row.medicine_count
    );

    const grossSalesAmount = centsToMoney(
      moneyToCents(row.gross_sales_amount)
    );

    return {
      rank: index + 1,
      manufacturerId,
      manufacturerName:
        row.manufacturer_name.trim(),
      unitsSold,
      saleCount,
      medicineCount,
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

    count: manufacturers.length,

    manufacturers,

    note:
      "Manufacturer rankings use historical " +
      "sale item quantities and subtotals, " +
      "including inactive catalog records. " +
      "Only manufacturers with sales in the " +
      "selected period are returned. " +
      "Sale counts are distinct sales per " +
      "manufacturer and may overlap. " +
      "Gross revenue is not profit. " +
      "Monetary values are decimal strings.",
  };
}

module.exports = {
  TOOL_NAME,
  MAX_RANGE_DAYS,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  validateArguments,
  getSalesByManufacturer,
};
