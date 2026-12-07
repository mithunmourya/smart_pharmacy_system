
"use strict";

// Never log raw error messages, stacks, causes,
// HTTP requests, credentials, or chat content.

const CATEGORY_BY_NAME = Object.freeze({
    Error: "application",
    TypeError: "application",
    RangeError: "application",
    ReferenceError: "application",
    SyntaxError: "application",
    MongoServerError: "database",
    MongoNetworkError: "database",
    MongoServerSelectionError: "database",
    MongoTimeoutError: "database",
    GeminiAdapterError: "ai_provider",
    AbortError: "timeout_or_cancel",
    TimeoutError: "timeout_or_cancel"
});

function safeErrorCategory(error) {
    try {
        const name = error?.name;

        return (
            typeof name === "string" &&
            Object.hasOwn(CATEGORY_BY_NAME, name)
        )
            ? CATEGORY_BY_NAME[name]
            : "unknown";

    } catch (_) {
        return "unknown";
    }
}

function logUnexpectedHttpError(error) {
    console.error(JSON.stringify({
        event: "HTTP_UNEXPECTED_ERROR",
        category: safeErrorCategory(error),
        httpStatus: 500
    }));
}

module.exports = {
    safeErrorCategory,
    logUnexpectedHttpError
};
