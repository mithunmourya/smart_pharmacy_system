
"use strict";

const db = require("../../config/db");

const {
  requireToolAllowed,
} = require("./tool.permissions");

const TOOL_NAME = "get_my_purchase_details";

const MAX_ITEMS = 50;

const PAYMENT_MODES = new Set([
  "Cash",
  "Card",
  "UPI",
]);

// ==========================================
// ERROR HELPERS
// ==========================================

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

function purchaseNotFound() {
  const error = new Error("Purchase not found.");

  error.status = 404;
  error.code = "AI_PURCHASE_NOT_FOUND";

  return error;
}

function invalidResult() {
  return new Error(
    "Invalid customer purchase details result."
  );
}

// ==========================================
// DATA VALIDATION HELPERS
// ==========================================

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

function safePositiveQuantity(value) {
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
  // Preserve MySQL DECIMAL(10,2) precision.
  // Avoid JavaScript floating-point conversion.

  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,7})\.\d{2}$/.test(value)
  ) {
    throw invalidResult();
  }

  return value;
}

function safeTimestamp(value) {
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

function safeText(value) {
  if (
    typeof value !== "string" ||
    value.trim().length === 0
  ) {
    throw invalidResult();
  }

  return value;
}

// ==========================================
// CUSTOMER PURCHASE DETAILS TOOL
// ==========================================

async function getMyPurchaseDetails(
  trustedAuthContext,
  toolArguments = {}
) {
  // ========================================
  // 1. ROLE AUTHORIZATION
  // ========================================

  requireToolAllowed(
    trustedAuthContext?.role,
    TOOL_NAME
  );

  // Identity MUST come from verified
  // backend authentication (req.user).

  const customerId =
    trustedAuthContext?.userId;

  if (
    !Number.isSafeInteger(customerId) ||
    customerId <= 0
  ) {
    throw invalidAuthContext();
  }

  // ========================================
  // 2. STRICT ARGUMENT VALIDATION
  // ========================================

  if (
    !toolArguments ||
    typeof toolArguments !== "object" ||
    Array.isArray(toolArguments)
  ) {
    throw invalidArguments(
      "Invalid purchase details arguments."
    );
  }

  // Gemini can provide only saleId.
  // It cannot provide customerId, userId,
  // role, or other authorization details.

  const allowedKeys = new Set([
    "saleId",
  ]);

  for (const key of Object.keys(toolArguments)) {
    if (!allowedKeys.has(key)) {
      throw invalidArguments(
        "Unsupported purchase details argument."
      );
    }
  }

  const { saleId } = toolArguments;

  if (
    !Number.isSafeInteger(saleId) ||
    saleId <= 0
  ) {
    throw invalidArguments(
      "saleId must be a positive safe integer."
    );
  }

  // ========================================
  // 3. VERIFY PURCHASE OWNERSHIP
  // ========================================

  const purchaseSql = `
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

    WHERE
      s.sale_id = ?
      AND s.customer_id = ?

    LIMIT 1
  `;

  // Crucial security condition:
  //
  // The sale must belong to the
  // authenticated customer.
  //
  // Another customer's sale returns
  // exactly the same 404 as a missing sale.

  const [purchaseRows] = await db.execute(
    purchaseSql,
    [
      saleId,
      customerId,
    ]
  );

  if (!Array.isArray(purchaseRows)) {
    throw invalidResult();
  }

  if (purchaseRows.length === 0) {
    throw purchaseNotFound();
  }

  const purchaseRow = purchaseRows[0];

  if (
    !purchaseRow ||
    !PAYMENT_MODES.has(
      purchaseRow.payment_mode
    )
  ) {
    throw invalidResult();
  }

  // ========================================
  // 4. RETRIEVE OWNED PURCHASE ITEMS
  // ========================================

  // This query executes ONLY after the
  // purchase ownership check succeeds.
  //
  // Recheck ownership in this query too
  // for defense in depth.

  const itemsSql = `
    SELECT
      si.sale_item_id,
      si.quantity,
      si.selling_price,
      si.subtotal,

      m.name AS medicine_name,

      mf.name AS manufacturer_name,

      b.batch_number

    FROM sale_items si

    INNER JOIN sales s
      ON si.sale_id = s.sale_id

    INNER JOIN medicines m
      ON si.medicine_id = m.medicine_id

    INNER JOIN manufacturers mf
      ON m.manufacturer_id = mf.manufacturer_id

    INNER JOIN medicine_batches b
      ON si.batch_id = b.batch_id

    WHERE
      si.sale_id = ?
      AND s.customer_id = ?

    ORDER BY si.sale_item_id ASC

    LIMIT ${MAX_ITEMS + 1}
  `;

  // Fetch one extra item to detect whether
  // additional purchase items exist. MAX_ITEMS is a fixed internal integer.

  const [itemRows] = await db.execute(
    itemsSql,
    [
      saleId,
      customerId,
    ]
  );

  if (!Array.isArray(itemRows)) {
    throw invalidResult();
  }

  // ========================================
  // 5. NORMALIZE PURCHASE ITEMS
  // ========================================

  const items = itemRows
    .slice(0, MAX_ITEMS)
    .map((row) => {
      if (!row) {
        throw invalidResult();
      }

      return {
        medicineName:
          safeText(row.medicine_name),

        manufacturerName:
          safeText(row.manufacturer_name),

        batchNumber:
          safeText(row.batch_number),

        quantity:
          safePositiveQuantity(row.quantity),

        sellingPrice:
          safeAmount(row.selling_price),

        subtotal:
          safeAmount(row.subtotal),
      };
    });

  // ========================================
  // 6. NORMALIZE PURCHASE DETAILS
  // ========================================

  const purchase = {
    saleId:
      safePositiveId(purchaseRow.sale_id),

    totalAmount:
      safeAmount(purchaseRow.total_amount),

    paymentMode:
      purchaseRow.payment_mode,

    purchasedAt:
      safeTimestamp(
        purchaseRow.created_at_epoch
      ),

    pharmacistName:
      safeText(
        purchaseRow.pharmacist_name
      ),

    items,
  };

  // ========================================
  // 7. RETURN SAFE RESPONSE
  // ========================================

  return {
    tool: TOOL_NAME,

    purchase,

    itemCount: items.length,

    hasMoreItems:
      itemRows.length > MAX_ITEMS,

    note:
      "Purchase details belong to the authenticated " +
      "customer. Prices are historical transaction " +
      "prices, not current medicine prices. " +
      "No internal stock quantities or purchase " +
      "costs are included.",
  };
}

module.exports = {
  getMyPurchaseDetails,
};
