
"use strict";

const { ObjectId } = require("mongodb");

// ============================================================
// MOCK BOTH MONGODB MODELS
// No real database connections will be created.
// ============================================================

jest.mock("../../models/chat.model", () => ({
    getChatConversationsCollection: jest.fn(),
    listAdminConversations: jest.fn(),
    createAdminConversation: jest.fn(),
    findOwnedConversation: jest.fn(),
    renameAdminConversation: jest.fn(),
    markAdminConversationDeleting: jest.fn(),
    deleteAdminConversationRecord: jest.fn(),
    findOrCreateDailyConversation: jest.fn(),
    clearDailyConversation: jest.fn(),
    incrementConversationSequence: jest.fn(),
    claimActiveRequest: jest.fn(),
    releaseActiveRequest: jest.fn()
}));

jest.mock("../../models/chatMessage.model", () => ({
    deleteConversationMessages: jest.fn(),
    deleteMessagesBeforeVersion: jest.fn(),
    listConversationMessages: jest.fn(),
    findUserMessageByRequestId: jest.fn(),
    createUserMessage: jest.fn(),
    markUserMessageProcessing: jest.fn(),
    createAssistantMessage: jest.fn(),
    markUserMessageCompleted: jest.fn(),
    markUserMessageFailed: jest.fn(),
    findAssistantMessageByRequestId: jest.fn(),
    getRecentConversationMessages: jest.fn()
}));

const chatModel = require("../../models/chat.model");
const messageModel = require("../../models/chatMessage.model");
const chatService = require("../../services/chat.service");

// ============================================================
// TEST DATA
// ============================================================

const CONVERSATION_ID = "507f1f77bcf86cd799439011";
const REQUEST_ID = "request-123";

const adminUser = {
    userId: 101,
    role: "Admin"
};

const pharmacistUser = {
    userId: 102,
    role: "Pharmacist"
};

const customerUser = {
    userId: 103,
    role: "Customer"
};

const FIXED_NOW = new Date("2026-11-10T12:00:00.000Z");

function adminConversation(overrides = {}) {
    return {
        _id: new ObjectId(CONVERSATION_ID),
        userId: 101,
        role: "Admin",
        kind: "admin",
        adminSlot: 1,
        title: "Inventory Analysis",
        status: "active",
        memoryVersion: 0,
        lastSequence: 0,
        activeRequest: null,
        createdAt: new Date(FIXED_NOW),
        updatedAt: new Date(FIXED_NOW),
        ...overrides
    };
}

function dailyConversation(overrides = {}) {
    const session = chatService.getISTSessionWindow();

    return {
        _id: new ObjectId(CONVERSATION_ID),
        userId: 103,
        role: "Customer",
        kind: "daily",
        istDate: session.istDate,
        expiresAt: session.expiresAt,
        status: "active",
        memoryVersion: 0,
        lastSequence: 0,
        activeRequest: null,
        createdAt: new Date(FIXED_NOW),
        updatedAt: new Date(FIXED_NOW),
        ...overrides
    };
}

function userMessage(overrides = {}) {
    return {
        _id: new ObjectId(),
        conversationId: new ObjectId(CONVERSATION_ID),
        sequence: 1,
        sender: "user",
        content: "Check medicine availability",
        clientRequestId: REQUEST_ID,
        requestStatus: "processing",
        memoryVersion: 0,
        createdAt: new Date(FIXED_NOW),
        ...overrides
    };
}

function assistantMessage(overrides = {}) {
    return {
        _id: new ObjectId(),
        conversationId: new ObjectId(CONVERSATION_ID),
        sequence: 2,
        sender: "assistant",
        content: "Medicine availability checked.",
        clientRequestId: REQUEST_ID,
        memoryVersion: 0,
        createdAt: new Date(FIXED_NOW),
        ...overrides
    };
}

function activeRequest(overrides = {}) {
    return {
        clientRequestId: REQUEST_ID,
        memoryVersion: 0,
        startedAt: new Date(FIXED_NOW),
        leaseExpiresAt: new Date(Date.now() + 60000),
        ...overrides
    };
}

