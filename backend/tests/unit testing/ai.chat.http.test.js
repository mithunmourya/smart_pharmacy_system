
"use strict";

jest.mock("../../services/chat.service", () => ({
    getAdminConversation: jest.fn(),
    getDailySession: jest.fn()
}));

jest.mock("../../ai/services/chat.runtime", () => ({
    getChatOrchestrator: jest.fn()
}));

const chatService = require(
    "../../services/chat.service"
);

const {
    getChatOrchestrator
} = require("../../ai/services/chat.runtime");

const {
    sendAdminMessage,
    sendDailyMessage
} = require("../../controllers/chat.controller");

const errorMiddleware = require(
    "../../middleware/error.middleware"
);

const CID = "507f1f77bcf86cd799439011";

const DATA = {
    conversationId: CID,
    state: "completed",
    userMessage: {
        sequence: 1,
        sender: "user",
        content: "Hi"
    },
    assistantMessage: {
        sequence: 2,
        sender: "assistant",
        content: "Hello"
    }
};

// ============================================================
// TEST REQUEST
// ============================================================

function makeRequest(role = "Admin") {
    return {
        user: {
            userId: 121,
            role
        },
        params: {
            id: CID
        },
        body: {
            content: "Hi",
            clientRequestId: "request-123"
        }
    };
}

// ============================================================
// EXERCISE THE REAL CONTROLLER ERROR FLOW
// ============================================================

