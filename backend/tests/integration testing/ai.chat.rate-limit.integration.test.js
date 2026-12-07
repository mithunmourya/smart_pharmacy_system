
"use strict";

// ============================================================
// PHASE 4 - AI RATE LIMIT / REAL MONGODB INTEGRATION
//
// Real: Express, JWT, SQL test users, MongoDB, chat service,
//       rate limiter, and AI orchestration.
// Mocked: only the Gemini runtime (no external AI requests).
//
// Safe databases:
//   smart_pharmacy_test    (SQL)
//   smart_pharmacy_ai_test (local MongoDB)
// ============================================================

jest.mock("../../ai/services/gemini.runtime", () => ({
    getGeminiRuntime: jest.fn()
}));

const bcrypt = require("bcrypt");
const request = require("supertest");
const { ObjectId } = require("mongodb");

const sql = require("../../config/db");
const app = require("../../app");

const {
    connectMongoDB,
    closeMongoDB
} = require("../../config/mongo");

const chatModel = require("../../models/chat.model");
const messageModel = require("../../models/chatMessage.model");

const rateLimitService = require(
    "../../ai/services/chat.rateLimit"
);

const {
    getGeminiRuntime
} = require("../../ai/services/gemini.runtime");

jest.setTimeout(90000);

// ============================================================
// INTEGRATION TEST SUITE
// ============================================================

