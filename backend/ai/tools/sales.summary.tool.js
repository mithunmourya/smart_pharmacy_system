"use strict";

const db = require("../../config/db");
const {
  requireToolAllowed
} = require("./tool.permissions");

const TOOL_NAME = "get_sales_summary";
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 366;

function invalidArguments() {
  const error = new Error("Invalid sales summary date range.");
  error.code = "AI_TOOL_INVALID_ARGUMENTS";
  error.status = 400;
  return error;
}

function invalidResult() {
  const error = new Error("Invalid sales summary result.");
  error.code = "AI_TOOL_INVALID_RESULT";
  error.status = 503;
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

function validateDateRange(startDate, endDate) {
  const start = parseUtcDate(startDate);
  const end = parseUtcDate(endDate);

  const days = (end - start) / DAY_MS + 1;

  if (
    days < 1 ||
    days > MAX_RANGE_DAYS
  ) {
    throw invalidArguments();
  }

  return {
    startEpoch: start / 1000,
    endExclusiveEpoch: (end + DAY_MS) / 1000
  };
}

function safeCount(value) {
  if (
    !["number", "string", "bigint"]
      .includes(typeof value)
  ) {
    throw invalidResult();
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 0 ||
    !/^\d+$/.test(String(value))
  ) {
    throw invalidResult();
  }

  return number;
}

function safeMoney(value) {
  if (
    !["number", "string", "bigint"]
      .includes(typeof value)
  ) {
    throw invalidResult();
  }

  if (
    typeof value === "number" &&
    (!Number.isFinite(value) ||
      !Number.isSafeInteger(Math.trunc(value)))
  ) {
    throw invalidResult();
  }

  const text = String(value);

  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) {
    throw invalidResult();
  }

  const [whole, fraction = ""] = text.split(".");

  return `${whole}.${fraction.padEnd(2, "0")}`;
}

async function getSalesSummary({
  role,
  startDate,
  endDate
} = {}) {
  // Enforce role before accessing the database.
  requireToolAllowed(role, TOOL_NAME);

  const range = validateDateRange(
    startDate,
    endDate
  );

  // FROM_UNIXTIME converts the UTC epoch
  // boundaries into the database session
  // timezone for TIMESTAMP comparison.
  //
  // This is a read-only aggregate query.
  // No customer or pharmacist PII is selected.
  const sql = `
    SELECT
      COUNT(*) AS sale_count,

      COALESCE(
        SUM(s.total_amount),
        0
      ) AS total_revenue,

      COALESCE(SUM(
        CASE WHEN s.payment_mode = 'Cash'
        THEN 1 ELSE 0 END
      ), 0) AS cash_sales,

      COALESCE(SUM(
        CASE WHEN s.payment_mode = 'Card'
        THEN 1 ELSE 0 END
      ), 0) AS card_sales,

      COALESCE(SUM(
        CASE WHEN s.payment_mode = 'UPI'
        THEN 1 ELSE 0 END
      ), 0) AS upi_sales

    FROM sales s

    WHERE s.created_at >= FROM_UNIXTIME(?)
      AND s.created_at < FROM_UNIXTIME(?)
  `;

  const [rows] = await db.execute(sql, [
    range.startEpoch,
    range.endExclusiveEpoch
  ]);

  const row = rows?.[0];

  if (!row) {
    throw invalidResult();
  }

  return {
    tool: TOOL_NAME,

    period: {
      startDate,
      endDate,
      timeZone: "UTC"
    },

    summary: {
      saleCount: safeCount(row.sale_count),
      grossSalesAmount: safeMoney(row.total_revenue),

      paymentModeCounts: {
        Cash: safeCount(row.cash_sales),
        Card: safeCount(row.card_sales),
        UPI: safeCount(row.upi_sales)
      }
    },

    note:
      "Totals represent recorded sales within the " +
      "inclusive UTC date range. Gross sales are " +
      "not necessarily net revenue or profit. " +
      "Monetary amounts are returned as decimal " +
      "strings to preserve database precision."
  };
}

module.exports = {
  TOOL_NAME,
  MAX_RANGE_DAYS,
  validateDateRange,
  getSalesSummary
};
