
"use strict";

// Phase 7.28.6C3A — Admin request preflight.
//
// Checks durable request history before reserving
// a MongoDB lease.
//
// Does not call Gemini, LangGraph, or write messages.

const {
  validateTrustedAdmin
} = require("../agents/admin.agent");

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(code, status) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

// =====================================================
// FACTORY
// =====================================================

function createAdminRequestPreflight({
  idempotency,
  requestLease
} = {}) {

  if (
    typeof idempotency?.lookup !== "function" ||
    typeof requestLease?.acquire !== "function"
  ) {
    throw fail(
      "ADMIN_REQUEST_PREFLIGHT_CONFIG_INVALID",
      500
    );
  }

  // ===================================================
  // CHECK PERSISTED REQUEST
  // ===================================================

  async function checkExisting(input) {

    const result =
      await idempotency.lookup(input);

    if (
      !result ||
      typeof result !== "object"
    ) {
      throw fail(
        "ADMIN_REQUEST_PREFLIGHT_RESULT_INVALID",
        503
      );
    }

    // Completed retry: return the saved answer.

    if (result.status === "completed") {

      if (
        !result.userMessage ||
        !result.assistantMessage ||
        typeof result.assistantMessage.content !==
          "string" ||
        !result.assistantMessage.content.trim()
      ) {
        throw fail(
          "ADMIN_REQUEST_PREFLIGHT_RESULT_INVALID",
          503
        );
      }

      return {
        status: "completed",
        userMessage: result.userMessage,
        assistantMessage: result.assistantMessage
      };
    }

    if (result.status === "processing") {
      return { status: "processing" };
    }

    if (result.status === "failed") {
      return { status: "failed" };
    }

    if (result.status === "new") {
      return { status: "new" };
    }

    throw fail(
      "ADMIN_REQUEST_PREFLIGHT_RESULT_INVALID",
      503
    );
  }

  // ===================================================
  // PREPARE AN ADMIN REQUEST
  // ===================================================

  async function prepare({
    trustedAuthContext,
    conversationId,
    clientRequestId,
    content
  } = {}) {

    // Identity must come from backend authentication.

    const auth =
      validateTrustedAdmin(
        trustedAuthContext
      );

    const lookupInput = {
      trustedAuthContext: auth,
      conversationId,
      clientRequestId,
      content
    };

    // ===============================================
    // FIRST IDEMPOTENCY CHECK
    // ===============================================

    const first =
      await checkExisting(
        lookupInput
      );

    // Existing requests must not run again.

    if (first.status !== "new") {
      return first;
    }

    // ===============================================
    // ATOMIC LEASE ACQUISITION
    // ===============================================

    const reservation =
      await requestLease.acquire({
        trustedAuthContext: auth,
        conversationId,
        clientRequestId
      });

    // Another request may already hold the lease.

    if (
      reservation?.status ===
      "processing"
    ) {

      const newest =
        await checkExisting(
          lookupInput
        );

      // A concurrent request may have completed
      // while the current request was waiting.

      if (
        newest.status === "completed" ||
        newest.status === "failed"
      ) {
        return newest;
      }

      return {
        status: "processing"
      };
    }

    // ===============================================
    // VALIDATE LEASE RESULT
    // ===============================================

    if (
      reservation?.status !== "acquired" ||

      !UUID_V4.test(
        reservation.leaseId ?? ""
      ) ||

      !UUID_V4.test(
        reservation.graphThreadId ?? ""
      ) ||

      reservation.clientRequestId !==
        clientRequestId ||

      !Number.isSafeInteger(
        reservation.memoryVersion
      ) ||

      reservation.memoryVersion < 0 ||

      !(reservation.expiresAt instanceof Date) ||

      !Number.isFinite(
        reservation.expiresAt.getTime()
      )
    ) {
      throw fail(
        "ADMIN_REQUEST_PREFLIGHT_LEASE_INVALID",
        503
      );
    }

    // ===============================================
    // SECOND IDEMPOTENCY CHECK
    //
    // Detect a canonical user message that became
    // visible between the first lookup and the lease.
    // ===============================================

    const second =
      await checkExisting(
        lookupInput
      );

    if (
      second.status !== "new"
    ) {

      // Do not automatically release here.
      // Previous unfinished work may require
      // explicit recovery.

      throw fail(
        "ADMIN_REQUEST_RECOVERY_REQUIRED",
        409
      );
    }

    // ===============================================
    // READY FOR TRANSCRIPT PERSISTENCE
    //
    // This token is backend-internal.
    // Never return it directly to the frontend.
    // ===============================================

    return Object.freeze({
      status: "ready",

      leaseId:
        reservation.leaseId,

      clientRequestId,

      graphThreadId:
        reservation.graphThreadId,

      memoryVersion:
        reservation.memoryVersion,

      expiresAt:
        reservation.expiresAt
    });
  }

  return Object.freeze({
    prepare
  });
}

module.exports = {
  createAdminRequestPreflight
};
