
"use strict";

// =====================================================
// PHASE 7.28.6A — ADMIN CHECKPOINT CLEANUP
//
// Delete one Admin-owned LangGraph thread ONLY
// after the conversation is marked "deleting".
//
// This module does not delete the chat transcript
// or the conversation document.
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
// CREATE CHECKPOINT CLEANUP SERVICE
// =====================================================

function createAdminCheckpointCleanup({
  conversationsCollection,
  checkpointer
} = {}) {

  if (
    typeof conversationsCollection?.findOne !==
    "function"
  ) {
    throw fail(
      "ADMIN_CONVERSATION_STORE_INVALID",
      500
    );
  }

  if (
    typeof checkpointer?.deleteThread !==
    "function"
  ) {
    throw fail(
      "ADMIN_CHECKPOINT_DELETE_UNAVAILABLE",
      500
    );
  }

  // ===================================================
  // CLEAN UP AN ADMIN CONVERSATION'S CHECKPOINTS
  // ===================================================

  async function cleanup({
    trustedAuthContext,
    conversationId
  } = {}) {

    // Identity must come from authenticated
    // backend context, not the HTTP request body.

    const auth =
      validateTrustedAdmin(
        trustedAuthContext
      );

    if (
      typeof conversationId !== "string" ||
      !OBJECT_ID_RE.test(conversationId)
    ) {
      throw fail(
        "ADMIN_CONVERSATION_ID_INVALID",
        400
      );
    }

    const canonicalId =
      conversationId.toLowerCase();

    let conversation;

    // ===============================================
    // VERIFY OWNERSHIP AND DELETION STATUS
    // ===============================================

    try {
      conversation =
        await conversationsCollection.findOne(
          {
            _id: new ObjectId(canonicalId),

            userId: auth.userId,

            role: "Admin",

            kind: "admin",

            status: "deleting"
          },

          {
            projection: {
              _id: 1,
              userId: 1,
              role: 1,
              kind: 1,
              status: 1,
              graphThreadId: 1,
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

    // ===============================================
    // SECONDARY OWNERSHIP VALIDATION
    // ===============================================

    if (
      !conversation ||
      String(conversation._id)
        .toLowerCase() !== canonicalId ||
      conversation.userId !== auth.userId ||
      conversation.role !== "Admin" ||
      conversation.kind !== "admin" ||
      conversation.status !== "deleting"
    ) {
      throw fail(
        "ADMIN_CONVERSATION_NOT_FOUND",
        404
      );
    }

    // ===============================================
    // VALIDATE SERVER-STORED GRAPH THREAD
    // ===============================================

    if (
      typeof conversation.graphThreadId !==
        "string" ||
      !UUID_V4_RE.test(
        conversation.graphThreadId
      )
    ) {
      throw fail(
        "ADMIN_CHECKPOINT_THREAD_INVALID",
        503
      );
    }

    // ===============================================
    // BLOCK ACTIVE REQUESTS
    //
    // The deletion orchestrator must cancel or
    // settle active requests before cleanup.
    // ===============================================

    if (
      conversation.activeRequest != null
    ) {
      throw fail(
        "ADMIN_CONVERSATION_REQUEST_ACTIVE",
        409
      );
    }

    // ===============================================
    // DELETE CHECKPOINTS AND WRITES
    //
    // Never use a client-provided thread ID.
    // ===============================================

    try {
      await checkpointer.deleteThread(
        conversation.graphThreadId
      );

    } catch (_) {

      // Leave the document marked "deleting".
      // The deletion workflow can retry cleanup.

      throw fail(
        "ADMIN_CHECKPOINT_DELETE_FAILED",
        503
      );
    }

    return Object.freeze({
      checkpointDeleted: true
    });
  }

  return Object.freeze({
    cleanup
  });
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  createAdminCheckpointCleanup
};
