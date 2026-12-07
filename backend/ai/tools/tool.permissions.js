
"use strict";

// ======================================================
// SMART PHARMACY AI
// PHASE 6 - STEP 3I.2A
// ROLE-BASED TOOL PERMISSION POLICY
//
// Responsibilities:
// - Define tools permitted for each role
// - Preserve Phase 5 pharmacy permissions
// - Add verified medical RAG for all three roles
// - Reject unsupported roles and tools
//
// This file is only the permission policy.
//
// A permitted tool must ALSO be registered
// in the secure AI tool registry before Gemini
// can discover or execute it.
// ======================================================

// ======================================================
// 1. ADMIN TOOLS
// ======================================================

const ADMIN_TOOLS = Object.freeze([
  // Medicine tools
  "search_medicines",
  "get_medicine_details",

  // Manufacturer tools
  "search_manufacturer_medicines",
  "list_manufacturers",
  "get_manufacturer_details",

  // Inventory tools
  "get_inventory_summary",
  "search_inventory",
  "get_medicine_batches",
  "get_low_stock_medicines",
  "get_expiring_batches",

  // Public availability
  "check_public_availability",

  // Planned Admin analytics tools (Phase 7)
  "get_sales_summary",
  "get_sales_trends",
  "get_top_selling_medicines",
  "get_sales_by_manufacturer",
  "get_medicine_sales_history",
  "get_stock_risk_analysis",

  // Phase 6 - Verified Medical RAG
  "search_verified_medical_knowledge",
]);

// ======================================================
// 2. PHARMACIST TOOLS
// ======================================================

const PHARMACIST_TOOLS = Object.freeze([
  // Medicine tools
  "search_medicines",
  "get_medicine_details",

  // Manufacturer tools
  "search_manufacturer_medicines",
  "list_manufacturers",
  "get_manufacturer_details",

  // Inventory tools
  "get_inventory_summary",
  "search_inventory",
  "get_medicine_batches",
  "get_low_stock_medicines",
  "get_expiring_batches",

  // Public availability
  "check_public_availability",

  // Phase 6 - Verified Medical RAG
  "search_verified_medical_knowledge",
]);

// ======================================================
// 3. CUSTOMER TOOLS
// ======================================================

const CUSTOMER_TOOLS = Object.freeze([
  // Public-safe medicine information
  "search_public_medicines",
  "check_public_availability",

  // Authenticated customer's own purchases
  "get_my_purchases",
  "get_my_purchase_details",

  // Phase 6 - Verified Medical RAG
  "search_verified_medical_knowledge",
]);

// ======================================================
// 4. IMMUTABLE ROLE POLICY
// ======================================================

const ROLE_TO_TOOLS = Object.freeze({
  Admin: ADMIN_TOOLS,
  Pharmacist: PHARMACIST_TOOLS,
  Customer: CUSTOMER_TOOLS,
});

// ======================================================
// 5. RETURN TOOLS FOR A ROLE
//
// Return a new array to prevent callers from
// modifying the actual permission policy.
// ======================================================

function getAllowedTools(role) {
  if (
    typeof role !== "string" ||
    !Object.prototype.hasOwnProperty.call(
      ROLE_TO_TOOLS,
      role
    )
  ) {
    return [];
  }

  return [...ROLE_TO_TOOLS[role]];
}

// ======================================================
// 6. CHECK TOOL PERMISSION
// ======================================================

function isToolAllowed(role, toolName) {
  if (
    typeof toolName !== "string" ||
    !toolName
  ) {
    return false;
  }

  return getAllowedTools(role).includes(toolName);
}

// ======================================================
// 7. REQUIRE TOOL PERMISSION
//
// Fail closed for unknown roles and tool names.
// This function must be used by the registry
// at tool-execution time.
//
// The registry must separately enforce trusted
// user identity and validated tool arguments.
// ======================================================

function requireToolAllowed(role, toolName) {
  if (!isToolAllowed(role, toolName)) {
    const error = new Error(
      "AI tool is not permitted."
    );

    error.name = "AiToolPermissionError";
    error.status = 403;
    error.code = "AI_TOOL_FORBIDDEN";

    throw error;
  }

  return true;
}

// ======================================================
// 8. EXPORTS
//
// Preserve the original Phase 5 interface.
// ======================================================

module.exports = {
  getAllowedTools,
  isToolAllowed,
  requireToolAllowed,
};
