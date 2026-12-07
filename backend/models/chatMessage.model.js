
"use strict";

const { ObjectId } = require("mongodb");
const { getMongoDB } = require("../config/mongo");

const COLLECTION_NAME = "chat_messages";

const MAX_USER_MESSAGE_LENGTH = 2000;
const MAX_ASSISTANT_MESSAGE_LENGTH = 20000;

const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 50;
const MAX_CONTEXT_MESSAGES = 20;

// ============================================================
// INTERNAL HELPERS (not exported)
// ============================================================

function toObjectId(value, fieldName = "conversationId") {
    if (value instanceof ObjectId) return value;

    if (
        typeof value !== "string" ||
        !/^[0-9a-fA-F]{24}$/.test(value)
    ) {
        throw new Error(`Invalid ${fieldName}`);
    }

    return new ObjectId(value);
}

function validateSequence(sequence) {
    if (
        !Number.isSafeInteger(sequence) ||
        sequence <= 0
    ) {
        throw new Error(
            "sequence must be a positive integer"
        );
    }
}

function validateMemoryVersion(memoryVersion) {
    if (
        !Number.isSafeInteger(memoryVersion) ||
        memoryVersion < 0
    ) {
        throw new Error("Invalid memoryVersion");
    }
}

function validateRequestId(clientRequestId) {
    if (
        typeof clientRequestId !== "string" ||
        clientRequestId.trim().length === 0 ||
        clientRequestId.length > 128
    ) {
        throw new Error("Invalid clientRequestId");
    }

    return clientRequestId.trim();
}

function validateContent(content, maximum) {
    if (typeof content !== "string") {
        throw new Error(
            "Message content must be a string"
        );
    }

    const normalized = content.trim();

    if (
        normalized.length === 0 ||
        normalized.length > maximum
    ) {
        throw new Error(
            `Message content must contain 1 to ${maximum} characters`
        );
    }

    return normalized;
}

function validateExpiry(expiresAt) {
    if (
        expiresAt === undefined ||
        expiresAt === null
    ) {
        return undefined;
    }

    if (
        !(expiresAt instanceof Date) ||
        Number.isNaN(expiresAt.getTime())
    ) {
        throw new Error(
            "expiresAt must be a valid Date"
        );
    }

    if (expiresAt <= new Date()) {
        throw new Error(
            "expiresAt must be in the future"
        );
    }

    return expiresAt;
}

function buildVisibleMessageFilter({
    conversationId,
    memoryVersion
}) {
    validateMemoryVersion(memoryVersion);

    return {
        conversationId: toObjectId(conversationId),
        memoryVersion,

        // Admin messages have no expiresAt.
        // Daily messages must not be expired.
        $or: [
            { expiresAt: { $exists: false } },
            { expiresAt: { $gt: new Date() } }
        ]
    };
}

function buildUserRequestFilter({
    conversationId,
    clientRequestId,
    memoryVersion
}) {
    validateMemoryVersion(memoryVersion);

    return {
        conversationId: toObjectId(conversationId),
        sender: "user",
        clientRequestId: validateRequestId(clientRequestId),
        memoryVersion
    };
}

// ============================================================
// 1. GET CHAT MESSAGES COLLECTION
// ============================================================

function getChatMessagesCollection() {
    return getMongoDB().collection(COLLECTION_NAME);
}

// ============================================================
// 2. CREATE MESSAGE INDEXES
// ============================================================

async function ensureChatMessageIndexes() {
    const collection = getChatMessagesCollection();

    return collection.createIndexes([
        // Every message in a conversation has
        // a unique sequence number.
        {
            key: {
                conversationId: 1,
                sequence: 1
            },
            name: "unique_conversation_sequence_idx",
            unique: true
        },

        // Efficiently load messages for the
        // current memory version.
        {
            key: {
                conversationId: 1,
                memoryVersion: 1,
                sequence: -1
            },
            name: "conversation_version_sequence_idx"
        },

        // Phase 7.28+ — Unique USER request per memory generation.
        // Do not recreate the obsolete unique_message_request_idx:
        // that older index also restricted assistants and prevented
        // reusing a clientRequestId after a memoryVersion change.
        {
            key: {
                conversationId: 1,
                memoryVersion: 1,
                clientRequestId: 1
            },
            name: "unique_chat_user_request_generation_idx",
            unique: true,
            partialFilterExpression: {
                sender: "user",
                clientRequestId: {
                    $type: "string"
                }
            }
        },

        // One Admin assistant reply per canonical userMessageId.
        // Existing daily-chat assistants that lack userMessageId
        // are not included in this partial index.
        {
            key: {
                conversationId: 1,
                memoryVersion: 1,
                userMessageId: 1
            },
            name: "unique_admin_assistant_user_turn_idx",
            unique: true,
            partialFilterExpression: {
                sender: "assistant",
                userMessageId: {
                    $type: "objectId"
                }
            }
        },

        // Automatically remove expired daily messages.
        {
            key: {
                expiresAt: 1
            },
            name: "message_expiry_ttl_idx",
            expireAfterSeconds: 0
        }
    ]);
}

