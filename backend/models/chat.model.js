
"use strict";

const { randomUUID } = require("node:crypto");
const { ObjectId } = require("mongodb");
const { getMongoDB } = require("../config/mongo");

const COLLECTION_NAME = "chat_conversations";

const DAILY_ROLES = new Set(["Pharmacist", "Customer"]);

// ============================================================
// INTERNAL VALIDATION HELPERS
// ============================================================

function validateUserId(userId) {
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        throw new Error("userId must be a positive integer");
    }
}

function toObjectId(conversationId) {
    if (conversationId instanceof ObjectId) {
        return conversationId;
    }

    if (
        typeof conversationId !== "string" ||
        !/^[0-9a-fA-F]{24}$/.test(conversationId)
    ) {
        throw new Error("Invalid conversation ID");
    }

    return new ObjectId(conversationId);
}

function validateDailyRole(role) {
    if (!DAILY_ROLES.has(role)) {
        throw new Error(
            "Daily conversations require Pharmacist or Customer role"
        );
    }
}

function validateTitle(title) {
    if (
        typeof title !== "string" ||
        title.trim().length === 0 ||
        title.trim().length > 120
    ) {
        throw new Error(
            "Conversation title must contain 1 to 120 characters"
        );
    }

    return title.trim();
}

function validateIstDate(istDate) {
    if (
        typeof istDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(istDate)
    ) {
        throw new Error("istDate must use YYYY-MM-DD format");
    }
}

function validateDate(value, fieldName) {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
        throw new Error(`${fieldName} must be a valid Date`);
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
}

// Build a filter that includes the conversation owner.
// userId and role must come from the authenticated backend.
function ownerFilter({ conversationId, userId, role }) {
    validateUserId(userId);

    if (!["Admin", "Pharmacist", "Customer"].includes(role)) {
        throw new Error("Invalid conversation role");
    }

    return {
        _id: toObjectId(conversationId),
        userId,
        role,
        kind: role === "Admin" ? "admin" : "daily"
    };
}

// ============================================================
// 1. GET CHAT CONVERSATIONS COLLECTION
// ============================================================

function getChatConversationsCollection() {
    return getMongoDB().collection(COLLECTION_NAME);
}

// ============================================================
// 2. CREATE CONVERSATION INDEXES
// ============================================================

async function ensureChatConversationIndexes() {
    const collection = getChatConversationsCollection();

    return collection.createIndexes([
        // Faster searches for an owner's conversations.
        {
            key: {
                userId: 1,
                role: 1,
                updatedAt: -1
            },
            name: "user_role_updatedAt_idx"
        },

        // One conversation per Admin slot.
        {
            key: {
                userId: 1,
                adminSlot: 1
            },
            name: "unique_admin_slot_idx",
            unique: true,
            partialFilterExpression: {
                kind: "admin"
            }
        },

        // One daily conversation per user, role and IST date.
        {
            key: {
                userId: 1,
                role: 1,
                istDate: 1
            },
            name: "unique_daily_chat_idx",
            unique: true,
            partialFilterExpression: {
                kind: "daily"
            }
        },

        // Automatically delete expired daily conversation records.
        {
            key: {
                expiresAt: 1
            },
            name: "conversation_expiry_ttl_idx",
            expireAfterSeconds: 0
        }
    ]);
}

// ============================================================
// 3. CREATE ADMIN CONVERSATION
// ============================================================

async function createAdminConversation({
    userId,
    adminSlot,
    title = "New Chat"
}) {
    validateUserId(userId);

    if (
        !Number.isInteger(adminSlot) ||
        adminSlot < 1 ||
        adminSlot > 5
    ) {
        throw new Error("Admin slot must be between 1 and 5");
    }

    const now = new Date();

    const conversation = {
        userId,
        role: "Admin",
        kind: "admin",

        title: validateTitle(title),
        adminSlot,

        graphThreadId: randomUUID(),

        createdAt: now,
        updatedAt: now,

        lastSequence: 0,
        memoryVersion: 0,

        activeRequest: null,
        status: "active"

        // Admin conversations do not have expiresAt.
    };

    const collection = getChatConversationsCollection();

    const result = await collection.insertOne(conversation);

    return {
        ...conversation,
        _id: result.insertedId
    };
}

