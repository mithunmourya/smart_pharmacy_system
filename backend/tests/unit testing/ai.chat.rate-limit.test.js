
"use strict";

jest.mock("../../config/mongo", () => ({
    getMongoDB: jest.fn(() => {
        throw new Error(
            "The unit test must not open a real MongoDB connection"
        );
    })
}));

const {
    createAiRateLimiter
} = require("../../ai/services/chat.rateLimit");

const CONVERSATION_A =
    "507f1f77bcf86cd799439011";

const CONVERSATION_B =
    "507f1f77bcf86cd799439012";

// ============================================================
// FAKE COLLECTION FOR UNIT TESTS ONLY
// ============================================================

function fakeCollection() {

    const buckets = new Map();

    const createIndex = jest.fn(
        async () => "chat_ai_rate_limit_ttl_idx"
    );

    const updateOne = jest.fn(
        async (filter, update, options) => {

            expect(options).toEqual({
                upsert: true
            });

            if (!buckets.has(filter._id)) {
                buckets.set(filter._id, {
                    _id: filter._id,
                    ...update.$setOnInsert,
                    requestKeys: []
                });
            }

            return {
                acknowledged: true
            };
        }
    );

    const findOneAndUpdate = jest.fn(
        async (filter, pipeline, options) => {

            expect(options.returnDocument)
                .toBe("after");

            const doc = buckets.get(filter._id);

            const requestKey =
                filter.$or[0].requestKeys;

            const limit =
                filter.$or[1].count.$lt;

            if (
                !doc.requestKeys.includes(requestKey) &&
                doc.count >= limit
            ) {
                return null;
            }

            if (!doc.requestKeys.includes(requestKey)) {
                doc.requestKeys.push(requestKey);
                doc.count += 1;
            }

            return {
                ...doc,
                requestKeys: [...doc.requestKeys]
            };
        }
    );

    return {
        createIndex,
        updateOne,
        findOneAndUpdate,
        buckets
    };
}

// ============================================================
// REQUEST HELPERS
// ============================================================

function args(
    userId = 101,
    conversationId = CONVERSATION_A,
    clientRequestId = "request-1"
) {
    return {
        user: {
            userId,
            role: "Admin"
        },
        conversationId,
        clientRequestId
    };
}

function setup({
    limit = 3,
    time = "2026-11-11T12:00:10.000Z",
    collection = fakeCollection()
} = {}) {

    let current = new Date(time);

    const limiter = createAiRateLimiter({
        getCollection: () => collection,
        now: () => current,
        limit
    });

    return {
        limiter,
        collection,

        setTime: date => {
            current = new Date(date);
        }
    };
}

// ============================================================
// RATE LIMIT TESTS
// ============================================================

