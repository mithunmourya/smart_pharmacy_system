
"use strict";

// ============================================================
// PHASE 4 - AI CHAT API INTEGRATION TESTS
//
// Real:
// - Express
// - JWT authentication
// - SQL test database
// - MongoDB test database
// - Chat service and AI orchestrator
//
// Mocked:
// - Gemini generation
// ============================================================

jest.mock("../../ai/services/chat.runtime", () => ({
    getChatOrchestrator: jest.fn()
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

const chatService = require("../../services/chat.service");

const {
    createChatOrchestrator
} = require("../../ai/services/chat.orchestrator");

const {
    getChatOrchestrator
} = require("../../ai/services/chat.runtime");

jest.setTimeout(90000);

// ============================================================
// TEST SUITE
// ============================================================

describe("Phase 4 AI Chat API Integration - Mocked Gemini", () => {

    const SQL_DB = "smart_pharmacy_test";
    const MONGO_DB = "smart_pharmacy_ai_test";

    const runId = `${process.pid}-${Date.now()}`;
    const password = "Test@123";

    const testUsers = [];

    let mongo;
    let sqlVerified = false;
    let mongoVerified = false;

    let adminA;
    let adminB;
    let pharmacist;
    let customer;
    let customerB;

    // Fake Gemini generation only.
    const fakeGenerate = jest.fn();

    let nextRequestNumber = 0;

    // ========================================================
    // HELPERS
    // ========================================================

    const auth = user => ({
        Authorization: `Bearer ${user.token}`
    });

    const adminPath = id =>
        `/chat/admin/conversations/${id}/messages`;

    const dailyPath = id =>
        `/chat/daily/session/${id}/messages`;

    const requestId = () =>
        `integration-${runId}-${++nextRequestNumber}`;

    const sendBody = (content, id = requestId()) => ({
        content,
        clientRequestId: id
    });

    function generateError(code, status) {
        return Object.assign(
            new Error("Hidden simulated provider failure"),
            {
                name: "GeminiKeyManagerError",
                code,
                status
            }
        );
    }

    function deferred() {
        let resolve;

        const promise = new Promise(done => {
            resolve = done;
        });

        return {
            promise,
            resolve
        };
    }

    // ========================================================
    // CREATE SQL TEST USERS WITH REAL JWT LOGIN
    // ========================================================

    async function createUser(label, role) {

        const email =
            `jest-phase4-${runId}-${label}@test.com`;

        const hash = await bcrypt.hash(
            password,
            10
        );

        const [result] = await sql.execute(
            `INSERT INTO users
             (name, email, password_hash, role)
             VALUES (?, ?, ?, ?)`,
            [
                `Jest Phase4 ${label}`,
                email,
                hash,
                role
            ]
        );

        const user = {
            id: Number(result.insertId),
            email,
            role
        };

        testUsers.push(user);

        const login = await request(app)
            .post("/users/login")
            .send({ email, password });

        expect(login.status).toBe(200);

        user.token = login.body.data.token;

        expect(user.token).toEqual(
            expect.any(String)
        );

        return user;
    }

    // ========================================================
    // CREATE REAL ADMIN CONVERSATION
    // ========================================================

    async function adminChat(user = adminA) {

        const response = await request(app)
            .post("/chat/admin/conversations")
            .set(auth(user))
            .send({
                title: "Phase 4 AI Integration"
            });

        expect(response.status).toBe(201);

        return response.body.data.conversation.id;
    }

    // ========================================================
    // CREATE REAL DAILY CONVERSATION
    // ========================================================

    async function dailyChat(user = customer) {

        const response = await request(app)
            .post("/chat/daily/session")
            .set(auth(user))
            .send({});

        expect([200, 201]).toContain(response.status);

        return response.body.data.conversation.id;
    }

    // ========================================================
    // READ ACTUAL SAVED MONGODB MESSAGES
    // ========================================================

    async function storedMessages(id) {

        return mongo.collection("chat_messages")
            .find({
                conversationId: new ObjectId(id)
            })
            .sort({
                sequence: 1
            })
            .toArray();
    }

    // ========================================================
    // SAFE TEST DATA CLEANUP
    // ========================================================

    async function cleanOwnMongo() {

        if (
            !mongoVerified ||
            testUsers.length === 0
        ) {
            return;
        }

        const userIds = testUsers.map(
            user => user.id
        );

        const owned = await mongo
            .collection("chat_conversations")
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

        const ids = owned.map(
            item => item._id
        );

        if (ids.length === 0) {
            return;
        }

        await mongo.collection("chat_messages")
            .deleteMany({
                conversationId: {
                    $in: ids
                }
            });

        await mongo.collection("chat_conversations")
            .deleteMany({
                _id: {
                    $in: ids
                },
                userId: {
                    $in: userIds
                }
            });
    }

    // ========================================================
    // DATABASE ISOLATION AND SETUP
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
                "Unsafe Phase 4 integration-test database configuration"
            );
        }

        const uri = new URL(
            process.env.MONGODB_TEST_URI
        );

        if (
            uri.protocol !== "mongodb:" ||
            uri.hostname !== "127.0.0.1" ||
            uri.port !== "27017" ||
            uri.pathname !== `/${MONGO_DB}`
        ) {
            throw new Error(
                "Phase 4 tests require isolated local MongoDB"
            );
        }

        const [rows] = await sql.execute(
            "SELECT DATABASE() AS db_name"
        );

        if (rows[0]?.db_name !== SQL_DB) {
            throw new Error(
                "SQL connection is not using the test database"
            );
        }

        sqlVerified = true;

        mongo = await connectMongoDB();

        if (mongo.databaseName !== MONGO_DB) {
            throw new Error(
                "MongoDB connection is not using the test database"
            );
        }

        mongoVerified = true;

        await chatModel.ensureChatConversationIndexes();
        await messageModel.ensureChatMessageIndexes();

        // Real orchestrator and real chat service.
        // Replace ONLY the external Gemini generator.
        getChatOrchestrator.mockReturnValue(
            createChatOrchestrator({
                chatService,
                keyManager: {
                    generate: fakeGenerate
                }
            })
        );

        adminA = await createUser("admin-a", "Admin");
        adminB = await createUser("admin-b", "Admin");

        pharmacist = await createUser(
            "pharmacist",
            "Pharmacist"
        );

        customer = await createUser(
            "customer-a",
            "Customer"
        );

        customerB = await createUser(
            "customer-b",
            "Customer"
        );

    }, 90000);

    // ========================================================
    // RESET THE FAKE GEMINI RESPONSE FOR EACH TEST
    // ========================================================

    beforeEach(() => {

        jest.clearAllMocks();

        fakeGenerate.mockReset();

        fakeGenerate.mockResolvedValue({
            text: "General guidance from fake Gemini",
            slot: 1
        });
    });

    afterEach(async () => {
        await cleanOwnMongo();
    });

    afterAll(async () => {

        try {
            await cleanOwnMongo();

        } finally {

            try {

                if (sqlVerified) {
                    for (const user of testUsers) {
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
                await closeMongoDB();

                if (sqlVerified) {
                    await sql.end();
                }
            }
        }

    }, 90000);

    // ========================================================
    // TEST 1 - ADMIN SUCCESSFUL AI RESPONSE
    // ========================================================

    test("Admin HTTP send creates exactly one saved question and answer", async () => {

        const id = await adminChat();

        const body = sendBody(
            "Explain inventory management"
        );

        const response = await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(body);

        expect(response.status).toBe(201);
        expect(response.body.success).toBe(true);

        expect(response.body.data.state)
            .toBe("completed");

        expect(
            response.body.data.assistantMessage.content
        ).toBe("General guidance from fake Gemini");

        const saved = await storedMessages(id);

        expect(saved).toHaveLength(2);

        expect(
            saved.map(item => item.sender)
        ).toEqual([
            "user",
            "assistant"
        ]);

        expect(
            saved.map(item => item.sequence)
        ).toEqual([1, 2]);

        expect(saved[0].requestStatus)
            .toBe("completed");

        expect(
            saved.every(
                item =>
                    item.clientRequestId ===
                    body.clientRequestId
            )
        ).toBe(true);

        expect(fakeGenerate)
            .toHaveBeenCalledTimes(1);

        expect(
            fakeGenerate.mock.calls[0][0][0].content
        ).toContain("role is Admin");
    });

    // ========================================================
    // TESTS 2-3 - DAILY CUSTOMER AND PHARMACIST
    // ========================================================

    test.each([
        ["Customer", () => customer],
        ["Pharmacist", () => pharmacist]
    ])(
        "%s daily send persists a response with the correct role prompt",
        async (role, getUser) => {

            const user = getUser();

            const id = await dailyChat(user);

            const response = await request(app)
                .post(dailyPath(id))
                .set(auth(user))
                .send(
                    sendBody(
                        "Explain general medicine safety"
                    )
                );

            expect(response.status).toBe(201);

            expect(
                await storedMessages(id)
            ).toHaveLength(2);

            expect(
                fakeGenerate.mock.calls[0][0][0].content
            ).toContain(`role is ${role}`);

            const conversation = await mongo
                .collection("chat_conversations")
                .findOne({
                    _id: new ObjectId(id)
                });

            const saved = await storedMessages(id);

            expect(
                saved.every(
                    item =>
                        item.expiresAt instanceof Date &&
                        item.expiresAt.getTime() ===
                        conversation.expiresAt.getTime()
                )
            ).toBe(true);
        }
    );

    // ========================================================
    // TEST 4 - CONVERSATION MEMORY
    // ========================================================

    test("second request receives chronological authorized context", async () => {

        const id = await adminChat();

        await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(
                sendBody("First question")
            );

        await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(
                sendBody("Follow-up question")
            );

        expect(fakeGenerate)
            .toHaveBeenCalledTimes(2);

        const secondInput =
            fakeGenerate.mock.calls[1][0];

        expect(
            secondInput.slice(1).map(
                message => message.content
            )
        ).toEqual([
            "First question",
            "General guidance from fake Gemini",
            "Follow-up question"
        ]);

        expect(
            secondInput.map(message => message.role)
        ).toEqual([
            "system",
            "user",
            "assistant",
            "user"
        ]);
    });

    // ========================================================
    // TEST 5 - COMPLETED REQUEST IDEMPOTENCY
    // ========================================================

    test("completed retry returns 200 and never creates duplicate messages", async () => {

        const id = await adminChat();

        const body = sendBody(
            "Same question"
        );

        const first = await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(body);

        const retry = await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(body);

        expect(first.status).toBe(201);
        expect(retry.status).toBe(200);

        expect(
            retry.body.data.assistantMessage.id
        ).toBe(
            first.body.data.assistantMessage.id
        );

        expect(fakeGenerate)
            .toHaveBeenCalledTimes(1);

        expect(
            await storedMessages(id)
        ).toHaveLength(2);
    });

    // ========================================================
    // TEST 6 - DUPLICATE REQUEST ID, DIFFERENT CONTENT
    // ========================================================

    test("reusing a request ID with different content returns 409", async () => {

        const id = await adminChat();

        const clientRequestId = requestId();

        await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(
                sendBody(
                    "First question",
                    clientRequestId
                )
            );

        const response = await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(
                sendBody(
                    "Different question",
                    clientRequestId
                )
            );

        expect(response.status).toBe(409);

        expect(response.body.data.code)
            .toBe("REQUEST_ID_CONFLICT");

        expect(fakeGenerate)
            .toHaveBeenCalledTimes(1);

        expect(
            await storedMessages(id)
        ).toHaveLength(2);
    });

    // ========================================================
    // TEST 7 - ACTIVE REQUEST CONCURRENCY
    // ========================================================

    test("same in-flight request returns 202; different request gets 409", async () => {

        const id = await adminChat();

        const entered = deferred();
        const gate = deferred();

        fakeGenerate.mockImplementation(() => {
            entered.resolve();
            return gate.promise;
        });

        const body = sendBody(
            "Slow question"
        );

        const firstPromise = request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(body)
            .then(response => response);

        await entered.promise;

        try {

            const duplicate = await request(app)
                .post(adminPath(id))
                .set(auth(adminA))
                .send(body);

            expect(duplicate.status).toBe(202);

            expect(duplicate.body.data.state)
                .toBe("processing");

            const competing = await request(app)
                .post(adminPath(id))
                .set(auth(adminA))
                .send(
                    sendBody("Another question")
                );

            expect(competing.status).toBe(409);

            expect(competing.body.data.code)
                .toBe("CHAT_ALREADY_PROCESSING");

            expect(fakeGenerate)
                .toHaveBeenCalledTimes(1);

        } finally {

            gate.resolve({
                text: "Slow result",
                slot: 1
            });

            const finished = await firstPromise;

            expect(finished.status).toBe(201);
        }

        expect(
            await storedMessages(id)
        ).toHaveLength(2);
    });

    // ========================================================
    // TEST 8 - GEMINI FAILURE AND EXPLICIT RETRY
    // ========================================================

    test("provider quota failure marks user message failed; explicit retry succeeds", async () => {

        const id = await adminChat();

        const body = sendBody(
            "Quota retry question"
        );

        fakeGenerate.mockRejectedValueOnce(
            generateError(
                "AI_QUOTA_UNAVAILABLE",
                429
            )
        );

        const failure = await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(body);

        expect(failure.status).toBe(429);

        expect(failure.body.data.code)
            .toBe("AI_QUOTA_UNAVAILABLE");

        let saved = await storedMessages(id);

        expect(saved).toHaveLength(1);

        expect(saved[0].requestStatus)
            .toBe("failed");

        const conversation = await mongo
            .collection("chat_conversations")
            .findOne({
                _id: new ObjectId(id)
            });

        expect(conversation.activeRequest)
            .toBeNull();

        const retry = await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(body);

        expect(retry.status).toBe(201);

        saved = await storedMessages(id);

        expect(saved).toHaveLength(2);

        expect(saved[0].requestStatus)
            .toBe("completed");

        expect(fakeGenerate)
            .toHaveBeenCalledTimes(2);
    });

    // ========================================================
    // TEST 9 - SAFETY BLOCK
    // ========================================================

    test("safety block returns 422 and saves no fabricated answer", async () => {

        const id = await adminChat();

        fakeGenerate.mockRejectedValue(
            generateError(
                "AI_RESPONSE_BLOCKED",
                422
            )
        );

        const response = await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(
                sendBody("A blocked question")
            );

        expect(response.status).toBe(422);

        expect(response.body.data.code)
            .toBe("AI_RESPONSE_BLOCKED");

        const saved = await storedMessages(id);

        expect(saved).toHaveLength(1);

        expect(saved[0].requestStatus)
            .toBe("failed");
    });

    // ========================================================
    // TEST 10 - SENSITIVE CREDENTIAL PROTECTION
    // ========================================================

    test("recognizable secrets are rejected before MongoDB message persistence", async () => {

        const id = await adminChat();

        const response = await request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(
                sendBody(
                    "GOOGLE_API_KEY=abcdefghijklmnopqrstuvwxyz123456"
                )
            );

        expect(response.status).toBe(400);

        expect(response.body.data.code)
            .toBe("AI_SENSITIVE_INPUT");

        expect(
            await storedMessages(id)
        ).toHaveLength(0);

        expect(fakeGenerate)
            .not.toHaveBeenCalled();
    });

    // ========================================================
    // TEST 11 - CLEAR CHAT WHILE AI IS RUNNING
    // ========================================================

    test("Clear Chat invalidates an in-flight AI response", async () => {

        const id = await dailyChat(customer);

        const entered = deferred();
        const gate = deferred();

        fakeGenerate.mockImplementation(() => {
            entered.resolve();
            return gate.promise;
        });

        const firstPromise = request(app)
            .post(dailyPath(id))
            .set(auth(customer))
            .send(
                sendBody("Before Clear Chat")
            )
            .then(response => response);

        await entered.promise;

        try {

            const cleared = await request(app)
                .delete(dailyPath(id))
                .set(auth(customer));

            expect(cleared.status).toBe(200);

            expect(
                await storedMessages(id)
            ).toHaveLength(0);

        } finally {

            gate.resolve({
                text: "Stale AI answer",
                slot: 1
            });

            const stale = await firstPromise;

            expect(stale.status).toBe(409);

            expect(stale.body.data.code)
                .toBe("CHAT_REQUEST_STALE");
        }

        const visible = await request(app)
            .get(dailyPath(id))
            .set(auth(customer));

        expect(visible.status).toBe(200);

        expect(visible.body.data.messages)
            .toEqual([]);

        expect(
            await storedMessages(id)
        ).toHaveLength(0);
    });

    // ========================================================
    // TEST 12 - DELETE ADMIN CHAT WHILE AI IS RUNNING
    // ========================================================

    test("Admin conversation deletion invalidates its in-flight AI response", async () => {

        const id = await adminChat();

        const entered = deferred();
        const gate = deferred();

        fakeGenerate.mockImplementation(() => {
            entered.resolve();
            return gate.promise;
        });

        const firstPromise = request(app)
            .post(adminPath(id))
            .set(auth(adminA))
            .send(
                sendBody("Before delete")
            )
            .then(response => response);

        await entered.promise;

        try {

            const deleted = await request(app)
                .delete(
                    `/chat/admin/conversations/${id}`
                )
                .set(auth(adminA));

            expect(deleted.status).toBe(200);

        } finally {

            gate.resolve({
                text: "Stale deleted answer",
                slot: 1
            });

            const stale = await firstPromise;

            expect(stale.status).toBe(404);

            expect(stale.body.data.code)
                .toBe("CHAT_NOT_FOUND");
        }

        expect(
            await storedMessages(id)
        ).toHaveLength(0);
    });

    // ========================================================
    // TEST 13 - ADMIN OWNERSHIP
    // ========================================================

    test("foreign Admin cannot send to another Admin's conversation", async () => {

        const id = await adminChat(adminA);

        const response = await request(app)
            .post(adminPath(id))
            .set(auth(adminB))
            .send(
                sendBody("Unauthorized")
            );

        expect(response.status).toBe(404);

        expect(response.body.data.code)
            .toBe("CHAT_NOT_FOUND");

        expect(
            await storedMessages(id)
        ).toHaveLength(0);

        expect(fakeGenerate)
            .not.toHaveBeenCalled();
    });

    // ========================================================
    // TEST 14 - CUSTOMER OWNERSHIP
    // ========================================================

    test("foreign Customer cannot send to another Customer's daily chat", async () => {

        const id = await dailyChat(customer);

        const response = await request(app)
            .post(dailyPath(id))
            .set(auth(customerB))
            .send(
                sendBody("Unauthorized")
            );

        expect(response.status).toBe(404);

        expect(
            await storedMessages(id)
        ).toHaveLength(0);

        expect(fakeGenerate)
            .not.toHaveBeenCalled();
    });

    // ========================================================
    // TEST 15 - ROLE PERMISSIONS
    // ========================================================

    test("the wrong role cannot call the other chat endpoint", async () => {

        const adminId = await adminChat();
        const dailyId = await dailyChat(customer);

        const dailyOnAdmin = await request(app)
            .post(adminPath(adminId))
            .set(auth(customer))
            .send(
                sendBody("Wrong role")
            );

        const adminOnDaily = await request(app)
            .post(dailyPath(dailyId))
            .set(auth(adminA))
            .send(
                sendBody("Wrong role")
            );

        expect(dailyOnAdmin.status).toBe(403);
        expect(adminOnDaily.status).toBe(403);

        expect(fakeGenerate)
            .not.toHaveBeenCalled();
    });

    // ========================================================
    // TEST 16 - IST DAILY EXPIRATION
    // ========================================================

    test("expired IST daily chat cannot invoke Gemini even if TTL has not run", async () => {

        const id = await dailyChat(customer);

        // Simulate a previous day's session without waiting
        // for MongoDB's asynchronous TTL cleanup.
        await mongo.collection("chat_conversations")
            .updateOne(
                {
                    _id: new ObjectId(id)
                },
                {
                    $set: {
                        istDate: "2000-01-01"
                    }
                }
            );

        const response = await request(app)
            .post(dailyPath(id))
            .set(auth(customer))
            .send(
                sendBody("Expired question")
            );

        expect(response.status).toBe(409);

        expect(response.body.data.code)
            .toBe("DAILY_CHAT_EXPIRED");

        expect(fakeGenerate)
            .not.toHaveBeenCalled();

        expect(
            await storedMessages(id)
        ).toHaveLength(0);
    });

    // ========================================================
    // TEST 17 - MISSING JWT
    // ========================================================

    test("missing JWT is rejected before saving a message", async () => {

        const id = await adminChat();

        const response = await request(app)
            .post(adminPath(id))
            .send(
                sendBody("No login")
            );

        expect(response.status).toBe(401);

        expect(
            await storedMessages(id)
        ).toHaveLength(0);

        expect(fakeGenerate)
            .not.toHaveBeenCalled();
    });
});
