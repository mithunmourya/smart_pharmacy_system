"use strict";

// Safely finalize ONLY Admin graph failures proven to occur before tool
// execution. No graph resume, tool replay, checkpoint deletion, or lease
// takeover. Ambiguous states intentionally remain for manual recovery.

const { ObjectId } = require("mongodb");
const { validateTrustedAdmin } = require("../agents/admin.agent");
const { BINDING_KEY } = require("./admin.request-bound-checkpointer");

const HEX = /^[0-9a-f]{24}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createAdminSafeRequestFailure({
  conversationsCollection,
  messagesCollection,
  checkpointer,
  leaseRelease,
  now = () => new Date()
} = {}) {
  if (
    typeof conversationsCollection?.findOne !== "function" ||
    typeof messagesCollection?.findOne !== "function" ||
    typeof messagesCollection?.updateOne !== "function" ||
    typeof checkpointer?.getTuple !== "function" ||
    typeof leaseRelease?.release !== "function" ||
    typeof now !== "function"
  ) {
    throw new Error("ADMIN_SAFE_FAILURE_CONFIG_INVALID");
  }

  async function finalizeBeforeTools({
    trustedAuthContext,
    conversationId,
    clientRequestId,
    leaseId,
    graphThreadId,
    memoryVersion,
    userMessageId,
    content,
    signal
  } = {}) {
    // An aborted request might still have work in flight.
    if (signal?.aborted) return { status: "unsafe" };

    const auth = validateTrustedAdmin(trustedAuthContext);
    if (
      !HEX.test(conversationId ?? "") ||
      !HEX.test(userMessageId ?? "") ||
      !UUID.test(clientRequestId ?? "") ||
      !UUID.test(leaseId ?? "") ||
      !UUID.test(graphThreadId ?? "") ||
      !Number.isSafeInteger(memoryVersion) || memoryVersion < 0 ||
      typeof content !== "string" || !content.trim()
    ) {
      return { status: "unsafe" };
    }

    const timestamp = now();
    if (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime())) {
      return { status: "unsafe" };
    }

    const conversationObjectId = new ObjectId(conversationId);
    const userObjectId = new ObjectId(userMessageId);
    const owner = {
      _id: conversationObjectId,
      userId: auth.userId,
      role: "Admin",
      kind: "admin",
      status: "active",
      graphThreadId,
      memoryVersion,
      "activeRequest.clientRequestId": clientRequestId,
      "activeRequest.leaseId": leaseId,
      "activeRequest.memoryVersion": memoryVersion,
      "activeRequest.expiresAt": { $gt: timestamp }
    };

    // This is deliberately a fail-closed check. Any read error propagates
    // to the caller, which will preserve the original graph exception.
    const conversation = await conversationsCollection.findOne(owner);
    if (!conversation || signal?.aborted) return { status: "unsafe" };

    const userFilter = {
      _id: userObjectId,
      conversationId: conversationObjectId,
      memoryVersion,
      sender: "user",
      clientRequestId,
      leaseId,
      content,
      requestStatus: "processing"
    };
    const user = await messagesCollection.findOne(userFilter);
    if (!user) return { status: "unsafe" };

    const assistant = await messagesCollection.findOne({
      conversationId: conversationObjectId,
      memoryVersion,
      sender: "assistant",
      userMessageId: userObjectId
    });
    if (assistant) return { status: "unsafe" };

    const tuple = await checkpointer.getTuple({
      configurable: { thread_id: graphThreadId }
    });
    const binding = tuple?.metadata?.[BINDING_KEY];
    const state = tuple?.checkpoint?.channel_values;

    // "ready" is the checkpoint AFTER validation but BEFORE the first
    // reasoning decision can schedule any tool. Every other state is
    // ambiguous, even when the tool count happens to be zero.
    // Never finalize a checkpoint with unapplied/pending writes.
    if (
      !binding ||
      binding.clientRequestId !== clientRequestId ||
      binding.leaseId !== leaseId ||
      binding.graphThreadId !== graphThreadId ||
      binding.memoryVersion !== memoryVersion ||
      !state ||
      state.status !== "ready" ||
      state.validatedQuestion !== content ||
      state.pendingDecision != null ||
      state.toolCallCount !== 0 ||
      !Array.isArray(state.toolResults) || state.toolResults.length !== 0 ||
      !Array.isArray(state.exchanges) || state.exchanges.length !== 0 ||
      (tuple.pendingWrites != null &&
        (!Array.isArray(tuple.pendingWrites) || tuple.pendingWrites.length !== 0)) ||
      signal?.aborted
    ) {
      return { status: "unsafe" };
    }

    // CAS: only the exact user turn can become failed; an already-saved
    // assistant response or a replaced lease must never be overwritten.
    // Recheck the exact live lease immediately before mutating status.
    const stillOwned = await conversationsCollection.findOne(owner);
    if (!stillOwned || signal?.aborted) return { status: "unsafe" };

    const updated = await messagesCollection.updateOne(userFilter, {
      $set: {
        requestStatus: "failed",
        failedAt: timestamp,
        failureStage: "before_tools"
      }
    });
    if (updated?.modifiedCount !== 1) return { status: "unsafe" };

    // Releases exactly the lease whose failed user turn was recorded.
    // Failure of this step still leaves a durable failed turn, but never
    // authorizes takeover of an expired/ambiguous lease.
    const released = await leaseRelease.release({
      trustedAuthContext: auth,
      conversationId,
      clientRequestId,
      leaseId,
      graphThreadId,
      memoryVersion
    });
    if (released?.status !== "released") {
      throw new Error("ADMIN_SAFE_FAILURE_RELEASE_INVALID");
    }

    return { status: "safely_failed" };
  }

  return Object.freeze({ finalizeBeforeTools });
}

module.exports = { createAdminSafeRequestFailure };
