
"use strict";

// =====================================================
// PHASE 7 - ADMIN MEDICINE SALES HISTORY
//
// Read-only analytics for one medicine.
//
// Features:
// - Admin-only access
// - Validated medicine ID
// - UTC date filtering
// - Historical quantity and revenue
// - Distinct sale counts
// - Bounded daily sales history
// - Inactive medicine history preserved
// - No customer or pharmacist identities
// =====================================================

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_medicine_sales_history";

const DAY_MS = 24 * 60 * 60 * 1000;
const SECONDS_PER_DAY = 86400;

const MAX_RANGE_DAYS = 366;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

// =====================================================
// ERRORS
// =====================================================

function invalidArguments() {
  const error = new Error(
    "Invalid medicine sales history arguments."
  );

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

function invalidResult() {
  const error = new Error(
    "Invalid medicine sales history result."
  );

  error.status = 503;
  error.code = "AI_TOOL_INVALID_RESULT";

  return error;
}

function medicineNotFound() {
  const error = new Error(
    "Medicine not found."
  );

  error.status = 404;
  error.code = "AI_MEDICINE_NOT_FOUND";

  return error;
}

// =====================================================
// INPUT VALIDATION
// =====================================================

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

function validateArguments(input = {}) {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    throw invalidArguments();
  }

  const {
    medicineId,
    startDate,
    endDate,
    limit = DEFAULT_LIMIT,
  } = input;

  if (
    !Number.isSafeInteger(medicineId) ||
    medicineId <= 0
  ) {
    throw invalidArguments();
  }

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
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw invalidArguments();
  }

  return {
    medicineId,
    startDate,
    endDate,
    limit,
    dayCount,
    startEpoch: start / 1000,
    endExclusiveEpoch: (end + DAY_MS) / 1000,
  };
}

// =====================================================
// DATABASE RESULT VALIDATION
// =====================================================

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