describe(
    "MongoDB-backed per-user AI message rate limiter",
    () => {

        test("admits requests up to the configured limit", async () => {
            const { limiter } = setup();

            for (let n = 1; n <= 3; n++) {
                const result = await limiter.reserve(
                    args(
                        101,
                        CONVERSATION_A,
                        `request-${n}`
                    )
                );

                expect(result.limit).toBe(3);

                expect(result.remaining)
                    .toBe(3 - n);
            }
        });

        test("rejects the next distinct request with 429 and retry seconds", async () => {
            const { limiter } = setup({
                limit: 1
            });

            await limiter.reserve(args());

            await expect(
                limiter.reserve(
                    args(
                        101,
                        CONVERSATION_A,
                        "request-2"
                    )
                )
            ).rejects.toMatchObject({
                name: "ChatServiceError",
                status: 429,
                code: "AI_RATE_LIMIT_EXCEEDED",
                retryAfterSeconds: 50
            });
        });

        test("idempotent request ID is not charged twice even when the bucket is full", async () => {
            const { limiter, collection } = setup({
                limit: 1
            });

            await limiter.reserve(args());

            const again =
                await limiter.reserve(args());

            expect(again.remaining).toBe(0);

            expect(
                [...collection.buckets.values()][0].count
            ).toBe(1);
        });

        test("same request ID in a different conversation is a separate request", async () => {
            const { limiter } = setup({
                limit: 1
            });

            await limiter.reserve(args());

            await expect(
                limiter.reserve(
                    args(
                        101,
                        CONVERSATION_B,
                        "request-1"
                    )
                )
            ).rejects.toMatchObject({
                status: 429
            });
        });

        test("different authenticated users have independent limits", async () => {
            const { limiter } = setup({
                limit: 1
            });

            await limiter.reserve(args(101));

            const result =
                await limiter.reserve(args(102));

            expect(result.remaining).toBe(0);
        });

        test("minute boundary starts a new bucket without waiting for TTL", async () => {
            const {
                limiter,
                setTime
            } = setup({
                limit: 1
            });

            await limiter.reserve(args());

            setTime("2026-11-11T12:01:00.000Z");

            const result = await limiter.reserve(
                args(
                    101,
                    CONVERSATION_A,
                    "new"
                )
            );

            expect(result.remaining).toBe(0);
        });

        test("20 concurrent different IDs permit only the quota", async () => {
            const { limiter } = setup({
                limit: 4
            });

            const settled = await Promise.allSettled(
                Array.from(
                    { length: 20 },
                    (_, n) =>
                        limiter.reserve(
                            args(
                                101,
                                CONVERSATION_A,
                                `parallel-${n}`
                            )
                        )
                )
            );

            expect(
                settled.filter(
                    item => item.status === "fulfilled"
                )
            ).toHaveLength(4);

            expect(
                settled.filter(
                    item => item.status === "rejected"
                )
            ).toHaveLength(16);

            expect(
                settled
                    .filter(
                        item => item.status === "rejected"
                    )
                    .every(
                        item =>
                            item.reason.code ===
                            "AI_RATE_LIMIT_EXCEEDED"
                    )
            ).toBe(true);
        });

        test("creates the TTL index only once for its limiter instance", async () => {
            const { limiter, collection } = setup();

            await limiter.reserve(args());

            await limiter.reserve(
                args(
                    101,
                    CONVERSATION_A,
                    "request-2"
                )
            );

            expect(
                collection.createIndex
            ).toHaveBeenCalledTimes(1);

            expect(
                collection.createIndex
            ).toHaveBeenCalledWith(
                {
                    expiresAt: 1
                },
                {
                    name: "chat_ai_rate_limit_ttl_idx",
                    expireAfterSeconds: 0
                }
            );
        });

        test("does not store raw request IDs in MongoDB", async () => {
            const { limiter, collection } = setup();

            await limiter.reserve(args());

            const doc =
                [...collection.buckets.values()][0];

            expect(
                doc.requestKeys[0]
            ).toMatch(/^[a-f0-9]{64}$/);

            expect(
                JSON.stringify(doc)
            ).not.toContain("request-1");
        });

        test("database errors fail closed with a safe 503", async () => {
            const collection = fakeCollection();

            collection.findOneAndUpdate
                .mockRejectedValue(
                    new Error(
                        "private connection string"
                    )
                );

            const { limiter } = setup({
                collection
            });

            await expect(
                limiter.reserve(args())
            ).rejects.toMatchObject({
                status: 503,
                code: "AI_RATE_LIMIT_UNAVAILABLE",
                message:
                    "AI messaging is temporarily unavailable"
            });
        });

        test("does not query MongoDB for unauthenticated users", async () => {
            const { limiter, collection } = setup();

            await expect(
                limiter.reserve({
                    ...args(),
                    user: null
                })
            ).rejects.toMatchObject({
                status: 401,
                code: "AUTH_REQUIRED"
            });

            expect(
                collection.createIndex
            ).not.toHaveBeenCalled();
        });

        test("rejects malformed inputs before calling MongoDB", async () => {
            const { limiter, collection } = setup();

            await expect(
                limiter.reserve({
                    ...args(),
                    conversationId: "invalid"
                })
            ).rejects.toMatchObject({
                status: 400
            });

            expect(
                collection.createIndex
            ).not.toHaveBeenCalled();
        });

        test("invalid configuration is rejected", () => {
            expect(
                () => createAiRateLimiter({
                    limit: 0
                })
            ).toThrow();

            expect(
                () => createAiRateLimiter({
                    limit: 61
                })
            ).toThrow();
        });
    }
);
