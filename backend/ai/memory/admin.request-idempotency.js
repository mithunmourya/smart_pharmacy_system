
"use strict";

// =====================================================
// PHASE 7.28.6C2B — PERSISTENT REQUEST IDEMPOTENCY
//
// Uses existing chat_messages as the durable source
// of truth for user and assistant messages.
//
// lookup():
//   Find an existing request or completed answer.
//
// confirmCompleted():
//   Link already-saved canonical transcript messages
//   to a completed request.
//
// Does not call Gemini.
// Does not create transcript messages.
// Does not acquire or release leases.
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

const OBJECT_ID = /^[0-9a-f]{24}$/i;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(code, status) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function toObjectId(value, code) {
  if (
    typeof value !== "string" ||
    !OBJECT_ID.test(value)
  ) {
    throw fail(code, 400);
  }

  return new ObjectId(value);
}

function validRequestId(value) {
  if (
    typeof value !== "string" ||
    !UUID_V4.test(value)
  ) {
    throw fail(
      "ADMIN_REQUEST_ID_INVALID",
      400
    );
  }
}

function validContent(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 2000
  ) {
    throw fail(
      "ADMIN_REQUEST_CONTENT_INVALID",
      400
    );
  }
}

// =====================================================
// CREATE ADMIN IDEMPOTENCY SERVICE
// =====================================================

