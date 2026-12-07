
"use strict";

// ============================================================
// CHAT CONCURRENCY INTEGRATION TESTS
// Real Express + SQL test DB + local MongoDB test DB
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

describe("Chat Concurrency Integration Tests", () => {

    const SQL_DB = "smart_pharmacy_test";
    const MONGO_DB = "smart_pharmacy_ai_test";

    const password = "Test@123";
    const runId = `${process.pid}-${Date.now()}`;
    const users = [];

    let mongo;
    let sqlVerified = false;
    let mongoVerified = false;

    let admin;
    let customerA;
    let customerB;

    // ========================================================
    // HELPERS
    // ========================================================

    const auth = user => ({
        Authorization: `Bearer ${user.token}`
    });

    const conversations = () =>
        mongo.collection("chat_conversations");

    const messages = () =>
        mongo.collection("chat_messages");

    const futureLease = () =>
        new Date(Date.now() + 180000);

    async function createTestUser(label, role) {
        const email =
            `jest-chat-concurrency-${runId}-${label}@test.com`;

        const hash = await bcrypt.hash(password, 10);

        const [insert] = await sql.execute(
            `INSERT INTO users
             (name, email, password_hash, role)
             VALUES (?, ?, ?, ?)`,
            [
                `Concurrency Test ${label}`,
                email,
                hash,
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
            .send({ email, password });

        expect(login.status).toBe(200);

        user.token = login.body.data.token;

        expect(user.token).toEqual(
            expect.any(String)
        );

        return user;
    }

    async function createAdminChat(
        title = "Concurrency Test"
    ) {
        const response = await request(app)
            .post("/chat/admin/conversations")
            .set(auth(admin))
            .send({ title });

        expect(response.status).toBe(201);

        return response.body.data.conversation.id;
    }

    async function openDailyChat(
        user = customerA
    ) {
        const response = await request(app)
            .post("/chat/daily/session")
            .set(auth(user))
            .send({});

        expect(response.status).toBe(201);

        return response.body.data.conversation.id;
    }

    // ========================================================
    // TEST-OWNED DATA CLEANUP
    // ========================================================

    async function cleanTestData() {
        if (
            !mongoVerified ||
            users.length === 0
        ) {
            return;
        }

        const userIds = users.map(
            user => user.id
        );

        const ownedFilter = {
            userId: {
                $in: userIds
            }
        };

        const owned = await conversations()
            .find(
                ownedFilter,
                {
                    projection: { _id: 1 }
                }
            )
            .toArray();

        if (owned.length === 0) {
            return;
        }

        const ids = owned.map(
            document => document._id
        );

        await messages().deleteMany({
            conversationId: {
                $in: ids
            }
        });

        await conversations().deleteMany({
            ...ownedFilter,
            _id: {
                $in: ids
            }
        });
    }

    // ========================================================
    // VERIFY DATABASE ISOLATION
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
                "Unsafe integration-test database configuration"
            );
        }

        // This suite must run against LOCAL MongoDB.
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
                "Concurrency tests require isolated local MongoDB"
            );
        }

        // Check actual SQL database.
        const [rows] = await sql.execute(
            "SELECT DATABASE() AS db_name"
        );

        if (rows[0]?.db_name !== SQL_DB) {
            throw new Error(
                "SQL connection is not using smart_pharmacy_test"
            );
        }

        sqlVerified = true;

        // Check actual MongoDB database.
        mongo = await connectMongoDB();

        if (mongo.databaseName !== MONGO_DB) {
            throw new Error(
                "MongoDB connection is not using smart_pharmacy_ai_test"
            );
        }

        mongoVerified = true;

        // Ensure real unique indexes exist.
        await chatModel.ensureChatConversationIndexes();
        await messageModel.ensureChatMessageIndexes();

        // Create temporary authenticated users.
        admin = await createTestUser(
            "admin",
            "Admin"
        );

        customerA = await createTestUser(
            "customer-a",
            "Customer"
        );

        customerB = await createTestUser(
            "customer-b",
            "Customer"
        );

    }, 120000);

    // ========================================================
    // CLEANUP
    // ========================================================

    afterEach(async () => {
        await cleanTestData();
    });

    afterAll(async () => {
        try {
            await cleanTestData();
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
                await closeMongoDB();
                await sql.end();
            }
        }
    }, 120000);

    // ========================================================
    // 1. CONCURRENT ADMIN CREATION
    // ========================================================

    test("8 simultaneous Admin creations yield exactly 5 chats and 3 conflicts", async () => {

        const results = await Promise.all(
            Array.from(
                { length: 8 },
                (_, index) =>
                    request(app)
                        .post(
                            "/chat/admin/conversations"
                        )
                        .set(auth(admin))
                        .send({
                            title:
                                `Parallel Admin ${index + 1}`
                        })
            )
        );

        const created = results.filter(
            result => result.status === 201
        );

        const conflicts = results.filter(
            result => result.status === 409
        );

        expect(created).toHaveLength(5);
        expect(conflicts).toHaveLength(3);

        for (const result of conflicts) {
    expect(result.body.data.code)
        .toBe("CHAT_LIMIT_REACHED");
}

        const stored = await conversations()
            .find({
                userId: admin.id,
                role: "Admin",
                kind: "admin"
            })
            .toArray();

        expect(stored).toHaveLength(5);

        expect(
            stored
                .map(document => document.adminSlot)
                .sort((a, b) => a - b)
        ).toEqual([1, 2, 3, 4, 5]);

        const ids = created.map(
            result =>
                result.body.data.conversation.id
        );

        expect(new Set(ids).size).toBe(5);
    });

    // ========================================================
    // 2. CONCURRENT DAILY SESSION CREATION
    // ========================================================

    test("12 simultaneous requests create just one Customer daily session", async () => {

        const results = await Promise.all(
            Array.from(
                { length: 12 },
                () =>
                    request(app)
                        .post("/chat/daily/session")
                        .set(auth(customerA))
                        .send({})
            )
        );

        const newlyCreated = results.filter(
            result => result.status === 201
        );

        const restored = results.filter(
            result => result.status === 200
        );

        expect(newlyCreated).toHaveLength(1);
        expect(restored).toHaveLength(11);

        const ids = results.map(
            result =>
                result.body.data.conversation.id
        );

        expect(new Set(ids).size).toBe(1);

        const stored = await conversations()
            .find({
                userId: customerA.id,
                role: "Customer",
                kind: "daily"
            })
            .toArray();

        expect(stored).toHaveLength(1);
    });

    // ========================================================
    // 3. DIFFERENT USERS REMAIN INDEPENDENT
    // ========================================================

    test("parallel daily requests from different owners remain separate", async () => {

        const [first, second] = await Promise.all([
            request(app)
                .post("/chat/daily/session")
                .set(auth(customerA))
                .send({}),

            request(app)
                .post("/chat/daily/session")
                .set(auth(customerB))
                .send({})
        ]);

        expect(first.status).toBe(201);
        expect(second.status).toBe(201);

        expect(
            first.body.data.conversation.id
        ).not.toBe(
            second.body.data.conversation.id
        );
    });

    // ========================================================
    // 4. ATOMIC MESSAGE SEQUENCE ALLOCATION
    // ========================================================

    test("30 concurrent sequence reservations are atomic and unique", async () => {

        const id = await createAdminChat();

        const results = await Promise.all(
            Array.from(
                { length: 30 },
                () =>
                    chatModel.incrementConversationSequence({
                        conversationId: id,
                        userId: admin.id,
                        role: "Admin",
                        memoryVersion: 0
                    })
            )
        );

        const values = results
            .map(document => document?.lastSequence)
            .sort((a, b) => a - b);

        expect(values).toEqual(
            Array.from(
                { length: 30 },
                (_, index) => index + 1
            )
        );

        const stored = await conversations()
            .findOne({
                _id: new ObjectId(id)
            });

        expect(stored.lastSequence).toBe(30);
    });

    // ========================================================
    // 5. CONCURRENT AI REQUEST LOCKING
    // ========================================================

    test("only one simultaneous AI request can claim the conversation lock", async () => {

        const id = await createAdminChat();

        const requestIds = Array.from(
            { length: 12 },
            (_, index) =>
                `lease-${runId}-${index}`
        );

        const claimed = await Promise.all(
            requestIds.map(
                clientRequestId =>
                    chatModel.claimActiveRequest({
                        conversationId: id,
                        userId: admin.id,
                        role: "Admin",
                        memoryVersion: 0,
                        clientRequestId,
                        leaseExpiresAt: futureLease()
                    })
            )
        );

        expect(
            claimed.filter(Boolean)
        ).toHaveLength(1);

        const stored = await conversations()
            .findOne({
                _id: new ObjectId(id)
            });

        expect(requestIds).toContain(
            stored.activeRequest.clientRequestId
        );

        // Release the winning request.
        const released =
            await chatModel.releaseActiveRequest({
                conversationId: id,
                userId: admin.id,
                role: "Admin",
                memoryVersion: 0,
                clientRequestId:
                    stored.activeRequest.clientRequestId
            });

        expect(released.modifiedCount).toBe(1);

        const unlocked = await conversations()
            .findOne({
                _id: new ObjectId(id)
            });

        expect(unlocked.activeRequest).toBeNull();
    });

    // ========================================================
    // 6. WRONG REQUEST CANNOT RELEASE A LOCK
    // ========================================================

    test("wrong request ID cannot release another request's lock", async () => {

        const id = await createAdminChat();
        const currentId = `original-${runId}`;

        const claimed =
            await chatModel.claimActiveRequest({
                conversationId: id,
                userId: admin.id,
                role: "Admin",
                memoryVersion: 0,
                clientRequestId: currentId,
                leaseExpiresAt: futureLease()
            });

        expect(claimed).not.toBeNull();

        const wrongRelease =
            await chatModel.releaseActiveRequest({
                conversationId: id,
                userId: admin.id,
                role: "Admin",
                memoryVersion: 0,
                clientRequestId: "wrong-request-id"
            });

        expect(wrongRelease.modifiedCount).toBe(0);

        const anotherClaim =
            await chatModel.claimActiveRequest({
                conversationId: id,
                userId: admin.id,
                role: "Admin",
                memoryVersion: 0,
                clientRequestId:
                    `another-${runId}`,
                leaseExpiresAt: futureLease()
            });

        expect(anotherClaim).toBeNull();
    });

    // ========================================================
    // 7. EXPIRED LEASE RECOVERY
    // ========================================================

    test("expired lease can be replaced and the old request cannot release it", async () => {

        const id = await createAdminChat();

        const oldId = `old-${runId}`;
        const newId = `new-${runId}`;

        await chatModel.claimActiveRequest({
            conversationId: id,
            userId: admin.id,
            role: "Admin",
            memoryVersion: 0,
            clientRequestId: oldId,
            leaseExpiresAt: futureLease()
        });

        // Simulate an expired lease on this test chat.
        await conversations().updateOne(
            {
                _id: new ObjectId(id),
                userId: admin.id
            },
            {
                $set: {
                    "activeRequest.leaseExpiresAt":
                        new Date(Date.now() - 1000)
                }
            }
        );

        const newClaim =
            await chatModel.claimActiveRequest({
                conversationId: id,
                userId: admin.id,
                role: "Admin",
                memoryVersion: 0,
                clientRequestId: newId,
                leaseExpiresAt: futureLease()
            });

        expect(
            newClaim?.activeRequest?.clientRequestId
        ).toBe(newId);

        const staleRelease =
            await chatModel.releaseActiveRequest({
                conversationId: id,
                userId: admin.id,
                role: "Admin",
                memoryVersion: 0,
                clientRequestId: oldId
            });

        expect(staleRelease.modifiedCount).toBe(0);

        const stored = await conversations()
            .findOne({
                _id: new ObjectId(id)
            });

        expect(
            stored.activeRequest.clientRequestId
        ).toBe(newId);
    });

    // ========================================================
    // 8. CLEAR CHAT INVALIDATES STALE REQUESTS
    // ========================================================

    test("Clear Chat invalidates stale leases and old memory versions", async () => {

        const id = await openDailyChat(customerA);
        const oldId = `before-clear-${runId}`;

        const oldClaim =
            await chatModel.claimActiveRequest({
                conversationId: id,
                userId: customerA.id,
                role: "Customer",
                memoryVersion: 0,
                clientRequestId: oldId,
                leaseExpiresAt: futureLease()
            });

        expect(oldClaim).not.toBeNull();

        const cleared = await request(app)
            .delete(
                `/chat/daily/session/${id}/messages`
            )
            .set(auth(customerA));

        expect(cleared.status).toBe(200);

        // Old memoryVersion must no longer work.
        const staleClaim =
            await chatModel.claimActiveRequest({
                conversationId: id,
                userId: customerA.id,
                role: "Customer",
                memoryVersion: 0,
                clientRequestId: `stale-${runId}`,
                leaseExpiresAt: futureLease()
            });

        expect(staleClaim).toBeNull();

        // A new request uses memoryVersion 1.
        const newId = `after-clear-${runId}`;

        const nextClaim =
            await chatModel.claimActiveRequest({
                conversationId: id,
                userId: customerA.id,
                role: "Customer",
                memoryVersion: 1,
                clientRequestId: newId,
                leaseExpiresAt: futureLease()
            });

        expect(
            nextClaim?.activeRequest?.clientRequestId
        ).toBe(newId);

        // Old request cannot clear the new lease.
        const oldRelease =
            await chatModel.releaseActiveRequest({
                conversationId: id,
                userId: customerA.id,
                role: "Customer",
                memoryVersion: 0,
                clientRequestId: oldId
            });

        expect(oldRelease.modifiedCount).toBe(0);

        const stored = await conversations()
            .findOne({
                _id: new ObjectId(id)
            });

        expect(stored.memoryVersion).toBe(1);

        expect(
            stored.activeRequest.clientRequestId
        ).toBe(newId);
    });

    // ========================================================
    // 9. DUPLICATE MESSAGE REQUEST PREVENTION
    // ========================================================

    test("the unique message request index prevents duplicate concurrent user messages", async () => {

        const id = await createAdminChat();
        const conversationId = new ObjectId(id);
        const requestId = `duplicate-${runId}`;

        const results = await Promise.allSettled(
            Array.from(
                { length: 10 },
                (_, index) =>
                    messages().insertOne({
                        conversationId,
                        sequence: index + 1,
                        sender: "user",
                        content: "Same request",
                        memoryVersion: 0,
                        clientRequestId: requestId,
                        requestStatus: "pending",
                        createdAt: new Date()
                    })
            )
        );

        const successful = results.filter(
            result => result.status === "fulfilled"
        );

        const rejected = results.filter(
            result => result.status === "rejected"
        );

        expect(successful).toHaveLength(1);
        expect(rejected).toHaveLength(9);

        rejected.forEach(result => {
            expect(result.reason.code).toBe(11000);
        });

        const count = await messages()
            .countDocuments({
                conversationId,
                sender: "user"
            });

        expect(count).toBe(1);
    });

    // ========================================================
    // 10. DUPLICATE MESSAGE SEQUENCE PREVENTION
    // ========================================================

    test("the unique sequence index blocks two messages with the same sequence", async () => {

        const id = await createAdminChat();
        const conversationId = new ObjectId(id);

        const results = await Promise.allSettled(
            ["first", "second"].map(
                clientRequestId =>
                    messages().insertOne({
                        conversationId,
                        sequence: 1,
                        sender: "user",
                        content: "Sequence collision",
                        memoryVersion: 0,
                        clientRequestId:
                            `${clientRequestId}-${runId}`,
                        requestStatus: "pending",
                        createdAt: new Date()
                    })
            )
        );

        const successful = results.filter(
            result => result.status === "fulfilled"
        );

        const rejected = results.filter(
            result => result.status === "rejected"
        );

        expect(successful).toHaveLength(1);
        expect(rejected).toHaveLength(1);

        expect(rejected[0].reason.code).toBe(11000);

        const count = await messages()
            .countDocuments({
                conversationId,
                sequence: 1
            });

        expect(count).toBe(1);
    });

});