function safeName(value) {
  if (
    typeof value !== "string" ||
    !value.trim()
  ) {
    throw invalidResult();
  }

  return value.trim();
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

function safeMoney(value) {
  return centsToMoney(
    moneyToCents(value)
  );
}

function safeUtcDay(value, startDate, endDate) {
  const dayNumber = safeNonNegativeInteger(value);

  const timestamp = dayNumber * DAY_MS;

  if (!Number.isSafeInteger(timestamp)) {
    throw invalidResult();
  }

  const date = new Date(timestamp)
    .toISOString()
    .slice(0, 10);

  if (
    date < startDate ||
    date > endDate
  ) {
    throw invalidResult();
  }

  return date;
}

// =====================================================
// MAIN TOOL
// =====================================================

async function getMedicineSalesHistory(input = {}) {
  // ---------------------------------------------
  // 1. AUTHORIZE BEFORE DATABASE ACCESS
  // ---------------------------------------------

  requireToolAllowed(
    input?.role,
    TOOL_NAME
  );

  // ---------------------------------------------
  // 2. VALIDATE MODEL ARGUMENTS
  // ---------------------------------------------

  const validated = validateArguments(input);

  // ---------------------------------------------
  // 3. VERIFY MEDICINE
  //
  // No is_active filter:
  // inactive medicines retain historical sales.
  // ---------------------------------------------

  const medicineSql = `
    SELECT
      m.medicine_id,
      m.name AS medicine_name,
      mf.name AS manufacturer_name

    FROM medicines m

    INNER JOIN manufacturers mf
      ON mf.manufacturer_id = m.manufacturer_id

    WHERE m.medicine_id = ?

    LIMIT 1
  `;

  const [medicineRows] = await db.execute(
    medicineSql,
    [validated.medicineId]
  );

  if (!Array.isArray(medicineRows)) {
    throw invalidResult();
  }

  if (medicineRows.length === 0) {
    throw medicineNotFound();
  }

  const medicineRow = medicineRows[0];

  if (
    !medicineRow ||
    typeof medicineRow !== "object" ||
    safePositiveInteger(medicineRow.medicine_id) !==
      validated.medicineId
  ) {
    throw invalidResult();
  }

  const medicine = {
    medicineId: validated.medicineId,
    medicineName: safeName(
      medicineRow.medicine_name
    ),
    manufacturerName: safeName(
      medicineRow.manufacturer_name
    ),
  };

  // ---------------------------------------------
  // 4. AGGREGATE ALL SALES IN THE DATE RANGE
  //
  // Totals are not affected by the history limit.
  // ---------------------------------------------

  const summarySql = `
    SELECT
      COUNT(
        DISTINCT si.sale_id
      ) AS sale_count,

      COALESCE(
        SUM(si.quantity),
        0
      ) AS units_sold,

      COALESCE(
        SUM(si.subtotal),
        0
      ) AS gross_sales_amount

    FROM sale_items si

    INNER JOIN sales s
      ON s.sale_id = si.sale_id

    WHERE si.medicine_id = ?
      AND s.created_at >= FROM_UNIXTIME(?)
      AND s.created_at < FROM_UNIXTIME(?)
  `;

  const queryParams = [
    validated.medicineId,
    validated.startEpoch,
    validated.endExclusiveEpoch,
  ];

  const [summaryRows] = await db.execute(
    summarySql,
    queryParams
  );

  if (
    !Array.isArray(summaryRows) ||
    summaryRows.length !== 1 ||
    !summaryRows[0]
  ) {
    throw invalidResult();
  }

  const summary = {
    saleCount: safeNonNegativeInteger(
      summaryRows[0].sale_count
    ),

    totalUnitsSold: safeNonNegativeInteger(
      summaryRows[0].units_sold
    ),

    grossSalesAmount: safeMoney(
      summaryRows[0].gross_sales_amount
    ),
  };

  // ---------------------------------------------
  // 5. RETRIEVE BOUNDED DAILY HISTORY
  //
  // UNIX_TIMESTAMP returns epoch seconds.
  // Dividing by 86400 groups records into UTC days.
  //
  // Dates without sales are omitted.
  // ---------------------------------------------

  const historySql = `
    SELECT
      FLOOR(
        UNIX_TIMESTAMP(s.created_at) / ${SECONDS_PER_DAY}
      ) AS utc_day_number,

      COUNT(
        DISTINCT si.sale_id
      ) AS sale_count,

      SUM(
        si.quantity
      ) AS units_sold,

      COALESCE(
        SUM(si.subtotal),
        0
      ) AS gross_sales_amount

    FROM sale_items si

    INNER JOIN sales s
      ON s.sale_id = si.sale_id

    WHERE si.medicine_id = ?
      AND s.created_at >= FROM_UNIXTIME(?)
      AND s.created_at < FROM_UNIXTIME(?)

    GROUP BY
      utc_day_number

    ORDER BY
      utc_day_number DESC

    LIMIT ?
  `;

  // Fetch one extra row to determine hasMore.
  // MySQL2 requires a string for the LIMIT
  // prepared-statement compatibility in this project.
  const [historyRows] = await db.execute(
    historySql,
    [
      ...queryParams,
      String(validated.limit + 1),
    ]
  );

  if (
    !Array.isArray(historyRows) ||
    historyRows.length > validated.limit + 1
  ) {
    throw invalidResult();
  }

  const hasMore =
    historyRows.length > validated.limit;

  const selectedRows =
    historyRows.slice(0, validated.limit);

  const seenDates = new Set();

  const days = selectedRows.map((row) => {
    if (
      !row ||
      typeof row !== "object" ||
      Array.isArray(row)
    ) {
      throw invalidResult();
    }

    const date = safeUtcDay(
      row.utc_day_number,
      validated.startDate,
      validated.endDate
    );

    if (seenDates.has(date)) {
      throw invalidResult();
    }

    seenDates.add(date);

    return {
      date,

      saleCount: safeNonNegativeInteger(
        row.sale_count
      ),

      unitsSold: safeNonNegativeInteger(
        row.units_sold
      ),

      grossSalesAmount: safeMoney(
        row.gross_sales_amount
      ),
    };
  });

  // ---------------------------------------------
  // 6. RETURN APPROVED FIELDS
  // ---------------------------------------------

  return {
    tool: TOOL_NAME,

    medicine,

    period: {
      startDate: validated.startDate,
      endDate: validated.endDate,
      timeZone: "UTC",
      dayCount: validated.dayCount,
    },

    summary,

    history: {
      count: days.length,
      limit: validated.limit,
      hasMore,
      order: "newest_first",
      days,
    },

    note:
      "Historical medicine sales are calculated " +
      "from recorded sale item quantities and " +
      "subtotals, including inactive medicines. " +
      "The summary covers the full selected period. " +
      "Daily history contains only dates with sales " +
      "and may be truncated by the result limit. " +
  "Omitted dates may include earlier sales when hasMore is true. " +
      "Gross revenue is not profit.",
  };
}

module.exports = {
  TOOL_NAME,
  MAX_RANGE_DAYS,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  validateArguments,
  getMedicineSalesHistory,
};