// ============================================================
// 4. LIST ADMIN CONVERSATIONS
// ============================================================

async function listAdminConversations(userId) {
    validateUserId(userId);

    const collection = getChatConversationsCollection();

    return collection
        .find({
            userId,
            role: "Admin",
            kind: "admin",
            status: "active"
        })
        .sort({
            updatedAt: -1,
            _id: -1
        })
        .limit(5)
        .toArray();
}

// ============================================================
// 5. FIND A CONVERSATION BELONGING TO A USER
// ============================================================

async function findOwnedConversation({
    conversationId,
    userId,
    role
}) {
    const filter = {
        ...ownerFilter({
            conversationId,
            userId,
            role
        }),
        status: "active"
    };

    // Expired daily conversations must not be returned.
    if (role !== "Admin") {
        filter.expiresAt = {
            $gt: new Date()
        };
    }

    return getChatConversationsCollection().findOne(filter);
}

// ============================================================
// 6. RENAME ADMIN CONVERSATION
// ============================================================

async function renameAdminConversation({
    conversationId,
    userId,
    title
}) {
    const collection = getChatConversationsCollection();

    return collection.findOneAndUpdate(
        {
            ...ownerFilter({
                conversationId,
                userId,
                role: "Admin"
            }),
            status: "active"
        },
        {
            $set: {
                title: validateTitle(title),
                updatedAt: new Date()
            }
        },
        {
            returnDocument: "after"
        }
    );
}

// ============================================================
// 7. MARK ADMIN CONVERSATION FOR DELETION
// ============================================================

async function markAdminConversationDeleting({
    conversationId,
    userId
}) {
    const collection = getChatConversationsCollection();

    return collection.findOneAndUpdate(
        {
            ...ownerFilter({
                conversationId,
                userId,
                role: "Admin"
            }),
            status: "active"
        },
        {
            $set: {
                status: "deleting",
                activeRequest: null,
                updatedAt: new Date()
            }
        },
        {
            returnDocument: "after"
        }
    );
}

// ============================================================
// 8. DELETE ADMIN CONVERSATION RECORD
// ============================================================

async function deleteAdminConversationRecord({
    conversationId,
    userId
}) {
    const collection = getChatConversationsCollection();

    // Only delete records already marked for deletion.
    // Chat messages and checkpoints must be cleaned up first.
    return collection.deleteOne({
        ...ownerFilter({
            conversationId,
            userId,
            role: "Admin"
        }),
        status: "deleting"
    });
}

// ============================================================
// 9. FIND OR CREATE DAILY CONVERSATION
// ============================================================

async function findOrCreateDailyConversation({
    userId,
    role,
    istDate,
    expiresAt
}) {
    validateUserId(userId);
    validateDailyRole(role);
    validateIstDate(istDate);
    validateDate(expiresAt, "expiresAt");

    const collection = getChatConversationsCollection();

    const filter = {
        userId,
        role,
        kind: "daily",
        istDate,
        status: "active"
    };

    // Reuse today's existing conversation.
    const existing = await collection.findOne(filter);

    if (existing) {
        return {
            conversation: existing,
            created: false
        };
    }

    const now = new Date();

    if (expiresAt <= now) {
        throw new Error("Daily conversation expiration must be future");
    }

    const conversation = {
        ...filter,

        createdAt: now,
        updatedAt: now,
        expiresAt,

        lastSequence: 0,
        memoryVersion: 0,

        activeRequest: null
    };

    try {
        const result = await collection.insertOne(conversation);

        return {
            conversation: {
                ...conversation,
                _id: result.insertedId
            },
            created: true
        };
    } catch (error) {
        // Another request might have created the same daily chat.
        if (error.code !== 11000) {
            throw error;
        }

        const existingConversation =
            await collection.findOne(filter);

        if (!existingConversation) {
            throw error;
        }

        return {
            conversation: existingConversation,
            created: false
        };
    }
}

