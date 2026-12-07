
"use strict";

const { ObjectId } = require("mongodb");

const chatModel = require("../models/chat.model");
const messageModel = require("../models/chatMessage.model");

const IST_OFFSET_MS = 330 * 60 * 1000;
const AI_LEASE_MS = 180 * 1000;

const ADMIN_SLOTS = [1, 2, 3, 4, 5];

const DAILY_ROLES = new Set([
    "Pharmacist",
    "Customer"
]);

// ============================================================
// INTERNAL ERROR HANDLING
// ============================================================

class ChatServiceError extends Error {
    constructor(status, code, message) {
        super(message);

        this.name = "ChatServiceError";
        this.status = status;
        this.statusCode = status;
        this.code = code;
    }
}

function reject(status, code, message) {
    throw new ChatServiceError(status, code, message);
}

// ============================================================
// INTERNAL VALIDATION HELPERS
// ============================================================

function validateUser(
    user,
    allowedRoles = ["Admin", "Pharmacist", "Customer"]
) {
    if (
        !user ||
        !Number.isSafeInteger(user.userId) ||
        user.userId <= 0
    ) {
        reject(
            401,
            "AUTH_REQUIRED",
            "Authentication is required"
        );
    }

    if (!allowedRoles.includes(user.role)) {
        reject(
            403,
            "CHAT_ROLE_FORBIDDEN",
            "You cannot use this chat operation"
        );
    }

    return {
        userId: user.userId,
        role: user.role
    };
}

function parseConversationId(id) {
    if (
        typeof id !== "string" ||
        !/^[a-fA-F0-9]{24}$/.test(id)
    ) {
        reject(
            400,
            "INVALID_CONVERSATION_ID",
            "Invalid conversation ID"
        );
    }

    return new ObjectId(id);
}

function normalizeTitle(title = "New Chat") {
    if (
        typeof title !== "string" ||
        !title.trim() ||
        title.trim().length > 120
    ) {
        reject(
            400,
            "INVALID_CHAT_TITLE",
            "Title must contain 1 to 120 characters"
        );
    }

    return title.trim();
}

function normalizeText(content, maxLength) {
    if (
        typeof content !== "string" ||
        !content.trim() ||
        content.trim().length > maxLength
    ) {
        reject(
            400,
            "INVALID_MESSAGE",
            `Message must contain 1 to ${maxLength} characters`
        );
    }

    return content.trim();
}

function normalizeRequestId(clientRequestId) {
    if (
        typeof clientRequestId !== "string" ||
        !clientRequestId.trim() ||
        clientRequestId.trim().length > 128
    ) {
        reject(
            400,
            "INVALID_REQUEST_ID",
            "A clientRequestId (up to 128 characters) is required"
        );
    }

    return clientRequestId.trim();
}

function formatMessage(message) {
    if (!message) {
        return null;
    }

    return {
        id: message._id.toString(),
        conversationId: message.conversationId.toString(),
        sequence: message.sequence,
        sender: message.sender,
        content: message.content,
        createdAt: message.createdAt,

        ...(message.sender === "user"
            ? { requestStatus: message.requestStatus }
            : {})
    };
}

function currentVersion(conversation) {
    return conversation.memoryVersion;
}

// Make sure this AI request still owns the conversation.
async function requireActiveLease({
    conversationId,
    user,
    memoryVersion,
    clientRequestId
}) {
    const conversation = await getAuthorizedConversation({
        conversationId,
        user
    });

    const active = conversation.activeRequest;

    if (
        currentVersion(conversation) !== memoryVersion ||
        !active ||
        active.clientRequestId !== clientRequestId ||
        active.memoryVersion !== memoryVersion ||
        !(active.leaseExpiresAt instanceof Date) ||
        active.leaseExpiresAt <= new Date()
    ) {
        reject(
            409,
            "CHAT_REQUEST_STALE",
            "This AI request is no longer active"
        );
    }

    return conversation;
}

// ============================================================
// 1. GET IST SESSION WINDOW
// ============================================================

