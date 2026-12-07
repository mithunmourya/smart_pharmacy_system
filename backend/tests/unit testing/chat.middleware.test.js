
"use strict";

// ============================================================
// SMART PHARMACY CHAT MIDDLEWARE UNIT TESTS
//
// Validates:
// - Existing response helpers
// - Role authorization
// - Standard chatbot error responses
// - AI error-code compatibility
// - Protection against unexpected internal errors
// ============================================================

const responseHelpers = require("../../utils/response");

const authorize = require(
    "../../middleware/role.middleware"
);

const errorMiddleware = require(
    "../../middleware/error.middleware"
);

// ============================================================
// TEST HELPERS
// ============================================================

function createMockResponse() {
    return {
        statusCode: 200,
        body: null,

        status: jest.fn(function (code) {
            this.statusCode = code;
            return this;
        }),

        json: jest.fn(function (data) {
            this.body = data;
            return this;
        })
    };
}

function createChatError(status, code, message) {
    const error = new Error(message);

    error.name = "ChatServiceError";
    error.status = status;
    error.statusCode = status;
    error.code = code;

    return error;
}

// ============================================================
// 1. RESPONSE HELPER TESTS
// ============================================================

describe("Chat Response Helpers Unit Tests", () => {

    const responseCases = [
        ["ok", 200, true],
        ["created", 201, true],
        ["accepted", 202, true],
        ["badRequest", 400, false],
        ["unauthorized", 401, false],
        ["forbidden", 403, false],
        ["notFound", 404, false],
        ["conflict", 409, false],
        ["serverError", 500, false],
        ["serviceUnavailable", 503, false]
    ];

    test("exports all 10 expected response helpers", () => {
        expect(Object.keys(responseHelpers))
            .toHaveLength(10);

        responseCases.forEach(([name]) => {
            expect(responseHelpers[name])
                .toEqual(expect.any(Function));
        });
    });

    test.each(responseCases)(
        "%s returns status %i with success %s",
        (name, status, success) => {

            const result = responseHelpers[name](
                "Test response"
            );

            expect(result).toEqual({
                status,
                success,
                message: "Test response",
                data: null
            });
        }
    );

    test("preserves a provided data object", () => {
        const data = {
            conversations: [],
            remainingSlots: 5
        };

        const result = responseHelpers.ok(
            "Conversations retrieved",
            data
        );

        expect(result.status).toBe(200);
        expect(result.success).toBe(true);
        expect(result.data).toEqual(data);
    });

    test("returns 202 for a processing AI request", () => {
        const result = responseHelpers.accepted(
            "AI request is processing",
            {
                state: "processing"
            }
        );

        expect(result).toEqual({
            status: 202,
            success: true,
            message: "AI request is processing",
            data: {
                state: "processing"
            }
        });
    });

    test("returns 503 when AI service is unavailable", () => {
        const result =
            responseHelpers.serviceUnavailable(
                "AI service temporarily unavailable"
            );

        expect(result).toEqual({
            status: 503,
            success: false,
            message:
                "AI service temporarily unavailable",
            data: null
        });
    });
});

// ============================================================
// 2. ROLE AUTHORIZATION MIDDLEWARE
// ============================================================

describe("Chat Role Middleware Unit Tests", () => {

    let res;
    let next;

    beforeEach(() => {
        res = createMockResponse();
        next = jest.fn();
    });

    test("allows Admin on an Admin-only route", () => {
        const req = {
            user: {
                userId: 101,
                role: "Admin"
            }
        };

        const middleware = authorize("Admin");

        middleware(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);

        expect(res.status)
            .not.toHaveBeenCalled();

        expect(res.json)
            .not.toHaveBeenCalled();
    });

    test("allows Pharmacist on a daily chat route", () => {
        const req = {
            user: {
                userId: 102,
                role: "Pharmacist"
            }
        };

        const middleware = authorize(
            "Pharmacist",
            "Customer"
        );

        middleware(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);

        expect(res.status)
            .not.toHaveBeenCalled();
    });

    test("allows Customer on a daily chat route", () => {
        const req = {
            user: {
                userId: 103,
                role: "Customer"
            }
        };

        const middleware = authorize(
            "Pharmacist",
            "Customer"
        );

        middleware(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);

        expect(res.status)
            .not.toHaveBeenCalled();
    });

    test("blocks Customer from an Admin route", () => {
        const req = {
            user: {
                userId: 103,
                role: "Customer"
            }
        };

        const middleware = authorize("Admin");

        middleware(req, res, next);

        expect(res.statusCode).toBe(403);

        expect(res.body).toEqual({
            status: 403,
            success: false,
            message:
                "You are not authorized to access this resource.",
            data: null
        });

        expect(next).not.toHaveBeenCalled();
    });

    test("blocks Admin from daily chat routes", () => {
        const req = {
            user: {
                userId: 101,
                role: "Admin"
            }
        };

        const middleware = authorize(
            "Pharmacist",
            "Customer"
        );

        middleware(req, res, next);

        expect(res.statusCode).toBe(403);

        expect(next).not.toHaveBeenCalled();
    });

    test("rejects requests with no user context", () => {
        const req = {};

        const middleware = authorize("Admin");

        middleware(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.success).toBe(false);
        expect(next).not.toHaveBeenCalled();
    });
});

