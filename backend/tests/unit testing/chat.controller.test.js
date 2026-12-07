
"use strict";

// Mock existing chat service. No database connections.
jest.mock("../../services/chat.service", () => ({
    listAdminConversations: jest.fn(),
    createAdminConversation: jest.fn(),
    getAdminConversation: jest.fn(),
    renameAdminConversation: jest.fn(),
    deleteAdminConversation: jest.fn(),
    listMessages: jest.fn(),
    openDailySession: jest.fn(),
    getDailySession: jest.fn(),
    clearDailyChat: jest.fn()
}));

// Mock AI runtime to avoid real Gemini and .env usage.
jest.mock("../../ai/services/chat.runtime", () => ({
    getChatOrchestrator: jest.fn()
}));

const {
    getChatOrchestrator
} = require("../../ai/services/chat.runtime");

const chatService = require(
    "../../services/chat.service"
);

const chatController = require(
    "../../controllers/chat.controller"
);

const CONVERSATION_ID = "507f1f77bcf86cd799439011";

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

const adminConversation = {
    id: CONVERSATION_ID,
    role: "Admin",
    kind: "admin",
    title: "Inventory Analysis"
};

const dailyConversation = {
    id: CONVERSATION_ID,
    role: "Customer",
    kind: "daily",
    istDate: "2026-11-10",
    expiresAt: new Date("2026-11-10T18:30:00Z")
};

// ============================================================
// CONTROLLER TEST HELPERS
// ============================================================

function invokeController(
    controllerName,
    {
        user = adminUser,
        params = {},
        query = {},
        body = {}
    } = {}
) {
    return new Promise((resolve, reject) => {

        const req = {
            user,
            params: {
                id: CONVERSATION_ID,
                ...params
            },
            query,
            body
        };

        const res = {
            statusCode: 200,

            status: jest.fn(function (code) {
                this.statusCode = code;
                return this;
            }),

            json: jest.fn(function (payload) {
                resolve({
                    kind: "response",
                    status: this.statusCode,
                    body: payload,
                    req
                });

                return this;
            })
        };

        const next = jest.fn(error => {
            resolve({
                kind: "error",
                error,
                req
            });
        });

        try {
            chatController[controllerName](
                req,
                res,
                next
            );
        } catch (error) {
            reject(error);
        }
    });
}

function expectChatError(
    result,
    status,
    code,
    expectedName = "ChatServiceError"
) {
    expect(result.kind).toBe("error");

    expect(result.error).toMatchObject({
        name: expectedName,
        status,
        code
    });
}

function makeServiceError(status, code, message) {
    const error = new Error(message);

    error.name = "ChatServiceError";
    error.status = status;
    error.code = code;

    return error;
}

// ============================================================
// CHAT CONTROLLER TESTS
// ============================================================