function getISTSessionWindow(at = new Date()) {
    if (
        !(at instanceof Date) ||
        Number.isNaN(at.getTime())
    ) {
        reject(
            400,
            "INVALID_DATE",
            "Invalid date"
        );
    }

    const local = new Date(
        at.getTime() + IST_OFFSET_MS
    );

    const year = local.getUTCFullYear();
    const month = local.getUTCMonth() + 1;
    const day = local.getUTCDate();

    const istDate =
        `${year}-` +
        `${String(month).padStart(2, "0")}-` +
        `${String(day).padStart(2, "0")}`;

    const expiresAt = new Date(
        Date.UTC(year, month - 1, day + 1) -
        IST_OFFSET_MS
    );

    return {
        istDate,
        expiresAt
    };
}

// ============================================================
// 2. GET AUTHORIZED CONVERSATION
// ============================================================

async function getAuthorizedConversation({
    conversationId,
    user
}) {
    const identity = validateUser(user);
    const id = parseConversationId(conversationId);

    let conversation =
        await chatModel.findOwnedConversation({
            conversationId: id,
            userId: identity.userId,
            role: identity.role
        });

    // An expired daily chat may be hidden by the model.
    // Check only the same owner's record to distinguish
    // an expired session from a nonexistent/foreign chat.
    if (
        !conversation &&
        identity.role !== "Admin"
    ) {
        conversation =
            await chatModel
                .getChatConversationsCollection()
                .findOne({
                    _id: id,
                    userId: identity.userId,
                    role: identity.role,
                    kind: "daily",
                    status: "active"
                });
    }

    if (!conversation) {
        reject(
            404,
            "CHAT_NOT_FOUND",
            "Conversation not found"
        );
    }

    // Admin conversations do not expire.
    if (identity.role !== "Admin") {
        const { istDate } = getISTSessionWindow();

        if (
            conversation.istDate !== istDate ||
            !(conversation.expiresAt instanceof Date) ||
            conversation.expiresAt <= new Date()
        ) {
            reject(
                409,
                "DAILY_CHAT_EXPIRED",
                "This daily conversation has expired"
            );
        }
    }

    return conversation;
}

// ============================================================
// 3. FORMAT CONVERSATION FOR FRONTEND
// ============================================================

function formatConversationForResponse(conversation) {
    if (!conversation) {
        return null;
    }

    const formatted = {
        id: conversation._id.toString(),
        role: conversation.role,
        kind: conversation.kind,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt
    };

    if (conversation.kind === "admin") {
        formatted.title = conversation.title;
    } else {
        formatted.istDate = conversation.istDate;
        formatted.expiresAt = conversation.expiresAt;
    }

    return formatted;
}

// ============================================================
// INTERNAL HELPER: CHECK ADMIN SLOTS
// ============================================================

async function getOccupiedAdminSlots(userId) {
    // Include conversations marked "deleting".
    // Their slots remain reserved until cleanup finishes.

    const records = await chatModel
        .getChatConversationsCollection()
        .find({
            userId,
            role: "Admin",
            kind: "admin"
        })
        .project({
            adminSlot: 1
        })
        .toArray();

    return new Set(
        records.map(record => record.adminSlot)
    );
}

// ============================================================
// 4. LIST ADMIN CONVERSATIONS
// ============================================================

async function listAdminConversations({ user }) {
    const { userId } = validateUser(
        user,
        ["Admin"]
    );

    const [records, occupied] = await Promise.all([
        chatModel.listAdminConversations(userId),
        getOccupiedAdminSlots(userId)
    ]);

    return {
        conversations:
            records.map(formatConversationForResponse),

        remainingSlots:
            Math.max(0, 5 - occupied.size)
    };
}

// ============================================================
// 5. CREATE ADMIN CONVERSATION
// ============================================================

async function createAdminConversation({
    user,
    title = "New Chat"
}) {
    const { userId } = validateUser(
        user,
        ["Admin"]
    );

    const safeTitle = normalizeTitle(title);

    // Maximum five attempts because there are five slots.
    for (
        let attempt = 0;
        attempt < ADMIN_SLOTS.length;
        attempt += 1
    ) {
        const occupied =
            await getOccupiedAdminSlots(userId);

        const freeSlot = ADMIN_SLOTS.find(
            slot => !occupied.has(slot)
        );

        if (!freeSlot) {
            reject(
                409,
                "CHAT_LIMIT_REACHED",
                "Maximum of five Admin conversations reached"
            );
        }

        try {
            const created =
                await chatModel.createAdminConversation({
                    userId,
                    adminSlot: freeSlot,
                    title: safeTitle
                });

            const after =
                await getOccupiedAdminSlots(userId);

            return {
                conversation:
                    formatConversationForResponse(created),

                remainingSlots:
                    Math.max(0, 5 - after.size)
            };
        } catch (error) {
            // Another simultaneous request may have
            // claimed the same slot.
            if (error.code !== 11000) {
                throw error;
            }
        }
    }

    reject(
        409,
        "CHAT_LIMIT_REACHED",
        "Maximum of five Admin conversations reached"
    );
}

