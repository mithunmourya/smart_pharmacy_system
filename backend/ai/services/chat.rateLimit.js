
"use strict";

const { createHash } = require("node:crypto");
const { getMongoDB } = require("../../config/mongo");

const COLLECTION_NAME = "chat_ai_rate_limits";
const WINDOW_MS = 60 * 1000;
const RETAIN_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 6;

class ChatRateLimitError extends Error {
    constructor(status, code, message, retryAfterSeconds) {
        super(message);

        // Recognized by existing chatbot error middleware.
        this.name = "ChatServiceError";
        this.status = status;
        this.code = code;

        if (retryAfterSeconds !== undefined) {
            this.retryAfterSeconds = retryAfterSeconds;
        }
    }
}

function readLimit(
    value = process.env.CHAT_AI_REQUESTS_PER_MINUTE
) {
    if (value === undefined || value === "") {
        return DEFAULT_LIMIT;
    }

    const parsed = Number(value);

    if (
        !Number.isSafeInteger(parsed) ||
        parsed < 1 ||
        parsed > 60
    ) {
        throw new Error(
            "CHAT_AI_REQUESTS_PER_MINUTE must be an integer from 1 to 60"
        );
    }

    return parsed;
}

// ============================================================
// MONGODB-BACKED RATE LIMITER
// ============================================================

function createAiRateLimiter({
    getCollection = () =>
        getMongoDB().collection(COLLECTION_NAME),

    now = () => new Date(),

    limit = readLimit()
} = {}) {

    if (
        typeof getCollection !== "function" ||
        typeof now !== "function" ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 60
    ) {
        throw new Error(
            "Invalid AI rate limiter configuration"
        );
    }

    let indexPromise = null;

    // ========================================================
    // CREATE TTL INDEX ONCE PER PROCESS
    // ========================================================

    function ensureIndex() {
        if (indexPromise === null) {
            indexPromise = Promise.resolve()
                .then(() =>
                    getCollection().createIndex(
                        { expiresAt: 1 },
                        {
                            name: "chat_ai_rate_limit_ttl_idx",
                            expireAfterSeconds: 0
                        }
                    )
                )
                .catch(error => {
                    indexPromise = null;
                    throw error;
                });
        }

        return indexPromise;
    }

    // ========================================================
    // RESERVE ONE NEW AI REQUEST SLOT
    // ========================================================

    async function reserve({
        user,
        conversationId,
        clientRequestId
    } = {}) {

        // ====================================================
        // 1. VALIDATE AUTHENTICATED IDENTITY
        // ====================================================

        if (
            !Number.isSafeInteger(user?.userId) ||
            user.userId <= 0
        ) {
            throw new ChatRateLimitError(
                401,
                "AUTH_REQUIRED",
                "Authentication is required"
            );
        }

        // ====================================================
        // 2. VALIDATE REQUEST IDENTITY
        // ====================================================

        if (
            typeof conversationId !== "string" ||
            !/^[a-f0-9]{24}$/i.test(conversationId) ||
            typeof clientRequestId !== "string" ||
            !clientRequestId.trim() ||
            clientRequestId.trim().length > 128
        ) {
            throw new ChatRateLimitError(
                400,
                "INVALID_AI_RATE_LIMIT_INPUT",
                "Invalid chat request"
            );
        }

        const time = now();

        if (
            !(time instanceof Date) ||
            Number.isNaN(time.getTime())
        ) {
            throw new Error(
                "Invalid rate limit clock"
            );
        }

        // ====================================================
        // 3. CALCULATE CURRENT ONE-MINUTE WINDOW
        // ====================================================

        const bucketStart =
            Math.floor(time.getTime() / WINDOW_MS) *
            WINDOW_MS;

        const windowEnd = bucketStart + WINDOW_MS;

        const retryAfterSeconds = Math.max(
            1,
            Math.ceil(
                (windowEnd - time.getTime()) / 1000
            )
        );

        const bucketId =
            `${user.userId}:${bucketStart}`;

        // Avoid storing raw clientRequestId values.
        const requestKey = createHash("sha256")
            .update(
                `${conversationId.toLowerCase()}\u0000${clientRequestId.trim()}`
            )
            .digest("hex");

        try {

            await ensureIndex();

            const collection = getCollection();

            // =================================================
            // 4. INITIALIZE ONE BUCKET PER USER / MINUTE
            // =================================================

            try {
                await collection.updateOne(
                    {
                        _id: bucketId
                    },
                    {
                        $setOnInsert: {
                            userId: user.userId,
                            windowStart:
                                new Date(bucketStart),

                            expiresAt:
                                new Date(
                                    windowEnd + RETAIN_MS
                                ),

                            count: 0,
                            requestKeys: []
                        }
                    },
                    {
                        upsert: true
                    }
                );
            } catch (error) {

                // A concurrent backend instance may
                // already have created this bucket.
                if (error?.code !== 11000) {
                    throw error;
                }
            }

            // =================================================
            // 5. ATOMICALLY CHECK AND INCREMENT
            //
            // Same conversation/request ID:
            //   Allowed without another increment.
            //
            // Different request ID:
            //   Allowed only while count is below limit.
            // =================================================

            const updated =
                await collection.findOneAndUpdate(
                    {
                        _id: bucketId,

                        $or: [
                            {
                                requestKeys: requestKey
                            },
                            {
                                count: {
                                    $lt: limit
                                }
                            }
                        ]
                    },
                    [
                        {
                            $set: {
                                count: {
                                    $cond: [
                                        {
                                            $in: [
                                                requestKey,
                                                "$requestKeys"
                                            ]
                                        },
                                        "$count",
                                        {
                                            $add: [
                                                "$count",
                                                1
                                            ]
                                        }
                                    ]
                                },

                                requestKeys: {
                                    $setUnion: [
                                        "$requestKeys",
                                        [requestKey]
                                    ]
                                }
                            }
                        }
                    ],
                    {
                        returnDocument: "after"
                    }
                );

            // Support MongoDB driver response formats.
            const document =
                updated &&
                Object.hasOwn(updated, "value")
                    ? updated.value
                    : updated;

            // =================================================
            // 6. RATE LIMIT EXCEEDED
            // =================================================

            if (document === null) {
                throw new ChatRateLimitError(
                    429,
                    "AI_RATE_LIMIT_EXCEEDED",
                    "Too many AI messages. Please try again shortly.",
                    retryAfterSeconds
                );
            }

            if (
                !document ||
                !Number.isSafeInteger(document.count) ||
                document.count < 1 ||
                document.count > limit
            ) {
                throw new Error(
                    "Invalid AI rate limit state"
                );
            }

            // =================================================
            // 7. RETURN ADMISSION RESULT
            // =================================================

            return {
                limit,
                remaining: limit - document.count,
                retryAfterSeconds
            };

        } catch (error) {

            if (error instanceof ChatRateLimitError) {
                throw error;
            }

            // Fail closed if MongoDB cannot enforce limits.
            // Do not reveal database or connection details.
            throw new ChatRateLimitError(
                503,
                "AI_RATE_LIMIT_UNAVAILABLE",
                "AI messaging is temporarily unavailable"
            );
        }
    }

    return Object.freeze({
        reserve
    });
}

// ============================================================
// ONE SHARED LIMITER PER NODE.JS PROCESS
//
// Actual counters live in MongoDB, not process memory.
// ============================================================

const sharedLimiter = createAiRateLimiter();

module.exports = {
    ChatRateLimitError,
    createAiRateLimiter,

    reserveAiMessage: args =>
        sharedLimiter.reserve(args)
};