function expectChatError(status, code) {
    return expect.objectContaining({
        name: "ChatServiceError",
        status,
        code
    });
}

// ============================================================
// CHAT SERVICE UNIT TESTS
// ============================================================

describe("Chat Service Unit Tests", () => {

    let collection;
    let cursor;

    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(FIXED_NOW);
        jest.resetAllMocks();

        cursor = {
            project: jest.fn().mockReturnThis(),
            toArray: jest.fn().mockResolvedValue([])
        };

        collection = {
            find: jest.fn().mockReturnValue(cursor),
            findOne: jest.fn().mockResolvedValue(null)
        };

        chatModel.getChatConversationsCollection
            .mockReturnValue(collection);

        chatModel.findOwnedConversation
            .mockResolvedValue(adminConversation());

        chatModel.listAdminConversations
            .mockResolvedValue([]);

        chatModel.releaseActiveRequest
            .mockResolvedValue({
                modifiedCount: 1
            });

        messageModel.listConversationMessages
            .mockResolvedValue({
                messages: [],
                hasMore: false,
                nextCursor: null
            });

        messageModel.getRecentConversationMessages
            .mockResolvedValue([]);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    // ========================================================
    // EXPORTS
    // ========================================================

    test("exports all 16 approved service functions", () => {
        expect(Object.keys(chatService)).toHaveLength(16);

        expect(chatService).toHaveProperty(
            "getISTSessionWindow"
        );

        expect(chatService).toHaveProperty(
            "getAuthorizedConversation"
        );

        expect(chatService).toHaveProperty(
            "beginMessageRequest"
        );

        expect(chatService).toHaveProperty(
            "completeMessageRequest"
        );

        expect(chatService).toHaveProperty(
            "failMessageRequest"
        );
    });

    // ========================================================
    // 1. IST SESSION WINDOW
    // ========================================================

    describe("getISTSessionWindow", () => {

        test("calculates the correct IST day and midnight", () => {
            const result = chatService.getISTSessionWindow(
                new Date("2026-11-10T18:29:59Z")
            );

            expect(result.istDate).toBe("2026-11-10");

            expect(result.expiresAt.toISOString()).toBe(
                "2026-11-10T18:30:00.000Z"
            );
        });

        test("starts a new day at midnight IST", () => {
            const result = chatService.getISTSessionWindow(
                new Date("2026-11-10T18:30:00Z")
            );

            expect(result.istDate).toBe("2026-11-11");
        });

        test("rejects invalid dates", () => {
            expect(() => {
                chatService.getISTSessionWindow(
                    new Date("invalid")
                );
            }).toThrow(
                expect.objectContaining({
                    code: "INVALID_DATE"
                })
            );
        });
    });

    // ========================================================
    // 2. AUTHORIZED CONVERSATION
    // ========================================================

    describe("getAuthorizedConversation", () => {

        test("finds a conversation using authenticated identity", async () => {
            const result =
                await chatService.getAuthorizedConversation({
                    user: adminUser,
                    conversationId: CONVERSATION_ID
                });

            expect(chatModel.findOwnedConversation)
                .toHaveBeenCalledWith({
                    conversationId: expect.any(ObjectId),
                    userId: 101,
                    role: "Admin"
                });

            expect(result.title).toBe(
                "Inventory Analysis"
            );
        });

        test("rejects missing authentication", async () => {
            await expect(
                chatService.getAuthorizedConversation({
                    user: null,
                    conversationId: CONVERSATION_ID
                })
            ).rejects.toEqual(
                expectChatError(401, "AUTH_REQUIRED")
            );
        });

        test("rejects invalid conversation IDs", async () => {
            await expect(
                chatService.getAuthorizedConversation({
                    user: adminUser,
                    conversationId: "invalid-id"
                })
            ).rejects.toEqual(
                expectChatError(
                    400,
                    "INVALID_CONVERSATION_ID"
                )
            );
        });

        test("returns 404 when conversation is not owned", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(null);

            await expect(
                chatService.getAuthorizedConversation({
                    user: adminUser,
                    conversationId: CONVERSATION_ID
                })
            ).rejects.toEqual(
                expectChatError(404, "CHAT_NOT_FOUND")
            );
        });

        test("returns 409 for an owned expired daily chat", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(null);

            collection.findOne.mockResolvedValue(
                dailyConversation({
                    istDate: "2026-11-09",
                    expiresAt: new Date(
                        "2026-11-09T18:30:00Z"
                    )
                })
            );

            await expect(
                chatService.getAuthorizedConversation({
                    user: customerUser,
                    conversationId: CONVERSATION_ID
                })
            ).rejects.toEqual(
                expectChatError(
                    409,
                    "DAILY_CHAT_EXPIRED"
                )
            );
        });

        test("does not reveal another user's daily chat", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(null);

            collection.findOne.mockResolvedValue(null);

            await expect(
                chatService.getAuthorizedConversation({
                    user: customerUser,
                    conversationId: CONVERSATION_ID
                })
            ).rejects.toEqual(
                expectChatError(404, "CHAT_NOT_FOUND")
            );

            expect(collection.findOne)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        userId: customerUser.userId,
                        role: "Customer"
                    })
                );
        });
    });

    // ========================================================
    // 3. FORMAT CONVERSATION
    // ========================================================

    describe("formatConversationForResponse", () => {

        test("returns safe Admin conversation fields", () => {
            const result =
                chatService.formatConversationForResponse(
                    adminConversation({
                        graphThreadId: "private-thread",
                        activeRequest: activeRequest()
                    })
                );

            expect(result.id).toBe(CONVERSATION_ID);
            expect(result.title).toBe(
                "Inventory Analysis"
            );

            expect(result).not.toHaveProperty("userId");
            expect(result).not.toHaveProperty(
                "graphThreadId"
            );
            expect(result).not.toHaveProperty(
                "activeRequest"
            );
        });

        test("includes IST date and expiry for daily chat", () => {
            const result =
                chatService.formatConversationForResponse(
                    dailyConversation()
                );

            expect(result.kind).toBe("daily");
            expect(result.istDate).toBe("2026-11-10");
            expect(result.expiresAt)
                .toBeInstanceOf(Date);
        });
    });

    // ========================================================
    // 4. LIST ADMIN CONVERSATIONS
    // ========================================================

    describe("listAdminConversations", () => {

        test("lists owned chats and calculates free slots", async () => {
            chatModel.listAdminConversations
                .mockResolvedValue([
                    adminConversation()
                ]);

            cursor.toArray.mockResolvedValue([
                { adminSlot: 1 },
                { adminSlot: 3 },
                { adminSlot: 5 }
            ]);

            const result =
                await chatService.listAdminConversations({
                    user: adminUser
                });

            expect(result.conversations).toHaveLength(1);
            expect(result.remainingSlots).toBe(2);

            expect(chatModel.listAdminConversations)
                .toHaveBeenCalledWith(101);

            expect(collection.find)
                .toHaveBeenCalledWith({
                    userId: 101,
                    role: "Admin",
                    kind: "admin"
                });
        });

        test("rejects Customer access", async () => {
            await expect(
                chatService.listAdminConversations({
                    user: customerUser
                })
            ).rejects.toEqual(
                expectChatError(
                    403,
                    "CHAT_ROLE_FORBIDDEN"
                )
            );
        });
    });

    // ========================================================
    // 5. CREATE ADMIN CONVERSATION
    // ========================================================

    describe("createAdminConversation", () => {

        test("creates a chat in an available slot", async () => {
            cursor.toArray.mockResolvedValue([
                { adminSlot: 1 }
            ]);

            chatModel.createAdminConversation
                .mockResolvedValue(
                    adminConversation({
                        adminSlot: 2,
                        title: "Sales Analysis"
                    })
                );

            const result =
                await chatService.createAdminConversation({
                    user: adminUser,
                    title: "  Sales Analysis  "
                });

            expect(chatModel.createAdminConversation)
                .toHaveBeenCalledWith({
                    userId: 101,
                    adminSlot: 2,
                    title: "Sales Analysis"
                });

            expect(result.conversation.title).toBe(
                "Sales Analysis"
            );
            expect(result.remainingSlots).toBe(4);
        });

        test("rejects a sixth Admin conversation", async () => {
            cursor.toArray.mockResolvedValue([
                { adminSlot: 1 },
                { adminSlot: 2 },
                { adminSlot: 3 },
                { adminSlot: 4 },
                { adminSlot: 5 }
            ]);

            await expect(
                chatService.createAdminConversation({
                    user: adminUser,
                    title: "Sixth Chat"
                })
            ).rejects.toEqual(
                expectChatError(
                    409,
                    "CHAT_LIMIT_REACHED"
                )
            );

            expect(chatModel.createAdminConversation)
                .not.toHaveBeenCalled();
        });

        test("retries when another request claims the same slot", async () => {
            cursor.toArray
                .mockResolvedValueOnce([
                    { adminSlot: 1 }
                ])
                .mockResolvedValueOnce([
                    { adminSlot: 1 },
                    { adminSlot: 2 }
                ])
                .mockResolvedValueOnce([
                    { adminSlot: 1 },
                    { adminSlot: 2 },
                    { adminSlot: 3 }
                ]);

            const duplicateError =
                new Error("Duplicate key");

            duplicateError.code = 11000;

            chatModel.createAdminConversation
                .mockRejectedValueOnce(duplicateError)
                .mockResolvedValueOnce(
                    adminConversation({
                        adminSlot: 3
                    })
                );

            const result =
                await chatService.createAdminConversation({
                    user: adminUser,
                    title: "New Chat"
                });

            expect(chatModel.createAdminConversation)
                .toHaveBeenCalledTimes(2);

            expect(
                chatModel.createAdminConversation
                    .mock.calls[0][0].adminSlot
            ).toBe(2);

            expect(
                chatModel.createAdminConversation
                    .mock.calls[1][0].adminSlot
            ).toBe(3);

            expect(result.conversation.title)
                .toBe("Inventory Analysis");
        });

        test("rejects invalid titles", async () => {
            await expect(
                chatService.createAdminConversation({
                    user: adminUser,
                    title: " "
                })
            ).rejects.toEqual(
                expectChatError(
                    400,
                    "INVALID_CHAT_TITLE"
                )
            );
        });
    });

    // ========================================================
    // 6. GET ADMIN CONVERSATION
    // ========================================================

    describe("getAdminConversation", () => {

        test("returns owned Admin conversation metadata", async () => {
            const result =
                await chatService.getAdminConversation({
                    user: adminUser,
                    conversationId: CONVERSATION_ID
                });

            expect(result.id).toBe(CONVERSATION_ID);
            expect(result.role).toBe("Admin");
        });

        test("rejects Pharmacist access", async () => {
            await expect(
                chatService.getAdminConversation({
                    user: pharmacistUser,
                    conversationId: CONVERSATION_ID
                })
            ).rejects.toEqual(
                expectChatError(
                    403,
                    "CHAT_ROLE_FORBIDDEN"
                )
            );
        });
    });

    // ========================================================
    // 7. RENAME ADMIN CONVERSATION
    // ========================================================

    describe("renameAdminConversation", () => {

        test("renames an owned Admin conversation", async () => {
            chatModel.renameAdminConversation
                .mockResolvedValue(
                    adminConversation({
                        title: "Monthly Sales"
                    })
                );

            const result =
                await chatService.renameAdminConversation({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    title: "  Monthly Sales  "
                });

            expect(chatModel.renameAdminConversation)
                .toHaveBeenCalledWith({
                    userId: 101,
                    conversationId: CONVERSATION_ID,
                    title: "Monthly Sales"
                });

            expect(result.title).toBe("Monthly Sales");
        });

        test("returns 404 when rename cannot find chat", async () => {
            chatModel.renameAdminConversation
                .mockResolvedValue(null);

            await expect(
                chatService.renameAdminConversation({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    title: "Updated"
                })
            ).rejects.toEqual(
                expectChatError(404, "CHAT_NOT_FOUND")
            );
        });
    });

    // ========================================================
    // 8. DELETE ADMIN CONVERSATION
    // ========================================================

    describe("deleteAdminConversation", () => {

        test("marks deleting, removes messages and deletes record", async () => {
            collection.findOne.mockResolvedValue(
                adminConversation()
            );

            chatModel.markAdminConversationDeleting
                .mockResolvedValue(
                    adminConversation({
                        status: "deleting"
                    })
                );

            messageModel.deleteConversationMessages
                .mockResolvedValue({
                    deletedCount: 2
                });

            chatModel.deleteAdminConversationRecord
                .mockResolvedValue({
                    deletedCount: 1
                });

            const result =
                await chatService.deleteAdminConversation({
                    user: adminUser,
                    conversationId: CONVERSATION_ID
                });

            expect(result.deleted).toBe(true);

            expect(chatModel.markAdminConversationDeleting)
                .toHaveBeenCalled();

            expect(messageModel.deleteConversationMessages)
                .toHaveBeenCalledWith({
                    conversationId: CONVERSATION_ID
                });

            expect(chatModel.deleteAdminConversationRecord)
                .toHaveBeenCalled();

            const markOrder =
                chatModel.markAdminConversationDeleting
                    .mock.invocationCallOrder[0];

            const messagesOrder =
                messageModel.deleteConversationMessages
                    .mock.invocationCallOrder[0];

            const deleteOrder =
                chatModel.deleteAdminConversationRecord
                    .mock.invocationCallOrder[0];

            expect(markOrder).toBeLessThan(messagesOrder);
            expect(messagesOrder).toBeLessThan(deleteOrder);
        });

        test("rejects deletion of another user's chat", async () => {
            collection.findOne.mockResolvedValue(null);

            await expect(
                chatService.deleteAdminConversation({
                    user: adminUser,
                    conversationId: CONVERSATION_ID
                })
            ).rejects.toEqual(
                expectChatError(404, "CHAT_NOT_FOUND")
            );

            expect(messageModel.deleteConversationMessages)
                .not.toHaveBeenCalled();
        });
    });

    // ========================================================
    // 9. OPEN DAILY SESSION
    // ========================================================

    describe("openDailySession", () => {

        test("creates a new Customer daily chat", async () => {
            chatModel.findOrCreateDailyConversation
                .mockResolvedValue({
                    conversation: dailyConversation(),
                    created: true
                });

            const result =
                await chatService.openDailySession({
                    user: customerUser
                });

            expect(result.restored).toBe(false);
            expect(result.conversation.kind).toBe("daily");

            expect(chatModel.findOrCreateDailyConversation)
                .toHaveBeenCalledWith({
                    userId: 103,
                    role: "Customer",
                    istDate: "2026-11-10",
                    expiresAt: expect.any(Date)
                });
        });

        test("restores an existing daily chat", async () => {
            chatModel.findOrCreateDailyConversation
                .mockResolvedValue({
                    conversation: dailyConversation(),
                    created: false
                });

            const result =
                await chatService.openDailySession({
                    user: customerUser
                });

            expect(result.restored).toBe(true);
        });

        test("rejects Admin access to daily sessions", async () => {
            await expect(
                chatService.openDailySession({
                    user: adminUser
                })
            ).rejects.toEqual(
                expectChatError(
                    403,
                    "CHAT_ROLE_FORBIDDEN"
                )
            );
        });
    });

    // ========================================================
    // 10. GET DAILY SESSION
    // ========================================================

    describe("getDailySession", () => {

        test("retrieves a valid Customer daily session", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(
                    dailyConversation()
                );

            const result =
                await chatService.getDailySession({
                    user: customerUser,
                    conversationId: CONVERSATION_ID
                });

            expect(result.kind).toBe("daily");
            expect(result.istDate).toBe("2026-11-10");
        });
    });

    // ========================================================
    // 11. CLEAR DAILY CHAT
    // ========================================================

    describe("clearDailyChat", () => {

        test("increments memory version and removes old messages", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(
                    dailyConversation()
                );

            chatModel.clearDailyConversation
                .mockResolvedValue(
                    dailyConversation({
                        memoryVersion: 1
                    })
                );

            messageModel.deleteMessagesBeforeVersion
                .mockResolvedValue({
                    deletedCount: 3
                });

            const result =
                await chatService.clearDailyChat({
                    user: customerUser,
                    conversationId: CONVERSATION_ID
                });

            expect(chatModel.clearDailyConversation)
                .toHaveBeenCalledWith({
                    conversationId: CONVERSATION_ID,
                    userId: 103,
                    role: "Customer",
                    istDate: "2026-11-10"
                });

            expect(messageModel.deleteMessagesBeforeVersion)
                .toHaveBeenCalledWith({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: 1
                });

            expect(result.deletedMessages).toBe(3);
        });

        test("rejects when daily session becomes inactive", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(
                    dailyConversation()
                );

            chatModel.clearDailyConversation
                .mockResolvedValue(null);

            await expect(
                chatService.clearDailyChat({
                    user: customerUser,
                    conversationId: CONVERSATION_ID
                })
            ).rejects.toEqual(
                expectChatError(
                    409,
                    "DAILY_CHAT_EXPIRED"
                )
            );
        });
    });

    // ========================================================
    // 12. LIST MESSAGES
    // ========================================================

    describe("listMessages", () => {

        test("returns safely formatted paginated messages", async () => {
            const message = userMessage();

            messageModel.listConversationMessages
                .mockResolvedValue({
                    messages: [message],
                    hasMore: true,
                    nextCursor: 1
                });

            const result =
                await chatService.listMessages({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    limit: 10
                });

            expect(result.messages).toHaveLength(1);
            expect(result.hasMore).toBe(true);
            expect(result.nextCursor).toBe(1);

            expect(result.messages[0].sender).toBe("user");

            expect(messageModel.listConversationMessages)
                .toHaveBeenCalledWith({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: 0,
                    limit: 10,
                    beforeSequence: null
                });
        });

        test("rejects invalid pagination limits", async () => {
            await expect(
                chatService.listMessages({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    limit: 51
                })
            ).rejects.toEqual(
                expectChatError(
                    400,
                    "INVALID_PAGE_SIZE"
                )
            );
        });

        test("rejects results if chat was cleared while reading", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValueOnce(
                    adminConversation({
                        memoryVersion: 0
                    })
                )
                .mockResolvedValueOnce(
                    adminConversation({
                        memoryVersion: 1
                    })
                );

            await expect(
                chatService.listMessages({
                    user: adminUser,
                    conversationId: CONVERSATION_ID
                })
            ).rejects.toEqual(
                expectChatError(
                    409,
                    "CHAT_STATE_CHANGED"
                )
            );
        });
    });

    // ========================================================
    // 13. BEGIN MESSAGE REQUEST
    // ========================================================

    describe("beginMessageRequest", () => {

        test("starts a new AI request and saves the question", async () => {
            const initial = adminConversation();
            const processing = adminConversation({
                activeRequest: activeRequest()
            });

            chatModel.findOwnedConversation
                .mockResolvedValueOnce(initial)
                .mockResolvedValueOnce(processing);

            messageModel.findUserMessageByRequestId
                .mockResolvedValue(null);

            chatModel.claimActiveRequest
                .mockResolvedValue(processing);

            chatModel.incrementConversationSequence
                .mockResolvedValue(
                    adminConversation({
                        lastSequence: 1
                    })
                );

            messageModel.createUserMessage
                .mockResolvedValue(
                    userMessage({
                        requestStatus: "pending"
                    })
                );

            messageModel.markUserMessageProcessing
                .mockResolvedValue(
                    userMessage({
                        requestStatus: "processing"
                    })
                );

            const result =
                await chatService.beginMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    content: "Check medicine availability",
                    clientRequestId: REQUEST_ID
                });

            expect(result.state).toBe("started");
            expect(result.memoryVersion).toBe(0);

            expect(chatModel.claimActiveRequest)
                .toHaveBeenCalled();

            expect(messageModel.createUserMessage)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        clientRequestId: REQUEST_ID,
                        sequence: 1
                    })
                );

            expect(messageModel.markUserMessageProcessing)
                .toHaveBeenCalled();
        });

        test("returns an already completed request", async () => {
            messageModel.findUserMessageByRequestId
                .mockResolvedValue(
                    userMessage({
                        requestStatus: "completed"
                    })
                );

            messageModel.findAssistantMessageByRequestId
                .mockResolvedValue(
                    assistantMessage()
                );

            const result =
                await chatService.beginMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    content: "Check medicine availability",
                    clientRequestId: REQUEST_ID
                });

            expect(result.state).toBe("completed");

            expect(result.assistantMessage.sender)
                .toBe("assistant");

            expect(chatModel.claimActiveRequest)
                .not.toHaveBeenCalled();
        });

        test("returns processing for the same active request", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(
                    adminConversation({
                        activeRequest: activeRequest()
                    })
                );

            messageModel.findUserMessageByRequestId
                .mockResolvedValue(
                    userMessage({
                        requestStatus: "processing"
                    })
                );

            messageModel.findAssistantMessageByRequestId
                .mockResolvedValue(null);

            const result =
                await chatService.beginMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    content: "Check medicine availability",
                    clientRequestId: REQUEST_ID
                });

            expect(result.state).toBe("processing");

            expect(chatModel.claimActiveRequest)
                .not.toHaveBeenCalled();
        });

        test("blocks a different request while AI is busy", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(
                    adminConversation({
                        activeRequest: activeRequest()
                    })
                );

            await expect(
                chatService.beginMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    content: "Another question",
                    clientRequestId: "request-456"
                })
            ).rejects.toEqual(
                expectChatError(
                    409,
                    "CHAT_ALREADY_PROCESSING"
                )
            );
        });

        test("rejects duplicate request IDs with different content", async () => {
            messageModel.findUserMessageByRequestId
                .mockResolvedValue(
                    userMessage({
                        requestStatus: "completed"
                    })
                );

            await expect(
                chatService.beginMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    content: "Different question",
                    clientRequestId: REQUEST_ID
                })
            ).rejects.toEqual(
                expectChatError(
                    409,
                    "REQUEST_ID_CONFLICT"
                )
            );
        });

        test("releases the lease if saving a question fails", async () => {
            const initial = adminConversation();
            const processing = adminConversation({
                activeRequest: activeRequest()
            });

            chatModel.findOwnedConversation
                .mockResolvedValue(initial);

            chatModel.claimActiveRequest
                .mockResolvedValue(processing);

            chatModel.incrementConversationSequence
                .mockResolvedValue(
                    adminConversation({
                        lastSequence: 1
                    })
                );

            messageModel.createUserMessage
                .mockRejectedValue(
                    new Error("MongoDB write failed")
                );

            await expect(
                chatService.beginMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    content: "Check medicine availability",
                    clientRequestId: REQUEST_ID
                })
            ).rejects.toThrow("MongoDB write failed");

            expect(chatModel.releaseActiveRequest)
                .toHaveBeenCalled();
        });
    });

    // ========================================================
    // 14. GET RECENT CONTEXT MESSAGES
    // ========================================================

    describe("getRecentContextMessages", () => {

        test("loads at most 20 messages for AI context", async () => {
            messageModel.getRecentConversationMessages
                .mockResolvedValue([
                    userMessage(),
                    assistantMessage()
                ]);

            const result =
                await chatService.getRecentContextMessages({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    limit: 20
                });

            expect(result).toHaveLength(2);

            expect(messageModel.getRecentConversationMessages)
                .toHaveBeenCalledWith({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: 0,
                    beforeSequence: null,
                    limit: 20
                });
        });

        test("rejects context limits above 20", async () => {
            await expect(
                chatService.getRecentContextMessages({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    limit: 21
                })
            ).rejects.toEqual(
                expectChatError(
                    400,
                    "INVALID_CONTEXT_LIMIT"
                )
            );
        });
    });

    // ========================================================
    // 15. COMPLETE MESSAGE REQUEST
    // ========================================================

    describe("completeMessageRequest", () => {

        test("saves the AI reply and completes the request", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(
                    adminConversation({
                        activeRequest: activeRequest()
                    })
                );

            messageModel.findUserMessageByRequestId
                .mockResolvedValue(
                    userMessage()
                );

            messageModel.findAssistantMessageByRequestId
                .mockResolvedValue(null);

            chatModel.incrementConversationSequence
                .mockResolvedValue(
                    adminConversation({
                        lastSequence: 2
                    })
                );

            messageModel.createAssistantMessage
                .mockResolvedValue(
                    assistantMessage()
                );

            messageModel.markUserMessageCompleted
                .mockResolvedValue(
                    userMessage({
                        requestStatus: "completed"
                    })
                );

            const result =
                await chatService.completeMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: 0,
                    content: "Medicine availability checked."
                });

            expect(result.state).toBe("completed");

            expect(result.assistantMessage.content).toBe(
                "Medicine availability checked."
            );

            expect(messageModel.createAssistantMessage)
                .toHaveBeenCalled();

            expect(messageModel.markUserMessageCompleted)
                .toHaveBeenCalled();

            expect(chatModel.releaseActiveRequest)
                .toHaveBeenCalled();
        });

        test("rejects completion of a stale AI request", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(
                    adminConversation({
                        activeRequest: null
                    })
                );

            await expect(
                chatService.completeMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: 0,
                    content: "Outdated AI response"
                })
            ).rejects.toEqual(
                expectChatError(
                    409,
                    "CHAT_REQUEST_STALE"
                )
            );

            expect(messageModel.createAssistantMessage)
                .not.toHaveBeenCalled();
        });
    });

    // ========================================================
    // 16. FAIL MESSAGE REQUEST
    // ========================================================

    describe("failMessageRequest", () => {

        test("marks an active AI request as failed", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(
                    adminConversation({
                        activeRequest: activeRequest()
                    })
                );

            messageModel.markUserMessageFailed
                .mockResolvedValue(
                    userMessage({
                        requestStatus: "failed"
                    })
                );

            const result =
                await chatService.failMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: 0
                });

            expect(result).toEqual({
                failed: true,
                stale: false
            });

            expect(messageModel.markUserMessageFailed)
                .toHaveBeenCalled();

            expect(chatModel.releaseActiveRequest)
                .toHaveBeenCalled();
        });

        test("does not modify a request from an old memory version", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(
                    adminConversation({
                        memoryVersion: 1,
                        activeRequest: null
                    })
                );

            const result =
                await chatService.failMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: 0
                });

            expect(result).toEqual({
                failed: false,
                stale: true
            });

            expect(messageModel.markUserMessageFailed)
                .not.toHaveBeenCalled();
        });

        test("does not modify a deleted conversation", async () => {
            chatModel.findOwnedConversation
                .mockResolvedValue(null);

            const result =
                await chatService.failMessageRequest({
                    user: adminUser,
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: 0
                });

            expect(result).toEqual({
                failed: false,
                stale: true
            });

            expect(messageModel.markUserMessageFailed)
                .not.toHaveBeenCalled();
        });
    });
});