// ============================================================
// 6. GET ADMIN CONVERSATION
// ============================================================

async function getAdminConversation({
    user,
    conversationId
}) {
    validateUser(user, ["Admin"]);

    const conversation =
        await getAuthorizedConversation({
            user,
            conversationId
        });

    return formatConversationForResponse(
        conversation
    );
}

// ============================================================
// 7. RENAME ADMIN CONVERSATION
// ============================================================

async function renameAdminConversation({
    user,
    conversationId,
    title
}) {
    const { userId } = validateUser(
        user,
        ["Admin"]
    );

    await getAuthorizedConversation({
        user,
        conversationId
    });

    const updated =
        await chatModel.renameAdminConversation({
            userId,
            conversationId,
            title: normalizeTitle(title)
        });

    if (!updated) {
        reject(
            404,
            "CHAT_NOT_FOUND",
            "Conversation not found"
        );
    }

    return formatConversationForResponse(updated);
}

// ============================================================
// 8. DELETE ADMIN CONVERSATION
// ============================================================

async function deleteAdminConversation({
    user,
    conversationId
}) {
    const { userId } = validateUser(
        user,
        ["Admin"]
    );

    const id = parseConversationId(conversationId);

    const collection =
        chatModel.getChatConversationsCollection();

    const owned = await collection.findOne({
        _id: id,
        userId,
        role: "Admin",
        kind: "admin",

        status: {
            $in: ["active", "deleting"]
        }
    });

    if (!owned) {
        reject(
            404,
            "CHAT_NOT_FOUND",
            "Conversation not found"
        );
    }

    // Step 1: Immediately block future access.
    if (owned.status === "active") {
        const marked =
            await chatModel.markAdminConversationDeleting({
                conversationId,
                userId
            });

        if (!marked) {
            reject(
                409,
                "CHAT_DELETE_IN_PROGRESS",
                "Conversation deletion is already in progress"
            );
        }
    }

    // Step 2: Delete visible chat messages.
    //
    // PHASE 7 REQUIREMENT:
    // Before enabling persistent LangGraph checkpoints,
    // add cleanup of owned.graphThreadId here.
    // Checkpoints must be deleted before metadata.
    await messageModel.deleteConversationMessages({
        conversationId
    });

    // Step 3: Delete conversation metadata.
    const result =
        await chatModel.deleteAdminConversationRecord({
            conversationId,
            userId
        });

    return {
        deleted: result.deletedCount === 1
    };
}

// ============================================================
// 9. OPEN DAILY SESSION
// ============================================================

async function openDailySession({ user }) {
    const { userId, role } = validateUser(
        user,
        [...DAILY_ROLES]
    );

    const { istDate, expiresAt } =
        getISTSessionWindow();

    const { conversation, created } =
        await chatModel.findOrCreateDailyConversation({
            userId,
            role,
            istDate,
            expiresAt
        });

    if (conversation.expiresAt <= new Date()) {
        reject(
            409,
            "DAILY_CHAT_EXPIRED",
            "Daily session expired during creation; try again"
        );
    }

    return {
        conversation:
            formatConversationForResponse(conversation),

        restored: !created
    };
}

// ============================================================
// 10. GET DAILY SESSION
// ============================================================

async function getDailySession({
    user,
    conversationId
}) {
    validateUser(user, [...DAILY_ROLES]);

    const conversation =
        await getAuthorizedConversation({
            user,
            conversationId
        });

    return formatConversationForResponse(
        conversation
    );
}

// ============================================================
// 11. CLEAR DAILY CHAT
// ============================================================

async function clearDailyChat({
    user,
    conversationId
}) {
    const { userId, role } = validateUser(
        user,
        [...DAILY_ROLES]
    );

    const current =
        await getAuthorizedConversation({
            user,
            conversationId
        });

    // Increment memoryVersion and invalidate
    // the current AI request atomically.
    const updated =
        await chatModel.clearDailyConversation({
            conversationId,
            userId,
            role,
            istDate: current.istDate
        });

    if (!updated) {
        reject(
            409,
            "DAILY_CHAT_EXPIRED",
            "Daily session is no longer active"
        );
    }

    // Remove messages belonging to older memory versions.
    const result =
        await messageModel.deleteMessagesBeforeVersion({
            conversationId,
            memoryVersion: updated.memoryVersion
        });

    return {
        conversation:
            formatConversationForResponse(updated),

        deletedMessages: result.deletedCount
    };
}