function dispatch(handler, req) {
    return new Promise((resolve, reject) => {
        const res = {
            httpStatus: 200,

            status(value) {
                this.httpStatus = value;
                return this;
            },

            json(body) {
                resolve({
                    httpStatus: this.httpStatus,
                    body
                });

                return this;
            }
        };

        handler(req, res, error => {
            if (!error) {
                reject(
                    new Error("Unexpected next()")
                );
                return;
            }

            try {
                errorMiddleware(
                    error,
                    req,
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
// MOCK APPLICATION ERROR
// ============================================================

function applicationError(
    status,
    code,
    message = "Safe error"
) {
    return Object.assign(
        new Error(message),
        {
            name: "ChatServiceError",
            status,
            code
        }
    );
}

// ============================================================
// CHAT AI CONTROLLER TESTS
// ============================================================

describe("Phase 4 Chat AI HTTP Controller Wiring", () => {

    let generate;

    beforeEach(() => {
        jest.resetAllMocks();

        generate = jest.fn().mockResolvedValue({
            status: 201,
            data: DATA
        });

        chatService.getAdminConversation
            .mockResolvedValue({ id: CID });

        chatService.getDailySession
            .mockResolvedValue({ id: CID });

        getChatOrchestrator.mockReturnValue({
            sendMessage: generate
        });
    });

    test("Admin receives persisted 201 AI response", async () => {
        const req = makeRequest();

        const res = await dispatch(
            sendAdminMessage,
            req
        );

        expect(res).toEqual({
            httpStatus: 201,
            body: {
                status: 201,
                success: true,
                message:
                    "AI response saved successfully.",
                data: DATA
            }
        });

        expect(
            chatService.getAdminConversation
        ).toHaveBeenCalledWith({
            user: req.user,
            conversationId: CID
        });

        expect(generate).toHaveBeenCalledWith({
            user: req.user,
            conversationId: CID,
            content: "Hi",
            clientRequestId: "request-123"
        });
    });

    test.each([
        "Customer",
        "Pharmacist"
    ])("%s can use their daily chat", async role => {
        const req = makeRequest(role);

        const res = await dispatch(
            sendDailyMessage,
            req
        );

        expect(res.httpStatus).toBe(201);

        expect(
            chatService.getDailySession
        ).toHaveBeenCalledWith({
            user: req.user,
            conversationId: CID
        });

        expect(
            chatService.getAdminConversation
        ).not.toHaveBeenCalled();

        expect(generate).toHaveBeenCalledTimes(1);
    });

    test("completed retry returns the existing 200 response", async () => {
        generate.mockResolvedValue({
            status: 200,
            data: DATA
        });

        const res = await dispatch(
            sendAdminMessage,
            makeRequest()
        );

        expect(res.httpStatus).toBe(200);
        expect(res.body.data).toBe(DATA);
    });

    test("processing duplicate returns HTTP 202", async () => {
        generate.mockResolvedValue({
            status: 202,
            data: {
                conversationId: CID,
                state: "processing"
            }
        });

        const res = await dispatch(
            sendDailyMessage,
            makeRequest("Customer")
        );

        expect(res.httpStatus).toBe(202);

        expect(res.body.success).toBe(true);

        expect(res.body.data.state)
            .toBe("processing");
    });

    test("missing identity returns 401 before Gemini initialization", async () => {
        const req = makeRequest();

        delete req.user;

        const res = await dispatch(
            sendAdminMessage,
            req
        );

        expect(res.httpStatus).toBe(401);

        expect(res.body.data.code)
            .toBe("AUTH_REQUIRED");

        expect(
            getChatOrchestrator
        ).not.toHaveBeenCalled();
    });

    test("Customer cannot use Admin send endpoint", async () => {
        const res = await dispatch(
            sendAdminMessage,
            makeRequest("Customer")
        );

        expect(res.httpStatus).toBe(403);

        expect(res.body.data.code)
            .toBe("CHAT_ROLE_FORBIDDEN");

        expect(generate).not.toHaveBeenCalled();
    });

    test("Admin cannot use daily send endpoint", async () => {
        const res = await dispatch(
            sendDailyMessage,
            makeRequest("Admin")
        );

        expect(res.httpStatus).toBe(403);

        expect(generate).not.toHaveBeenCalled();
    });

    test("empty content returns 400 before MongoDB lookup", async () => {
        const req = makeRequest();

        req.body.content = "   ";

        const res = await dispatch(
            sendAdminMessage,
            req
        );

        expect(res.httpStatus).toBe(400);

        expect(res.body.data.code)
            .toBe("INVALID_MESSAGE");

        expect(
            chatService.getAdminConversation
        ).not.toHaveBeenCalled();
    });

    test("missing clientRequestId returns 400", async () => {
        const req = makeRequest();

        delete req.body.clientRequestId;

        const res = await dispatch(
            sendAdminMessage,
            req
        );

        expect(res.httpStatus).toBe(400);

        expect(res.body.data.code)
            .toBe("INVALID_REQUEST_ID");
    });

    test("foreign conversation returns 404 without calling Gemini", async () => {
        chatService.getAdminConversation
            .mockRejectedValue(
                applicationError(
                    404,
                    "CHAT_NOT_FOUND",
                    "Conversation not found"
                )
            );

        const res = await dispatch(
            sendAdminMessage,
            makeRequest()
        );

        expect(res.httpStatus).toBe(404);

        expect(res.body.data.code)
            .toBe("CHAT_NOT_FOUND");

        expect(
            getChatOrchestrator
        ).not.toHaveBeenCalled();
    });

    test("expired daily session returns 409", async () => {
        chatService.getDailySession
            .mockRejectedValue(
                applicationError(
                    409,
                    "DAILY_CHAT_EXPIRED",
                    "Daily chat expired"
                )
            );

        const res = await dispatch(
            sendDailyMessage,
            makeRequest("Pharmacist")
        );

        expect(res.httpStatus).toBe(409);

        expect(res.body.data.code)
            .toBe("DAILY_CHAT_EXPIRED");

        expect(generate).not.toHaveBeenCalled();
    });

    test.each([
        [429, "AI_QUOTA_UNAVAILABLE"],
        [503, "AI_SERVICE_UNAVAILABLE"],
        [422, "AI_RESPONSE_BLOCKED"],
        [400, "AI_SENSITIVE_INPUT"]
    ])(
        "returns HTTP %s with code %s",
        async (status, code) => {

            generate.mockRejectedValue(
                Object.assign(
                    new Error("Safe AI message"),
                    {
                        name: "ChatAiError",
                        status,
                        code
                    }
                )
            );

            const res = await dispatch(
                sendAdminMessage,
                makeRequest()
            );

            expect(res.httpStatus).toBe(status);

            expect(res.body).toEqual({
                status,
                success: false,
                message: "Safe AI message",
                data: { code }
            });
        }
    );

    test("checks ownership before initializing Gemini", async () => {
        await dispatch(
            sendAdminMessage,
            makeRequest()
        );

        expect(
            chatService.getAdminConversation
                .mock.invocationCallOrder[0]
        ).toBeLessThan(
            getChatOrchestrator
                .mock.invocationCallOrder[0]
        );
    });

    test("invalid orchestrator result cannot become a successful HTTP response", async () => {
        generate.mockResolvedValue({
            status: 205,
            data: DATA
        });

        const res = await dispatch(
            sendAdminMessage,
            makeRequest()
        );

        expect(res.httpStatus).toBe(503);

        expect(res.body.data.code)
            .toBe("AI_RESPONSE_INVALID");
    });

    test("unexpected errors retain the generic 500 response", async () => {
        const spy = jest.spyOn(
            console,
            "error"
        ).mockImplementation(() => {});

        try {
            generate.mockRejectedValue(
                new Error("Internal database failure")
            );

            const res = await dispatch(
                sendAdminMessage,
                makeRequest()
            );

            expect(res.httpStatus).toBe(500);

            expect(res.body.message)
                .toBe("Internal Server Error.");

            expect(
                JSON.stringify(res.body)
            ).not.toContain(
                "Internal database failure"
            );

        } finally {
            spy.mockRestore();
        }
    });
});
