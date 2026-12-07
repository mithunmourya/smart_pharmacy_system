
"use strict";

const {
    serverError
} = require("../utils/response");

const {
    logUnexpectedHttpError
} = require("../utils/safeErrorLog");

// ============================================================
// SMART PHARMACY - GLOBAL ERROR MIDDLEWARE
//
// Supports:
// - Existing pharmacy error handling
// - ChatServiceError
// - ChatAiError
// - AI rate-limit HTTP 429
// - Retry-After response header
//
// Unsupported chatbot statuses return generic HTTP 500.
// ============================================================

// Only explicitly supported chatbot HTTP statuses.
const CHAT_ERROR_STATUSES = new Set([
    400,
    401,
    403,
    404,
    409,
    422,
    429,
    503
]);

const errorMiddleware = (err, req, res, next) => {

    // ========================================================
    // 1. VALIDATE RECOGNIZED CHAT ERRORS
    // ========================================================

    const recognizedChatError =
        (
            err?.name === "ChatServiceError" ||
            err?.name === "ChatAiError"
        ) &&

        CHAT_ERROR_STATUSES.has(err.status) &&

        typeof err.code === "string" &&

        /^[A-Z][A-Z0-9_]{1,79}$/.test(err.code) &&

        typeof err.message === "string";

    // ========================================================
    // 2. HANDLE RECOGNIZED CHAT ERRORS
    // ========================================================

    if (recognizedChatError) {

        // ====================================================
        // RATE LIMIT: RETRY-AFTER HEADER
        // ====================================================

        if (
            err.status === 429 &&

            err.code === "AI_RATE_LIMIT_EXCEEDED" &&

            Number.isSafeInteger(
                err.retryAfterSeconds
            ) &&

            err.retryAfterSeconds >= 1 &&
            err.retryAfterSeconds <= 60
        ) {
            res.setHeader(
                "Retry-After",
                String(err.retryAfterSeconds)
            );
        }

        // ====================================================
        // STANDARDIZED CHAT ERROR RESPONSE
        // ====================================================

        return res.status(err.status).json({
            status: err.status,
            success: false,
            message: err.message,
            data: {
                code: err.code
            }
        });
    }

    // ========================================================
    // 3. UNEXPECTED OR UNSUPPORTED ERRORS
    //
    // Examples:
    // - Unsupported HTTP 418
    // - Invalid error code
    // - Unknown error type
    //
    // Preserve the existing generic HTTP 500 behavior.
    // ========================================================

    logUnexpectedHttpError(err);

    const response = serverError(
        "Internal Server Error."
    );

    return res
        .status(response.status)
        .json(response);
};

module.exports = errorMiddleware;
