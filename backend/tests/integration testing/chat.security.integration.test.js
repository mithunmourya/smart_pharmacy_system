
"use strict";

// ============================================================
// AI CHATBOT - SECURITY INTEGRATION TESTS
// Real Express + JWT + MySQL test DB + local MongoDB test DB
// ============================================================

const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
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

describe("Chat Security Integration Tests", () => {
    const SQL_DB = "smart_pharmacy_test";
    const MONGO_DB = "smart_pharmacy_ai_test";

    const password = "Test@123";
    const runId = `${process.pid}-${Date.now()}`;

    const users = [];
    const changedUsers = new Set();

    let sqlVerified = false;
    let mongoVerified = false;
    let mongo;

    let adminA;
    let adminB;
    let customerA;
    let customerB;
    let pharmacist;

    const auth = user => ({
        Authorization: `Bearer ${user.token}`
    });

    const conversations = () =>
        mongo.collection("chat_conversations");

    const messages = () =>
        mongo.collection("chat_messages");

    // ========================================================
    // TEST ACCOUNT HELPERS
    // ========================================================

    async function createTestUser(label, role) {
        const email =
            `jest-chat-security-${runId}-${label}@test.com`;

        const hash = await bcrypt.hash(password, 10);

        const [insert] = await sql.execute(
            `INSERT INTO users
             (name, email, password_hash, role)
             VALUES (?, ?, ?, ?)`,
            [
                `Security Test ${label}`,
                email,
                hash,
                role
            ]
        );

        const user = {
            id: Number(insert.insertId),
            email,
            role,
            token: null
        };

        users.push(user);

        await loginTestUser(user);

        return user;
    }

    async function loginTestUser(user) {
        const response = await request(app)
            .post("/users/login")
            .send({
                email: user.email,
                password
            });

        expect(response.status).toBe(200);
        expect(response.body.data.token)
            .toEqual(expect.any(String));

        user.token = response.body.data.token;
    }

    // ========================================================
    // TEST CONVERSATION HELPERS
    // ========================================================

    async function createAdminChat(user = adminA) {
        const response = await request(app)
            .post("/chat/admin/conversations")
            .set(auth(user))
            .send({
                title: "Private Security Test"
            });

        expect(response.status).toBe(201);

        return response.body.data.conversation.id;
    }

    async function createDailyChat(user = customerA) {
        const response = await request(app)
            .post("/chat/daily/session")
            .set(auth(user))
            .send({});

        expect(response.status).toBe(201);

        return response.body.data.conversation.id;
    }

    // ========================================================
    // SAFE TEST RECORD CLEANUP
    // ========================================================

    async function cleanTestConversations() {
        if (!mongoVerified || users.length === 0) {
            return;
        }

        const userIds = users.map(user => user.id);

        const owned = await conversations()
            .find(
                {
                    userId: { $in: userIds },
                    role: {
                        $in: [
                            "Admin",
                            "Customer",
                            "Pharmacist"
                        ]
                    }
                },
                {
                    projection: { _id: 1 }
                }
            )
            .toArray();

        if (!owned.length) return;

        const ids = owned.map(item => item._id);

        await messages().deleteMany({
            conversationId: { $in: ids }
        });

        await conversations().deleteMany({
            _id: { $in: ids },
            userId: { $in: userIds }
        });
    }

    async function restoreModifiedUsers() {
        if (!sqlVerified) return;

        for (const user of users) {
            if (!changedUsers.has(user.id)) {
                continue;
            }

            await sql.execute(
                `UPDATE users
                 SET role = ?, is_active = 1
                 WHERE user_id = ? AND email = ?`,
                [user.role, user.id, user.email]
            );

            // Re-login because token_version may have
            // changed during a security test.
            await loginTestUser(user);
        }

        changedUsers.clear();
    }

    // ========================================================
    // SETUP
    // ========================================================

    beforeAll(async () => {
        if (
            process.env.DB_NAME !== SQL_DB ||
            process.env.MONGODB_DB_NAME !== MONGO_DB ||
            process.env.MONGODB_TEST_DB_NAME !== MONGO_DB ||
            !process.env.MONGODB_TEST_URI ||
            process.env.MONGODB_URI !==
                process.env.MONGODB_TEST_URI
        ) {
            throw new Error(
                "Unsafe integration test database configuration."
            );
        }

        // Require the local MongoDB test server.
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
                "Security tests must use the isolated local MongoDB database."
            );
        }

        // Check the actual SQL database.
        const [rows] = await sql.execute(
            "SELECT DATABASE() AS db_name"
        );

        if (rows[0]?.db_name !== SQL_DB) {
            throw new Error(
                "Connected SQL database is not the test database."
            );
        }

        sqlVerified = true;

        // Check the actual MongoDB database.
        mongo = await connectMongoDB();

        if (mongo.databaseName !== MONGO_DB) {
            throw new Error(
                "Connected MongoDB database is not the test database."
            );
        }

        mongoVerified = true;

        await chatModel.ensureChatConversationIndexes();
        await messageModel.ensureChatMessageIndexes();

        adminA = await createTestUser(
            "admin-a", "Admin"
        );

        adminB = await createTestUser(
            "admin-b", "Admin"
        );

        customerA = await createTestUser(
            "customer-a", "Customer"
        );

        customerB = await createTestUser(
            "customer-b", "Customer"
        );

        pharmacist = await createTestUser(
            "pharmacist", "Pharmacist"
        );
    }, 120000);

    // ========================================================
    // CLEANUP BETWEEN TESTS
    // ========================================================

    afterEach(async () => {
        try {
            await cleanTestConversations();
        } finally {
            await restoreModifiedUsers();
        }
    });

    afterAll(async () => {
        try {
            await cleanTestConversations();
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

    // ========================================================
    // 1. ADMIN API REQUIRES JWT
    // ========================================================

    test("Admin API rejects requests without JWT", async () => {
        const response = await request(app)
            .get("/chat/admin/conversations");

        expect(response.status).toBe(401);
        expect(response.body.success).toBe(false);
    });

    // ========================================================
    // 2. DAILY API REQUIRES JWT
    // ========================================================

    test("Daily API rejects requests without JWT", async () => {
        const response = await request(app)
            .post("/chat/daily/session")
            .send({});

        expect(response.status).toBe(401);
    });

    // ========================================================
    // 3. INVALID JWT
    // ========================================================

    test("rejects an invalid JWT signature", async () => {
        const response = await request(app)
            .get("/chat/admin/conversations")
            .set(
                "Authorization",
                "Bearer invalid-jwt-token"
            );

        expect(response.status).toBe(401);

        expect(response.body.message).toBe(
            "Invalid or expired token."
        );
    });

    // ========================================================
    // 4. EXPIRED JWT
    // ========================================================

    test("rejects an expired JWT", async () => {
        const claims = jwt.decode(adminA.token);

        const expiredToken = jwt.sign(
            {
                userId: adminA.id,
                role: "Admin",
                token_version:
                    claims.token_version
            },
            process.env.JWT_SECRET,
            {
                algorithm: "HS256",
                expiresIn: "-10s"
            }
        );

        const response = await request(app)
            .get("/chat/admin/conversations")
            .set(
                "Authorization",
                `Bearer ${expiredToken}`
            );

        expect(response.status).toBe(401);
    });

    // ========================================================
    // 5. JWT FOR NONEXISTENT USER
    // ========================================================

    test("rejects a validly signed JWT for a missing user", async () => {
        const claims = jwt.decode(adminA.token);

        const fakeUserId = 2147483647;

        const [existing] = await sql.execute(
            "SELECT user_id FROM users WHERE user_id = ?",
            [fakeUserId]
        );

        expect(existing).toHaveLength(0);

        const token = jwt.sign(
            {
                userId: fakeUserId,
                role: "Admin",
                token_version:
                    claims.token_version
            },
            process.env.JWT_SECRET,
            {
                algorithm: "HS256",
                expiresIn: "1h"
            }
        );

        const response = await request(app)
            .get("/chat/admin/conversations")
            .set(
                "Authorization",
                `Bearer ${token}`
            );

        expect(response.status).toBe(401);
    });

    // ========================================================
    // 6. DEACTIVATED ACCOUNT
    // ========================================================

    test("rejects a deactivated user's previously valid JWT", async () => {
        await sql.execute(
            `UPDATE users
             SET is_active = 0
             WHERE user_id = ?`,
            [adminA.id]
        );

        changedUsers.add(adminA.id);

        const response = await request(app)
            .get("/chat/admin/conversations")
            .set(auth(adminA));

        expect(response.status).toBe(401);

        expect(response.body.message)
            .toContain("deactivated");
    });

    // ========================================================
    // 7. REVOKED SESSION
    // ========================================================

    test("rejects an outdated token_version", async () => {
        await sql.execute(
            `UPDATE users
             SET token_version = token_version + 1
             WHERE user_id = ?`,
            [adminA.id]
        );

        changedUsers.add(adminA.id);

        const response = await request(app)
            .get("/chat/admin/conversations")
            .set(auth(adminA));

        expect(response.status).toBe(401);

        expect(response.body.message)
            .toContain("revoked");
    });

    // ========================================================
    // 8. CURRENT DATABASE ROLE IS AUTHORITATIVE
    // ========================================================

    test("rejects Admin access when account role changes to Customer", async () => {
        // JWT still contains the earlier Admin role.
        await sql.execute(
            `UPDATE users
             SET role = 'Customer'
             WHERE user_id = ?`,
            [adminA.id]
        );

        changedUsers.add(adminA.id);

        const response = await request(app)
            .get("/chat/admin/conversations")
            .set(auth(adminA));

        // Authorization must use the current SQL role,
        // rather than trusting the old JWT role.
        expect(response.status).toBe(403);
    });

    // ========================================================
    // 9. ROLE RESTRICTIONS
    // ========================================================

    test("Customer and Pharmacist cannot access Admin conversations", async () => {
        for (const user of [
            customerA,
            pharmacist
        ]) {
            const response = await request(app)
                .get("/chat/admin/conversations")
                .set(auth(user));

            expect(response.status).toBe(403);
        }
    });

    test("Admin cannot create a daily chat", async () => {
        const response = await request(app)
            .post("/chat/daily/session")
            .set(auth(adminA))
            .send({});

        expect(response.status).toBe(403);
    });

    // ========================================================
    // 10. ADMIN CONVERSATION OWNERSHIP
    // ========================================================

    test("Admin B cannot access Admin A's conversation", async () => {
        const id = await createAdminChat(adminA);

        const url =
            `/chat/admin/conversations/${id}`;

        const read = await request(app)
            .get(url)
            .set(auth(adminB));

        const rename = await request(app)
            .patch(url)
            .set(auth(adminB))
            .send({
                title: "Unauthorized Rename"
            });

        const remove = await request(app)
            .delete(url)
            .set(auth(adminB));

        const history = await request(app)
            .get(`${url}/messages`)
            .set(auth(adminB));

        expect([
            read.status,
            rename.status,
            remove.status,
            history.status
        ]).toEqual([404, 404, 404, 404]);

        const stored = await conversations().findOne({
            _id: new ObjectId(id)
        });

        expect(stored.title)
            .toBe("Private Security Test");
    });

    // ========================================================
    // 11. CUSTOMER CONVERSATION OWNERSHIP
    // ========================================================

    test("Customer B cannot access Customer A's daily chat", async () => {
        const id = await createDailyChat(customerA);

        const url =
            `/chat/daily/session/${id}/messages`;

        const read = await request(app)
            .get(url)
            .set(auth(customerB));

        const clear = await request(app)
            .delete(url)
            .set(auth(customerB));

        const send = await request(app)
            .post(url)
            .set(auth(customerB))
            .send({
                content: "Unauthorized question",
                clientRequestId:
                    "security-request-123"
            });

        expect([
            read.status,
            clear.status,
            send.status
        ]).toEqual([404, 404, 404]);

        const stored = await conversations().findOne({
            _id: new ObjectId(id)
        });

        expect(stored.userId).toBe(customerA.id);
        expect(stored.memoryVersion).toBe(0);
    });

    // ========================================================
    // 12. PHARMACIST CANNOT ACCESS CUSTOMER CHAT
    // ========================================================

    test("Pharmacist cannot read a Customer conversation", async () => {
        const id = await createDailyChat(customerA);

        const response = await request(app)
            .get(
                `/chat/daily/session/${id}/messages`
            )
            .set(auth(pharmacist));

        expect(response.status).toBe(404);
    });

    // ========================================================
    // 13. CLIENT CANNOT SPOOF ADMIN IDENTITY
    // ========================================================

    test("request body cannot impersonate another Admin", async () => {
        const response = await request(app)
            .post("/chat/admin/conversations")
            .set(auth(adminA))
            .send({
                title: "Ownership Test",
                userId: adminB.id,
                role: "Customer"
            });

        expect(response.status).toBe(201);

        const id =
            response.body.data.conversation.id;

        const stored = await conversations().findOne({
            _id: new ObjectId(id)
        });

        expect(stored.userId).toBe(adminA.id);
        expect(stored.role).toBe("Admin");
        expect(stored.title).toBe("Ownership Test");
    });

    // ========================================================
    // 14. CLIENT CANNOT SPOOF DAILY CHAT OWNER
    // ========================================================

    test("request body cannot impersonate another Customer", async () => {
        const response = await request(app)
            .post("/chat/daily/session")
            .set(auth(customerA))
            .send({
                userId: customerB.id,
                role: "Admin",
                istDate: "2020-01-01"
            });

        expect(response.status).toBe(201);

        const id =
            response.body.data.conversation.id;

        const stored = await conversations().findOne({
            _id: new ObjectId(id)
        });

        expect(stored.userId).toBe(customerA.id);
        expect(stored.role).toBe("Customer");
        expect(stored.istDate).not.toBe(
            "2020-01-01"
        );
    });

    // ========================================================
    // 15. INVALID CONVERSATION ID
    // ========================================================

    test("rejects malformed Admin conversation IDs", async () => {
        const response = await request(app)
            .get(
                "/chat/admin/conversations/not-an-object-id"
            )
            .set(auth(adminA));

        expect(response.status).toBe(400);

        expect(response.body.success).toBe(false);
    });

    // ========================================================
    // 16. OWNERSHIP IS CHECKED BEFORE AI AVAILABILITY
    // ========================================================

    test("unauthorized Admin AI request returns 404, not 503", async () => {
        const id = await createAdminChat(adminA);

        const response = await request(app)
            .post(
                `/chat/admin/conversations/${id}/messages`
            )
            .set(auth(adminB))
            .send({
                content: "Analyze private inventory",
                clientRequestId:
                    "security-admin-request-123"
            });

        expect(response.status).toBe(404);

        expect(
            await messages().countDocuments({
                conversationId: new ObjectId(id)
            })
        ).toBe(0);
    });
});
