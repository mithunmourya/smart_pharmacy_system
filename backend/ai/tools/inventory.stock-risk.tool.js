
"use strict";

// =====================================================
// PHASE 7 - ADMIN STOCK RISK ANALYSIS
//
// Read-only inventory analytics.
//
// Risks:
// - Out of stock
// - Low stock
// - Expiring stock
// - Expired stock
//
// Only active medicines and manufacturers are included.
// =====================================================

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_stock_risk_analysis";

const DEFAULT_WITHIN_DAYS = 10;
const MAX_WITHIN_DAYS = 90;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

// =====================================================
// STANDARD ERRORS
// =====================================================

function invalidArguments() {
  const error = new Error(
    "Invalid stock risk analysis arguments."
  );

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

function invalidResult() {
  const error = new Error(
    "Invalid stock risk analysis result."
  );

  error.status = 503;
  error.code = "AI_TOOL_INVALID_RESULT";

  return error;
}

// =====================================================
// ARGUMENT VALIDATION
// =====================================================

function validateArguments(input = {}) {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    throw invalidArguments();
  }

  const {
    withinDays = DEFAULT_WITHIN_DAYS,
    limit = DEFAULT_LIMIT,
  } = input;

  if (
    !Number.isSafeInteger(withinDays) ||
    withinDays < 1 ||
    withinDays > MAX_WITHIN_DAYS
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
    withinDays,
    limit,
  };
}

// =====================================================
// DATABASE RESULT VALIDATION
// =====================================================

function safeInteger(value) {
  if (
    !["number", "string", "bigint"]
      .includes(typeof value) ||
    !/^\d+$/.test(String(value))
  ) {
    throw invalidResult();
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    throw invalidResult();
  }

  return number;
}

function safePositiveInteger(value) {
  const number = safeInteger(value);

  if (number === 0) {
    throw invalidResult();
  }

  return number;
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

function safeDate(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    throw invalidResult();
  }

  const timestamp = Date.parse(
    `${value}T00:00:00Z`
  );

  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp)
      .toISOString()
      .slice(0, 10) !== value
  ) {
    throw invalidResult();
  }

  return value;
}

// =====================================================
// MAIN TOOL
// =====================================================

