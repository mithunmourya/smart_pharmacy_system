
"use strict";

// Phase 7.28.6C2C — unique user-request index.
// Called during MongoDB initialization, before accepting chat requests.
// Never removes existing messages or drops indexes.

const INDEX_NAME = "unique_chat_user_request_generation_idx";

function indexError(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

async function ensureAdminRequestMessageIndex({ messagesCollection } = {}) {
  if (typeof messagesCollection?.createIndex !== "function") {
    throw indexError("ADMIN_MESSAGE_INDEX_COLLECTION_INVALID", 500);
  }

  try {
    const indexName = await messagesCollection.createIndex(
      {
        conversationId: 1,
        memoryVersion: 1,
        clientRequestId: 1
      },
      {
        name: INDEX_NAME,
        unique: true,
        partialFilterExpression: {
          sender: "user",
          clientRequestId: { $type: "string" }
        }
      }
    );

    if (indexName !== INDEX_NAME) {
      throw new Error("UNEXPECTED_REQUEST_INDEX_NAME");
    }

    return Object.freeze({ indexName });
  } catch (_) {
    // Do not hide duplicate existing records by deleting data or
    // removing an existing index. Initialization must fail closed.
    throw indexError("ADMIN_MESSAGE_INDEX_SETUP_FAILED");
  }
}

module.exports = {
  INDEX_NAME,
  ensureAdminRequestMessageIndex
};