function createAdminRequestIdempotency({
  conversationsCollection,
  messagesCollection,
  now = () => new Date()
} = {}) {

  if (
    typeof conversationsCollection?.findOne !==
      "function" ||
    typeof messagesCollection?.findOne !==
      "function" ||
    typeof messagesCollection?.updateOne !==
      "function" ||
    typeof now !== "function"
  ) {
    throw fail(
      "ADMIN_REQUEST_IDEMPOTENCY_CONFIG_INVALID",
      500
    );
  }

  // ===================================================
  // SAFE MONGODB READ
  // ===================================================

  async function read(collection, filter) {
    try {
      return await collection.findOne(filter);
    } catch (_) {
      throw fail(
        "ADMIN_REQUEST_RESULT_READ_FAILED",
        503
      );
    }
  }

  // ===================================================
  // VERIFY AUTHENTICATED ADMIN CONVERSATION
  // ===================================================

  async function ownedConversation(
    trustedAuthContext,
    conversationId
  ) {

    const auth =
      validateTrustedAdmin(
        trustedAuthContext
      );

    const _id = toObjectId(
      conversationId,
      "ADMIN_CONVERSATION_ID_INVALID"
    );

    const conversation = await read(
      conversationsCollection,
      {
        _id,
        userId: auth.userId,
        role: "Admin",
        kind: "admin",
        status: "active"
      }
    );

    if (!conversation) {
      throw fail(
        "ADMIN_CONVERSATION_NOT_FOUND",
        404
      );
    }

    if (
      !Number.isSafeInteger(
        conversation.memoryVersion
      ) ||
      conversation.memoryVersion < 0
    ) {
      throw fail(
        "ADMIN_CONVERSATION_STATE_INVALID",
        503
      );
    }

    return conversation;
  }

  // ===================================================
  // PUBLIC MESSAGE REPRESENTATION
  // ===================================================

  function present(message) {
    return {
      id: message._id.toHexString(),
      content: message.content,
      sequence: message.sequence
    };
  }

  // ===================================================
  // VALIDATE STORED ASSISTANT RESPONSE
  // ===================================================

  async function findAssistant(
    conversation,
    userMessage
  ) {

    const id =
      userMessage.assistantMessageId;

    if (!(id instanceof ObjectId)) {
      throw fail(
        "ADMIN_REQUEST_RESULT_INCOMPLETE",
        503
      );
    }

    const assistant = await read(
      messagesCollection,
      {
        _id: id,
        conversationId:
          conversation._id,
        memoryVersion:
          conversation.memoryVersion,
        sender: "assistant"
      }
    );

    if (
      !assistant ||
      typeof assistant.content !== "string" ||
      !assistant.content.trim() ||
      !Number.isSafeInteger(
        assistant.sequence
      ) ||
      !Number.isSafeInteger(
        userMessage.sequence
      ) ||
      assistant.sequence <=
        userMessage.sequence
    ) {
      throw fail(
        "ADMIN_REQUEST_RESULT_INCOMPLETE",
        503
      );
    }

    return assistant;
  }

  // ===================================================
  // LOOK UP AN EXISTING REQUEST
  //
  // Call BEFORE starting a new Gemini execution.
  // ===================================================

  async function lookup({
    trustedAuthContext,
    conversationId,
    clientRequestId,
    content
  } = {}) {

    validRequestId(clientRequestId);
    validContent(content);

    // ===============================================
    // VERIFY OWNER
    // ===============================================

    const conversation =
      await ownedConversation(
        trustedAuthContext,
        conversationId
      );

    // ===============================================
    // FIND CANONICAL USER MESSAGE
    // ===============================================

    const userMessage = await read(
      messagesCollection,
      {
        conversationId:
          conversation._id,

        memoryVersion:
          conversation.memoryVersion,

        sender: "user",

        clientRequestId
      }
    );

    // No matching request exists yet.

    if (!userMessage) {
      return {
        status: "new"
      };
    }

    // ===============================================
    // REJECT REUSED ID WITH DIFFERENT CONTENT
    // ===============================================

    if (
      userMessage.content !== content
    ) {
      throw fail(
        "ADMIN_REQUEST_ID_REUSED",
        409
      );
    }

    // ===============================================
    // REQUEST STILL PROCESSING
    // ===============================================

    if (
      [
        "pending",
        "processing"
      ].includes(
        userMessage.requestStatus
      )
    ) {
      return {
        status: "processing"
      };
    }

    // ===============================================
    // PREVIOUS REQUEST FAILED
    // ===============================================

    if (
      userMessage.requestStatus ===
      "failed"
    ) {
      return {
        status: "failed"
      };
    }

    // ===============================================
    // COMPLETED REQUEST
    // ===============================================

    if (
      userMessage.requestStatus !==
      "completed"
    ) {
      throw fail(
        "ADMIN_REQUEST_RESULT_INCOMPLETE",
        503
      );
    }

    const assistant =
      await findAssistant(
        conversation,
        userMessage
      );

    // Return the original saved answer.
    // Gemini must not run for this completed retry.

    return {
      status: "completed",

      userMessage:
        present(userMessage),

      assistantMessage:
        present(assistant)
    };
  }

  // ===================================================
  // CONFIRM A COMPLETED REQUEST
  //
  // Call only AFTER the assistant transcript message
  // has already been persisted successfully.
  //
  // Caller must hold the exact active lease.
  // ===================================================

  async function confirmCompleted({
    trustedAuthContext,
    conversationId,
    clientRequestId,
    content,
    leaseId,
    graphThreadId,
    memoryVersion,
    userMessageId,
    assistantMessageId
  } = {}) {

    validRequestId(clientRequestId);
    validContent(content);

    // ===============================================
    // VALIDATE BACKEND LEASE TOKEN
    // ===============================================

    if (
      typeof leaseId !== "string" ||
      !UUID_V4.test(leaseId) ||

      typeof graphThreadId !== "string" ||
      !UUID_V4.test(graphThreadId) ||

      !Number.isSafeInteger(
        memoryVersion
      ) ||

      memoryVersion < 0
    ) {
      throw fail(
        "ADMIN_REQUEST_LEASE_TOKEN_INVALID",
        400
      );
    }

    const userId = toObjectId(
      userMessageId,
      "ADMIN_REQUEST_MESSAGE_ID_INVALID"
    );

    const assistantId = toObjectId(
      assistantMessageId,
      "ADMIN_REQUEST_MESSAGE_ID_INVALID"
    );

    // ===============================================
    // VERIFY CONVERSATION OWNERSHIP
    // ===============================================

    const conversation =
      await ownedConversation(
        trustedAuthContext,
        conversationId
      );

    const timestamp = now();

    if (
      !(timestamp instanceof Date) ||
      !Number.isFinite(
        timestamp.getTime()
      )
    ) {
      throw fail(
        "ADMIN_REQUEST_CLOCK_INVALID",
        500
      );
    }

    // ===============================================
    // VERIFY ACTIVE LEASE
    // ===============================================

    const active =
      conversation.activeRequest;

    if (
      conversation.graphThreadId !==
        graphThreadId ||

      conversation.memoryVersion !==
        memoryVersion ||

      !active ||

      active.leaseId !== leaseId ||

      active.clientRequestId !==
        clientRequestId ||

      active.memoryVersion !==
        memoryVersion ||

      !(active.expiresAt instanceof Date) ||

      active.expiresAt <= timestamp
    ) {
      throw fail(
        "ADMIN_REQUEST_LEASE_STALE",
        409
      );
    }

    // ===============================================
    // VERIFY THE SAVED USER MESSAGE
    // ===============================================

    const userFilter = {
      _id: userId,

      conversationId:
        conversation._id,

      memoryVersion,

      sender: "user",

      clientRequestId,

      content
    };

    const userMessage =
      await read(
        messagesCollection,
        userFilter
      );

    if (!userMessage) {
      throw fail(
        "ADMIN_REQUEST_TRANSCRIPT_NOT_READY",
        409
      );
    }

    // ===============================================
    // VERIFY THE SAVED ASSISTANT MESSAGE
    // ===============================================

    const assistant = await read(
      messagesCollection,
      {
        _id: assistantId,

        conversationId:
          conversation._id,

        memoryVersion,

        sender: "assistant"
      }
    );

    if (
      !assistant ||
      typeof assistant.content !==
        "string" ||
      !assistant.content.trim() ||

      !Number.isSafeInteger(
        userMessage.sequence
      ) ||

      !Number.isSafeInteger(
        assistant.sequence
      ) ||

      assistant.sequence <=
        userMessage.sequence
    ) {
      throw fail(
        "ADMIN_REQUEST_TRANSCRIPT_NOT_READY",
        409
      );
    }

    // ===============================================
    // ALREADY COMPLETED
    // ===============================================

    if (
      userMessage.requestStatus ===
      "completed"
    ) {
      if (
        String(
          userMessage.assistantMessageId
        ) === String(assistantId)
      ) {
        return {
          status: "completed",
          alreadyCompleted: true
        };
      }

      throw fail(
        "ADMIN_REQUEST_RESULT_CONFLICT",
        409
      );
    }

    // ===============================================
    // VALIDATE REQUEST STATUS
    // ===============================================

    if (
      ![
        "pending",
        "processing"
      ].includes(
        userMessage.requestStatus
      )
    ) {
      throw fail(
        "ADMIN_REQUEST_RESULT_CONFLICT",
        409
      );
    }

    // ===============================================
    // ATOMIC USER MESSAGE STATUS UPDATE
    // ===============================================

    let write;

    try {
      write =
        await messagesCollection.updateOne(
          {
            ...userFilter,

            requestStatus: {
              $in: [
                "pending",
                "processing"
              ]
            }
          },

          {
            $set: {
              requestStatus:
                "completed",

              assistantMessageId:
                assistantId,

              completedAt:
                timestamp
            }
          }
        );

    } catch (_) {
      throw fail(
        "ADMIN_REQUEST_RESULT_WRITE_FAILED",
        503
      );
    }

    // ===============================================
    // SUCCESS
    // ===============================================

    if (
      write.modifiedCount === 1
    ) {
      return {
        status: "completed",
        alreadyCompleted: false
      };
    }

    // ===============================================
    // CONCURRENT COMPLETION CHECK
    //
    // Another completion may have won the update.
    // Accept it only if it linked the same answer.
    // ===============================================

    const latest =
      await read(
        messagesCollection,
        userFilter
      );

    if (
      latest?.requestStatus ===
        "completed" &&

      String(
        latest.assistantMessageId
      ) === String(assistantId)
    ) {
      return {
        status: "completed",
        alreadyCompleted: true
      };
    }

    throw fail(
      "ADMIN_REQUEST_RESULT_CONFLICT",
      409
    );
  }

  return Object.freeze({
    lookup,
    confirmCompleted
  });
}

module.exports = {
  createAdminRequestIdempotency
};
