
"use strict";

// Phase 7.28.6C3D7 — finalize an already-saved Admin answer.
// Never invokes/resumes LangGraph, Gemini, or tools.
// Expired/replaced leases and ambiguous checkpoints are NOT recovered.

const { ObjectId } = require("mongodb");
const { validateTrustedAdmin } = require("../agents/admin.agent");
const { BINDING_KEY } = require("./admin.request-bound-checkpointer");

const HEX = /^[0-9a-f]{24}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function createAdminSavedAnswerRecovery({
  recoveryInspection,
  conversationsCollection,
  messagesCollection,
  checkpointer,
  idempotency,
  leaseRelease,
  now = () => new Date()
} = {}) {
  if (
    typeof recoveryInspection?.inspect !== "function" ||
    typeof conversationsCollection?.findOne !== "function" ||
    typeof messagesCollection?.findOne !== "function" ||
    typeof checkpointer?.getTuple !== "function" ||
    typeof idempotency?.confirmCompleted !== "function" ||
    typeof idempotency?.lookup !== "function" ||
    typeof leaseRelease?.release !== "function" ||
    typeof now !== "function"
  ) {
    throw fail("ADMIN_SAVED_ANSWER_RECOVERY_CONFIG_INVALID", 500);
  }

  async function read(collection, filter) {
    try {
      return await collection.findOne(filter);
    } catch (_) {
      throw fail("ADMIN_SAVED_ANSWER_RECOVERY_READ_FAILED");
    }
  }

  async function finalize({
    trustedAuthContext,
    conversationId,
    clientRequestId,
    content
  } = {}) {
    const auth = validateTrustedAdmin(trustedAuthContext);

    if (typeof conversationId !== "string" || !HEX.test(conversationId)) {
      throw fail("ADMIN_CONVERSATION_ID_INVALID", 400);
    }

    if (typeof clientRequestId !== "string" || !UUID.test(clientRequestId)) {
      throw fail("ADMIN_REQUEST_ID_INVALID", 400);
    }

    if (typeof content !== "string" || !content.trim() || content.length > 2000) {
      throw fail("ADMIN_REQUEST_CONTENT_INVALID", 400);
    }

    const request = {
      trustedAuthContext: auth,
      conversationId,
      clientRequestId,
      content
    };

    const inspection = await recoveryInspection.inspect(request);

    // A completed answer is already durable.
    // Never release a possibly newer request's lease.
    if (inspection?.status === "completed") {
      const saved = await idempotency.lookup(request);

      if (saved?.status !== "completed" || !saved.assistantMessage?.content) {
        throw fail("ADMIN_REQUEST_RESULT_INCOMPLETE");
      }

      return {
        status: "completed",
        recovered: false,
        reused: true,
        userMessage: saved.userMessage,
        assistantMessage: saved.assistantMessage
      };
    }

    // These states do not authorize tool replay or lease takeover.
    const passive = [
      "new",
      "reserved",
      "busy",
      "processing",
      "failed"
    ];

    if (passive.includes(inspection?.status)) {
      return {
        status: inspection.status
      };
    }

    if (inspection?.status === "recovery_required") {
      return {
        status: "recovery_required",
        stage: inspection.stage
      };
    }

    if (
      inspection?.status !== "answer_saved" ||
      typeof inspection.userMessageId !== "string" ||
      !HEX.test(inspection.userMessageId) ||
      typeof inspection.assistantMessageId !== "string" ||
      !HEX.test(inspection.assistantMessageId)
    ) {
      throw fail("ADMIN_SAVED_ANSWER_RECOVERY_STATE_INVALID");
    }

    const timestamp = now();

    if (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime())) {
      throw fail("ADMIN_REQUEST_CLOCK_INVALID", 500);
    }

    // ===================================================
    // VERIFY AUTHENTICATED CONVERSATION
    // ===================================================

    const conversationObjectId = new ObjectId(conversationId);

    const conversation = await read(conversationsCollection, {
      _id: conversationObjectId,
      userId: auth.userId,
      role: "Admin",
      kind: "admin",
      status: "active"
    });

    if (!conversation) {
      throw fail("ADMIN_CONVERSATION_NOT_FOUND", 404);
    }

    const active = conversation.activeRequest;

    if (
      !UUID.test(conversation.graphThreadId ?? "") ||
      !Number.isSafeInteger(conversation.memoryVersion) ||
      conversation.memoryVersion < 0
    ) {
      throw fail("ADMIN_CONVERSATION_STATE_INVALID");
    }

    // Only the original, unexpired request lease may
    // finalize its already-persisted assistant answer.
    if (
      !active ||
      !UUID.test(active.leaseId ?? "") ||
      active.clientRequestId !== clientRequestId ||
      active.memoryVersion !== conversation.memoryVersion ||
      !(active.expiresAt instanceof Date) ||
      active.expiresAt.getTime() <= timestamp.getTime()
    ) {
      throw fail("ADMIN_REQUEST_LEASE_STALE", 409);
    }

    // ===================================================
    // VERIFY CANONICAL TRANSCRIPT
    // ===================================================

    const userMessageId = new ObjectId(inspection.userMessageId);
    const assistantMessageId = new ObjectId(inspection.assistantMessageId);

    const user = await read(messagesCollection, {
      _id: userMessageId,
      conversationId: conversationObjectId,
      memoryVersion: conversation.memoryVersion,
      sender: "user",
      clientRequestId,
      leaseId: active.leaseId,
      content,
      requestStatus: {
        $in: ["pending", "processing"]
      }
    });

    const assistant = await read(messagesCollection, {
      _id: assistantMessageId,
      conversationId: conversationObjectId,
      memoryVersion: conversation.memoryVersion,
      sender: "assistant",
      userMessageId,
      leaseId: active.leaseId
    });

    if (
      !user ||
      !assistant ||
      typeof assistant.content !== "string" ||
      !assistant.content.trim() ||
      !Number.isSafeInteger(user.sequence) ||
      !Number.isSafeInteger(assistant.sequence) ||
      assistant.sequence <= user.sequence
    ) {
      throw fail("ADMIN_SAVED_ANSWER_RECOVERY_TRANSCRIPT_INVALID", 409);
    }

    // ===================================================
    // VERIFY THE LATEST REAL LANGGRAPH CHECKPOINT
    // ===================================================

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

    const binding = tuple?.metadata?.[BINDING_KEY];
    const state = tuple?.checkpoint?.channel_values;

    // Checkpoint metadata must identify this exact
    // request and lease, not merely the same question.
    if (
      !binding ||
      binding.clientRequestId !== clientRequestId ||
      binding.leaseId !== active.leaseId ||
      binding.graphThreadId !== conversation.graphThreadId ||
      binding.memoryVersion !== conversation.memoryVersion
    ) {
      throw fail("ADMIN_CHECKPOINT_REQUEST_UNBOUND", 409);
    }

    // The graph must already have produced exactly
    // the answer saved in the canonical transcript.
    if (
      !state ||
      state.status !== "completed" ||
      state.validatedQuestion !== content ||
      state.answer !== assistant.content ||
      state.pendingDecision != null ||
      (
        tuple.pendingWrites != null &&
        (
          !Array.isArray(tuple.pendingWrites) ||
          tuple.pendingWrites.length !== 0
        )
      )
    ) {
      throw fail("ADMIN_CHECKPOINT_UNSAFE_RECOVERY", 409);
    }

    // ===================================================
    // FINALIZE EXISTING ANSWER — NO GRAPH EXECUTION
    // ===================================================

    const token = {
      ...request,
      leaseId: active.leaseId,
      graphThreadId: conversation.graphThreadId,
      memoryVersion: conversation.memoryVersion,
      userMessageId: user._id.toHexString(),
      assistantMessageId: assistant._id.toHexString()
    };

    // Completion must be durable before releasing the lease.
    const confirmed = await idempotency.confirmCompleted(token);

    if (confirmed?.status !== "completed") {
      throw fail("ADMIN_REQUEST_CONFIRMATION_INVALID");
    }

    const released = await leaseRelease.release(token);

    if (released?.status !== "released") {
      throw fail("ADMIN_REQUEST_RELEASE_RESULT_INVALID");
    }

    // Read the result back from MongoDB.
    // Do not return an unverified in-memory answer.
    const saved = await idempotency.lookup(request);

    if (
      saved?.status !== "completed" ||
      saved.userMessage?.id !== token.userMessageId ||
      saved.assistantMessage?.id !== token.assistantMessageId
    ) {
      throw fail("ADMIN_REQUEST_RESULT_INCOMPLETE");
    }

    return {
      status: "completed",
      recovered: true,
      reused: true,
      userMessage: saved.userMessage,
      assistantMessage: saved.assistantMessage
    };
  }

  return Object.freeze({ finalize });
}

module.exports = {
  createAdminSavedAnswerRecovery
};