describe("Chat Controller Unit Tests", () => {

    beforeEach(() => {
        jest.resetAllMocks();

        // Fake AI service failure for deterministic unit tests.
        // Successful AI responses are covered separately by
        // ai.chat.http.test.js.

        const providerUnavailable = Object.assign(
            new Error(
                "The AI service is temporarily unavailable"
            ),
            {
                name: "ChatAiError",
                status: 503,
                code: "AI_SERVICE_UNAVAILABLE"
            }
        );

        const sendMessage = jest.fn()
            .mockRejectedValue(providerUnavailable);

        getChatOrchestrator.mockReturnValue({
            sendMessage
        });

        chatService.listAdminConversations
            .mockResolvedValue({
                conversations: [],
                remainingSlots: 5
            });

        chatService.createAdminConversation
            .mockResolvedValue({
                conversation: adminConversation,
                remainingSlots: 4
            });

        chatService.getAdminConversation
            .mockResolvedValue(adminConversation);

        chatService.renameAdminConversation
            .mockResolvedValue({
                ...adminConversation,
                title: "Monthly Sales"
            });

        chatService.deleteAdminConversation
            .mockResolvedValue({
                deleted: true
            });

        chatService.listMessages
            .mockResolvedValue({
                messages: [],
                hasMore: false,
                nextCursor: null
            });

        chatService.openDailySession
            .mockResolvedValue({
                conversation: dailyConversation,
                restored: false
            });

        chatService.getDailySession
            .mockResolvedValue(dailyConversation);

        chatService.clearDailyChat
            .mockResolvedValue({
                conversation: dailyConversation,
                deletedMessages: 2
            });
    });

    // ========================================================
    // CONTROLLER EXPORTS
    // ========================================================

    test("exports all 11 controller functions", () => {
        expect(Object.keys(chatController))
            .toHaveLength(11);

        Object.values(chatController).forEach(
            handler => {
                expect(typeof handler).toBe("function");
            }
        );
    });

    // ========================================================
    // 1. LIST ADMIN CONVERSATIONS
    // ========================================================

    describe("listAdminConversations", () => {

        test("returns 200 with Admin conversations", async () => {
            const result = await invokeController(
                "listAdminConversations"
            );

            expect(result.kind).toBe("response");
            expect(result.status).toBe(200);

            expect(result.body).toEqual({
                status: 200,
                success: true,
                message:
                    "Admin conversations retrieved successfully.",
                data: {
                    conversations: [],
                    remainingSlots: 5
                }
            });

            expect(
                chatService.listAdminConversations
            ).toHaveBeenCalledWith({
                user: adminUser
            });
        });

        test("forwards service errors to next", async () => {
            const error = new Error(
                "Database unavailable"
            );

            chatService.listAdminConversations
                .mockRejectedValue(error);

            const result = await invokeController(
                "listAdminConversations"
            );

            expect(result.kind).toBe("error");
            expect(result.error).toBe(error);
        });
    });

    // ========================================================
    // 2. CREATE ADMIN CONVERSATION
    // ========================================================

    describe("createAdminConversation", () => {

        test("returns 201 when a chat is created", async () => {
            const result = await invokeController(
                "createAdminConversation",
                {
                    body: {
                        title: "  Inventory Analysis  "
                    }
                }
            );

            expect(result.status).toBe(201);
            expect(result.body.success).toBe(true);

            expect(result.body.data.remainingSlots)
                .toBe(4);

            expect(
                chatService.createAdminConversation
            ).toHaveBeenCalledWith({
                user: adminUser,
                title: "Inventory Analysis"
            });
        });

        test("uses New Chat as the default title", async () => {
            await invokeController(
                "createAdminConversation",
                {
                    body: {}
                }
            );

            expect(
                chatService.createAdminConversation
            ).toHaveBeenCalledWith({
                user: adminUser,
                title: "New Chat"
            });
        });

        test("rejects Customer access", async () => {
            const result = await invokeController(
                "createAdminConversation",
                {
                    user: customerUser,
                    body: {
                        title: "Unauthorized Chat"
                    }
                }
            );

            expectChatError(
                result,
                403,
                "CHAT_ROLE_FORBIDDEN"
            );

            expect(
                chatService.createAdminConversation
            ).not.toHaveBeenCalled();
        });

        test("rejects missing authentication", async () => {
            const result = await invokeController(
                "createAdminConversation",
                {
                    user: null,
                    body: {
                        title: "Test"
                    }
                }
            );

            expectChatError(
                result,
                401,
                "AUTH_REQUIRED"
            );
        });

        test("rejects an empty title", async () => {
            const result = await invokeController(
                "createAdminConversation",
                {
                    body: {
                        title: "   "
                    }
                }
            );

            expectChatError(
                result,
                400,
                "INVALID_CHAT_TITLE"
            );
        });

        test("rejects titles longer than 120 characters", async () => {
            const result = await invokeController(
                "createAdminConversation",
                {
                    body: {
                        title: "A".repeat(121)
                    }
                }
            );

            expectChatError(
                result,
                400,
                "INVALID_CHAT_TITLE"
            );
        });

        test("uses authenticated identity, not body userId", async () => {
            await invokeController(
                "createAdminConversation",
                {
                    user: adminUser,
                    body: {
                        title: "Stock Report",
                        userId: 999,
                        role: "Customer"
                    }
                }
            );

            expect(
                chatService.createAdminConversation
            ).toHaveBeenCalledWith({
                user: adminUser,
                title: "Stock Report"
            });
        });
    });

    // ========================================================
    // 3. GET ADMIN CONVERSATION
    // ========================================================

    describe("getAdminConversation", () => {

        test("returns an owned Admin conversation", async () => {
            const result = await invokeController(
                "getAdminConversation"
            );

            expect(result.status).toBe(200);

            expect(result.body.data)
                .toEqual(adminConversation);

            expect(
                chatService.getAdminConversation
            ).toHaveBeenCalledWith({
                user: adminUser,
                conversationId: CONVERSATION_ID
            });
        });

        test("forwards not-found errors", async () => {
            chatService.getAdminConversation
                .mockRejectedValue(
                    makeServiceError(
                        404,
                        "CHAT_NOT_FOUND",
                        "Conversation not found"
                    )
                );

            const result = await invokeController(
                "getAdminConversation"
            );

            expectChatError(
                result,
                404,
                "CHAT_NOT_FOUND"
            );
        });
    });

    // ========================================================
    // 4. RENAME ADMIN CONVERSATION
    // ========================================================

    describe("renameAdminConversation", () => {

        test("renames an Admin conversation", async () => {
            const result = await invokeController(
                "renameAdminConversation",
                {
                    body: {
                        title: "  Monthly Sales  "
                    }
                }
            );

            expect(result.status).toBe(200);

            expect(result.body.data.title)
                .toBe("Monthly Sales");

            expect(
                chatService.renameAdminConversation
            ).toHaveBeenCalledWith({
                user: adminUser,
                conversationId: CONVERSATION_ID,
                title: "Monthly Sales"
            });
        });

        test("requires a title", async () => {
            const result = await invokeController(
                "renameAdminConversation",
                {
                    body: {}
                }
            );

            expectChatError(
                result,
                400,
                "INVALID_CHAT_TITLE"
            );

            expect(
                chatService.renameAdminConversation
            ).not.toHaveBeenCalled();
        });

        test("rejects non-Admin users", async () => {
            const result = await invokeController(
                "renameAdminConversation",
                {
                    user: pharmacistUser,
                    body: {
                        title: "New Title"
                    }
                }
            );

            expectChatError(
                result,
                403,
                "CHAT_ROLE_FORBIDDEN"
            );
        });
    });

    // ========================================================
    // 5. DELETE ADMIN CONVERSATION
    // ========================================================

    describe("deleteAdminConversation", () => {

        test("returns 200 after successful deletion", async () => {
            const result = await invokeController(
                "deleteAdminConversation"
            );

            expect(result.status).toBe(200);

            expect(result.body.data).toEqual({
                deleted: true
            });

            expect(
                chatService.deleteAdminConversation
            ).toHaveBeenCalledWith({
                user: adminUser,
                conversationId: CONVERSATION_ID
            });
        });

        test("returns a conflict when deletion is incomplete", async () => {
            chatService.deleteAdminConversation
                .mockResolvedValue({
                    deleted: false
                });

            const result = await invokeController(
                "deleteAdminConversation"
            );

            expectChatError(
                result,
                409,
                "CHAT_DELETE_IN_PROGRESS"
            );
        });
    });

    // ========================================================
    // 6. LIST ADMIN MESSAGES
    // ========================================================

    describe("listAdminMessages", () => {

        test("uses default pagination values", async () => {
            const result = await invokeController(
                "listAdminMessages"
            );

            expect(result.status).toBe(200);

            expect(
                chatService.listMessages
            ).toHaveBeenCalledWith({
                user: adminUser,
                conversationId: CONVERSATION_ID,
                limit: 30,
                beforeSequence: null
            });
        });

        test("converts pagination query values to integers", async () => {
            await invokeController(
                "listAdminMessages",
                {
                    query: {
                        limit: "10",
                        beforeSequence: "25"
                    }
                }
            );

            expect(
                chatService.listMessages
            ).toHaveBeenCalledWith({
                user: adminUser,
                conversationId: CONVERSATION_ID,
                limit: 10,
                beforeSequence: 25
            });
        });

        test("rejects page sizes above 50", async () => {
            const result = await invokeController(
                "listAdminMessages",
                {
                    query: {
                        limit: "51"
                    }
                }
            );

            expectChatError(
                result,
                400,
                "INVALID_PAGINATION"
            );

            expect(
                chatService.listMessages
            ).not.toHaveBeenCalled();
        });

        test("rejects invalid pagination cursors", async () => {
            const result = await invokeController(
                "listAdminMessages",
                {
                    query: {
                        beforeSequence: "0"
                    }
                }
            );

            expectChatError(
                result,
                400,
                "INVALID_PAGINATION"
            );
        });
    });

    // ========================================================
    // 7. SEND ADMIN MESSAGE
    // ========================================================

    describe("sendAdminMessage", () => {

        test("forwards sanitized AI-unavailable errors for Admin", async () => {
            const result = await invokeController(
                "sendAdminMessage",
                {
                    body: {
                        content: "Analyze inventory",
                        clientRequestId: "request-123"
                    }
                }
            );

            expectChatError(
                result,
                503,
                "AI_SERVICE_UNAVAILABLE",
                "ChatAiError"
            );

            expect(getChatOrchestrator)
                .toHaveBeenCalledTimes(1);

            expect(
                chatService.getAdminConversation
            ).toHaveBeenCalledWith({
                user: adminUser,
                conversationId: CONVERSATION_ID
            });
        });

        test("rejects empty message content", async () => {
            const result = await invokeController(
                "sendAdminMessage",
                {
                    body: {
                        content: "   ",
                        clientRequestId: "request-123"
                    }
                }
            );

            expectChatError(
                result,
                400,
                "INVALID_MESSAGE"
            );

            expect(
                chatService.getAdminConversation
            ).not.toHaveBeenCalled();
        });

        test("rejects missing clientRequestId", async () => {
            const result = await invokeController(
                "sendAdminMessage",
                {
                    body: {
                        content: "Check inventory"
                    }
                }
            );

            expectChatError(
                result,
                400,
                "INVALID_REQUEST_ID"
            );
        });

        test("rejects Customer access", async () => {
            const result = await invokeController(
                "sendAdminMessage",
                {
                    user: customerUser,
                    body: {
                        content: "Check inventory",
                        clientRequestId: "request-123"
                    }
                }
            );

            expectChatError(
                result,
                403,
                "CHAT_ROLE_FORBIDDEN"
            );
        });

        test("forwards conversation ownership errors", async () => {
            chatService.getAdminConversation
                .mockRejectedValue(
                    makeServiceError(
                        404,
                        "CHAT_NOT_FOUND",
                        "Conversation not found"
                    )
                );

            const result = await invokeController(
                "sendAdminMessage",
                {
                    body: {
                        content: "Check inventory",
                        clientRequestId: "request-123"
                    }
                }
            );

            expectChatError(
                result,
                404,
                "CHAT_NOT_FOUND"
            );
        });
    });

    // ========================================================
    // 8. OPEN DAILY SESSION
    // ========================================================

    describe("openDailySession", () => {

        test("returns 201 for a new daily chat", async () => {
            const result = await invokeController(
                "openDailySession",
                {
                    user: customerUser
                }
            );

            expect(result.status).toBe(201);
            expect(result.body.success).toBe(true);
            expect(result.body.data.restored).toBe(false);

            expect(
                chatService.openDailySession
            ).toHaveBeenCalledWith({
                user: customerUser
            });
        });

        test("returns 200 when restoring today's chat", async () => {
            chatService.openDailySession
                .mockResolvedValue({
                    conversation: dailyConversation,
                    restored: true
                });

            const result = await invokeController(
                "openDailySession",
                {
                    user: pharmacistUser
                }
            );

            expect(result.status).toBe(200);
            expect(result.body.data.restored).toBe(true);

            expect(
                chatService.openDailySession
            ).toHaveBeenCalledWith({
                user: pharmacistUser
            });
        });

        test("forwards forbidden role errors", async () => {
            chatService.openDailySession
                .mockRejectedValue(
                    makeServiceError(
                        403,
                        "CHAT_ROLE_FORBIDDEN",
                        "Daily chat not allowed"
                    )
                );

            const result = await invokeController(
                "openDailySession",
                {
                    user: adminUser
                }
            );

            expectChatError(
                result,
                403,
                "CHAT_ROLE_FORBIDDEN"
            );
        });
    });

    // ========================================================
    // 9. LIST DAILY MESSAGES
    // ========================================================

    describe("listDailyMessages", () => {

        test("loads Customer messages with pagination", async () => {
            const result = await invokeController(
                "listDailyMessages",
                {
                    user: customerUser,
                    query: {
                        limit: "15",
                        beforeSequence: "20"
                    }
                }
            );

            expect(result.status).toBe(200);

            expect(
                chatService.listMessages
            ).toHaveBeenCalledWith({
                user: customerUser,
                conversationId: CONVERSATION_ID,
                limit: 15,
                beforeSequence: 20
            });
        });

        test("rejects Admin access to daily messages", async () => {
            const result = await invokeController(
                "listDailyMessages",
                {
                    user: adminUser
                }
            );

            expectChatError(
                result,
                403,
                "CHAT_ROLE_FORBIDDEN"
            );

            expect(
                chatService.listMessages
            ).not.toHaveBeenCalled();
        });

        test("forwards expired-session errors", async () => {
            chatService.listMessages
                .mockRejectedValue(
                    makeServiceError(
                        409,
                        "DAILY_CHAT_EXPIRED",
                        "Daily session expired"
                    )
                );

            const result = await invokeController(
                "listDailyMessages",
                {
                    user: customerUser
                }
            );

            expectChatError(
                result,
                409,
                "DAILY_CHAT_EXPIRED"
            );
        });
    });

    // ========================================================
    // 10. SEND DAILY MESSAGE
    // ========================================================

    describe("sendDailyMessage", () => {

        test("forwards sanitized AI-unavailable errors for daily chat", async () => {
            const result = await invokeController(
                "sendDailyMessage",
                {
                    user: pharmacistUser,
                    body: {
                        content: "Is Paracetamol available?",
                        clientRequestId: "request-123"
                    }
                }
            );

            expectChatError(
                result,
                503,
                "AI_SERVICE_UNAVAILABLE",
                "ChatAiError"
            );

            expect(getChatOrchestrator)
                .toHaveBeenCalledTimes(1);

            expect(
                chatService.getDailySession
            ).toHaveBeenCalledWith({
                user: pharmacistUser,
                conversationId: CONVERSATION_ID
            });
        });

        test("rejects invalid message content", async () => {
            const result = await invokeController(
                "sendDailyMessage",
                {
                    user: customerUser,
                    body: {
                        content: "",
                        clientRequestId: "request-123"
                    }
                }
            );

            expectChatError(
                result,
                400,
                "INVALID_MESSAGE"
            );

            expect(
                chatService.getDailySession
            ).not.toHaveBeenCalled();
        });

        test("rejects an Admin attempting daily chat", async () => {
            const result = await invokeController(
                "sendDailyMessage",
                {
                    user: adminUser,
                    body: {
                        content: "Check stock",
                        clientRequestId: "request-123"
                    }
                }
            );

            expectChatError(
                result,
                403,
                "CHAT_ROLE_FORBIDDEN"
            );
        });

        test("does not bypass session ownership checks", async () => {
            chatService.getDailySession
                .mockRejectedValue(
                    makeServiceError(
                        404,
                        "CHAT_NOT_FOUND",
                        "Conversation not found"
                    )
                );

            const result = await invokeController(
                "sendDailyMessage",
                {
                    user: customerUser,
                    body: {
                        content: "Check stock",
                        clientRequestId: "request-123"
                    }
                }
            );

            expectChatError(
                result,
                404,
                "CHAT_NOT_FOUND"
            );
        });
    });

    // ========================================================
    // 11. CLEAR DAILY CHAT
    // ========================================================

    describe("clearDailyChat", () => {

        test("returns 200 after clearing today's chat", async () => {
            const result = await invokeController(
                "clearDailyChat",
                {
                    user: customerUser
                }
            );

            expect(result.status).toBe(200);
            expect(result.body.success).toBe(true);
            expect(result.body.data.deletedMessages)
                .toBe(2);

            expect(
                chatService.clearDailyChat
            ).toHaveBeenCalledWith({
                user: customerUser,
                conversationId: CONVERSATION_ID
            });
        });

        test("forwards expired daily chat errors", async () => {
            chatService.clearDailyChat
                .mockRejectedValue(
                    makeServiceError(
                        409,
                        "DAILY_CHAT_EXPIRED",
                        "Daily session expired"
                    )
                );

            const result = await invokeController(
                "clearDailyChat",
                {
                    user: customerUser
                }
            );

            expectChatError(
                result,
                409,
                "DAILY_CHAT_EXPIRED"
            );
        });
    });

});
