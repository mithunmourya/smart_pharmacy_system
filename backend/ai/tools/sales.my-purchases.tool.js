
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_my_purchases";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const PAYMENT_MODES = new Set([
  "Cash",
  "Card",
  "UPI",
]);

function invalidArguments(message) {
  const error = new Error(message);

  error.status = 400;
  error.code = "AI_TOOL_INVALID_ARGUMENTS";

  return error;
}

function invalidAuthContext() {
  const error = new Error(
    "Valid authenticated customer context is required."
  );

  error.status = 401;
  error.code = "AI_AUTH_CONTEXT_INVALID";

  return error;
}

function invalidResult() {
  return new Error(
    "Invalid customer purchase history result."
  );
}

function safePositiveId(value) {
  const number = Number(value);

  if (
    (
      typeof value !== "number" &&
      typeof value !== "string"
    ) ||
    (
      typeof value === "string" &&
      !/^[1-9]\d*$/.test(value)
    ) ||
    !Number.isSafeInteger(number) ||
    number <= 0
  ) {
    throw invalidResult();
  }

  return number;
}

function safeAmount(value) {
  // MySQL DECIMAL(10,2) is returned as a string
  // by this project's mysql2 configuration.
  //
  // Preserve exact decimal text instead of
  // introducing JavaScript floating-point errors.
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,7})\.\d{2}$/.test(value)
  ) {
    throw invalidResult();
  }

  return value;
}

function safePurchaseTimestamp(value) {
  // UNIX_TIMESTAMP from MySQL represents an
  // absolute time, avoiding ambiguous local dates.
  const seconds = Number(value);

  if (
    (
      typeof value !== "number" &&
      typeof value !== "string"
    ) ||
    (
      typeof value === "string" &&
      !/^\d+$/.test(value)
    ) ||
    !Number.isSafeInteger(seconds) ||
    seconds < 0
  ) {
    throw invalidResult();
  }

  const date = new Date(seconds * 1000);

  if (Number.isNaN(date.getTime())) {
    throw invalidResult();
  }

  return date.toISOString();
}

async function getMyPurchases(
  trustedAuthContext,
  toolArguments = {}
) {
  // ==========================================
  // 1. AUTHORIZATION
  // ==========================================

  // trustedAuthContext MUST originate from
  // verified backend authentication (req.user).
  // Never construct it from Gemini tool arguments.
  requireToolAllowed(
    trustedAuthContext?.role,
    TOOL_NAME
  );

  const customerId =
    trustedAuthContext?.userId;

  if (
    !Number.isSafeInteger(customerId) ||
    customerId <= 0
  ) {
    throw invalidAuthContext();
  }

  // ==========================================
  // 2. STRICT TOOL ARGUMENT VALIDATION
  // ==========================================

  if (
    !toolArguments ||
    typeof toolArguments !== "object" ||
    Array.isArray(toolArguments)
  ) {
    throw invalidArguments(
      "Invalid purchase history arguments."
    );
  }

  // The only allowed Gemini-controlled argument
  // is limit. Explicitly reject any attempt to
  // provide customerId, userId, role, etc.
  const allowedKeys = new Set(["limit"]);

  for (const key of Object.keys(toolArguments)) {
    if (!allowedKeys.has(key)) {
      throw invalidArguments(
        "Unsupported purchase history argument."
      );
    }
  }

  const limit =
    toolArguments.limit === undefined
      ? DEFAULT_LIMIT
      : toolArguments.limit;

  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT
  ) {
    throw invalidArguments(
      "Purchase limit must be an integer from 1 to 50."
    );
  }

  // ==========================================
  // 3. READ-ONLY OWNERSHIP-BOUND QUERY
  // ==========================================

  const sql = `
    SELECT
      s.sale_id,
      s.total_amount,
      s.payment_mode,

      UNIX_TIMESTAMP(
        s.created_at
      ) AS created_at_epoch,

      p.name AS pharmacist_name

    FROM sales s

    INNER JOIN users p
      ON s.pharmacist_id = p.user_id

    WHERE s.customer_id = ?

    ORDER BY
      s.created_at DESC,
      s.sale_id DESC

    LIMIT ?
  `;

  // customerId comes ONLY from trusted auth.
  // Fetch one additional row for hasMore.
  const [rows] = await db.execute(sql, [
    customerId,
    String(limit + 1),
  ]);

  if (!Array.isArray(rows)) {
    throw invalidResult();
  }

  // ==========================================
  // 4. NORMALIZE APPROVED PURCHASE FIELDS
  // ==========================================

  const purchases = rows
    .slice(0, limit)
    .map((row) => {
      if (
        !row ||
        !PAYMENT_MODES.has(row.payment_mode) ||
        typeof row.pharmacist_name !== "string"
      ) {
        throw invalidResult();
      }

      return {
        saleId: safePositiveId(row.sale_id),

        totalAmount:
          safeAmount(row.total_amount),

        paymentMode: row.payment_mode,

        purchasedAt:
          safePurchaseTimestamp(
            row.created_at_epoch
          ),

        pharmacistName:
          row.pharmacist_name,
      };
    });

  // ==========================================
  // 5. SAFE RESPONSE
  // ==========================================

  return {
    tool: TOOL_NAME,

    count: purchases.length,

    hasMore: rows.length > limit,

    purchases,

    note:
      purchases.length === 0
        ? "No purchases found for the authenticated customer."
        : "These purchases belong to the authenticated " +
          "customer. Amounts represent historical sale " +
          "totals. Results are ordered newest first. " +
          "More purchases may exist if hasMore is true.",
  };
}

module.exports = {
  getMyPurchases,
};