async function getStockRiskAnalysis(input = {}) {
  // ---------------------------------------------
  // 1. ROLE AUTHORIZATION
  // ---------------------------------------------

  requireToolAllowed(
    input?.role,
    TOOL_NAME
  );

  const validated =
    validateArguments(input);

  // ---------------------------------------------
  // 2. READ-ONLY SQL ANALYTICS
  //
  // One statement calculates both:
  // - Full inventory risk summary
  // - Bounded medicine risk details
  //
  // LEFT JOIN preserves medicines with no batches.
  // ---------------------------------------------

  const sql = `
    WITH medicine_stock AS (
      SELECT
        m.medicine_id,
        m.name AS medicine_name,
        mf.name AS manufacturer_name,
        m.reorder_level,

        COALESCE(
          SUM(
            CASE
              WHEN b.expiry_date >= CURDATE()
              THEN b.stock_quantity
              ELSE 0
            END
          ),
          0
        ) AS available_stock,

        COALESCE(
          SUM(
            CASE
              WHEN DATEDIFF(
                b.expiry_date,
                CURDATE()
              ) BETWEEN 0 AND ?
              THEN 1
              ELSE 0
            END
          ),
          0
        ) AS expiring_batches,

        COALESCE(
          SUM(
            CASE
              WHEN DATEDIFF(
                b.expiry_date,
                CURDATE()
              ) BETWEEN 0 AND ?
              THEN b.stock_quantity
              ELSE 0
            END
          ),
          0
        ) AS expiring_units,

        COALESCE(
          SUM(
            CASE
              WHEN b.expiry_date < CURDATE()
              THEN 1
              ELSE 0
            END
          ),
          0
        ) AS expired_batches,

        COALESCE(
          SUM(
            CASE
              WHEN b.expiry_date < CURDATE()
              THEN b.stock_quantity
              ELSE 0
            END
          ),
          0
        ) AS expired_units

      FROM medicines m

      INNER JOIN manufacturers mf
        ON mf.manufacturer_id = m.manufacturer_id
        AND mf.is_active = 1

      LEFT JOIN medicine_batches b
        ON b.medicine_id = m.medicine_id
        AND b.is_active = 1
        AND b.stock_quantity > 0

      WHERE m.is_active = 1

      GROUP BY
        m.medicine_id,
        m.name,
        mf.name,
        m.reorder_level
    ),

    medicine_risk AS (
      SELECT
        medicine_stock.*,

        CASE
          WHEN available_stock = 0 THEN 0
          WHEN available_stock <= reorder_level THEN 1
          WHEN expired_batches > 0 THEN 2
          WHEN expiring_batches > 0 THEN 3
          ELSE 4
        END AS risk_priority

      FROM medicine_stock
    ),

    risk_summary AS (
      SELECT
        DATE_FORMAT(
          CURDATE(),
          '%Y-%m-%d'
        ) AS as_of_date,

        COUNT(*) AS total_medicines,

        COALESCE(
          SUM(
            CASE WHEN risk_priority < 4
              THEN 1 ELSE 0 END
          ),
          0
        ) AS at_risk_medicines,

        COALESCE(
          SUM(
            CASE WHEN available_stock = 0
              THEN 1 ELSE 0 END
          ),
          0
        ) AS out_of_stock_medicines,

        COALESCE(
          SUM(
            CASE
              WHEN available_stock <= reorder_level
              THEN 1 ELSE 0
            END
          ),
          0
        ) AS low_stock_medicines,

        COALESCE(
          SUM(
            CASE WHEN expiring_batches > 0
              THEN 1 ELSE 0 END
          ),
          0
        ) AS medicines_with_expiring_stock,

        COALESCE(
          SUM(
            CASE WHEN expired_batches > 0
              THEN 1 ELSE 0 END
          ),
          0
        ) AS medicines_with_expired_stock,

        COALESCE(
          SUM(expiring_batches),
          0
        ) AS total_expiring_batches,

        COALESCE(
          SUM(expiring_units),
          0
        ) AS total_expiring_units,

        COALESCE(
          SUM(expired_batches),
          0
        ) AS total_expired_batches,

        COALESCE(
          SUM(expired_units),
          0
        ) AS total_expired_units

      FROM medicine_risk
    ),

    risk_details AS (
      SELECT *
      FROM medicine_risk

      WHERE risk_priority < 4

      ORDER BY
        risk_priority ASC,
        available_stock ASC,
        medicine_id ASC

      LIMIT ${validated.limit + 1}
    )

    SELECT
      s.*,
      d.*

    FROM risk_summary s

    LEFT JOIN risk_details d
      ON 1 = 1

    ORDER BY
      d.risk_priority ASC,
      d.available_stock ASC,
      d.medicine_id ASC
  `;

  // Fetch one extra record for hasMore.
  // Inline only the bounded, validated integer; expiry windows stay bound.

  const [rows] = await db.execute(
    sql,
    [
      validated.withinDays,
      validated.withinDays,
    ]
  );

  // ---------------------------------------------
  // 3. VALIDATE SUMMARY
  // ---------------------------------------------

  if (
    !Array.isArray(rows) ||
    rows.length === 0 ||
    rows.length > validated.limit + 1
  ) {
    throw invalidResult();
  }

  const first = rows[0];

  if (
    !first ||
    typeof first !== "object" ||
    Array.isArray(first)
  ) {
    throw invalidResult();
  }

  const asOfDate =
    safeDate(first.as_of_date);

  const summary = {
    totalMedicines:
      safeInteger(first.total_medicines),

    atRiskMedicines:
      safeInteger(first.at_risk_medicines),

    outOfStockMedicines:
      safeInteger(first.out_of_stock_medicines),

    lowStockMedicines:
      safeInteger(first.low_stock_medicines),

    medicinesWithExpiringStock:
      safeInteger(
        first.medicines_with_expiring_stock
      ),

    medicinesWithExpiredStock:
      safeInteger(
        first.medicines_with_expired_stock
      ),

    expiringBatches:
      safeInteger(first.total_expiring_batches),

    expiringUnits:
      safeInteger(first.total_expiring_units),

    expiredBatches:
      safeInteger(first.total_expired_batches),

    expiredUnits:
      safeInteger(first.total_expired_units),
  };

  if (
    summary.atRiskMedicines >
      summary.totalMedicines ||

    summary.outOfStockMedicines >
      summary.lowStockMedicines ||

    summary.lowStockMedicines >
      summary.atRiskMedicines ||

    summary.medicinesWithExpiringStock >
      summary.atRiskMedicines ||

    summary.medicinesWithExpiredStock >
      summary.atRiskMedicines
  ) {
    throw invalidResult();
  }

  summary.healthyMedicines =
    summary.totalMedicines -
    summary.atRiskMedicines;

  // ---------------------------------------------
  // 4. VALIDATE RISK DETAIL ROWS
  // ---------------------------------------------

  const expectedRows = Math.max(
    1,
    Math.min(
      summary.atRiskMedicines,
      validated.limit + 1
    )
  );

  if (rows.length !== expectedRows) {
    throw invalidResult();
  }

  const seenIds = new Set();

  let riskMedicines = [];

  if (summary.atRiskMedicines === 0) {
    if (first.medicine_id !== null) {
      throw invalidResult();
    }
  } else {
    riskMedicines = rows.map((row) => {
      if (
        !row ||
        typeof row !== "object" ||
        Array.isArray(row)
      ) {
        throw invalidResult();
      }

      const medicineId =
        safePositiveInteger(row.medicine_id);

      if (seenIds.has(medicineId)) {
        throw invalidResult();
      }

      seenIds.add(medicineId);

      const availableStock =
        safeInteger(row.available_stock);

      const reorderLevel =
        safeInteger(row.reorder_level);

      const expiringBatches =
        safeInteger(row.expiring_batches);

      const expiringUnits =
        safeInteger(row.expiring_units);

      const expiredBatches =
        safeInteger(row.expired_batches);

      const expiredUnits =
        safeInteger(row.expired_units);

      if (
        expiringUnits > availableStock ||
        expiringBatches > expiringUnits ||
        expiredBatches > expiredUnits ||
        (expiringBatches === 0 &&
          expiringUnits !== 0) ||
        (expiredBatches === 0 &&
          expiredUnits !== 0)
      ) {
        throw invalidResult();
      }

      const outOfStock =
        availableStock === 0;

      const lowStock =
        availableStock <= reorderLevel;

      const hasExpiringStock =
        expiringBatches > 0;

      const hasExpiredStock =
        expiredBatches > 0;

      const risks = [];

      if (outOfStock) {
        risks.push("OUT_OF_STOCK");
      } else if (lowStock) {
        risks.push("LOW_STOCK");
      }

      if (hasExpiredStock) {
        risks.push("EXPIRED_STOCK");
      }

      if (hasExpiringStock) {
        risks.push("EXPIRING_STOCK");
      }

      if (risks.length === 0) {
        throw invalidResult();
      }

      return {
        medicineId,

        medicineName:
          safeName(row.medicine_name),

        manufacturerName:
          safeName(row.manufacturer_name),

        availableStock,
        reorderLevel,

        stockShortfall: Math.max(
          0,
          reorderLevel - availableStock
        ),

        expiringBatches,
        expiringUnits,

        expiredBatches,
        expiredUnits,

        primaryRisk: risks[0],

        stockSeverity: outOfStock
          ? "Critical"
          : lowStock
            ? "Warning"
            : "Normal",

        risks,
      };
    });
  }

  // ---------------------------------------------
  // 5. BOUNDED RESPONSE
  // ---------------------------------------------

  const hasMore =
    riskMedicines.length > validated.limit;

  const medicines = riskMedicines.slice(
    0,
    validated.limit
  );

  return {
    tool: TOOL_NAME,

    asOfDate,

    dateBasis: "database_session_date",

    withinDays: validated.withinDays,

    summary,

    count: medicines.length,

    limit: validated.limit,

    hasMore,

    medicines,

    note:
      "Current inventory risk analysis for active " +
      "medicines and active manufacturers. " +
      "Available stock includes only active, " +
      "non-expired batches with positive stock. " +
      "Low-stock totals include out-of-stock medicines. " +
      "Risk categories can overlap and must not be added " +
      "to calculate the number of affected medicines. " +
      "Expired stock is reported separately and is not " +
      "available for sale. Stock severity refers only " +
      "to stock quantity, not expiry risk. " +
      "The summary covers all eligible medicine records. " +
      "Medicine details may be truncated by the limit. " +
      "This is not a demand forecast or automatic " +
      "restocking operation.",
  };
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  TOOL_NAME,
  DEFAULT_WITHIN_DAYS,
  MAX_WITHIN_DAYS,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  validateArguments,
  getStockRiskAnalysis,
};
