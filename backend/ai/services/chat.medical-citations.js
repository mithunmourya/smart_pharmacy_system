
"use strict";

// ============================================================
// PHASE 6 - SERVER-SIDE MEDICAL CITATION VALIDATOR
//
// Smart Pharmacy Management System
//
// Responsibilities:
// - Validate medical citations before MongoDB persistence
// - Allow only citation IDs from the current trusted request
// - Reject fabricated medical citations
// - Reject internal tool names used as citations
// - Reject unsupported bracketed citation markers
//
// This module does not call Gemini, MongoDB or MySQL.
// It does not modify pharmacy records.
//
// IMPORTANT:
// The caller must supply citation IDs collected from
// successful, authenticated medical retrieval tool results.
//
// Citations from user text or previous conversations
// are NOT trusted evidence.
// ============================================================

// ============================================================
// 1. VALID MEDICAL CITATION ID FORMAT
//
// Expected example:
//
// medical-507f1f77bcf86cd799439011-1
//
// The actual ID must have been returned by the
// authorized medical retrieval tool.
// ============================================================

const MEDICAL_CITATION_ID =
  /^medical-[0-9a-f]{24}-[1-9][0-9]{0,2}$/;

// ============================================================
// 2. BRACKETED CITATION FORMAT
//
// Examples:
//
// [medical-507f1f77bcf86cd799439011-1]
//
// [search_verified_medical_knowledge]
//
// [Source 1]
//
// Only exact, authorized citation IDs are allowed.
// ============================================================

const BRACKETED_MARKER =
  /\[([^\[\]\r\n]{1,180})\]/g;

// ============================================================
// 3. INTERNAL TOOL NAME DETECTION
// ============================================================

const INTERNAL_MEDICAL_TOOL =
  /\bsearch_verified_medical_knowledge\b/;

// ============================================================
// 4. STANDARD CITATION VALIDATION ERROR
// ============================================================

class MedicalCitationValidationError extends Error {
  constructor() {
    super(
      "The AI response contains an unverified medical citation"
    );

    this.name =
      "MedicalCitationValidationError";

    this.code =
      "AI_MEDICAL_CITATION_INVALID";

    this.status = 503;

    this.statusCode = 503;
  }
}

// ============================================================
// 5. FAIL CLOSED
//
// Invalid citations must never be silently approved.
// ============================================================

function invalidCitation() {
  throw new MedicalCitationValidationError();
}

// ============================================================
// 6. VALIDATE FINAL MEDICAL CITATIONS
//
// Input:
//
// {
//   text: "Final Gemini answer",
//   allowedCitationIds: [
//     "medical-507f1f77bcf86cd799439011-1"
//   ]
// }
//
// Output:
//
// Validated assistant text.
//
// Invalid citations cause a controlled error.
// ============================================================

function validateMedicalCitations({
  text,
  allowedCitationIds = [],
} = {}) {

  // ==========================================================
  // STEP 1 - VALIDATE INPUT
  // ==========================================================

  if (
    typeof text !== "string" ||
    !text.trim() ||
    !Array.isArray(allowedCitationIds)
  ) {
    invalidCitation();
  }

  // ==========================================================
  // STEP 2 - BUILD TRUSTED CITATION ALLOWLIST
  //
  // These IDs must be collected from the real medical
  // tool execution results, NOT from Gemini-generated text.
  // ==========================================================

  const allowed = new Set();

  for (const id of allowedCitationIds) {

    if (
      typeof id !== "string" ||
      !MEDICAL_CITATION_ID.test(id)
    ) {
      invalidCitation();
    }

    allowed.add(id);
  }

  // ==========================================================
  // STEP 3 - NORMALIZE FINAL RESPONSE
  // ==========================================================

  const answer = text.trim();

  // ==========================================================
  // STEP 4 - BLOCK INTERNAL MEDICAL TOOL IDENTIFIERS
  //
  // An internal tool name is not a medical citation.
  //
  // This blocks both:
  //
  // [search_verified_medical_knowledge]
  //
  // and plain-text use of the internal tool identifier.
  // ==========================================================

  if (
    INTERNAL_MEDICAL_TOOL.test(answer)
  ) {
    invalidCitation();
  }

  // ==========================================================
  // STEP 5 - VALIDATE EVERY BRACKETED MARKER
  //
  // Only citation IDs present in the trusted allowlist
  // are accepted.
  //
  // A response with zero approved medical citations
  // must not include any citation markers.
  // ==========================================================

  const markers =
    answer.matchAll(BRACKETED_MARKER);

  for (const marker of markers) {

    const citedId = marker[1];

    // Treat square-bracketed output conservatively.
    // This may reject ordinary bracketed notation,
    // but prevents unknown bracketed source markers
    // from being silently accepted.

    if (!allowed.has(citedId)) {
      invalidCitation();
    }
  }

  // ==========================================================
  // STEP 6 - REJECT MALFORMED CITATION BRACKETS
  //
  // Protect against:
  //
  // [[medical-...]]
  // [medical-...
  // medical-...]
  // []
  //
  // Valid markers have already been checked above.
  // ==========================================================

  const withoutVerifiedMarkers =
    answer.replace(
      BRACKETED_MARKER,
      ""
    );

  if (
    withoutVerifiedMarkers.includes("[") ||
    withoutVerifiedMarkers.includes("]")
  ) {
    invalidCitation();
  }

  // ==========================================================
  // STEP 7 - RETURN VALIDATED RESPONSE
  //
  // This content can be passed to the existing MongoDB
  // completion flow once the orchestrator is integrated.
  // ==========================================================

  return answer;
}

// ============================================================
// 7. MODULE EXPORTS
// ============================================================

module.exports = {
  MedicalCitationValidationError,
  validateMedicalCitations,
};
