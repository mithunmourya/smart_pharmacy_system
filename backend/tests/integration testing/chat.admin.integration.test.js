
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


// ============================================================
// ADMIN CHAT - INTEGRATION TESTS
// Real SQL test database + real MongoDB test database
// ============================================================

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

describe("Admin Chat Integration Tests (isolated databases)", () => {

    const SQL_TEST_DB = "smart_pharmacy_test";
    const MONGO_TEST_DB = "smart_pharmacy_ai_test";
    const password = "Test@123";
    const runId = `${process.pid}-${Date.now()}`;

    const testUsers = [];
    const createdConversationIds = new Set();

    let mongo;
    let sqlVerified = false;
    let mongoVerified = false;

    let adminA;
    let adminB;
    let customer;

    // ========================================================
    // HELPERS
    // ========================================================

    const auth = (user) => ({
        Authorization: `Bearer ${user.token}`
    });

    const conversations = () =>
        mongo.collection("chat_conversations");

    const messages = () =>
        mongo.collection("chat_messages");

    async function createTestUser(label, role) {
        const email =
            `jest-chat-admin-${runId}-${label}@test.com`;

        const passwordHash = await bcrypt.hash(
            password,
            10
        );

        const [insert] = await sql.execute(
            `INSERT INTO users
             (name, email, password_hash, role)
             VALUES (?, ?, ?, ?)`,
            [
                `Jest Chat ${label}`,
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

        testUsers.push(user);

        // Use the real login API to obtain the JWT.
        const login = await request(app)
            .post("/users/login")
            .send({
                email,
                password
            });

        expect(login.status).toBe(200);

        expect(login.body.data.token)
            .toEqual(expect.any(String));

        user.token = login.body.data.token;

        return user;
    }

    // Delete ONLY records belonging to this test suite.
    async function cleanOwnMongoRecords() {
        if (!mongoVerified || testUsers.length === 0) {
            return;
        }

        const ids = testUsers.map(
            (user) => user.id
        );

        const ownedFilter = {
            userId: { $in: ids },
            role: "Admin",
            kind: "admin"
        };

        const owned = await conversations()
            .find(
                ownedFilter,
                {
                    projection: { _id: 1 }
                }
            )
            .toArray();

        // Also track chats deleted through the API,
        // so any orphaned test messages can be removed.
        const idStrings = new Set([
            ...owned.map(
                (record) => record._id.toString()
            ),
            ...createdConversationIds
        ]);

        const conversationIds = [...idStrings].map(
            (id) => new ObjectId(id)
        );

        if (conversationIds.length === 0) {
            return;
        }

        await messages().deleteMany({
            conversationId: {
                $in: conversationIds
            }
        });

        await conversations().deleteMany({
            ...ownedFilter,
            _id: {
                $in: conversationIds
            }
        });

        createdConversationIds.clear();
    }

    async function createAdminChat(
        title = "Inventory Analysis",
        user = adminA
    ) {
        const response = await request(app)
            .post("/chat/admin/conversations")
            .set(auth(user))
            .send({ title });

        expect(response.status).toBe(201);
        expect(response.body.success).toBe(true);

        expect(response.body.data.conversation.id)
            .toMatch(/^[a-f0-9]{24}$/i);

        createdConversationIds.add(
            response.body.data.conversation.id
        );

        return response;
    }

    // ========================================================
    // SETUP - VERIFY BOTH DATABASES FIRST
    // ========================================================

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
                "Unsafe integration database configuration."
            );
        }

        // Verify ACTUAL SQL database.
        const [rows] = await sql.execute(
            "SELECT DATABASE() AS db_name"
        );

        if (rows[0]?.db_name !== SQL_TEST_DB) {
            throw new Error(
                "Connected SQL database is not the test database."
            );
        }

        sqlVerified = true;

        // Verify ACTUAL MongoDB database.
        mongo = await connectMongoDB();

        if (mongo.databaseName !== MONGO_TEST_DB) {
            throw new Error(
                "Connected MongoDB database is not the test database."
            );
        }

        mongoVerified = true;

        // These indexes are created ONLY in the
        // verified MongoDB test database.
        await chatModel.ensureChatConversationIndexes();
        await messageModel.ensureChatMessageIndexes();

        // Create temporary SQL test accounts.
        adminA = await createTestUser(
            "admin-a",
            "Admin"
        );

        adminB = await createTestUser(
            "admin-b",
            "Admin"
        );

        customer = await createTestUser(
            "customer",
            "Customer"
        );

    }, 120000);

    // ========================================================
    // CLEANUP
    // ========================================================

    afterEach(async () => {
        await cleanOwnMongoRecords();
    });

    afterAll(async () => {
        try {
            await cleanOwnMongoRecords();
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
                await sql.end();
            }
        }
    }, 120000);

    // ========================================================
    // 1. LIST ADMIN CONVERSATIONS
    // ========================================================

    test("GET starts with no Admin conversations", async () => {

        const response = await request(app)
            .get("/chat/admin/conversations")
            .set(auth(adminA));

        expect(response.status).toBe(200);

        expect(response.body.data.conversations)
            .toEqual([]);

        expect(response.body.data.remainingSlots)
            .toBe(5);
    });

    // ========================================================
    // 2. CREATE ADMIN CONVERSATION
    // ========================================================

    test("POST creates an Admin chat in MongoDB with no TTL", async () => {

        const response = await createAdminChat(
            "  Inventory Analysis  "
        );

        const {
            conversation,
            remainingSlots
        } = response.body.data;

        expect(conversation.title)
            .toBe("Inventory Analysis");

        expect(remainingSlots).toBe(4);

        // Verify the ACTUAL stored MongoDB document.
        const saved = await conversations().findOne({
            _id: new ObjectId(conversation.id)
        });

        expect(saved).toMatchObject({
            userId: adminA.id,
            role: "Admin",
            kind: "admin",
            title: "Inventory Analysis",
            status: "active",
            adminSlot: 1
        });

        // Admin chats are persistent.
        expect(saved).not.toHaveProperty(
            "expiresAt"
        );
    });

    // ========================================================
    // 3. GET OWNED ADMIN CONVERSATION
    // ========================================================

    test("GET lists and opens only the owner's Admin chat", async () => {

        const created = await createAdminChat(
            "Sales Analysis"
        );

        const id = created.body.data.conversation.id;

        const listed = await request(app)
            .get("/chat/admin/conversations")
            .set(auth(adminA));

        expect(listed.status).toBe(200);

        expect(
            listed.body.data.conversations.map(
                (c) => c.id
            )
        ).toContain(id);

        const opened = await request(app)
            .get(
                `/chat/admin/conversations/${id}`
            )
            .set(auth(adminA));

        expect(opened.status).toBe(200);

        const details =
            opened.body.data.conversation ??
            opened.body.data;

        expect(details.id).toBe(id);
        expect(details.title).toBe("Sales Analysis");
    });

    // ========================================================
    // 4. RENAME ADMIN CONVERSATION
    // ========================================================

    test("PATCH renames the owned Admin chat", async () => {

        const created = await createAdminChat();

        const id = created.body.data.conversation.id;

        const updated = await request(app)
            .patch(
                `/chat/admin/conversations/${id}`
            )
            .set(auth(adminA))
            .send({
                title: "  Monthly Sales  "
            });

        expect(updated.status).toBe(200);

        const saved = await conversations().findOne({
            _id: new ObjectId(id)
        });

        expect(saved.title).toBe("Monthly Sales");
    });

    // ========================================================
    // 5. DELETE ADMIN CONVERSATION
    // ========================================================

    test("DELETE removes a chat and its metadata", async () => {

        const created = await createAdminChat();

        const id = created.body.data.conversation.id;

        const deleted = await request(app)
            .delete(
                `/chat/admin/conversations/${id}`
            )
            .set(auth(adminA));

        expect(deleted.status).toBe(200);

        expect(deleted.body.data.deleted)
            .toBe(true);

        expect(
            await conversations().findOne({
                _id: new ObjectId(id)
            })
        ).toBeNull();

        const readAgain = await request(app)
            .get(
                `/chat/admin/conversations/${id}`
            )
            .set(auth(adminA));

        expect(readAgain.status).toBe(404);
    });

    // ========================================================
    // 6. ADMIN FIVE-CHAT LIMIT
    // ========================================================

    test("Admin can create five chats, but not a sixth", async () => {

        for (let slot = 1; slot <= 5; slot += 1) {
            await createAdminChat(
                `Admin Chat ${slot}`
            );
        }

        const sixth = await request(app)
            .post("/chat/admin/conversations")
            .set(auth(adminA))
            .send({
                title: "Sixth Chat"
            });

        expect(sixth.status).toBe(409);

        expect(sixth.body.data.code).toBe(
    "CHAT_LIMIT_REACHED"
);

        const stored = await conversations()
            .find({
                userId: adminA.id,
                role: "Admin",
                kind: "admin"
            })
            .toArray();

        expect(stored).toHaveLength(5);

        expect(
            stored.map(
                (c) => c.adminSlot
            ).sort()
        ).toEqual([1, 2, 3, 4, 5]);
    });

    // ========================================================
    // 7. CONVERSATION OWNERSHIP
    // ========================================================

    test("one Admin cannot read, rename, or delete another Admin's chat", async () => {

        const created = await createAdminChat(
            "Private Chat",
            adminA
        );

        const id = created.body.data.conversation.id;

        const get = await request(app)
            .get(
                `/chat/admin/conversations/${id}`
            )
            .set(auth(adminB));

        const patch = await request(app)
            .patch(
                `/chat/admin/conversations/${id}`
            )
            .set(auth(adminB))
            .send({
                title: "Hijacked"
            });

        const del = await request(app)
            .delete(
                `/chat/admin/conversations/${id}`
            )
            .set(auth(adminB));

        expect([
            get.status,
            patch.status,
            del.status
        ]).toEqual([404, 404, 404]);

        // Verify that the original record is unchanged.
        const saved = await conversations().findOne({
            _id: new ObjectId(id)
        });

        expect(saved.title).toBe("Private Chat");
    });

    // ========================================================
    // 8. ROLE AUTHORIZATION
    // ========================================================

    test("Customer is forbidden from Admin endpoints", async () => {

        const response = await request(app)
            .get("/chat/admin/conversations")
            .set(auth(customer));

        expect(response.status).toBe(403);
    });

    // ========================================================
    // 9. JWT AUTHENTICATION
    // ========================================================

    test("missing JWT is rejected", async () => {

        const response = await request(app)
            .get("/chat/admin/conversations");

        expect(response.status).toBe(401);
    });

    // ========================================================
    // 10. INVALID TITLE VALIDATION
    // ========================================================

    test("invalid title is rejected without writing a conversation", async () => {

        const response = await request(app)
            .post("/chat/admin/conversations")
            .set(auth(adminA))
            .send({
                title: "   "
            });

        expect(response.status).toBe(400);

        const count =
            await conversations().countDocuments({
                userId: adminA.id,
                role: "Admin",
                kind: "admin"
            });

        expect(count).toBe(0);
    });

    // ========================================================
    // 11. AI NOT IMPLEMENTED YET
    // ========================================================


test("Admin AI provider failure saves one failed question without an assistant reply", async () => {

    const created = await createAdminChat();

    const id = created.body.data.conversation.id;

    const clientRequestId =
        `jest-admin-failure-${runId}`;

    // Mock Gemini provider failure deliberately.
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

    // Make a real HTTP request.
    const response = await request(app)
        .post(
            `/chat/admin/conversations/${id}/messages`
        )
        .set(auth(adminA))
        .send({
            content: "Analyze current stock",
            clientRequestId
        });

    // AI failure is correctly returned.
    expect(response.status).toBe(503);

    expect(response.body.data.code).toBe(
        "AI_SERVICE_UNAVAILABLE"
    );

    expect(generate).toHaveBeenCalledTimes(1);

    // The user's question is retained for retry.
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

    // A failed AI call must not invent an answer.
    expect(
        saved.some(item => item.sender === "assistant")
    ).toBe(false);

    // The request lock must be released.
    const conversation = await conversations().findOne({
        _id: new ObjectId(id)
    });

    expect(conversation.activeRequest).toBeNull();
});


});