// ============================================================
// 3. CHAT ERROR MIDDLEWARE
// ============================================================

describe("Chat Error Middleware Unit Tests", () => {

    let req;
    let res;
    let next;

    beforeEach(() => {
        req = {
            originalUrl:
                "/chat/admin/conversations"
        };

        res = createMockResponse();
        next = jest.fn();

        jest.spyOn(console, "error")
            .mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const chatErrorCases = [
        {
            status: 400,
            code: "INVALID_CONVERSATION_ID",
            message: "Invalid conversation ID"
        },
        {
            status: 401,
            code: "AUTH_REQUIRED",
            message: "Authentication required"
        },
        {
            status: 403,
            code: "CHAT_ROLE_FORBIDDEN",
            message: "Chat access forbidden"
        },
        {
            status: 404,
            code: "CHAT_NOT_FOUND",
            message: "Conversation not found"
        },
        {
            status: 409,
            code: "CHAT_LIMIT_REACHED",
            message:
                "Maximum Admin conversations reached"
        },
        {
            status: 503,
            code: "AI_SERVICE_UNAVAILABLE",
            message:
                "AI service temporarily unavailable"
        }
    ];

    // ========================================================
    // RECOGNIZED CHAT SERVICE ERRORS
    //
    // New standardized format:
    //
    // {
    //     status,
    //     success: false,
    //     message,
    //     data: {
    //         code
    //     }
    // }
    // ========================================================

    test.each(chatErrorCases)(
        "handles ChatServiceError HTTP $status ($code)",
        ({ status, code, message }) => {

            const error = createChatError(
                status,
                code,
                message
            );

            errorMiddleware(
                error,
                req,
                res,
                next
            );

            expect(res.statusCode).toBe(status);

            expect(res.body).toEqual({
                status,
                success: false,
                message,
                data: {
                    code
                }
            });

            // Expected chatbot errors do not require
            // logging as unexpected server failures.
            expect(console.error)
                .not.toHaveBeenCalled();

            expect(next).not.toHaveBeenCalled();
        }
    );

    // ========================================================
    // DAILY CHAT EXPIRATION
    // ========================================================

    test("handles daily session expiration as 409", () => {
        const error = createChatError(
            409,
            "DAILY_CHAT_EXPIRED",
            "This daily conversation has expired"
        );

        errorMiddleware(
            error,
            req,
            res,
            next
        );

        expect(res.statusCode).toBe(409);

        expect(res.body.data.code)
            .toBe("DAILY_CHAT_EXPIRED");

        expect(res.body.success).toBe(false);
    });

    // ========================================================
    // CONCURRENT PROCESSING CONFLICT
    // ========================================================

    test("handles duplicate processing conflicts as 409", () => {
        const error = createChatError(
            409,
            "CHAT_ALREADY_PROCESSING",
            "Another message is being processed"
        );

        errorMiddleware(
            error,
            req,
            res,
            next
        );

        expect(res.statusCode).toBe(409);

        expect(res.body.data.code)
            .toBe("CHAT_ALREADY_PROCESSING");
    });

    // ========================================================
    // UNEXPECTED SERVER ERRORS
    // ========================================================

    test("returns generic 500 for unexpected errors", () => {
        const error = new Error(
            "MongoDB internal connection details"
        );

        errorMiddleware(
            error,
            req,
            res,
            next
        );

        expect(res.statusCode).toBe(500);

        expect(res.body).toEqual({
            status: 500,
            success: false,
            message: "Internal Server Error.",
            data: null
        });

        // Internal exception details must never
        // be returned to the client.
        expect(JSON.stringify(res.body))
            .not.toContain(
                "MongoDB internal connection details"
            );
    });

    // ========================================================
    // UNRECOGNIZED ERROR TYPES
    // ========================================================

    test("does not trust an unrecognized error name", () => {
        const error = new Error(
            "Untrusted error"
        );

        error.name = "OtherError";
        error.status = 403;
        error.code = "FAKE_FORBIDDEN";

        errorMiddleware(
            error,
            req,
            res,
            next
        );

        expect(res.statusCode).toBe(500);

        expect(res.body).not.toHaveProperty(
            "code"
        );
    });

    // ========================================================
    // UNSUPPORTED STATUS CODES
    // ========================================================

    test("rejects unsupported chatbot error statuses", () => {
        const error = createChatError(
            418,
            "UNSUPPORTED_STATUS",
            "Unsupported status"
        );

        errorMiddleware(
            error,
            req,
            res,
            next
        );

        expect(res.statusCode).toBe(500);

        expect(res.body.message).toBe(
            "Internal Server Error."
        );
    });

    // ========================================================
    // INVALID ERROR STRUCTURE
    // ========================================================

    test("requires a machine-readable chatbot error code", () => {
        const error = new Error(
            "Missing error code"
        );

        error.name = "ChatServiceError";
        error.status = 409;

        errorMiddleware(
            error,
            req,
            res,
            next
        );

        expect(res.statusCode).toBe(500);

        expect(res.body).not.toHaveProperty(
            "code"
        );
    });
});
