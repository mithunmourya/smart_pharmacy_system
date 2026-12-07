"use strict";

// Admin request pipeline: request-bound graph execution with durable
// idempotency. Failed/interrupted tools are NEVER automatically replayed.

const { validateTrustedAdmin } = require("../agents/admin.agent");

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function createAdminRequestPipeline({
  preflight,
  messagePersistence,
  idempotency,
  leaseRelease,
  createGraph,
  createBoundGraph,
  safeFailure
} = {}) {
  if (
    typeof preflight?.prepare !== "function" ||
    typeof messagePersistence?.saveUser !== "function" ||
    typeof messagePersistence?.saveAssistant !== "function" ||
    typeof idempotency?.confirmCompleted !== "function" ||
    typeof idempotency?.lookup !== "function" ||
    typeof leaseRelease?.release !== "function" ||
    (typeof createGraph !== "function" && typeof createBoundGraph !== "function") ||
    (createBoundGraph !== undefined && typeof createBoundGraph !== "function") ||
    (safeFailure !== undefined && typeof safeFailure?.finalizeBeforeTools !== "function")
  ) {
    throw fail("ADMIN_REQUEST_PIPELINE_CONFIG_INVALID", 500);
  }

  async function send({
    trustedAuthContext,
    conversationId,
    clientRequestId,
    content,
    signal
  } = {}) {
    const auth = validateTrustedAdmin(trustedAuthContext);
    const request = {
      trustedAuthContext: auth,
      conversationId,
      clientRequestId,
      content
    };

    // STEP 1: Check idempotency and acquire the backend-only lease.
    const decision = await preflight.prepare(request);
    if (decision?.status === "completed") {
      return {
        status: "completed",
        reused: true,
        userMessage: decision.userMessage,
        assistantMessage: decision.assistantMessage
      };
    }
    if (decision?.status === "processing") return { status: "processing" };
    if (decision?.status === "failed") return { status: "failed" };
    if (decision?.status !== "ready") {
      throw fail("ADMIN_REQUEST_PIPELINE_DECISION_INVALID");
    }

    // STEP 2: Validate the server-issued, unexpired lease.
    if (
      !UUID_V4.test(decision.leaseId ?? "") ||
      !UUID_V4.test(decision.graphThreadId ?? "") ||
      decision.clientRequestId !== clientRequestId ||
      !Number.isSafeInteger(decision.memoryVersion) ||
      decision.memoryVersion < 0 ||
      !(decision.expiresAt instanceof Date) ||
      decision.expiresAt.getTime() <= Date.now()
    ) {
      throw fail("ADMIN_REQUEST_PIPELINE_LEASE_INVALID");
    }

    const lease = {
      trustedAuthContext: auth,
      conversationId,
      clientRequestId,
      leaseId: decision.leaseId,
      graphThreadId: decision.graphThreadId,
      memoryVersion: decision.memoryVersion
    };

    // STEP 3: Save the canonical user message, once.
    const user = await messagePersistence.saveUser({ ...lease, content });
    if (
      user?.status !== "saved" ||
      !OBJECT_ID.test(user.messageId ?? "") ||
      !Number.isSafeInteger(user.sequence) ||
      user.sequence <= 0
    ) {
      throw fail("ADMIN_REQUEST_USER_MESSAGE_INVALID");
    }
    if (user.alreadySaved !== false) {
      throw fail("ADMIN_REQUEST_RECOVERY_REQUIRED", 409);
    }

    // STEP 4: Create a request-scoped graph/checkpointer.
    const graph = typeof createBoundGraph === "function"
      ? await createBoundGraph({ ...lease })
      : await createGraph({
          trustedAuthContext: auth,
          graphThreadId: decision.graphThreadId
        });
    if (typeof graph?.invoke !== "function") {
      throw fail("ADMIN_REQUEST_GRAPH_INVALID");
    }

    // STEP 5: Invoke the graph. On failure, finalize ONLY if the durable
    // checkpoint proves the first reasoning step failed BEFORE any tool.
    // Any other state is left untouched for explicit recovery.
    let result;
    try {
      result = await graph.invoke(
        { question: content },
        { ...(signal ? { signal } : {}) }
      );
    } catch (error) {
      if (safeFailure && !signal?.aborted) {
        try {
          await safeFailure.finalizeBeforeTools({
            ...lease,
            content,
            userMessageId: user.messageId,
            signal
          });
        } catch (_) {
          // Never replace the original graph error with a cleanup error.
          // The lease/checkpoint remains fail-closed if cleanup was unsafe.
        }
      }
      throw error;
    }

    if (
      result?.status !== "completed" ||
      typeof result.answer !== "string" ||
      !result.answer.trim() ||
      result.answer.length > 12000
    ) {
      throw fail("ADMIN_REQUEST_GRAPH_RESULT_INVALID");
    }

    // STEP 6: Save canonical assistant answer.
    const assistant = await messagePersistence.saveAssistant({
      ...lease,
      userMessageId: user.messageId,
      content: result.answer
    });
    if (
      assistant?.status !== "saved" ||
      !OBJECT_ID.test(assistant.messageId ?? "") ||
      !Number.isSafeInteger(assistant.sequence) ||
      assistant.sequence <= user.sequence
    ) {
      throw fail("ADMIN_REQUEST_ASSISTANT_MESSAGE_INVALID");
    }

    // STEP 7: Mark completed only after durable assistant persistence.
    const confirmed = await idempotency.confirmCompleted({
      ...lease,
      content,
      userMessageId: user.messageId,
      assistantMessageId: assistant.messageId
    });
    if (confirmed?.status !== "completed") {
      throw fail("ADMIN_REQUEST_CONFIRMATION_INVALID");
    }

    // STEP 8: Release only the exact active lease.
    const released = await leaseRelease.release(lease);
    if (released?.status !== "released") {
      throw fail("ADMIN_REQUEST_RELEASE_RESULT_INVALID");
    }

    // STEP 9: Read back the durable answer; never return unsaved content.
    const saved = await idempotency.lookup(request);
    if (
      saved?.status !== "completed" ||
      saved.userMessage?.id !== user.messageId ||
      saved.assistantMessage?.id !== assistant.messageId
    ) {
      throw fail("ADMIN_REQUEST_RESULT_INCOMPLETE");
    }

    return {
      status: "completed",
      reused: false,
      userMessage: saved.userMessage,
      assistantMessage: saved.assistantMessage
    };
  }

  return Object.freeze({ send });
}

module.exports = { createAdminRequestPipeline };
