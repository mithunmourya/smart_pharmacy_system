
"use strict";

const {
    logUnexpectedHttpError,
    safeErrorCategory
} = require("../../utils/safeErrorLog");

const errorMiddleware = require(
    "../../middleware/error.middleware"
);

// ============================================================
// MOCK HTTP RESPONSE
// ============================================================

function response() {
    return {
        statusCode: 200,
        headers: {},
        body: null,

        setHeader(name, value) {
            this.headers[name.toLowerCase()] = value;
            return this;
        },

        status(value) {
            this.statusCode = value;
            return this;
        },

        json(value) {
            this.body = value;
            return this;
        }
    };
}

// ============================================================
// SECURITY TESTS
// ============================================================

describe("Safe backend HTTP error logging", () => {

    let log;

    beforeEach(() => {
        log = jest.spyOn(
            console,
            "error"
        ).mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    // ========================================================
    // TEST 1 - NO SECRET MATERIAL IN LOGS
    // ========================================================

    test(
        "logs no exception message, stack, cause or credential material",
        () => {

            const secret =
                "mongodb+srv://user:PRIVATE_PASSWORD@example.net/db";

            const error = new Error(
                `Database failed: ${secret}`
            );

            error.stack = `Sensitive stack: ${secret}`;

            error.cause = {
                token: "PRIVATE_JWT",
                apiKey: "PRIVATE_API_KEY"
            };

            logUnexpectedHttpError(error);

            expect(log).toHaveBeenCalledTimes(1);

            const serialized = JSON.stringify(
                log.mock.calls
            );

            expect(serialized)
                .not.toContain("PRIVATE_PASSWORD");

            expect(serialized)
                .not.toContain("PRIVATE_JWT");

            expect(serialized)
                .not.toContain("PRIVATE_API_KEY");

            expect(serialized)
                .not.toContain("Sensitive stack");

            expect(
                JSON.parse(log.mock.calls[0][0])
            ).toEqual({
                event: "HTTP_UNEXPECTED_ERROR",
                category: "application",
                httpStatus: 500
            });
        }
    );

    // ========================================================
    // TEST 2 - MONGODB ERROR CLASSIFICATION
    // ========================================================

    test(
        "classifies known MongoDB errors without including their details",
        () => {

            const error = new Error(
                "Conversation includes confidential content"
            );

            error.name = "MongoServerSelectionError";

            expect(
                safeErrorCategory(error)
            ).toBe("database");

            logUnexpectedHttpError(error);

            expect(
                log.mock.calls[0][0]
            ).toContain('"category":"database"');

            expect(
                log.mock.calls[0][0]
            ).not.toContain("confidential");
        }
    );

    // ========================================================
    // TEST 3 - UNKNOWN ERROR NAME PROTECTION
    // ========================================================

    test(
        "unrecognized error names cannot be reflected in logs",
        () => {

            const error = new Error(
                "Private message text"
            );

            error.name = "SECRET_SENSITIVE_NAME";

            logUnexpectedHttpError(error);

            expect(
                log.mock.calls[0][0]
            ).toContain('"category":"unknown"');

            expect(
                log.mock.calls[0][0]
            ).not.toContain("SECRET_SENSITIVE_NAME");
        }
    );

    // ========================================================
    // TEST 4 - MALFORMED ERROR OBJECT
    // ========================================================

    test(
        "a throwing error-name getter does not break error logging",
        () => {

            const error = Object.create(null, {
                name: {
                    get() {
                        throw new Error("PRIVATE_NAME");
                    }
                }
            });

            expect(
                () => logUnexpectedHttpError(error)
            ).not.toThrow();

            expect(
                log.mock.calls[0][0]
            ).toContain('"category":"unknown"');
        }
    );

    // ========================================================
    // TEST 5 - UNEXPECTED HTTP ERROR
    // ========================================================

    test(
        "unknown HTTP errors return generic 500 without leaking secrets",
        () => {

            const error = new Error(
                "gemini-api-key=PRIVATE_API_KEY"
            );

            const res = response();

            errorMiddleware(
                error,
                {},
                res,
                jest.fn()
            );

            expect(res.statusCode).toBe(500);

            expect(res.body).toEqual({
                status: 500,
                success: false,
                message: "Internal Server Error.",
                data: null
            });

            expect(
                JSON.stringify(res.body)
            ).not.toContain("PRIVATE_API_KEY");

            expect(
                JSON.stringify(log.mock.calls)
            ).not.toContain("PRIVATE_API_KEY");
        }
    );

    // ========================================================
    // TEST 6 - UNSUPPORTED CHAT ERROR STATUS
    // ========================================================

    test(
        "unsupported ChatServiceError status 418 remains generic 500",
        () => {

            const error = Object.assign(
                new Error("private text"),
                {
                    name: "ChatServiceError",
                    status: 418,
                    code: "UNSUPPORTED_STATUS"
                }
            );

            const res = response();

            errorMiddleware(
                error,
                {},
                res,
                jest.fn()
            );

            expect(res.statusCode).toBe(500);

            expect(res.body.message)
                .toBe("Internal Server Error.");

            expect(log)
                .toHaveBeenCalledTimes(1);
        }
    );

    // ========================================================
    // TEST 7 - RATE LIMIT RESPONSE
    // ========================================================

    test(
        "trusted AI 429 preserves Retry-After and standard response",
        () => {

            const error = Object.assign(
                new Error("Too many AI messages"),
                {
                    name: "ChatServiceError",
                    status: 429,
                    code: "AI_RATE_LIMIT_EXCEEDED",
                    retryAfterSeconds: 19
                }
            );

            const res = response();

            errorMiddleware(
                error,
                {},
                res,
                jest.fn()
            );

            expect(res.statusCode).toBe(429);

            expect(
                res.headers["retry-after"]
            ).toBe("19");

            expect(res.body).toEqual({
                status: 429,
                success: false,
                message: "Too many AI messages",
                data: {
                    code: "AI_RATE_LIMIT_EXCEEDED"
                }
            });

            expect(log)
                .not.toHaveBeenCalled();
        }
    );
});
