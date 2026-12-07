"use strict";

// Bounded, owner-scoped Admin conversation context.
// Only completed canonical user/assistant pairs from the same
// conversation and memory generation are eligible for Gemini context.
// No graph resume, tool execution, or database writes occur here.

const { ObjectId } = require("mongodb");
const { validateTrustedAdmin } = require("../agents/admin.agent");

const MAX_HISTORY_TURNS = 4;
const MAX_HISTORY_ASSISTANT_CHARS = 3200;
const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;

function fail(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function isObjectId(value) {
  return value instanceof ObjectId;
}

function hasText(value, max) {
  return typeof value === "string" &&
    !!value.trim() && value.length <= max;
}

async function loadAdminConversationHistory({
  conversationsCollection,
  messagesCollection,
  trustedAuthContext,
  conversationId,
  clientRequestId,
  leaseId,
  graphThreadId,
  memoryVersion,
  now = () => new Date()
} = {}) {
  if (
    typeof conversationsCollection?.findOne !== "function" ||
    typeof messagesCollection?.findOne !== "function" ||
    typeof messagesCollection?.find !== "function" ||
    typeof conversationId !== "string" ||
    !OBJECT_ID_RE.test(conversationId) ||
    typeof clientRequestId !== "string" ||
    typeof leaseId !== "string" ||
    typeof graphThreadId !== "string" ||
    !Number.isSafeInteger(memoryVersion) ||
    memoryVersion < 0 ||
    typeof now !== "function"
  ) {
    throw fail("ADMIN_HISTORY_CONFIG_INVALID", 500);
  }

  const auth = validateTrustedAdmin(trustedAuthContext);
  const _id = new ObjectId(conversationId);
  const timestamp = now();
  if (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime())) {
    throw fail("ADMIN_REQUEST_CLOCK_INVALID", 500);
  }

  let owner;
  let current;
  let previous;
  try {
    owner = await conversationsCollection.findOne({
      _id,
      userId: auth.userId,
      role: "Admin",
      kind: "admin",
      status: "active",
      graphThreadId,
      memoryVersion,
      "activeRequest.leaseId": leaseId,
      "activeRequest.clientRequestId": clientRequestId,
      "activeRequest.memoryVersion": memoryVersion,
      "activeRequest.expiresAt": { $gt: timestamp }
    });

    if (!owner) {
      throw fail("ADMIN_REQUEST_LEASE_STALE", 409);
    }

    // The current user message is already durably saved by the pipeline.
    // Its sequence gives an exact upper bound for historical context.
    current = await messagesCollection.findOne({
      conversationId: _id,
      memoryVersion,
      sender: "user",
      clientRequestId,
      leaseId,
      requestStatus: "processing"
    });

    if (!current || !Number.isSafeInteger(current.sequence) || current.sequence < 1) {
      throw fail("ADMIN_HISTORY_CURRENT_TURN_MISSING", 409);
    }

    previous = await messagesCollection.find({
      conversationId: _id,
      memoryVersion,
      sender: "user",
      requestStatus: "completed",
      sequence: { $lt: current.sequence }
    }).sort({ sequence: -1 }).limit(MAX_HISTORY_TURNS).toArray();
  } catch (error) {
    if (typeof error?.code === "string" && error.code.startsWith("ADMIN_")) {
      throw error;
    }
    throw fail("ADMIN_HISTORY_READ_FAILED");
  }

  if (!Array.isArray(previous) || previous.length > MAX_HISTORY_TURNS) {
    throw fail("ADMIN_HISTORY_RESULT_INVALID");
  }

  const turns = [];

  for (const user of previous) {
    if (
      !isObjectId(user?._id) ||
      !isObjectId(user?.assistantMessageId) ||
      !Number.isSafeInteger(user.sequence) ||
      user.sequence >= current.sequence ||
      !hasText(user.content, 2000)
    ) {
      // Incomplete/corrupted pairs are not included in AI context.
      continue;
    }

    let assistant;
    try {
      assistant = await messagesCollection.findOne({
        _id: user.assistantMessageId,
        conversationId: _id,
        memoryVersion,
        sender: "assistant",
        userMessageId: user._id
      });
    } catch (_) {
      throw fail("ADMIN_HISTORY_READ_FAILED");
    }

    if (
      !assistant ||
      !Number.isSafeInteger(assistant.sequence) ||
      assistant.sequence <= user.sequence ||
      !hasText(assistant.content, 12000)
    ) {
      continue;
    }

    turns.push({
      user: user.content.trim(),
      assistant: assistant.content.trim().slice(0, MAX_HISTORY_ASSISTANT_CHARS)
    });
  }

  // Oldest -> newest; each user must be followed by its own answer.
  const history = [];
  for (const pair of turns.reverse()) {
    history.push(Object.freeze({ role: "user", content: pair.user }));
    history.push(Object.freeze({ role: "assistant", content: pair.assistant }));
  }

  return Object.freeze(history);
}

module.exports = {
  MAX_HISTORY_TURNS,
  loadAdminConversationHistory
};
