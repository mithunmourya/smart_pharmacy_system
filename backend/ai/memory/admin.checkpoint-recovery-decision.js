
"use strict";

// Phase 7.28.6C3D2 — Read-only, checkpoint-aware recovery assessment.
// This service NEVER invokes/resumes the graph, changes a lease, or writes data.
// LangGraph checkpoints in this phase have NO clientRequestId binding;
// even a plausible reasoning checkpoint is not permission to resume.

const { ObjectId } = require("mongodb");
const { validateTrustedAdmin } = require("../agents/admin.agent");

const HEX = /^[0-9a-f]{24}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function checkpointState(tuple, content) {
  if (tuple == null) return "missing";

  const state = tuple.checkpoint?.channel_values;

  if (!state || typeof state !== "object" || Array.isArray(state)) {
    return "invalid";
  }

  // Never interpret any pending tool call as safe to resume.

  if (
    state.pendingDecision != null ||
    state.status === "tool_calls_planned"
  ) {
    return "pending_tools_unsafe";
  }

  if (state.status === "completed") {
    // Could be a previous turn.
    // No request ID is present in this checkpoint.
    return "completed_unbound";
  }

  if (["ready", "tool_results_ready"].includes(state.status)) {
    if (state.validatedQuestion !== content) {
      return "question_mismatch";
    }

    if (
      !Array.isArray(state.exchanges) ||
      !Array.isArray(state.toolResults) ||
      !Number.isSafeInteger(state.toolCallCount) ||
      !Number.isSafeInteger(state.reasoningRounds) ||
      state.toolCallCount < 0 ||
      state.toolCallCount > 6 ||
      state.reasoningRounds < 0 ||
      state.reasoningRounds >= 7
    ) {
      return "invalid";
    }

    // This is only a candidate:
    // matching question text is NOT request-ID binding.

    return "reasoning_state_unbound";
  }

  return "unknown";
}

// =====================================================
// FACTORY
// =====================================================

function createAdminCheckpointRecoveryDecision({
  recoveryInspection,
  conversationsCollection,
  checkpointer
} = {}) {
  if (
    typeof recoveryInspection?.inspect !== "function" ||
    typeof conversationsCollection?.findOne !== "function" ||
    typeof checkpointer?.getTuple !== "function"
  ) {
    throw fail("ADMIN_RECOVERY_DECISION_CONFIG_INVALID", 500);
  }

  // ===================================================
  // ASSESS AN ADMIN REQUEST
  // ===================================================

  async function decide({
    trustedAuthContext,
    conversationId,
    clientRequestId,
    content
  } = {}) {
    const auth = validateTrustedAdmin(trustedAuthContext);

    if (
      typeof conversationId !== "string" ||
      !HEX.test(conversationId)
    ) {
      throw fail("ADMIN_CONVERSATION_ID_INVALID", 400);
    }

    if (
      typeof clientRequestId !== "string" ||
      !UUID.test(clientRequestId)
    ) {
      throw fail("ADMIN_REQUEST_ID_INVALID", 400);
    }

    if (
      typeof content !== "string" ||
      !content.trim() ||
      content.length > 2000
    ) {
      throw fail("ADMIN_REQUEST_CONTENT_INVALID", 400);
    }

    const input = {
      trustedAuthContext: auth,
      conversationId,
      clientRequestId,
      content
    };

    // ===============================================
    // STEP 1 — INSPECT CANONICAL TRANSCRIPT
    // ===============================================

    const record = await recoveryInspection.inspect(input);

    if (!record || typeof record !== "object") {
      throw fail("ADMIN_RECOVERY_INSPECTION_RESULT_INVALID");
    }

    // Completed requests use saved transcript data,
    // never the checkpoint answer.

    if (record.status === "completed") {
      return Object.freeze({
        status: "completed",
        nextAction: "lookup_saved_result"
      });
    }

    // Active requests should not be replayed.

    if (
      record.status === "busy" ||
      record.status === "reserved"
    ) {
      return Object.freeze({
        status: record.status,
        nextAction: "wait"
      });
    }

    if (record.status === "failed") {
      return Object.freeze({
        status: "failed",
        nextAction: "manual_review"
      });
    }

    if (
      ![
        "new",
        "processing",
        "answer_saved",
        "recovery_required"
      ].includes(record.status)
    ) {
      throw fail("ADMIN_RECOVERY_INSPECTION_RESULT_INVALID");
    }

    if (
      record.status === "recovery_required" &&
      ![
        "lease_reserved",
        "user_saved",
        "answer_saved"
      ].includes(record.stage)
    ) {
      throw fail("ADMIN_RECOVERY_INSPECTION_RESULT_INVALID");
    }

    // ===============================================
    // STEP 2 — RESOLVE OWNED CONVERSATION
    //
    // The checkpoint thread must come from MongoDB.
    // Never accept a client-supplied graphThreadId.
    // ===============================================

    const ownerFilter = {
      _id: new ObjectId(conversationId),
      userId: auth.userId,
      role: "Admin",
      kind: "admin",
      status: "active"
    };

    let conversation;

    try {
      conversation = await conversationsCollection.findOne(
        ownerFilter,
        {
          projection: {
            _id: 1,
            userId: 1,
            role: 1,
            kind: 1,
            status: 1,
            graphThreadId: 1,
            memoryVersion: 1
          }
        }
      );
    } catch (_) {
      throw fail("ADMIN_RECOVERY_CONVERSATION_READ_FAILED");
    }

    if (
      !conversation ||
      String(conversation._id) !== String(ownerFilter._id) ||
      conversation.userId !== auth.userId ||
      conversation.role !== "Admin" ||
      conversation.kind !== "admin" ||
      conversation.status !== "active"
    ) {
      throw fail("ADMIN_CONVERSATION_NOT_FOUND", 404);
    }

    if (
      typeof conversation.graphThreadId !== "string" ||
      !UUID.test(conversation.graphThreadId) ||
      !Number.isSafeInteger(conversation.memoryVersion) ||
      conversation.memoryVersion < 0
    ) {
      throw fail("ADMIN_CONVERSATION_STATE_INVALID");
    }

    // ===============================================
    // STEP 3 — READ REAL CHECKPOINT
    //
    // This is read-only. No resume or graph.invoke.
    // ===============================================

    let tuple;

    try {
      tuple = await checkpointer.getTuple({
        configurable: {
          thread_id: conversation.graphThreadId
        }
      });
    } catch (_) {
      throw fail("ADMIN_CHECKPOINT_READ_FAILED");
    }

    // ===============================================
    // STEP 4 — CLASSIFY CHECKPOINT
    // ===============================================

    const checkpoint = checkpointState(tuple, content);

    const stage =
      record.status === "recovery_required"
        ? record.stage
        : record.status === "processing"
          ? "user_saved"
          : record.status;

    // ===============================================
    // STEP 5 — RETURN READ-ONLY DECISION
    //
    // No result from this service authorizes
    // automatic graph execution or recovery.
    // ===============================================

    if (
      record.status === "new" &&
      checkpoint === "missing"
    ) {
      return Object.freeze({
        status: "new",
        checkpoint,
        nextAction: "normal_preflight_only"
      });
    }

    if (record.status === "processing") {
      return Object.freeze({
        status: "processing",
        stage,
        checkpoint,
        nextAction: "wait_or_manual_review"
      });
    }

    return Object.freeze({
      status: "recovery_required",
      stage,
      checkpoint,
      nextAction: "manual_review"
    });
  }

  return Object.freeze({ decide });
}

module.exports = {
  createAdminCheckpointRecoveryDecision
};