// ============================================================
// 12. LIST CONVERSATION MESSAGES
// ============================================================

async function listMessages({
    user,
    conversationId,
    limit = 30,
    beforeSequence = null
}) {
    const conversation =
        await getAuthorizedConversation({
            user,
            conversationId
        });

    if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 50
    ) {
        reject(
            400,
            "INVALID_PAGE_SIZE",
            "limit must be between 1 and 50"
        );
    }

    if (
        beforeSequence !== null &&
        (
            !Number.isSafeInteger(beforeSequence) ||
            beforeSequence < 1
        )
    ) {
        reject(
            400,
            "INVALID_CURSOR",
            "Invalid message cursor"
        );
    }

    const result =
        await messageModel.listConversationMessages({
            conversationId,

            memoryVersion:
                currentVersion(conversation),

            limit,
            beforeSequence
        });

    // Reject results from a chat cleared during reading.
    const latest =
        await getAuthorizedConversation({
            user,
            conversationId
        });

    if (
        latest.memoryVersion !==
        conversation.memoryVersion
    ) {
        reject(
            409,
            "CHAT_STATE_CHANGED",
            "Chat was cleared while loading messages"
        );
    }

    return {
        messages: result.messages.map(formatMessage),
        hasMore: result.hasMore,
        nextCursor: result.nextCursor
    };
}

// ============================================================
// 13. BEGIN MESSAGE REQUEST
// ============================================================

async function beginMessageRequest({
    user,
    conversationId,
    content,
    clientRequestId
}) {
    const identity = validateUser(user);

    const question = normalizeText(
        content,
        2000
    );

    const requestId =
        normalizeRequestId(clientRequestId);

    const current =
        await getAuthorizedConversation({
            user: identity,
            conversationId
        });

    const version = currentVersion(current);

    // Check whether this question was already saved.
    let userMessage =
        await messageModel.findUserMessageByRequestId({
            conversationId,
            clientRequestId: requestId,
            memoryVersion: version
        });

    if (
        userMessage &&
        userMessage.content !== question
    ) {
        reject(
            409,
            "REQUEST_ID_CONFLICT",
            "Request ID was already used for a different question"
        );
    }

    // Duplicate of a completed request:
    // return the existing response, not another AI call.
    if (
        userMessage &&
        userMessage.requestStatus === "completed"
    ) {
        const answer =
            await messageModel.findAssistantMessageByRequestId({
                conversationId,
                clientRequestId: requestId,
                memoryVersion: version
            });

        if (answer) {
            return {
                state: "completed",
                userMessage: formatMessage(userMessage),
                assistantMessage: formatMessage(answer)
            };
        }

        reject(
            503,
            "REQUEST_STATE_INCOMPLETE",
            "Saved reply could not be retrieved"
        );
    }

    // Handle recovery if the assistant response was
    // saved but the status update failed.
    if (userMessage) {
        const answer =
            await messageModel.findAssistantMessageByRequestId({
                conversationId,
                clientRequestId: requestId,
                memoryVersion: version
            });

        if (answer) {
            return {
                state: "completed",
                userMessage: formatMessage(userMessage),
                assistantMessage: formatMessage(answer)
            };
        }
    }

    // Only one AI request may run at a time.
    const active = current.activeRequest;

    if (
        active &&
        active.leaseExpiresAt instanceof Date &&
        active.leaseExpiresAt > new Date()
    ) {
        // Same request: report that it is already processing.
        if (
            active.clientRequestId === requestId &&
            active.memoryVersion === version
        ) {
            return {
                state: "processing",
                userMessage: formatMessage(userMessage)
            };
        }

        reject(
            409,
            "CHAT_ALREADY_PROCESSING",
            "Another message is being processed"
        );
    }

    // Reserve this conversation for the AI request.
    const leaseExpiresAt = new Date(
        Date.now() + AI_LEASE_MS
    );

    const claimed =
        await chatModel.claimActiveRequest({
            conversationId,

            userId: identity.userId,
            role: identity.role,

            memoryVersion: version,
            clientRequestId: requestId,
            leaseExpiresAt
        });

    if (!claimed) {
        await getAuthorizedConversation({
            user: identity,
            conversationId
        });

        reject(
            409,
            "CHAT_ALREADY_PROCESSING",
            "Conversation is busy or its state has changed"
        );
    }

    try {
        // Save a new question only if it does not exist.
        if (!userMessage) {
            const sequenced =
                await chatModel.incrementConversationSequence({
                    conversationId,

                    userId: identity.userId,
                    role: identity.role,

                    memoryVersion: version
                });

            if (!sequenced) {
                reject(
                    409,
                    "CHAT_REQUEST_STALE",
                    "Conversation changed while saving the question"
                );
            }

            userMessage =
                await messageModel.createUserMessage({
                    conversationId,

                    sequence: sequenced.lastSequence,
                    content: question,

                    memoryVersion: version,
                    clientRequestId: requestId,

                    ...(identity.role !== "Admin"
                        ? { expiresAt: sequenced.expiresAt }
                        : {})
                });
        }

        // Set the question's status to processing.
        if (
            userMessage.requestStatus !== "processing"
        ) {
            const processing =
                await messageModel.markUserMessageProcessing({
                    conversationId,
                    clientRequestId: requestId,
                    memoryVersion: version
                });

            if (!processing) {
                reject(
                    409,
                    "CHAT_REQUEST_STALE",
                    "Question could not be marked for processing"
                );
            }

            userMessage = processing;
        }

        await requireActiveLease({
            user,
            conversationId,
            memoryVersion: version,
            clientRequestId: requestId
        });

        // The AI orchestration layer will use this result.
        return {
            state: "started",
            userMessage: formatMessage(userMessage),
            clientRequestId: requestId,
            memoryVersion: version
        };
    } catch (error) {
        // Release this request's lease on failure.
        await chatModel.releaseActiveRequest({
            conversationId,

            userId: identity.userId,
            role: identity.role,

            memoryVersion: version,
            clientRequestId: requestId
        }).catch(() => {});

        throw error;
    }
}