describe("AI message rate limiting - real MongoDB and HTTP", () => {

    const SQL_DB = "smart_pharmacy_test";
    const MONGO_DB = "smart_pharmacy_ai_test";
    const PASSWORD = "Test@123";

    const runId = `${process.pid}-${Date.now()}`;

    const users = [];

    const fakeGenerate = jest.fn();

    const originalReserve =
        rateLimitService.reserveAiMessage;

    // Stable test clock prevents UTC minute rollover
    // from affecting test results.
    //
    // All MongoDB operations remain real.

    const fixedNow = new Date(
        Math.floor(Date.now() / 60000) * 60000 + 10000
    );

    const testLimiter =
        rateLimitService.createAiRateLimiter({
            limit: 6,
            now: () => fixedNow
        });

    let mongo;
    let sqlVerified = false;
    let mongoVerified = false;

    let admin;
    let customer;
    let pharmacist;

    // ========================================================
    // HELPERS
    // ========================================================

    const headers = user => ({
        Authorization: `Bearer ${user.token}`
    });

    const conversations = () =>
        mongo.collection("chat_conversations");

    const messages = () =>
        mongo.collection("chat_messages");

    const buckets = () =>
        mongo.collection("chat_ai_rate_limits");

    // ========================================================
    // CREATE TEMPORARY TEST USER
    // ========================================================

    async function createUser(label, role) {

        const email =
            `jest-ai-ratelimit-${runId}-${label}@test.com`;

        const passwordHash = await bcrypt.hash(
            PASSWORD,
            10
        );

        const [insert] = await sql.execute(
            `INSERT INTO users
             (name, email, password_hash, role)
             VALUES (?, ?, ?, ?)`,
            [
                `Rate Limit ${label}`,
                email,
                passwordHash,
                role
            ]
        );

        const user = {
            id: Number(insert.insertId),
            email,
            role
        };

        users.push(user);

        const login = await request(app)
            .post("/users/login")
            .send({
                email,
                password: PASSWORD
            });

        expect(login.status).toBe(200);

        expect(login.body.data.token)
            .toEqual(expect.any(String));

        user.token = login.body.data.token;

        return user;
    }

    // ========================================================
    // CREATE ADMIN CONVERSATION
    // ========================================================

    async function createAdminConversation() {

        const created = await request(app)
            .post("/chat/admin/conversations")
            .set(headers(admin))
            .send({
                title: "AI rate-limit integration"
            });

        expect(created.status).toBe(201);

        return created.body.data.conversation.id;
    }

    // ========================================================
    // OPEN DAILY SESSION
    // ========================================================

    async function openDailyConversation(user) {

        const opened = await request(app)
            .post("/chat/daily/session")
            .set(headers(user))
            .send({});

        expect([200, 201])
            .toContain(opened.status);

        return opened.body.data.conversation.id;
    }

    // ========================================================
    // SEND ADMIN AI MESSAGE
    // ========================================================

    function sendAdmin(
        id,
        n,
        requestId = `admin-${n}-${runId}`
    ) {

        return request(app)
            .post(
                `/chat/admin/conversations/${id}/messages`
            )
            .set(headers(admin))
            .send({
                content: `AI rate-limit question ${n}`,
                clientRequestId: requestId
            });
    }

    // ========================================================
    // CLEAN ONLY THE TEST'S OWN RECORDS
    // ========================================================

    async function cleanOwnRecords() {

        if (
            !mongoVerified ||
            users.length === 0
        ) {
            return;
        }

        const userIds = users.map(
            user => user.id
        );

        const ownChats = await conversations()
            .find(
                {
                    userId: {
                        $in: userIds
                    }
                },
                {
                    projection: {
                        _id: 1
                    }
                }
            )
            .toArray();

        const ids = ownChats.map(
            record => record._id
        );

        if (ids.length > 0) {

            await messages().deleteMany({
                conversationId: {
                    $in: ids
                }
            });

            await conversations().deleteMany({
                _id: {
                    $in: ids
                },
                userId: {
                    $in: userIds
                }
            });
        }

        // Clear only this suite's rate-limit counters.
        // Do not drop the collection.

        await buckets().deleteMany({
            userId: {
                $in: userIds
            }
        });
    }

    // ========================================================
    // VERIFY ISOLATED TEST DATABASES BEFORE WRITES
    // ========================================================

    beforeAll(async () => {

        if (
            process.env.NODE_ENV !== "test" ||
            process.env.DB_NAME !== SQL_DB ||
            process.env.MONGODB_DB_NAME !== MONGO_DB ||
            process.env.MONGODB_TEST_DB_NAME !== MONGO_DB ||
            !process.env.MONGODB_TEST_URI ||
            process.env.MONGODB_URI !==
                process.env.MONGODB_TEST_URI
        ) {
            throw new Error(
                "Unsafe rate-limit test database configuration"
            );
        }

        const uri = new URL(
            process.env.MONGODB_TEST_URI
        );

        if (
            uri.protocol !== "mongodb:" ||
            ![
                "127.0.0.1",
                "localhost"
            ].includes(uri.hostname) ||
            uri.port !== "27017" ||
            uri.pathname !== `/${MONGO_DB}`
        ) {
            throw new Error(
                "Rate-limit integration requires local test MongoDB"
            );
        }

        // Verify actual SQL database.

        const [rows] = await sql.execute(
            "SELECT DATABASE() AS db_name"
        );

        if (rows[0]?.db_name !== SQL_DB) {
            throw new Error(
                "SQL connection is not the test database"
            );
        }

        sqlVerified = true;

        // Verify actual MongoDB database.

        mongo = await connectMongoDB();

        if (mongo.databaseName !== MONGO_DB) {
            throw new Error(
                "MongoDB connection is not the test database"
            );
        }

        mongoVerified = true;

        await chatModel.ensureChatConversationIndexes();
        await messageModel.ensureChatMessageIndexes();

        // Inject the fixed test clock while retaining
        // the real MongoDB rate-limit implementation.

        rateLimitService.reserveAiMessage =
            args => testLimiter.reserve(args);

        // Mock only external Gemini generation.
        // Actual AI orchestration is still used.

        getGeminiRuntime.mockReturnValue({
            generate: fakeGenerate
        });

        admin = await createUser(
            "admin",
            "Admin"
        );

        customer = await createUser(
            "customer",
            "Customer"
        );

        pharmacist = await createUser(
            "pharmacist",
            "Pharmacist"
        );

    }, 90000);

    // ========================================================
    // SET FAKE GEMINI RESPONSE
    // ========================================================

    beforeEach(() => {

        fakeGenerate.mockReset();

        fakeGenerate.mockResolvedValue({
            text: "Mocked Gemini reply for rate-limit integration",
            slot: 1
        });
    });

    afterEach(async () => {
        await cleanOwnRecords();
    });

    // ========================================================
    // CLEANUP TEST USERS AND DATABASE CONNECTIONS
    // ========================================================

    afterAll(async () => {

        rateLimitService.reserveAiMessage =
            originalReserve;

        try {

            await cleanOwnRecords();

        } finally {

            try {

                if (sqlVerified) {

                    for (const user of users) {

                        await sql.execute(
                            `DELETE FROM users
                             WHERE user_id = ?
                             AND email = ?`,
                            [
                                user.id,
                                user.email
                            ]
                        );
                    }
                }

            } finally {

                try {

                    if (mongoVerified) {
                        await closeMongoDB();
                    }

                } finally {

                    if (sqlVerified) {
                        await sql.end();
                    }
                }
            }
        }

    }, 90000);

    // ========================================================
    // TEST 1
    //
    // SIX MESSAGES SUCCEED, SEVENTH IS REJECTED
    // ========================================================

    test(
        "six messages succeed; seventh gets 429 and Retry-After",
        async () => {

            const id = await createAdminConversation();

            for (let n = 1; n <= 6; n += 1) {

                const response = await sendAdmin(
                    id,
                    n
                );

                expect(response.status).toBe(201);

                expect(response.body.data.state)
                    .toBe("completed");
            }

            expect(fakeGenerate)
                .toHaveBeenCalledTimes(6);

            const denied = await sendAdmin(
                id,
                7
            );

            expect(denied.status).toBe(429);

            expect(denied.body.data.code)
                .toBe("AI_RATE_LIMIT_EXCEEDED");

            expect(
                Number(denied.headers["retry-after"])
            ).toBeGreaterThanOrEqual(1);

            expect(
                Number(denied.headers["retry-after"])
            ).toBeLessThanOrEqual(60);

            // No seventh Gemini execution.
            expect(fakeGenerate)
                .toHaveBeenCalledTimes(6);

            // Exactly six questions + six answers.
            expect(
                await messages().countDocuments({
                    conversationId: new ObjectId(id)
                })
            ).toBe(12);

            const bucket = await buckets().findOne({
                userId: admin.id
            });

            expect(bucket.count).toBe(6);

            expect(bucket.requestKeys)
                .toHaveLength(6);

            expect(
                bucket.requestKeys.every(
                    key => /^[a-f0-9]{64}$/.test(key)
                )
            ).toBe(true);

            // Rate limiting must not block
            // normal read-only chat operations.

            const list = await request(app)
                .get("/chat/admin/conversations")
                .set(headers(admin));

            expect(list.status).toBe(200);
        }
    );

    // ========================================================
    // TEST 2
    //
    // IDEMPOTENT RETRIES MUST NOT CONSUME EXTRA SLOTS
    // ========================================================

    test(
        "idempotent retry remains 200 without another model call",
        async () => {

            const id = await createAdminConversation();

            const first = await sendAdmin(
                id,
                1
            );

            expect(first.status).toBe(201);

            for (let n = 2; n <= 6; n += 1) {

                expect(
                    (await sendAdmin(id, n)).status
                ).toBe(201);
            }

            const retry = await sendAdmin(
                id,
                1
            );

            expect(retry.status).toBe(200);

            expect(
                retry.body.data.assistantMessage.id
            ).toBe(
                first.body.data.assistantMessage.id
            );

            expect(fakeGenerate)
                .toHaveBeenCalledTimes(6);

            expect(
                await messages().countDocuments({
                    conversationId: new ObjectId(id)
                })
            ).toBe(12);

            const bucket = await buckets().findOne({
                userId: admin.id
            });

            expect(bucket.count).toBe(6);
        }
    );

    // ========================================================
    // TEST 3
    //
    // ADMIN LIMIT MUST NOT BLOCK CUSTOMER OR PHARMACIST
    // ========================================================

    test(
        "Admin exhaustion does not block Customer or Pharmacist",
        async () => {

            const adminId =
                await createAdminConversation();

            for (let n = 1; n <= 6; n += 1) {

                expect(
                    (await sendAdmin(adminId, n)).status
                ).toBe(201);
            }

            expect(
                (await sendAdmin(adminId, 7)).status
            ).toBe(429);

            for (const user of [
                customer,
                pharmacist
            ]) {

                const id =
                    await openDailyConversation(user);

                const response = await request(app)
                    .post(
                        `/chat/daily/session/${id}/messages`
                    )
                    .set(headers(user))
                    .send({
                        content:
                            "How should medicines be stored safely?",

                        clientRequestId:
                            `daily-${user.id}-${runId}`
                    });

                expect(response.status).toBe(201);

                expect(response.body.data.state)
                    .toBe("completed");

                expect(
                    await messages().countDocuments({
                        conversationId:
                            new ObjectId(id)
                    })
                ).toBe(2);

                const bucket =
                    await buckets().findOne({
                        userId: user.id
                    });

                expect(bucket.count).toBe(1);
            }

            expect(fakeGenerate)
                .toHaveBeenCalledTimes(8);
        }
    );

    // ========================================================
    // TEST 4
    //
    // UNAUTHORIZED REQUESTS NEVER CONSUME QUOTA
    // ========================================================

    test(
        "missing JWT, wrong role, and foreign owner consume no slots",
        async () => {

            const id = await createAdminConversation();

            const url =
                `/chat/admin/conversations/${id}/messages`;

            const body = {
                content: "Unauthorized request",
                clientRequestId:
                    `unauthorized-${runId}`
            };

            // Missing JWT.
            const withoutJwt = await request(app)
                .post(url)
                .send(body);

            expect(withoutJwt.status).toBe(401);

            // Customer calling an Admin route.
            const wrongRole = await request(app)
                .post(url)
                .set(headers(customer))
                .send(body);

            expect(wrongRole.status).toBe(403);

            // Another Admin accessing a foreign chat.
            const otherAdmin = await createUser(
                "other-admin",
                "Admin"
            );

            const foreignOwner = await request(app)
                .post(url)
                .set(headers(otherAdmin))
                .send(body);

            expect(foreignOwner.status).toBe(404);

            expect(fakeGenerate)
                .not.toHaveBeenCalled();

            expect(
                await buckets().countDocuments({
                    userId: {
                        $in: users.map(
                            user => user.id
                        )
                    }
                })
            ).toBe(0);

            expect(
                await messages().countDocuments({
                    conversationId: new ObjectId(id)
                })
            ).toBe(0);
        }
    );

    // ========================================================
    // TEST 5
    //
    // CONCURRENT REQUESTS ACROSS TWO LIMITER INSTANCES
    //
    // Simulates two backend instances using the same
    // real MongoDB quota bucket.
    // ========================================================

    test(
        "20 concurrent reservations across two instances admit exactly six",
        async () => {

            const id = await createAdminConversation();

            const limiterA =
                rateLimitService.createAiRateLimiter({
                    limit: 6,
                    now: () => fixedNow
                });

            const limiterB =
                rateLimitService.createAiRateLimiter({
                    limit: 6,
                    now: () => fixedNow
                });

            const settled = await Promise.allSettled(
                Array.from(
                    {
                        length: 20
                    },
                    (_, n) => {

                        const limiter =
                            n % 2 === 0
                                ? limiterA
                                : limiterB;

                        return limiter.reserve({
                            user: {
                                userId: admin.id,
                                role: "Admin"
                            },

                            conversationId: id,

                            clientRequestId:
                                `parallel-${n}-${runId}`
                        });
                    }
                )
            );

            const accepted = settled.filter(
                item => item.status === "fulfilled"
            );

            const rejected = settled.filter(
                item => item.status === "rejected"
            );

            expect(accepted).toHaveLength(6);

            expect(rejected).toHaveLength(14);

            expect(
                rejected.every(
                    item =>
                        item.reason.status === 429 &&
                        item.reason.code ===
                            "AI_RATE_LIMIT_EXCEEDED"
                )
            ).toBe(true);

            const bucket = await buckets().findOne({
                userId: admin.id
            });

            expect(bucket.count).toBe(6);

            expect(bucket.requestKeys)
                .toHaveLength(6);

            // Only reservations were tested here.
            // No Gemini requests or chat messages.
            expect(fakeGenerate)
                .not.toHaveBeenCalled();
        }
    );
});