// ============================================================
// 10. CLEAR DAILY CONVERSATION STATE
// ============================================================

async function clearDailyConversation({
    conversationId,
    userId,
    role,
    istDate
}) {
    validateDailyRole(role);
    validateIstDate(istDate);

    const now = new Date();

    const collection = getChatConversationsCollection();

    return collection.findOneAndUpdate(
        {
            ...ownerFilter({
                conversationId,
                userId,
                role
            }),
            istDate,
            status: "active",
            expiresAt: {
                $gt: now
            }
        },
        {
            $inc: {
                memoryVersion: 1
            },
            $set: {
                activeRequest: null,
                updatedAt: now
            }
        },
        {
            returnDocument: "after"
        }
    );
}

// ============================================================
// 11. INCREMENT CONVERSATION MESSAGE SEQUENCE
// ============================================================

async function incrementConversationSequence({
    conversationId,
    userId,
    role,
    memoryVersion
}) {
    validateMemoryVersion(memoryVersion);

    const now = new Date();

    const filter = {
        ...ownerFilter({
            conversationId,
            userId,
            role
        }),
        status: "active",
        memoryVersion
    };

    if (role !== "Admin") {
        filter.expiresAt = {
            $gt: now
        };
    }

    return getChatConversationsCollection().findOneAndUpdate(
        filter,
        {
            $inc: {
                lastSequence: 1
            },
            $set: {
                updatedAt: now
            }
        },
        {
            returnDocument: "after"
        }
    );
}

// ============================================================
// 12. CLAIM ACTIVE AI REQUEST
// ============================================================

async function claimActiveRequest({
    conversationId,
    userId,
    role,
    memoryVersion,
    clientRequestId,
    leaseExpiresAt
}) {
    validateMemoryVersion(memoryVersion);
    validateRequestId(clientRequestId);
    validateDate(leaseExpiresAt, "leaseExpiresAt");

    const now = new Date();

    if (leaseExpiresAt <= now) {
        throw new Error("Request lease must expire in the future");
    }

    const filter = {
        ...ownerFilter({
            conversationId,
            userId,
            role
        }),
        status: "active",
        memoryVersion,

        $or: [
            {
                activeRequest: null
            },
            {
                "activeRequest.leaseExpiresAt": {
                    $lte: now
                }
            }
        ]
    };

    if (role !== "Admin") {
        filter.expiresAt = {
            $gt: now
        };
    }

    const collection = getChatConversationsCollection();

    return collection.findOneAndUpdate(
        filter,
        {
            $set: {
                activeRequest: {
                    clientRequestId,
                    memoryVersion,
                    startedAt: now,
                    leaseExpiresAt
                },
                updatedAt: now
            }
        },
        {
            returnDocument: "after"
        }
    );
}

// ============================================================
// 13. RELEASE ACTIVE AI REQUEST
// ============================================================

async function releaseActiveRequest({
    conversationId,
    userId,
    role,
    memoryVersion,
    clientRequestId
}) {
    validateMemoryVersion(memoryVersion);
    validateRequestId(clientRequestId);

    const collection = getChatConversationsCollection();

    return collection.updateOne(
        {
            ...ownerFilter({
                conversationId,
                userId,
                role
            }),
            memoryVersion,
            "activeRequest.clientRequestId": clientRequestId,
            "activeRequest.memoryVersion": memoryVersion
        },
        {
            $set: {
                activeRequest: null,
                updatedAt: new Date()
            }
        }
    );
}

// ============================================================
// EXPORT ALL 13 FUNCTIONS
// ============================================================

module.exports = {
    getChatConversationsCollection,
    ensureChatConversationIndexes,

    createAdminConversation,
    listAdminConversations,
    findOwnedConversation,
    renameAdminConversation,
    markAdminConversationDeleting,
    deleteAdminConversationRecord,

    findOrCreateDailyConversation,
    clearDailyConversation,

    incrementConversationSequence,
    claimActiveRequest,
    releaseActiveRequest
};