// ============================================================
// 14. GET RECENT CONTEXT MESSAGES
// ============================================================

async function getRecentContextMessages({
    user,
    conversationId,
    beforeSequence = null,
    limit = 20
}) {
    const conversation =
        await getAuthorizedConversation({
            user,
            conversationId
        });

    if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 20
    ) {
        reject(
            400,
            "INVALID_CONTEXT_LIMIT",
            "Context limit must be from 1 to 20"
        );
    }

    if (
        beforeSequence !== null &&
        (
            !Number.isSafeInteger(beforeSequence) ||
            beforeSequence < 1
        )
    ) {
        reject(
            400,
            "INVALID_CURSOR",
            "Invalid message cursor"
        );
    }

    const messages =
        await messageModel.getRecentConversationMessages({
            conversationId,

            memoryVersion:
                currentVersion(conversation),

            beforeSequence,
            limit
        });

    const latest =
        await getAuthorizedConversation({
            user,
            conversationId
        });

    if (
        latest.memoryVersion !==
        conversation.memoryVersion
    ) {
        reject(
            409,
            "CHAT_STATE_CHANGED",
            "Chat was cleared while loading context"
        );
    }

    return messages.map(formatMessage);
}

// ============================================================
// 15. COMPLETE MESSAGE REQUEST
// ============================================================

