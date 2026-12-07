
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_inventory_summary";

// MySQL may return aggregate values as strings.
// Validate them before returning numerical results.
function safeCount(value) {
  const validType =
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint";

  if (
    !validType ||
    (typeof value === "string" &&
      !/^\d+$/.test(value))
  ) {
    throw new Error(
      "Invalid inventory summary result."
    );
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 0
  ) {
    throw new Error(
      "Invalid inventory summary result."
    );
  }

  return number;
}

async function getInventorySummary({
  role,
} = {}) {
  // Authorization before accessing the database.
  requireToolAllowed(role, TOOL_NAME);

  // An aggregate query returns one summary row,
  // regardless of the number of medicines.
  //
  // Available stock follows the existing
  // batch inventory eligibility rules.
  const sql = `
    SELECT
      COUNT(*) AS active_medicine_count,

      COALESCE(SUM(
        CASE
          WHEN s.available_units > 0 THEN 1
          ELSE 0
        END
      ), 0) AS medicines_with_stock,

      COALESCE(
        SUM(s.eligible_batch_count),
        0
      ) AS available_batch_count,

      COALESCE(
        SUM(s.available_units),
        0
      ) AS total_available_units,

      COALESCE(SUM(
        CASE
          WHEN s.available_units <= s.reorder_level
          THEN 1
          ELSE 0
        END
      ), 0) AS low_stock_medicines,

      COALESCE(SUM(
        CASE
          WHEN s.available_units = 0 THEN 1
          ELSE 0
        END
      ), 0) AS out_of_stock_medicines,

      COALESCE(
        SUM(s.expiring_soon_batch_count),
        0
      ) AS expiring_soon_batches

    FROM (
      SELECT
        m.medicine_id,
        m.reorder_level,

        COALESCE(
          SUM(b.stock_quantity),
          0
        ) AS available_units,

        COUNT(b.batch_id) AS eligible_batch_count,

        COALESCE(SUM(
          CASE
            WHEN b.batch_id IS NOT NULL
              AND b.expiry_date <=
                DATE_ADD(CURDATE(), INTERVAL 10 DAY)
            THEN 1
            ELSE 0
          END
        ), 0) AS expiring_soon_batch_count

      FROM medicines m

      INNER JOIN manufacturers mf
        ON m.manufacturer_id = mf.manufacturer_id

      LEFT JOIN medicine_batches b
        ON b.medicine_id = m.medicine_id
        AND b.is_active = 1
        AND b.stock_quantity > 0
        AND b.expiry_date >= CURDATE()

      WHERE
        m.is_active = 1
        AND mf.is_active = 1

      GROUP BY
        m.medicine_id,
        m.reorder_level
    ) AS s
  `;

  const [rows] = await db.execute(sql);

  const result = rows[0];

  if (!result) {
    throw new Error(
      "Invalid inventory summary result."
    );
  }

  return {
    tool: TOOL_NAME,

    summary: {
      activeMedicineCount:
        safeCount(result.active_medicine_count),

      medicinesWithStock:
        safeCount(result.medicines_with_stock),

      availableBatchCount:
        safeCount(result.available_batch_count),

      totalAvailableUnits:
        safeCount(result.total_available_units),

      lowStockMedicines:
        safeCount(result.low_stock_medicines),

      outOfStockMedicines:
        safeCount(result.out_of_stock_medicines),

      expiringSoonBatches:
        safeCount(result.expiring_soon_batches),
    },

    expiryWindowDays: 10,

    note:
      "Inventory uses active medicines, active " +
      "manufacturers and active batches with " +
      "positive stock that have not expired. " +
      "Low stock includes out-of-stock medicines. " +
      "Expiring-soon counts eligible batches " +
      "expiring within 10 days, including today.",
  };
}

module.exports = {
  getInventorySummary,
};