// ============================================================
// 3. FIND USER MESSAGE BY REQUEST ID
// ============================================================

async function findUserMessageByRequestId({
    conversationId,
    clientRequestId,
    memoryVersion
}) {
    const filter = buildUserRequestFilter({
        conversationId,
        clientRequestId,
        memoryVersion
    });

    return getChatMessagesCollection().findOne(filter);
}

// ============================================================
// 4. CREATE USER MESSAGE
// ============================================================

async function createUserMessage({
    conversationId,
    sequence,
    content,
    memoryVersion,
    clientRequestId,
    expiresAt
}) {
    validateSequence(sequence);
    validateMemoryVersion(memoryVersion);

    const expiry = validateExpiry(expiresAt);

    const message = {
        conversationId: toObjectId(conversationId),
        sequence,

        sender: "user",
        content: validateContent(
            content,
            MAX_USER_MESSAGE_LENGTH
        ),

        createdAt: new Date(),
        memoryVersion,

        clientRequestId: validateRequestId(
            clientRequestId
        ),

        requestStatus: "pending"
    };

    // The service must provide expiresAt for daily chats.
    // Admin messages must not have expiresAt.
    if (expiry) {
        message.expiresAt = expiry;
    }

    const collection = getChatMessagesCollection();
    const result = await collection.insertOne(message);

    return {
        ...message,
        _id: result.insertedId
    };
}

// ============================================================
// 5. MARK USER MESSAGE AS PROCESSING
// ============================================================

async function markUserMessageProcessing({
    conversationId,
    clientRequestId,
    memoryVersion
}) {
    const filter = {
        ...buildUserRequestFilter({
            conversationId,
            clientRequestId,
            memoryVersion
        }),

        // A failed message can be explicitly retried.
        requestStatus: {
            $in: ["pending", "failed"]
        }
    };

    return getChatMessagesCollection().findOneAndUpdate(
        filter,
        {
            $set: {
                requestStatus: "processing",
                updatedAt: new Date()
            },
            $unset: {
                failedAt: ""
            }
        },
        {
            returnDocument: "after"
        }
    );
}

// ============================================================
// 6. CREATE ASSISTANT MESSAGE
// ============================================================

async function createAssistantMessage({
    conversationId,
    sequence,
    content,
    memoryVersion,
    clientRequestId,
    expiresAt
}) {
    validateSequence(sequence);
    validateMemoryVersion(memoryVersion);

    const expiry = validateExpiry(expiresAt);

    const message = {
        conversationId: toObjectId(conversationId),
        sequence,

        sender: "assistant",

        content: validateContent(
            content,
            MAX_ASSISTANT_MESSAGE_LENGTH
        ),

        createdAt: new Date(),
        memoryVersion,

        clientRequestId: validateRequestId(
            clientRequestId
        )
    };

    // Daily responses expire with their daily session.
    if (expiry) {
        message.expiresAt = expiry;
    }

    const collection = getChatMessagesCollection();
    const result = await collection.insertOne(message);

    return {
        ...message,
        _id: result.insertedId
    };
}

// ============================================================
// 7. MARK USER MESSAGE AS COMPLETED
// ============================================================

async function markUserMessageCompleted({
    conversationId,
    clientRequestId,
    memoryVersion
}) {
    const now = new Date();

    const filter = {
        ...buildUserRequestFilter({
            conversationId,
            clientRequestId,
            memoryVersion
        }),
        requestStatus: "processing"
    };

    return getChatMessagesCollection().findOneAndUpdate(
        filter,
        {
            $set: {
                requestStatus: "completed",
                completedAt: now,
                updatedAt: now
            }
        },
        {
            returnDocument: "after"
        }
    );
}

// ============================================================
// 8. MARK USER MESSAGE AS FAILED
// ============================================================