async function completeMessageRequest({
    user,
    conversationId,
    clientRequestId,
    memoryVersion,
    content
}) {
    const identity = validateUser(user);

    const requestId =
        normalizeRequestId(clientRequestId);

    // This content must come from our internal AI layer,
    // never directly from the frontend.
    const response = normalizeText(
        content,
        20000
    );

    if (
        !Number.isSafeInteger(memoryVersion) ||
        memoryVersion < 0
    ) {
        reject(
            400,
            "INVALID_MEMORY_VERSION",
            "Invalid memory version"
        );
    }

    const conversation =
        await requireActiveLease({
            user: identity,
            conversationId,
            memoryVersion,
            clientRequestId: requestId
        });

    const question =
        await messageModel.findUserMessageByRequestId({
            conversationId,
            clientRequestId: requestId,
            memoryVersion
        });

    if (!question) {
        reject(
            404,
            "REQUEST_NOT_FOUND",
            "Original question not found"
        );
    }

    // Check whether the assistant response already exists.
    let answer =
        await messageModel.findAssistantMessageByRequestId({
            conversationId,
            clientRequestId: requestId,
            memoryVersion
        });

    if (!answer) {
        const sequenced =
            await chatModel.incrementConversationSequence({
                conversationId,

                userId: identity.userId,
                role: identity.role,

                memoryVersion
            });

        if (!sequenced) {
            reject(
                409,
                "CHAT_REQUEST_STALE",
                "Conversation changed before reply could be saved"
            );
        }

        // Recheck that the conversation wasn't cleared,
        // deleted or claimed by another request.
        await requireActiveLease({
            user: identity,
            conversationId,
            memoryVersion,
            clientRequestId: requestId
        });

        try {
            answer =
                await messageModel.createAssistantMessage({
                    conversationId,

                    sequence: sequenced.lastSequence,
                    content: response,

                    memoryVersion,
                    clientRequestId: requestId,

                    ...(identity.role !== "Admin"
                        ? { expiresAt: conversation.expiresAt }
                        : {})
                });
        } catch (error) {
            // Another retry may have saved the reply.
            if (error.code !== 11000) {
                throw error;
            }

            answer =
                await messageModel.findAssistantMessageByRequestId({
                    conversationId,
                    clientRequestId: requestId,
                    memoryVersion
                });

            if (!answer) {
                throw error;
            }
        }
    }

    // A Clear Chat may have occurred while saving.
    // Old memory versions must not be accepted.
    await requireActiveLease({
        user: identity,
        conversationId,
        memoryVersion,
        clientRequestId: requestId
    });

    const completed =
        await messageModel.markUserMessageCompleted({
            conversationId,
            clientRequestId: requestId,
            memoryVersion
        });

    if (
        !completed &&
        question.requestStatus !== "completed"
    ) {
        reject(
            409,
            "REQUEST_STATE_CONFLICT",
            "Question status changed before completion"
        );
    }

    await chatModel.releaseActiveRequest({
        conversationId,

        userId: identity.userId,
        role: identity.role,

        memoryVersion,
        clientRequestId: requestId
    });

    return {
        state: "completed",
        userMessage: formatMessage(
            completed || question
        ),
        assistantMessage: formatMessage(answer)
    };
}

// ============================================================
// 16. FAIL MESSAGE REQUEST
// ============================================================

async function failMessageRequest({
    user,
    conversationId,
    clientRequestId,
    memoryVersion
}) {
    const identity = validateUser(user);

    const requestId =
        normalizeRequestId(clientRequestId);

    if (
        !Number.isSafeInteger(memoryVersion) ||
        memoryVersion < 0
    ) {
        reject(
            400,
            "INVALID_MEMORY_VERSION",
            "Invalid memory version"
        );
    }

    let conversation;

    try {
        conversation =
            await getAuthorizedConversation({
                user: identity,
                conversationId
            });
    } catch (error) {
        if (
            error.status === 404 ||
            error.code === "DAILY_CHAT_EXPIRED"
        ) {
            return {
                failed: false,
                stale: true
            };
        }

        throw error;
    }

    // Do not change an old request after Clear Chat,
    // expiration or another request taking over.
    if (
        conversation.memoryVersion !== memoryVersion ||
        !conversation.activeRequest ||
        conversation.activeRequest.clientRequestId !== requestId ||
        conversation.activeRequest.memoryVersion !== memoryVersion
    ) {
        return {
            failed: false,
            stale: true
        };
    }

    const failed =
        await messageModel.markUserMessageFailed({
            conversationId,
            clientRequestId: requestId,
            memoryVersion
        });

    await chatModel.releaseActiveRequest({
        conversationId,

        userId: identity.userId,
        role: identity.role,

        memoryVersion,
        clientRequestId: requestId
    });

    return {
        failed: Boolean(failed),
        stale: false
    };
}

// ============================================================
// EXPORT ALL 16 SERVICE FUNCTIONS
// ============================================================

module.exports = {
    getISTSessionWindow,
    getAuthorizedConversation,
    formatConversationForResponse,

    listAdminConversations,
    createAdminConversation,
    getAdminConversation,
    renameAdminConversation,
    deleteAdminConversation,

    openDailySession,
    getDailySession,
    clearDailyChat,

    listMessages,
    beginMessageRequest,
    getRecentContextMessages,
    completeMessageRequest,
    failMessageRequest
};
