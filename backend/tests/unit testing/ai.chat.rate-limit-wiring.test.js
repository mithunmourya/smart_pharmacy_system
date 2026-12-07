
"use strict";

// ============================================================
// PHASE 4 - AI RATE LIMIT WIRING TESTS
//
// Real:
// - Chat controller
// - Chat runtime wrapper
// - Error middleware
//
// Mocked:
// - Chat database service
// - Gemini initialization
// - Core AI orchestrator
// - Rate-limit MongoDB storage
// ============================================================

jest.mock("../../services/chat.service", () => ({
    getAdminConversation: jest.fn(),
    getDailySession: jest.fn()
}));

jest.mock("../../ai/services/gemini.runtime", () => ({
    getGeminiRuntime: jest.fn()
}));

jest.mock("../../ai/services/chat.orchestrator", () => ({
    createChatOrchestrator: jest.fn(),

    ChatAiError: class ChatAiError extends Error {
        constructor(status, code, message) {
            super(message);

            this.name = "ChatAiError";
            this.status = status;
            this.code = code;
        }
    }
}));

jest.mock("../../ai/services/chat.rateLimit", () => ({
    reserveAiMessage: jest.fn()
}));

const chatService = require(
    "../../services/chat.service"
);

const {
    getGeminiRuntime
} = require("../../ai/services/gemini.runtime");

const {
    createChatOrchestrator
} = require("../../ai/services/chat.orchestrator");

const {
    reserveAiMessage
} = require("../../ai/services/chat.rateLimit");

const chatController = require(
    "../../controllers/chat.controller"
);

const {
    getChatOrchestrator
} = require("../../ai/services/chat.runtime");

const errorMiddleware = require(
    "../../middleware/error.middleware"
);

// ============================================================
// TEST DATA
// ============================================================

const CID = "507f1f77bcf86cd799439011";

const sendMessage = jest.fn();

function makeRequest(role = "Admin") {

    return {
        user: {
            userId: 131,
            role
        },

        params: {
            id: CID
        },

        body: {
            content: "Safe question",
            clientRequestId: "request-1"
        }
    };
}

// ============================================================
// EXPRESS CONTROLLER DISPATCH HELPER
// ============================================================

function dispatch(handler, input) {

    return new Promise((resolve, reject) => {

        const res = {

            statusCode: 200,
            headers: {},

            setHeader(key, value) {
                this.headers[key.toLowerCase()] = value;
                return this;
            },

            status(code) {
                this.statusCode = code;
                return this;
            },

            json(data) {

                resolve({
                    status: this.statusCode,
                    body: data,
                    headers: this.headers
                });

                return this;
            }
        };

        handler(input, res, error => {

            if (!error) {
                reject(new Error("Unexpected next()"));
                return;
            }

            try {

                errorMiddleware(
                    error,
                    input,
                    res,
                    reject
                );

            } catch (failure) {

                reject(failure);
            }
        });
    });
}

// ============================================================
// APPLICATION ERROR HELPER
// ============================================================

function serviceError(status, code) {

    return Object.assign(
        new Error("Safe application error"),
        {
            name: "ChatServiceError",
            status,
            code
        }
    );
}

// ============================================================
// TEST SUITE
// ============================================================