async function markUserMessageFailed({
    conversationId,
    clientRequestId,
    memoryVersion
}) {
    const now = new Date();

    const filter = {
        ...buildUserRequestFilter({
            conversationId,
            clientRequestId,
            memoryVersion
        }),

        requestStatus: {
            $in: ["pending", "processing"]
        }
    };

    return getChatMessagesCollection().findOneAndUpdate(
        filter,
        {
            $set: {
                requestStatus: "failed",
                failedAt: now,
                updatedAt: now
            }
        },
        {
            returnDocument: "after"
        }
    );
}

// ============================================================
// 9. FIND ASSISTANT MESSAGE BY REQUEST ID
// ============================================================

async function findAssistantMessageByRequestId({
    conversationId,
    clientRequestId,
    memoryVersion
}) {
    validateMemoryVersion(memoryVersion);

    const filter = {
        conversationId: toObjectId(conversationId),
        sender: "assistant",

        clientRequestId: validateRequestId(
            clientRequestId
        ),

        memoryVersion
    };

    return getChatMessagesCollection().findOne(filter);
}

// ============================================================
// 10. LIST CONVERSATION MESSAGES
// ============================================================

async function listConversationMessages({
    conversationId,
    memoryVersion,
    limit = DEFAULT_PAGE_SIZE,
    beforeSequence = null
}) {
    if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > MAX_PAGE_SIZE
    ) {
        throw new Error(
            `limit must be between 1 and ${MAX_PAGE_SIZE}`
        );
    }

    const filter = buildVisibleMessageFilter({
        conversationId,
        memoryVersion
    });

    // Fetch messages older than a supplied cursor.
    if (
        beforeSequence !== null &&
        beforeSequence !== undefined
    ) {
        validateSequence(beforeSequence);

        filter.sequence = {
            $lt: beforeSequence
        };
    }

    const collection = getChatMessagesCollection();

    // Fetch one extra document to detect older messages.
    const results = await collection
        .find(filter)
        .sort({ sequence: -1 })
        .limit(limit + 1)
        .toArray();

    const hasMore = results.length > limit;

    // Return messages in chronological order.
    const messages = results
        .slice(0, limit)
        .reverse();

    return {
        messages,
        hasMore,

        // Next request uses sequence < nextCursor.
        nextCursor: hasMore
            ? messages[0].sequence
            : null
    };
}

// ============================================================
// 11. GET RECENT MESSAGES FOR AI CONTEXT
// ============================================================

async function getRecentConversationMessages({
    conversationId,
    memoryVersion,
    limit = MAX_CONTEXT_MESSAGES,
    beforeSequence = null
}) {
    if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > MAX_CONTEXT_MESSAGES
    ) {
        throw new Error(
            `limit must be between 1 and ${MAX_CONTEXT_MESSAGES}`
        );
    }

    const filter = buildVisibleMessageFilter({
        conversationId,
        memoryVersion
    });

    // Exclude the current user question if it will
    // be passed separately to Gemini or LangGraph.
    if (
        beforeSequence !== null &&
        beforeSequence !== undefined
    ) {
        validateSequence(beforeSequence);

        filter.sequence = {
            $lt: beforeSequence
        };
    }

    const collection = getChatMessagesCollection();

    const messages = await collection
        .find(filter)
        .sort({ sequence: -1 })
        .limit(limit)
        .toArray();

    return messages.reverse();
}

// ============================================================
// 12. DELETE ALL MESSAGES IN A CONVERSATION
// ============================================================

async function deleteConversationMessages({
    conversationId
}) {
    const collection = getChatMessagesCollection();

    return collection.deleteMany({
        conversationId: toObjectId(conversationId)
    });
}

// ============================================================
// 13. DELETE MESSAGES FROM PREVIOUS MEMORY VERSIONS
// ============================================================

async function deleteMessagesBeforeVersion({
    conversationId,
    memoryVersion
}) {
    validateMemoryVersion(memoryVersion);

    const collection = getChatMessagesCollection();

    return collection.deleteMany({
        conversationId: toObjectId(conversationId),

        memoryVersion: {
            $lt: memoryVersion
        }
    });
}

// ============================================================
// EXPORT ALL 13 FUNCTIONS
// ============================================================

module.exports = {
    getChatMessagesCollection,
    ensureChatMessageIndexes,

    findUserMessageByRequestId,
    createUserMessage,
    markUserMessageProcessing,

    createAssistantMessage,
    markUserMessageCompleted,
    markUserMessageFailed,
    findAssistantMessageByRequestId,

    listConversationMessages,
    getRecentConversationMessages,

    deleteConversationMessages,
    deleteMessagesBeforeVersion
};
