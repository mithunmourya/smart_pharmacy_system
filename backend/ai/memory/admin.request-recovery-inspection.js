
"use strict";

// Phase 7.28.6C3D1: read-only inspection of interrupted Admin turns.
// No retries, lease changes, checkpoint mutation, or transcript writes.

const { ObjectId } = require("mongodb");
const { validateTrustedAdmin } = require("../agents/admin.agent");

const HEX = /^[0-9a-f]{24}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(code, status) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function createAdminRequestRecoveryInspection({
  conversationsCollection,
  messagesCollection,
  now = () => new Date()
} = {}) {
  if (
    typeof conversationsCollection?.findOne !== "function" ||
    typeof messagesCollection?.findOne !== "function" ||
    typeof now !== "function"
  ) {
    throw fail("ADMIN_RECOVERY_INSPECTION_CONFIG_INVALID", 500);
  }

  async function read(collection, query) {
    try {
      return await collection.findOne(query);
    } catch (_) {
      throw fail("ADMIN_RECOVERY_INSPECTION_READ_FAILED", 503);
    }
  }

  async function inspect({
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

    const time = now();
    if (!(time instanceof Date) || !Number.isFinite(time.getTime())) {
      throw fail("ADMIN_REQUEST_CLOCK_INVALID", 500);
    }

    const conversation = await read(conversationsCollection, {
      _id: new ObjectId(conversationId),
      userId: auth.userId,
      role: "Admin",
      kind: "admin",
      status: "active"
    });

    if (!conversation) {
      throw fail("ADMIN_CONVERSATION_NOT_FOUND", 404);
    }

    if (
      !Number.isSafeInteger(conversation.memoryVersion) ||
      conversation.memoryVersion < 0 ||
      typeof conversation.graphThreadId !== "string" ||
      !UUID.test(conversation.graphThreadId)
    ) {
      throw fail("ADMIN_CONVERSATION_STATE_INVALID", 503);
    }

    const user = await read(messagesCollection, {
      conversationId: conversation._id,
      memoryVersion: conversation.memoryVersion,
      sender: "user",
      clientRequestId
    });

    const active = conversation.activeRequest;

    const live = !!(
      active &&
      typeof active.leaseId === "string" &&
      UUID.test(active.leaseId) &&
      active.memoryVersion === conversation.memoryVersion &&
      active.expiresAt instanceof Date &&
      active.expiresAt.getTime() > time.getTime()
    );

    const ownsLease = live && active.clientRequestId === clientRequestId;

    if (!user) {
      if (!active) return { status: "new" };
      if (ownsLease) return { status: "reserved" };
      if (live) return { status: "busy" };

      return {
        status: "recovery_required",
        stage: "lease_reserved"
      };
    }

    if (user.content !== content) {
      throw fail("ADMIN_REQUEST_ID_REUSED", 409);
    }

    if (!Number.isSafeInteger(user.sequence) || user.sequence < 1) {
      throw fail("ADMIN_REQUEST_RESULT_INCOMPLETE", 503);
    }

    if (user.requestStatus === "failed") {
      return { status: "failed" };
    }

    if (!["pending", "processing", "completed"].includes(user.requestStatus)) {
      throw fail("ADMIN_REQUEST_RESULT_INCOMPLETE", 503);
    }

    // The assistant message may have been saved
    // before a crash interrupted completion confirmation.

    const assistant = await read(messagesCollection, {
      conversationId: conversation._id,
      memoryVersion: conversation.memoryVersion,
      sender: "assistant",
      userMessageId: user._id
    });

    if (assistant && (
      typeof assistant.content !== "string" ||
      !assistant.content.trim() ||
      !Number.isSafeInteger(assistant.sequence) ||
      assistant.sequence <= user.sequence
    )) {
      throw fail("ADMIN_REQUEST_RESULT_INCOMPLETE", 503);
    }

    if (user.requestStatus === "completed") {
      if (
        !assistant ||
        !(user.assistantMessageId instanceof ObjectId) ||
        !user.assistantMessageId.equals(assistant._id)
      ) {
        throw fail("ADMIN_REQUEST_RESULT_INCOMPLETE", 503);
      }

      return {
        status: "completed",
        userMessageId: user._id.toHexString(),
        assistantMessageId: assistant._id.toHexString()
      };
    }

    const stage = assistant ? "answer_saved" : "user_saved";

    if (!ownsLease) {
      return {
        status: "recovery_required",
        stage
      };
    }

    if (assistant) {
      return {
        status: "answer_saved",
        userMessageId: user._id.toHexString(),
        assistantMessageId: assistant._id.toHexString()
      };
    }

    return {
      status: "processing",
      userMessageId: user._id.toHexString()
    };
  }

  return Object.freeze({ inspect });
}

module.exports = {
  createAdminRequestRecoveryInspection
};
