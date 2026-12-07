
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_sales_trends";
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 31;

function invalidArguments() {
  const error = new Error("Invalid sales trends date range.");
  error.code = "AI_TOOL_INVALID_ARGUMENTS";
  error.status = 400;
  return error;
}

function invalidResult() {
  const error = new Error("Invalid sales trends result.");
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

  const dayCount = (end - start) / DAY_MS + 1;

  if (
    !Number.isSafeInteger(dayCount) ||
    dayCount < 1 ||
    dayCount > MAX_RANGE_DAYS
  ) {
    throw invalidArguments();
  }

  return {
    startEpoch: start / 1000,
    endExclusiveEpoch: (end + DAY_MS) / 1000,
    startDay: start / DAY_MS,
    endDay: end / DAY_MS,
    dayCount,
  };
}

function safeCount(value) {
  if (
    !["number", "string", "bigint"]
      .includes(typeof value) ||
    !/^\d+$/.test(String(value))
  ) {
    throw invalidResult();
  }

  const count = Number(value);

  if (
    !Number.isSafeInteger(count) ||
    count < 0
  ) {
    throw invalidResult();
  }

  return count;
}

// Keep financial calculations in integer cents.
// Avoid floating-point accumulation.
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

function dateFromDay(day) {
  return new Date(day * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

async function getSalesTrends({
  role,
  startDate,
  endDate,
} = {}) {
  // Role authorization happens before database access.
  requireToolAllowed(role, TOOL_NAME);

  const range = validateDateRange(
    startDate,
    endDate
  );

  // UNIX_TIMESTAMP returns an absolute epoch for
  // TIMESTAMP columns. Dividing by 86400 groups
  // records by UTC calendar day.
  //
  // Half-open boundaries include the complete
  // requested final date.
  //
  // This query only reads aggregate sales data.
  const sql = `
    SELECT
      FLOOR(
        UNIX_TIMESTAMP(s.created_at) / 86400
      ) AS utc_day_number,

      COUNT(*) AS sale_count,

      COALESCE(
        SUM(s.total_amount),
        0
      ) AS gross_sales_amount

    FROM sales s

    WHERE s.created_at >= FROM_UNIXTIME(?)
      AND s.created_at < FROM_UNIXTIME(?)

    GROUP BY utc_day_number

    ORDER BY utc_day_number ASC
  `;

  const [rows] = await db.execute(sql, [
    range.startEpoch,
    range.endExclusiveEpoch,
  ]);

  if (!Array.isArray(rows)) {
    throw invalidResult();
  }

  const resultsByDay = new Map();

  for (const row of rows) {
    const day = safeCount(row.utc_day_number);

    if (
      day < range.startDay ||
      day > range.endDay ||
      resultsByDay.has(day)
    ) {
      throw invalidResult();
    }

    const count = safeCount(row.sale_count);
    const revenue = moneyToCents(
      row.gross_sales_amount
    );

    resultsByDay.set(day, {
      count,
      revenue,
    });
  }

  const days = [];
  let totalSales = 0;
  let totalRevenue = 0n;

  // Include days with zero sales to create
  // a continuous, predictable daily trend.
  for (
    let day = range.startDay;
    day <= range.endDay;
    day += 1
  ) {
    const record = resultsByDay.get(day) || {
      count: 0,
      revenue: 0n,
    };

    if (
      !Number.isSafeInteger(
        totalSales + record.count
      )
    ) {
      throw invalidResult();
    }

    days.push({
      date: dateFromDay(day),
      saleCount: record.count,
      grossSalesAmount:
        centsToMoney(record.revenue),
    });

    totalSales += record.count;
    totalRevenue += record.revenue;
  }

  return {
    tool: TOOL_NAME,

    period: {
      startDate,
      endDate,
      timeZone: "UTC",
      granularity: "day",
      dayCount: range.dayCount,
    },

    summary: {
      saleCount: totalSales,
      grossSalesAmount:
        centsToMoney(totalRevenue),
    },

    days,

    note:
      "Daily trends use UTC calendar dates and " +
      "recorded sales totals. Days without sales " +
      "are included with zero values. Amounts " +
      "represent gross sales, not profit or net " +
      "revenue. Monetary values are decimal strings.",
  };
}

module.exports = {
  TOOL_NAME,
  MAX_RANGE_DAYS,
  validateDateRange,
  getSalesTrends,
};
