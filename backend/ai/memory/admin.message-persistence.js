
"use strict";

// Phase 7.28.6C3B — Canonical Admin transcript persistence.
// The exact active lease fences sequence reservation.
// Message insertions and sequence updates are not yet
// one cross-document transaction.

const { ObjectId } = require("mongodb");
const {
  validateTrustedAdmin
} = require("../agents/admin.agent");

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const HEX_ID = /^[0-9a-f]{24}$/i;

const ASSISTANT_INDEX =
  "unique_admin_assistant_user_turn_idx";

function fail(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function objectId(value, code) {
  if (
    typeof value !== "string" ||
    !HEX_ID.test(value)
  ) {
    throw fail(code, 400);
  }

  return new ObjectId(value);
}

function uuid(value, code) {
  if (
    typeof value !== "string" ||
    !UUID_V4.test(value)
  ) {
    throw fail(code, 400);
  }
}

function validText(content, max) {
  if (
    typeof content !== "string" ||
    !content.trim() ||
    content.length > max
  ) {
    throw fail(
      "ADMIN_MESSAGE_CONTENT_INVALID",
      400
    );
  }
}

// =====================================================
// UNIQUE ASSISTANT RESULT INDEX
//
// One canonical assistant answer for a user turn.
//
// This index does not affect user messages or the
// previously created unique clientRequestId index.
// =====================================================

async function ensureAdminAssistantMessageIndex({
  messagesCollection
} = {}) {
  if (
    typeof messagesCollection?.createIndex !==
    "function"
  ) {
    throw fail(
      "ADMIN_MESSAGE_INDEX_COLLECTION_INVALID",
      500
    );
  }

  try {
    const name =
      await messagesCollection.createIndex(
        {
          conversationId: 1,
          memoryVersion: 1,
          userMessageId: 1
        },
        {
          name: ASSISTANT_INDEX,
          unique: true,
          partialFilterExpression: {
            sender: "assistant",
            userMessageId: {
              $type: "objectId"
            }
          }
        }
      );

    if (name !== ASSISTANT_INDEX) {
      throw new Error("Unexpected index name");
    }

    return { indexName: name };
  } catch (_) {
    throw fail(
      "ADMIN_ASSISTANT_INDEX_SETUP_FAILED"
    );
  }
}

// =====================================================
// PERSISTENCE SERVICE
// =====================================================

function createAdminMessagePersistence({
  conversationsCollection,
  messagesCollection,
  now = () => new Date()
} = {}) {
  if (
    typeof conversationsCollection?.findOne !==
      "function" ||
    typeof conversationsCollection?.findOneAndUpdate !==
      "function" ||
    typeof messagesCollection?.findOne !==
      "function" ||
    typeof messagesCollection?.insertOne !==
      "function" ||
    typeof now !== "function"
  ) {
    throw fail(
      "ADMIN_MESSAGE_PERSISTENCE_CONFIG_INVALID",
      500
    );
  }

  // ===================================================
  // SAFE DATABASE READ
  // ===================================================

  async function read(collection, query) {
    try {
      return await collection.findOne(query);
    } catch (_) {
      throw fail("ADMIN_MESSAGE_READ_FAILED");
    }
  }

  // ===================================================
  // VALIDATE TRUSTED INPUTS
  // ===================================================

  function validate(input, contentLimit) {
    const auth = validateTrustedAdmin(
      input.trustedAuthContext
    );

    const conversationObjectId =
      objectId(
        input.conversationId,
        "ADMIN_CONVERSATION_ID_INVALID"
      );

    uuid(
      input.clientRequestId,
      "ADMIN_REQUEST_ID_INVALID"
    );

    uuid(
      input.leaseId,
      "ADMIN_REQUEST_LEASE_TOKEN_INVALID"
    );

    uuid(
      input.graphThreadId,
      "ADMIN_REQUEST_LEASE_TOKEN_INVALID"
    );

    if (
      !Number.isSafeInteger(
        input.memoryVersion
      ) ||
      input.memoryVersion < 0
    ) {
      throw fail(
        "ADMIN_REQUEST_LEASE_TOKEN_INVALID",
        400
      );
    }

    validText(input.content, contentLimit);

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

    return {
      owner: {
        _id: conversationObjectId,
        userId: auth.userId,
        role: "Admin",
        kind: "admin",
        status: "active"
      },
      timestamp
    };
  }

  // ===================================================
  // EXACT LEASE FILTER
  // ===================================================

  function exactLease(
    input,
    owner,
    timestamp
  ) {
    return {
      ...owner,
      graphThreadId: input.graphThreadId,
      memoryVersion: input.memoryVersion,

      "activeRequest.leaseId":
        input.leaseId,

      "activeRequest.clientRequestId":
        input.clientRequestId,

      "activeRequest.memoryVersion":
        input.memoryVersion,

      "activeRequest.expiresAt": {
        $gt: timestamp
      }
    };
  }

  // ===================================================
  // VERIFY OWNER, LEASE AND SEQUENCE
  // ===================================================

  async function verifyLease(
    input,
    owner,
    timestamp
  ) {
    const conversation =
      await read(
        conversationsCollection,
        owner
      );

    if (!conversation) {
      throw fail(
        "ADMIN_CONVERSATION_NOT_FOUND",
        404
      );
    }

    const lease =
      conversation.activeRequest;

    if (
      conversation.graphThreadId !==
        input.graphThreadId ||

      conversation.memoryVersion !==
        input.memoryVersion ||

      !lease ||

      lease.leaseId !== input.leaseId ||

      lease.clientRequestId !==
        input.clientRequestId ||

      lease.memoryVersion !==
        input.memoryVersion ||

      !(lease.expiresAt instanceof Date) ||

      lease.expiresAt <= timestamp
    ) {
      throw fail(
        "ADMIN_REQUEST_LEASE_STALE",
        409
      );
    }

    if (
      !Number.isSafeInteger(
        conversation.lastSequence
      ) ||
      conversation.lastSequence < 0 ||
      conversation.lastSequence >=
        Number.MAX_SAFE_INTEGER
    ) {
      throw fail(
        "ADMIN_CONVERSATION_SEQUENCE_INVALID"
      );
    }

    return conversation;
  }

  // ===================================================
  // ATOMIC SEQUENCE RESERVATION
  //
  // Sequence allocation is guarded by:
  // - Authenticated Admin owner
  // - Active conversation
  // - Stored checkpoint thread
  // - Current memory version
  // - Exact backend request lease
  //
  // A failed message insert can leave a sequence
  // gap, but cannot reuse an allocated sequence.
  // ===================================================

  async function reserveSequence(
    input,
    owner,
    timestamp
  ) {
    let doc;

    try {
      doc =
        await conversationsCollection
          .findOneAndUpdate(
            {
              ...exactLease(
                input,
                owner,
                timestamp
              ),

              lastSequence: {
                $gte: 0,
                $lt:
                  Number.MAX_SAFE_INTEGER
              }
            },
            {
              $inc: {
                lastSequence: 1
              },

              $set: {
                updatedAt: timestamp
              }
            },
            {
              returnDocument: "after",
              includeResultMetadata: false,
              projection: {
                lastSequence: 1
              }
            }
          );
    } catch (_) {
      throw fail(
        "ADMIN_MESSAGE_SEQUENCE_RESERVATION_FAILED"
      );
    }

    if (!doc) {
      await verifyLease(
        input,
        owner,
        timestamp
      );

      throw fail(
        "ADMIN_MESSAGE_SEQUENCE_RESERVATION_FAILED"
      );
    }

    if (
      !Number.isSafeInteger(
        doc.lastSequence
      ) ||
      doc.lastSequence <= 0
    ) {
      throw fail(
        "ADMIN_CONVERSATION_SEQUENCE_INVALID"
      );
    }

    return doc.lastSequence;
  }

  // ===================================================
  // RESPONSE FORMAT
  // ===================================================

  function present(doc, alreadySaved) {
    return Object.freeze({
      status: "saved",
      alreadySaved,
      messageId: doc._id.toHexString(),
      sequence: doc.sequence
    });
  }

  // ===================================================
  // EXISTING USER REQUEST
  // ===================================================

  function existingUser(doc, input) {
    if (
      !Number.isSafeInteger(
        doc.sequence
      ) ||
      doc.sequence < 1
    ) {
      throw fail(
        "ADMIN_REQUEST_TRANSCRIPT_NOT_READY",
        409
      );
    }

    if (doc.content !== input.content) {
      throw fail(
        "ADMIN_REQUEST_ID_REUSED",
        409
      );
    }

    if (doc.leaseId !== input.leaseId) {
      throw fail(
        "ADMIN_REQUEST_RECOVERY_REQUIRED",
        409
      );
    }

    if (
      !["pending", "processing"].includes(
        doc.requestStatus
      )
    ) {
      throw fail(
        "ADMIN_REQUEST_ALREADY_FINALIZED",
        409
      );
    }

    return present(doc, true);
  }

  // ===================================================
  // SAVE CANONICAL USER MESSAGE
  // ===================================================

  async function saveUser(input = {}) {
    const {
      owner,
      timestamp
    } = validate(input, 2000);

    await verifyLease(
      input,
      owner,
      timestamp
    );

    const key = {
      conversationId: owner._id,
      memoryVersion:
        input.memoryVersion,
      sender: "user",
      clientRequestId:
        input.clientRequestId
    };

    const previous =
      await read(
        messagesCollection,
        key
      );

    if (previous) {
      return existingUser(
        previous,
        input
      );
    }

    const sequence =
      await reserveSequence(
        input,
        owner,
        timestamp
      );

    const doc = {
      _id: new ObjectId(),
      ...key,

      sequence,
      content: input.content,

      requestStatus: "processing",

      leaseId: input.leaseId,

      createdAt: timestamp
    };

    try {
      await messagesCollection.insertOne(doc);

      return present(doc, false);
    } catch (error) {
      if (error?.code === 11000) {
        const winner =
          await read(
            messagesCollection,
            key
          );

        if (winner) {
          return existingUser(
            winner,
            input
          );
        }
      }

      throw fail(
        "ADMIN_MESSAGE_WRITE_FAILED"
      );
    }
  }

  // ===================================================
  // EXISTING ASSISTANT RESULT
  // ===================================================

  function existingAssistant(
    doc,
    input,
    userSequence
  ) {
    if (
      doc.content !== input.content ||
      doc.sequence <= userSequence
    ) {
      throw fail(
        "ADMIN_ASSISTANT_RESULT_CONFLICT",
        409
      );
    }

    return present(doc, true);
  }

  // ===================================================
  // SAVE CANONICAL ASSISTANT MESSAGE
  // ===================================================

  async function saveAssistant(input = {}) {
    const {
      owner,
      timestamp
    } = validate(input, 12000);

    const userMessageObjectId =
      objectId(
        input.userMessageId,
        "ADMIN_REQUEST_MESSAGE_ID_INVALID"
      );

    await verifyLease(
      input,
      owner,
      timestamp
    );

    // Confirm that the user message belongs to the
    // same Admin conversation, lease and generation.

    const userMessage =
      await read(
        messagesCollection,
        {
          _id: userMessageObjectId,

          conversationId: owner._id,

          memoryVersion:
            input.memoryVersion,

          sender: "user",

          clientRequestId:
            input.clientRequestId,

          leaseId: input.leaseId
        }
      );

    if (
      !userMessage ||
      !Number.isSafeInteger(
        userMessage.sequence
      )
    ) {
      throw fail(
        "ADMIN_REQUEST_TRANSCRIPT_NOT_READY",
        409
      );
    }

    if (
      ![
        "pending",
        "processing",
        "completed"
      ].includes(
        userMessage.requestStatus
      )
    ) {
      throw fail(
        "ADMIN_REQUEST_RESULT_CONFLICT",
        409
      );
    }

    const key = {
      conversationId: owner._id,

      memoryVersion:
        input.memoryVersion,

      sender: "assistant",

      userMessageId:
        userMessageObjectId
    };

    const previous =
      await read(
        messagesCollection,
        key
      );

    if (previous) {
      if (
        userMessage.requestStatus ===
          "completed" &&

        String(
          userMessage.assistantMessageId
        ) !== String(previous._id)
      ) {
        throw fail(
          "ADMIN_ASSISTANT_RESULT_CONFLICT",
          409
        );
      }

      return existingAssistant(
        previous,
        input,
        userMessage.sequence
      );
    }

    if (
      userMessage.requestStatus ===
      "completed"
    ) {
      throw fail(
        "ADMIN_REQUEST_RESULT_INCOMPLETE"
      );
    }

    const sequence =
      await reserveSequence(
        input,
        owner,
        timestamp
      );

    const doc = {
      _id: new ObjectId(),
      ...key,

      sequence,

      content: input.content,

      leaseId: input.leaseId,

      createdAt: timestamp
    };

    try {
      await messagesCollection.insertOne(doc);

      return present(doc, false);
    } catch (error) {
      if (error?.code === 11000) {
        const winner =
          await read(
            messagesCollection,
            key
          );

        if (winner) {
          return existingAssistant(
            winner,
            input,
            userMessage.sequence
          );
        }
      }

      throw fail(
        "ADMIN_MESSAGE_WRITE_FAILED"
      );
    }
  }

  return Object.freeze({
    saveUser,
    saveAssistant
  });
}

module.exports = {
  ASSISTANT_INDEX,
  ensureAdminAssistantMessageIndex,
  createAdminMessagePersistence
};
