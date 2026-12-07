
"use strict";

jest.mock("../../ai/services/chat.runtime", () => ({
    getChatOrchestrator: jest.fn()
}));

const chatService = require("../../services/chat.service");

const {
    createChatOrchestrator
} = require("../../ai/services/chat.orchestrator");

const {
    getChatOrchestrator
} = require("../../ai/services/chat.runtime");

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

jest.setTimeout(60000);

describe("Daily Chat Integration Tests", () => {
    const SQL_TEST_DB = "smart_pharmacy_test";
    const MONGO_TEST_DB = "smart_pharmacy_ai_test";

    const password = "Test@123";
    const runId = `${process.pid}-${Date.now()}`;

    const users = [];
    let mongo;
    let sqlVerified = false;
    let mongoVerified = false;

    let customerA;
    let customerB;
    let pharmacist;
    let admin;

    const auth = (user) => ({
        Authorization: `Bearer ${user.token}`
    });

    const conversations = () =>
        mongo.collection("chat_conversations");

    const messages = () =>
        mongo.collection("chat_messages");

    function currentISTDate() {
        return new Date(
            Date.now() + 330 * 60 * 1000
        ).toISOString().slice(0, 10);
    }

    async function createTestUser(label, role) {
        const email =
            `jest-chat-daily-${runId}-${label}@test.com`;

        const hash = await bcrypt.hash(password, 10);

        const [result] = await sql.execute(
            `INSERT INTO users
             (name, email, password_hash, role)
             VALUES (?, ?, ?, ?)`,
            [
                `Jest Daily ${label}`,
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

        users.push(user);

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

    async function openDailySession(user) {
        return request(app)
            .post("/chat/daily/session")
            .set(auth(user))
            .send({});
    }

    async function cleanOwnMongoRecords() {
        if (!mongoVerified || users.length === 0) {
            return;
        }

        const userIds = users.map(user => user.id);

        const filter = {
            userId: { $in: userIds },
            kind: "daily"
        };

        const owned = await conversations()
            .find(filter, {
                projection: { _id: 1 }
            })
            .toArray();

        if (owned.length === 0) {
            return;
        }

        const ids = owned.map(
            record => record._id
        );

        await messages().deleteMany({
            conversationId: { $in: ids }
        });

        await conversations().deleteMany({
            ...filter,
            _id: { $in: ids }
        });
    }

    // ====================================================
    // DATABASE SAFETY + TEST USER SETUP
    // ====================================================

    beforeAll(async () => {
        if (
            process.env.DB_NAME !== SQL_TEST_DB ||
            process.env.MONGODB_DB_NAME !== MONGO_TEST_DB ||
            process.env.MONGODB_TEST_DB_NAME !== MONGO_TEST_DB ||
            !process.env.MONGODB_TEST_URI ||
            process.env.MONGODB_URI !==
                process.env.MONGODB_TEST_URI
        ) {
            throw new Error(
                "Unsafe integration database configuration"
            );
        }

        const [rows] = await sql.execute(
            "SELECT DATABASE() AS db_name"
        );

        if (rows[0]?.db_name !== SQL_TEST_DB) {
            throw new Error(
                "SQL connection is not using smart_pharmacy_test"
            );
        }

        sqlVerified = true;

        mongo = await connectMongoDB();

        if (mongo.databaseName !== MONGO_TEST_DB) {
            throw new Error(
                "MongoDB connection is not using smart_pharmacy_ai_test"
            );
        }

        mongoVerified = true;

        await chatModel.ensureChatConversationIndexes();
        await messageModel.ensureChatMessageIndexes();

        customerA = await createTestUser(
            "customer-a",
            "Customer"
        );

        customerB = await createTestUser(
            "customer-b",
            "Customer"
        );

        pharmacist = await createTestUser(
            "pharmacist",
            "Pharmacist"
        );

        admin = await createTestUser(
            "admin",
            "Admin"
        );
    }, 120000);

    afterEach(async () => {
        await cleanOwnMongoRecords();
    });

    afterAll(async () => {
        try {
            await cleanOwnMongoRecords();
        } finally {
            try {
                if (sqlVerified) {
                    for (const user of users) {
                        await sql.execute(
                            `DELETE FROM users
                             WHERE user_id = ?
                             AND email = ?`,
                            [user.id, user.email]
                        );
                    }
                }
            } finally {
                await closeMongoDB();
                await sql.end();
            }
        }
    }, 120000);

    // ====================================================
    // 1. CREATE CUSTOMER DAILY CHAT
    // ====================================================

    test("Customer creates today's daily session", async () => {
        const response = await openDailySession(
            customerA
        );

        expect(response.status).toBe(201);
        expect(response.body.success).toBe(true);

        const { conversation, restored } =
            response.body.data;

        expect(restored).toBe(false);
        expect(conversation.kind).toBe("daily");
        expect(conversation.role).toBe("Customer");
        expect(conversation.istDate)
            .toBe(currentISTDate());

        const stored = await conversations().findOne({
            _id: new ObjectId(conversation.id)
        });

        expect(stored.userId).toBe(customerA.id);
        expect(stored.role).toBe("Customer");
        expect(stored.memoryVersion).toBe(0);
        expect(stored.expiresAt)
            .toBeInstanceOf(Date);
    });

    // ====================================================
    // 2. RESTORE EXISTING DAILY CHAT
    // ====================================================

    test("opening the same daily session restores it", async () => {
        const first = await openDailySession(
            customerA
        );

        const second = await openDailySession(
            customerA
        );

        expect(first.status).toBe(201);
        expect(second.status).toBe(200);

        expect(second.body.data.restored)
            .toBe(true);

        expect(
            second.body.data.conversation.id
        ).toBe(
            first.body.data.conversation.id
        );

        const count =
            await conversations().countDocuments({
                userId: customerA.id,
                role: "Customer",
                kind: "daily"
            });

        expect(count).toBe(1);
    });

    // ====================================================
    // 3. PHARMACIST DAILY CHAT
    // ====================================================

    test("Pharmacist receives an independent daily session", async () => {
        const customerResponse =
            await openDailySession(customerA);

        const pharmacistResponse =
            await openDailySession(pharmacist);

        expect(customerResponse.status).toBe(201);
        expect(pharmacistResponse.status).toBe(201);

        expect(
            pharmacistResponse.body.data
                .conversation.role
        ).toBe("Pharmacist");

        expect(
            pharmacistResponse.body.data
                .conversation.id
        ).not.toBe(
            customerResponse.body.data
                .conversation.id
        );
    });

    // ====================================================
    // 4. BACKEND CONTROLS IST DATE
    // ====================================================

    test("client cannot override the daily session date or owner", async () => {
        const response = await request(app)
            .post("/chat/daily/session")
            .set(auth(customerA))
            .send({
                userId: customerB.id,
                role: "Admin",
                istDate: "2020-01-01"
            });

        expect(response.status).toBe(201);

        const saved = await conversations().findOne({
            _id: new ObjectId(
                response.body.data.conversation.id
            )
        });

        expect(saved.userId).toBe(customerA.id);
        expect(saved.role).toBe("Customer");
        expect(saved.istDate)
            .toBe(currentISTDate());
    });

    // ====================================================
    // 5. CUSTOMER OWNERSHIP
    // ====================================================

    test("Customer cannot read another Customer's chat", async () => {
        const created =
            await openDailySession(customerA);

        const id =
            created.body.data.conversation.id;

        const response = await request(app)
            .get(
                `/chat/daily/session/${id}/messages`
            )
            .set(auth(customerB));

        expect(response.status).toBe(404);
        expect(response.body.data.code)
    .toBe("CHAT_NOT_FOUND");
    });

    // ====================================================
    // 6. ADMIN ROLE RESTRICTION
    // ====================================================

    test("Admin cannot access daily chat endpoints", async () => {
        const response = await openDailySession(
            admin
        );

        expect(response.status).toBe(403);
    });

    // ====================================================
    // 7. JWT AUTHENTICATION
    // ====================================================

    test("daily session requires authentication", async () => {
        const response = await request(app)
            .post("/chat/daily/session")
            .send({});

        expect(response.status).toBe(401);
    });

    // ====================================================
    // 8. LIST DAILY MESSAGES
    // ====================================================

    test("new daily session has empty message history", async () => {
        const created =
            await openDailySession(customerA);

        const id =
            created.body.data.conversation.id;

        const response = await request(app)
            .get(
                `/chat/daily/session/${id}/messages`
            )
            .set(auth(customerA));

        expect(response.status).toBe(200);
        expect(response.body.data.messages)
            .toEqual([]);
    });

    // ====================================================
    // 9. CLEAR DAILY CHAT
    // ====================================================

    test("Clear Chat deletes messages and increments memory version", async () => {
        const created =
            await openDailySession(customerA);

        const id =
            created.body.data.conversation.id;

        const objectId = new ObjectId(id);

        // A test-owned message is inserted directly
        // because Gemini is not implemented yet.
        await messages().insertOne({
            conversationId: objectId,
            sequence: 1,
            sender: "user",
            content: "Temporary test message",
            memoryVersion: 0,
            createdAt: new Date(),
            expiresAt: new Date(
                created.body.data.conversation.expiresAt
            )
        });

        expect(
            await messages().countDocuments({
                conversationId: objectId
            })
        ).toBe(1);

        const cleared = await request(app)
            .delete(
                `/chat/daily/session/${id}/messages`
            )
            .set(auth(customerA));

        expect(cleared.status).toBe(200);

        const updated =
            await conversations().findOne({
                _id: objectId
            });

        expect(updated).not.toBeNull();
        expect(updated.memoryVersion).toBe(1);

        expect(
            await messages().countDocuments({
                conversationId: objectId
            })
        ).toBe(0);

        const history = await request(app)
            .get(
                `/chat/daily/session/${id}/messages`
            )
            .set(auth(customerA));

        expect(history.status).toBe(200);
        expect(history.body.data.messages)
            .toEqual([]);
    });

    // ====================================================
    // 10. PREVIOUS-DAY SESSION
    // ====================================================

    test("rejects an owned session from a previous IST day", async () => {
        const created =
            await openDailySession(customerA);

        const id =
            created.body.data.conversation.id;

        // Keep the expiry in the future to ensure
        // this specifically tests the IST date check,
        // rather than relying on MongoDB TTL deletion.
        await conversations().updateOne(
            {
                _id: new ObjectId(id),
                userId: customerA.id
            },
            {
                $set: {
                    istDate: "2020-01-01"
                }
            }
        );

        const response = await request(app)
            .get(
                `/chat/daily/session/${id}/messages`
            )
            .set(auth(customerA));

        expect(response.status).toBe(409);
       expect(response.body.data.code)
    .toBe("DAILY_CHAT_EXPIRED");
    });

    // ====================================================
    // 11. SEND MESSAGE BEFORE GEMINI
    // ====================================================


test("daily AI provider failure saves one failed question without an assistant reply", async () => {

    const created = await openDailySession(pharmacist);

    const id = created.body.data.conversation.id;

    const clientRequestId =
        `jest-daily-failure-${runId}`;

    // Simulate Gemini being temporarily unavailable.
    const generate = jest.fn().mockRejectedValue(
        new Error("Simulated unavailable Gemini provider")
    );

    getChatOrchestrator.mockReturnValue(
        createChatOrchestrator({
            chatService,
            keyManager: {
                generate
            }
        })
    );

    const response = await request(app)
        .post(
            `/chat/daily/session/${id}/messages`
        )
        .set(auth(pharmacist))
        .send({
            content: "Which medicines are low in stock?",
            clientRequestId
        });

    expect(response.status).toBe(503);

    expect(response.body.data.code).toBe(
        "AI_SERVICE_UNAVAILABLE"
    );

    expect(generate).toHaveBeenCalledTimes(1);

    // Only the failed user message is retained.
    const saved = await messages()
        .find({
            conversationId: new ObjectId(id)
        })
        .toArray();

    expect(saved).toHaveLength(1);

    expect(saved[0]).toMatchObject({
        sender: "user",
        clientRequestId,
        requestStatus: "failed"
    });

    expect(
        saved.some(item => item.sender === "assistant")
    ).toBe(false);

    // A future retry must be possible.
    const conversation = await conversations().findOne({
        _id: new ObjectId(id)
    });

    expect(conversation.activeRequest).toBeNull();
});

});
