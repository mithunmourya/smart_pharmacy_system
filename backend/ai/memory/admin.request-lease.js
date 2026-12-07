
"use strict";

// Phase 7.28.6C1: reserve one Admin turn atomically.
// Internal service only.
// Persistent completed-request idempotency comes next.

const { randomUUID } = require("node:crypto");
const { ObjectId } = require("mongodb");

const {
  validateTrustedAdmin
} = require("../agents/admin.agent");

const OBJECT_ID = /^[0-9a-f]{24}$/i;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DEFAULT_LEASE_MS = 180000;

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
// CREATE REQUEST LEASE SERVICE
// =====================================================

function createAdminRequestLease({
  conversationsCollection,
  leaseMs = DEFAULT_LEASE_MS,
  now = () => new Date()
} = {}) {

  if (
    typeof conversationsCollection?.findOne !==
      "function" ||
    typeof conversationsCollection?.findOneAndUpdate !==
      "function"
  ) {
    throw fail(
      "ADMIN_CONVERSATION_STORE_INVALID",
      500
    );
  }

  if (
    !Number.isSafeInteger(leaseMs) ||
    leaseMs < 10000 ||
    leaseMs > 600000 ||
    typeof now !== "function"
  ) {
    throw fail(
      "ADMIN_REQUEST_LEASE_CONFIG_INVALID",
      500
    );
  }

  // ===================================================
  // LOAD ONLY AN OWNED ADMIN CONVERSATION
  // ===================================================

  async function readOwned(filter) {
    let doc;

    try {
      doc = await conversationsCollection.findOne(
        filter,
        {
          projection: {
            _id: 1,
            userId: 1,
            role: 1,
            kind: 1,
            status: 1,
            graphThreadId: 1,
            memoryVersion: 1,
            activeRequest: 1
          }
        }
      );

    } catch (_) {
      throw fail(
        "ADMIN_CONVERSATION_LOOKUP_FAILED",
        503
      );
    }

    if (
      !doc ||
      String(doc._id) !== String(filter._id) ||
      doc.userId !== filter.userId ||
      doc.role !== "Admin" ||
      doc.kind !== "admin" ||
      doc.status !== "active"
    ) {
      throw fail(
        "ADMIN_CONVERSATION_NOT_FOUND",
        404
      );
    }

    return doc;
  }

  // ===================================================
  // INTERPRET AN EXISTING LEASE
  // ===================================================

  function inspectExistingRequest(
    doc,
    clientRequestId,
    currentTime
  ) {

    if (!doc.activeRequest) {
      return null;
    }

    const active = doc.activeRequest;

    const expiry =
      active.expiresAt instanceof Date
        ? active.expiresAt.getTime()
        : NaN;

    // Never automatically steal an expired lease.
    // Its execution may still have unfinished tools.

    if (
      !Number.isFinite(expiry) ||
      expiry <= currentTime.getTime()
    ) {
      throw fail(
        "ADMIN_REQUEST_RECOVERY_REQUIRED",
        409
      );
    }

    // The same in-flight request is already running.

    if (
      active.clientRequestId ===
      clientRequestId
    ) {
      return Object.freeze({
        status: "processing"
      });
    }

    // Another request owns this conversation.

    throw fail(
      "ADMIN_CONVERSATION_BUSY",
      409
    );
  }

  // ===================================================
  // ATOMIC LEASE ACQUISITION
  // ===================================================

  async function acquire({
    trustedAuthContext,
    conversationId,
    clientRequestId
  } = {}) {

    // Authentication must come from the backend.

    const auth =
      validateTrustedAdmin(
        trustedAuthContext
      );

    if (
      typeof conversationId !== "string" ||
      !OBJECT_ID.test(conversationId)
    ) {
      throw fail(
        "ADMIN_CONVERSATION_ID_INVALID",
        400
      );
    }

    if (
      typeof clientRequestId !== "string" ||
      !UUID_V4.test(clientRequestId)
    ) {
      throw fail(
        "ADMIN_REQUEST_ID_INVALID",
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
    // OWNER-SCOPED QUERY
    // ===============================================

    const owned = {
      _id: new ObjectId(conversationId),

      userId: auth.userId,

      role: "Admin",

      kind: "admin",

      status: "active"
    };

    // Read validates the conversation.
    // The atomic update below is the actual lock.

    const doc =
      await readOwned(owned);

    // ===============================================
    // CHECK STORED GRAPH THREAD
    // ===============================================

    if (
      typeof doc.graphThreadId !== "string" ||
      !UUID_V4.test(doc.graphThreadId)
    ) {
      throw fail(
        "ADMIN_CHECKPOINT_THREAD_INVALID",
        503
      );
    }

    // ===============================================
    // CHECK MEMORY GENERATION
    // ===============================================

    if (
      !Number.isSafeInteger(
        doc.memoryVersion
      ) ||
      doc.memoryVersion < 0
    ) {
      throw fail(
        "ADMIN_CONVERSATION_STATE_INVALID",
        503
      );
    }

    // ===============================================
    // CHECK EXISTING ACTIVE REQUEST
    // ===============================================

    const existing =
      inspectExistingRequest(
        doc,
        clientRequestId,
        currentTime
      );

    if (existing) {
      return existing;
    }

    // ===============================================
    // CREATE BACKEND-OWNED LEASE
    // ===============================================

    const leaseId = randomUUID();

    const lease = {
      leaseId,

      clientRequestId,

      memoryVersion:
        doc.memoryVersion,

      startedAt: currentTime,

      expiresAt: new Date(
        currentTime.getTime() + leaseMs
      )
    };

    // ===============================================
    // ATOMIC COMPARE-AND-SET
    //
    // Only one request may change activeRequest
    // from null to a lease.
    //
    // Include memoryVersion and graphThreadId in
    // the condition to prevent stale reservations.
    // ===============================================

    let reserved;

    try {
      reserved =
        await conversationsCollection
          .findOneAndUpdate(
            {
              ...owned,

              graphThreadId:
                doc.graphThreadId,

              memoryVersion:
                doc.memoryVersion,

              activeRequest: null
            },

            {
              $set: {
                activeRequest: lease,

                updatedAt: currentTime
              }
            },

            {
              returnDocument: "after",

              includeResultMetadata: false,

              projection: {
                activeRequest: 1
              }
            }
          );

    } catch (_) {
      throw fail(
        "ADMIN_REQUEST_LEASE_WRITE_FAILED",
        503
      );
    }

    // ===============================================
    // LEASE SUCCESSFULLY ACQUIRED
    // ===============================================

    if (reserved) {
      return Object.freeze({
        status: "acquired",

        leaseId,

        clientRequestId,

        graphThreadId:
          doc.graphThreadId,

        memoryVersion:
          doc.memoryVersion,

        expiresAt:
          lease.expiresAt
      });
    }

    // ===============================================
    // ANOTHER REQUEST WON THE RACE
    //
    // Re-read the owned conversation and determine
    // whether it is the same in-flight request or
    // a conflicting request.
    // ===============================================

    const latest =
      await readOwned(owned);

    const concurrent =
      inspectExistingRequest(
        latest,
        clientRequestId,
        currentTime
      );

    if (concurrent) {
      return concurrent;
    }

    throw fail(
      "ADMIN_REQUEST_LEASE_CONFLICT",
      409
    );
  }

  return Object.freeze({
    acquire
  });
}

module.exports = {
  createAdminRequestLease
};
