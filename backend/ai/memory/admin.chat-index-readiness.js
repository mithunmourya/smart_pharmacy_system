
"use strict";

// Phase 7.28.6C3D8 — Read-only verification before Admin chat API startup.
// Never create/drop indexes, migrate data, or modify messages here.

const {
  INDEX_NAME: USER_REQUEST_INDEX
} = require("./admin.request-message-index");

const {
  ASSISTANT_INDEX
} = require("./admin.message-persistence");

const LEGACY_INDEX = "unique_message_request_idx";

function fail(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function exactKeys(actual, expected) {
  if (!actual || typeof actual !== "object" || Array.isArray(actual)) {
    return false;
  }

  const left = Object.entries(actual);
  const right = Object.entries(expected);

  return left.length === right.length && left.every(
    ([key, value], i) => key === right[i][0] && value === right[i][1]
  );
}

function exactFilter(actual, sender, field, bsonType) {
  return !!(
    actual &&
    typeof actual === "object" &&
    !Array.isArray(actual) &&
    Object.keys(actual).length === 2 &&
    actual.sender === sender &&
    actual[field] &&
    typeof actual[field] === "object" &&
    !Array.isArray(actual[field]) &&
    Object.keys(actual[field]).length === 1 &&
    actual[field].$type === bsonType
  );
}

function validUserIndex(index) {
  return !!(
    index &&
    index.name === USER_REQUEST_INDEX &&
    index.unique === true &&
    exactKeys(index.key, {
      conversationId: 1,
      memoryVersion: 1,
      clientRequestId: 1
    }) &&
    exactFilter(
      index.partialFilterExpression,
      "user",
      "clientRequestId",
      "string"
    )
  );
}

function validAssistantIndex(index) {
  return !!(
    index &&
    index.name === ASSISTANT_INDEX &&
    index.unique === true &&
    exactKeys(index.key, {
      conversationId: 1,
      memoryVersion: 1,
      userMessageId: 1
    }) &&
    exactFilter(
      index.partialFilterExpression,
      "assistant",
      "userMessageId",
      "objectId"
    )
  );
}

// =====================================================
// CHECK ADMIN CHAT INDEX READINESS
// =====================================================

async function assertAdminChatIndexReadiness({
  messagesCollection
} = {}) {

  if (typeof messagesCollection?.indexes !== "function") {
    throw fail(
      "ADMIN_CHAT_INDEX_AUDIT_CONFIG_INVALID",
      500
    );
  }

  let indexes;

  try {
    indexes = await messagesCollection.indexes();
  } catch (_) {
    throw fail("ADMIN_CHAT_INDEX_AUDIT_READ_FAILED");
  }

  if (!Array.isArray(indexes)) {
    throw fail("ADMIN_CHAT_INDEX_AUDIT_READ_FAILED");
  }

  // =================================================
  // DETECT CONFLICTING LEGACY INDEXES
  //
  // A second unique index on clientRequestId can
  // defeat generation-scoped or user-only uniqueness.
  //
  // Never drop an index automatically.
  // =================================================

  const obsolete = indexes.find(index => {
    if (index?.name === LEGACY_INDEX) {
      return true;
    }

    if (index?.name === USER_REQUEST_INDEX) {
      return false;
    }

    return (
      index?.unique === true &&
      index.key &&
      Object.prototype.hasOwnProperty.call(
        index.key,
        "clientRequestId"
      )
    );
  });

  if (obsolete) {
    throw fail(
      "ADMIN_CHAT_LEGACY_REQUEST_INDEX_PRESENT"
    );
  }

  // =================================================
  // VERIFY CANONICAL USER REQUEST INDEX
  // =================================================

  const userIndex = indexes.find(
    index => index?.name === USER_REQUEST_INDEX
  );

  if (!validUserIndex(userIndex)) {
    throw fail(
      "ADMIN_CHAT_USER_REQUEST_INDEX_NOT_READY"
    );
  }

  // =================================================
  // VERIFY CANONICAL ASSISTANT INDEX
  // =================================================

  const assistantIndex = indexes.find(
    index => index?.name === ASSISTANT_INDEX
  );

  if (!validAssistantIndex(assistantIndex)) {
    throw fail(
      "ADMIN_CHAT_ASSISTANT_INDEX_NOT_READY"
    );
  }

  // =================================================
  // SUCCESS — DATABASE INDEXES ARE COMPATIBLE
  // =================================================

  return Object.freeze({
    ready: true,
    indexes: [
      USER_REQUEST_INDEX,
      ASSISTANT_INDEX
    ]
  });
}

module.exports = {
  assertAdminChatIndexReadiness
};