describe(
    "AI rate-limit wiring: both real chat send controllers",
    () => {

        beforeAll(() => {

            getGeminiRuntime.mockReturnValue({
                generate: jest.fn()
            });

            createChatOrchestrator.mockReturnValue({
                sendMessage
            });
        });

        beforeEach(() => {

            jest.clearAllMocks();

            chatService.getAdminConversation
                .mockResolvedValue({
                    id: CID
                });

            chatService.getDailySession
                .mockResolvedValue({
                    id: CID
                });

            reserveAiMessage.mockResolvedValue({
                limit: 6,
                remaining: 5
            });

            sendMessage.mockResolvedValue({
                status: 201,
                data: {
                    state: "completed",
                    assistantMessage: {
                        content: "Reply"
                    }
                }
            });
        });

        // ====================================================
        // TEST 1 - ADMIN RATE LIMIT
        // ====================================================

        test(
            "Admin is admitted after ownership validation",
            async () => {

                const input = makeRequest("Admin");

                const result = await dispatch(
                    chatController.sendAdminMessage,
                    input
                );

                expect(result.status).toBe(201);

                expect(
                    chatService.getAdminConversation
                ).toHaveBeenCalledWith({
                    user: input.user,
                    conversationId: CID
                });

                expect(
                    reserveAiMessage
                ).toHaveBeenCalledWith({
                    user: input.user,
                    conversationId: CID,
                    clientRequestId: "request-1"
                });

                expect(
                    sendMessage
                ).toHaveBeenCalledWith({
                    user: input.user,
                    conversationId: CID,
                    content: "Safe question",
                    clientRequestId: "request-1"
                });

                expect(
                    chatService.getAdminConversation
                        .mock.invocationCallOrder[0]
                ).toBeLessThan(
                    reserveAiMessage
                        .mock.invocationCallOrder[0]
                );

                expect(
                    reserveAiMessage
                        .mock.invocationCallOrder[0]
                ).toBeLessThan(
                    sendMessage
                        .mock.invocationCallOrder[0]
                );
            }
        );

        // ====================================================
        // TESTS 2-3 - DAILY CHAT RATE LIMIT
        // ====================================================

        test.each([
            "Customer",
            "Pharmacist"
        ])(
            "%s daily send is rate-limited",
            async role => {

                const input = makeRequest(role);

                const result = await dispatch(
                    chatController.sendDailyMessage,
                    input
                );

                expect(result.status).toBe(201);

                expect(
                    chatService.getDailySession
                ).toHaveBeenCalledTimes(1);

                expect(
                    reserveAiMessage
                ).toHaveBeenCalledTimes(1);

                expect(
                    sendMessage
                ).toHaveBeenCalledTimes(1);
            }
        );

        // ====================================================
        // TEST 4 - HTTP 429 AND RETRY-AFTER
        // ====================================================

        test(
            "limit exceeded returns 429 with Retry-After and no AI generation",
            async () => {

                const error = serviceError(
                    429,
                    "AI_RATE_LIMIT_EXCEEDED"
                );

                error.retryAfterSeconds = 27;

                reserveAiMessage
                    .mockRejectedValue(error);

                const result = await dispatch(
                    chatController.sendAdminMessage,
                    makeRequest()
                );

                expect(result).toEqual({
                    status: 429,

                    body: {
                        status: 429,
                        success: false,
                        message: "Safe application error",
                        data: {
                            code: "AI_RATE_LIMIT_EXCEEDED"
                        }
                    },

                    headers: {
                        "retry-after": "27"
                    }
                });

                expect(
                    sendMessage
                ).not.toHaveBeenCalled();
            }
        );

        // ====================================================
        // TEST 5 - MONGODB RATE LIMITER FAILURE
        // ====================================================

        test(
            "rate limiter outage fails closed with 503 and no AI execution",
            async () => {

                reserveAiMessage.mockRejectedValue(
                    serviceError(
                        503,
                        "AI_RATE_LIMIT_UNAVAILABLE"
                    )
                );

                const result = await dispatch(
                    chatController.sendDailyMessage,
                    makeRequest("Customer")
                );

                expect(result.status).toBe(503);

                expect(result.body.data.code)
                    .toBe("AI_RATE_LIMIT_UNAVAILABLE");

                expect(
                    sendMessage
                ).not.toHaveBeenCalled();
            }
        );

        // ====================================================
        // TEST 6 - CONVERSATION OWNERSHIP
        // ====================================================

        test(
            "foreign Admin conversation never consumes a slot",
            async () => {

                chatService.getAdminConversation
                    .mockRejectedValue(
                        serviceError(
                            404,
                            "CHAT_NOT_FOUND"
                        )
                    );

                const result = await dispatch(
                    chatController.sendAdminMessage,
                    makeRequest()
                );

                expect(result.status).toBe(404);

                expect(
                    reserveAiMessage
                ).not.toHaveBeenCalled();

                expect(
                    sendMessage
                ).not.toHaveBeenCalled();
            }
        );

        // ====================================================
        // TEST 7 - EXPIRED DAILY SESSION
        // ====================================================

        test(
            "expired daily session never consumes a slot",
            async () => {

                chatService.getDailySession
                    .mockRejectedValue(
                        serviceError(
                            409,
                            "DAILY_CHAT_EXPIRED"
                        )
                    );

                const result = await dispatch(
                    chatController.sendDailyMessage,
                    makeRequest("Customer")
                );

                expect(result.status).toBe(409);

                expect(
                    reserveAiMessage
                ).not.toHaveBeenCalled();
            }
        );

        // ====================================================
        // TEST 8 - INVALID INPUT
        // ====================================================

        test(
            "invalid message input never consumes a slot",
            async () => {

                const input = makeRequest();

                input.body.content = "  ";

                const result = await dispatch(
                    chatController.sendAdminMessage,
                    input
                );

                expect(result.status).toBe(400);

                expect(
                    reserveAiMessage
                ).not.toHaveBeenCalled();
            }
        );

        // ====================================================
        // TEST 9 - ROLE PERMISSIONS
        // ====================================================

        test(
            "wrong role never consumes a slot",
            async () => {

                const result = await dispatch(
                    chatController.sendAdminMessage,
                    makeRequest("Customer")
                );

                expect(result.status).toBe(403);

                expect(
                    reserveAiMessage
                ).not.toHaveBeenCalled();
            }
        );

        // ====================================================
        // TEST 10 - DUPLICATE REQUEST
        // ====================================================

        test(
            "wrapper preserves duplicate-request 200 responses",
            async () => {

                sendMessage.mockResolvedValue({
                    status: 200,
                    data: {
                        state: "completed",
                        assistantMessage: {
                            id: "existing"
                        }
                    }
                });

                const result = await dispatch(
                    chatController.sendAdminMessage,
                    makeRequest()
                );

                expect(result.status).toBe(200);

                expect(
                    result.body.data.assistantMessage.id
                ).toBe("existing");
            }
        );

        // ====================================================
        // TEST 11 - SHARED SINGLETON
        // ====================================================

        test(
            "shared rate-limited runtime is a singleton",
            () => {

                const first = getChatOrchestrator();

                const initialGeminiCalls =
                    getGeminiRuntime.mock.calls.length;

                const initialCoreCalls =
                    createChatOrchestrator.mock.calls.length;

                const second = getChatOrchestrator();

                expect(first).toBe(second);

                expect(
                    getGeminiRuntime
                ).toHaveBeenCalledTimes(
                    initialGeminiCalls
                );

                expect(
                    createChatOrchestrator
                ).toHaveBeenCalledTimes(
                    initialCoreCalls
                );
            }
        );

        // ====================================================
        // TEST 12 - HEADER INJECTION PROTECTION
        // ====================================================

        test(
            "invalid Retry-After values are never reflected in headers",
            async () => {

                const error = serviceError(
                    429,
                    "AI_RATE_LIMIT_EXCEEDED"
                );

                error.retryAfterSeconds =
                    "27\r\nInjected: true";

                reserveAiMessage
                    .mockRejectedValue(error);

                const result = await dispatch(
                    chatController.sendAdminMessage,
                    makeRequest()
                );

                expect(result.status).toBe(429);

                expect(result.headers).toEqual({});
            }
        );
    }
);
