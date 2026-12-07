
"use strict";

// =====================================================
// PHASE 7.28.6C2A — ADMIN REQUEST LEASE RELEASE
//
// Release only the exact active MongoDB lease.
//
// Internal service only.
// Call AFTER the assistant outcome is durably saved.
//
// Persistent request idempotency will be implemented
// in the following step.
// =====================================================

const {
  ObjectId
} = require("mongodb");

const {
  validateTrustedAdmin
} = require("../agents/admin.agent");

// =====================================================
// VALIDATION
// =====================================================

const OBJECT_ID_RE =
  /^[0-9a-f]{24}$/i;

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// =====================================================
// ERROR HELPER
// =====================================================

function fail(code, status) {
  const error = new Error(code);

  error.code = code;
  error.status = status;

  return error;
}

// =====================================================
// CREATE LEASE RELEASE SERVICE
// =====================================================

function createAdminRequestLeaseRelease({
  conversationsCollection,
  now = () => new Date()
} = {}) {

  if (
    typeof conversationsCollection?.findOneAndUpdate !==
      "function" ||
    typeof conversationsCollection?.findOne !==
      "function" ||
    typeof now !== "function"
  ) {
    throw fail(
      "ADMIN_REQUEST_RELEASE_CONFIG_INVALID",
      500
    );
  }

  // ===================================================
  // RELEASE ONE OWNED ACTIVE REQUEST
  // ===================================================

  async function release({
    trustedAuthContext,
    conversationId,
    clientRequestId,
    leaseId,
    graphThreadId,
    memoryVersion
  } = {}) {

    // Trusted authentication only.

    const auth =
      validateTrustedAdmin(
        trustedAuthContext
      );

    // ===============================================
    // VALIDATE CONVERSATION ID
    // ===============================================

    if (
      typeof conversationId !== "string" ||
      !OBJECT_ID_RE.test(conversationId)
    ) {
      throw fail(
        "ADMIN_CONVERSATION_ID_INVALID",
        400
      );
    }

    // ===============================================
    // VALIDATE BACKEND LEASE PARAMETERS
    // ===============================================

    if (
      typeof clientRequestId !== "string" ||
      !UUID_V4_RE.test(clientRequestId) ||

      typeof leaseId !== "string" ||
      !UUID_V4_RE.test(leaseId) ||

      typeof graphThreadId !== "string" ||
      !UUID_V4_RE.test(graphThreadId) ||

      !Number.isSafeInteger(memoryVersion) ||
      memoryVersion < 0
    ) {
      throw fail(
        "ADMIN_REQUEST_LEASE_TOKEN_INVALID",
        400
      );
    }

    const currentTime = now();

    if (
      !(currentTime instanceof Date) ||
      !Number.isFinite(
        currentTime.getTime()
      )
    ) {
      throw fail(
        "ADMIN_REQUEST_CLOCK_INVALID",
        500
      );
    }

    // ===============================================
    // AUTHENTICATED OWNER FILTER
    // ===============================================

    const owner = {
      _id: new ObjectId(conversationId),

      userId: auth.userId,

      role: "Admin",

      kind: "admin",

      status: "active"
    };

    // ===============================================
    // ATOMIC COMPARE-AND-SET RELEASE
    //
    // All conditions must match:
    // - Authenticated Admin owner
    // - Active conversation
    // - Same checkpoint thread
    // - Same memory generation
    // - Same backend lease ID
    // - Same client request ID
    // - Lease has not expired
    //
    // A stale or replaced lease cannot unlock
    // another request.
    // ===============================================

    let released;

    try {
      released =
        await conversationsCollection
          .findOneAndUpdate(
            {
              ...owner,

              graphThreadId,

              memoryVersion,

              "activeRequest.leaseId":
                leaseId,

              "activeRequest.clientRequestId":
                clientRequestId,

              "activeRequest.memoryVersion":
                memoryVersion,

              "activeRequest.expiresAt": {
                $gt: currentTime
              }
            },

            {
              $set: {
                activeRequest: null,

                updatedAt: currentTime
              }
            },

            {
              returnDocument: "after",

              includeResultMetadata: false,

              projection: {
                _id: 1,
                activeRequest: 1
              }
            }
          );

    } catch (_) {
      throw fail(
        "ADMIN_REQUEST_LEASE_RELEASE_FAILED",
        503
      );
    }

    // ===============================================
    // SUCCESSFUL RELEASE
    // ===============================================

    if (released) {
      return Object.freeze({
        status: "released"
      });
    }

    // ===============================================
    // NO MATCH: CHECK OWNERSHIP
    //
    // Never reveal another Admin's conversation.
    // ===============================================

    let owned;

    try {
      owned =
        await conversationsCollection.findOne(
          owner,

          {
            projection: {
              _id: 1
            }
          }
        );

    } catch (_) {
      throw fail(
        "ADMIN_CONVERSATION_LOOKUP_FAILED",
        503
      );
    }

    if (!owned) {
      throw fail(
        "ADMIN_CONVERSATION_NOT_FOUND",
        404
      );
    }

    // ===============================================
    // STALE OR ALREADY-RELEASED LEASE
    // ===============================================

    throw fail(
      "ADMIN_REQUEST_LEASE_STALE",
      409
    );
  }

  return Object.freeze({
    release
  });
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  createAdminRequestLeaseRelease
};
