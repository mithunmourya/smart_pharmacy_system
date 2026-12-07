
"use strict";

// ============================================================
// CHAT MESSAGE HISTORY & PAGINATION INTEGRATION TESTS
// MySQL test database + Local MongoDB test database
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

describe("Chat Message History and Pagination Integration Tests", () => {

    const SQL_DB = "smart_pharmacy_test";
    const MONGO_DB = "smart_pharmacy_ai_test";

    const runId = `${process.pid}-${Date.now()}`;
    const password = "Test@123";

    const users = [];

    let sqlVerified = false;
    let mongoVerified = false;
    let mongo;

    let adminA;
    let adminB;
    let customer;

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

    const adminHistoryPath = id =>
        `/chat/admin/conversations/${id}/messages`;

    const dailyHistoryPath = id =>
        `/chat/daily/session/${id}/messages`;

    function historyData(response) {
        const data = response.body.data || {};
        const pagination = data.pagination || {};

        return {
            messages: data.messages,
            hasMore: data.hasMore ?? pagination.hasMore,
            nextCursor:
                data.nextCursor ?? pagination.nextCursor
        };
    }

    // ========================================================
    // CREATE TEST USERS
    // ========================================================

    async function createTestUser(label, role) {

        const email =
            `jest-chat-history-${runId}-${label}@test.com`;

        const hash = await bcrypt.hash(password, 10);

        const [result] = await sql.execute(
            `INSERT INTO users
             (name, email, password_hash, role)
             VALUES (?, ?, ?, ?)`,
            [
                `Jest History ${label}`,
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

    // ========================================================
    // CREATE ADMIN CHAT
    // ========================================================

    async function createAdminChat(user = adminA) {

        const response = await request(app)
            .post("/chat/admin/conversations")
            .set(auth(user))
            .send({
                title: "History Integration Test"
            });

        expect(response.status).toBe(201);

        return response.body.data.conversation.id;
    }

    // ========================================================
    // CREATE DAILY CHAT
    // ========================================================

    async function openDailyChat(user = customer) {

        const response = await request(app)
            .post("/chat/daily/session")
            .set(auth(user))
            .send({});

        expect(response.status).toBe(201);

        return response.body.data.conversation.id;
    }

    // ========================================================
    // INSERT TEST MESSAGES
    // ========================================================

    async function seedMessages(id, count, options = {}) {

        const conversation =
            await conversations().findOne({
                _id: new ObjectId(id)
            });

        expect(conversation).not.toBeNull();

        const startSequence =
            options.startSequence ?? 1;

        const version =
            options.memoryVersion ??
            conversation.memoryVersion;

        const baseTime = Date.now() - 120000;

        const documents = Array.from(
            { length: count },
            (_, i) => {

                const sequence = startSequence + i;

                const document = {
                    conversationId: conversation._id,
                    sequence,
                    sender:
                        sequence % 2
                            ? "user"
                            : "assistant",
                    content:
                        `History message ${String(sequence)
                            .padStart(3, "0")}`,
                    memoryVersion: version,
                    createdAt: new Date(
                        baseTime + i * 1000
                    )
                };

                if (conversation.kind === "daily") {
                    document.expiresAt =
                        conversation.expiresAt;
                }

                return document;
            }
        );

        if (documents.length > 0) {
            await messages().insertMany(documents);
        }

        return documents;
    }

    // ========================================================
    // SAFE TEST-DATA CLEANUP
    // ========================================================

    async function cleanupOwnMongo() {

        if (!mongoVerified || users.length === 0) {
            return;
        }

        const ids = users.map(user => user.id);

        const owned = await conversations()
            .find(
                {
                    userId: {
                        $in: ids
                    }
                },
                {
                    projection: { _id: 1 }
                }
            )
            .toArray();

        if (!owned.length) {
            return;
        }

        const conversationIds = owned.map(
            item => item._id
        );

        await messages().deleteMany({
            conversationId: {
                $in: conversationIds
            }
        });

        await conversations().deleteMany({
            userId: {
                $in: ids
            },
            _id: {
                $in: conversationIds
            }
        });
    }

    // ========================================================
    // DATABASE SAFETY AND SETUP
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
                "This test requires the isolated local MongoDB database"
            );
        }

        const [rows] = await sql.execute(
            "SELECT DATABASE() AS db_name"
        );

        if (rows[0]?.db_name !== SQL_DB) {
            throw new Error(
                "Connected SQL database is not the test database"
            );
        }

        sqlVerified = true;

        mongo = await connectMongoDB();

        if (mongo.databaseName !== MONGO_DB) {
            throw new Error(
                "Connected MongoDB database is not the test database"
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

        customer = await createTestUser(
            "customer", "Customer"
        );

    }, 120000);

    // ========================================================
    // CLEANUP AFTER EACH TEST
    // ========================================================

    afterEach(async () => {
        await cleanupOwnMongo();
    });

    afterAll(async () => {
        try {
            await cleanupOwnMongo();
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
    // TEST 1 - EMPTY ADMIN HISTORY
    // ========================================================

    test("new Admin conversations have an empty message history", async () => {

        const id = await createAdminChat();

        const response = await request(app)
            .get(adminHistoryPath(id))
            .set(auth(adminA));

        expect(response.status).toBe(200);

        expect(
            historyData(response).messages
        ).toEqual([]);
    });

    // ========================================================
    // TEST 2 - MESSAGE ORDER
    // ========================================================

    test("Admin history reads persisted user and assistant messages in order", async () => {

        const id = await createAdminChat();

        await seedMessages(id, 5);

        const response = await request(app)
            .get(adminHistoryPath(id))
            .set(auth(adminA));

        expect(response.status).toBe(200);

        const page = historyData(response);

        expect(
            page.messages.map(message => message.content)
        ).toEqual(
            Array.from(
                { length: 5 },
                (_, i) =>
                    `History message ${String(i + 1)
                        .padStart(3, "0")}`
            )
        );

        expect(page.hasMore).toBe(false);
    });

    // ========================================================
    // TEST 3 - DEFAULT PAGINATION
    // FIXED: nextCursor IS A NUMBER
    // ========================================================

    test("Admin history uses default 30-item pages and cursors without duplicates", async () => {

        const id = await createAdminChat();

        const seeded = await seedMessages(id, 65);

        let cursor;
        let firstPage = true;

        const collected = [];
        const seenCursors = new Set();

        for (
            let pageNumber = 0;
            pageNumber < 5;
            pageNumber++
        ) {
            const response = await request(app)
                .get(adminHistoryPath(id))
                .set(auth(adminA))
                .query(
                    cursor ? { beforeSequence: cursor } : {}
                );

            expect(response.status).toBe(200);

            const page = historyData(response);

            expect(
                Array.isArray(page.messages)
            ).toBe(true);

            if (firstPage) {
                expect(page.messages).toHaveLength(30);
                firstPage = false;
            }

            const contents = page.messages.map(
                item => item.content
            );

            expect(contents).toEqual(
                [...contents].sort()
            );

            collected.push(...contents);

            if (!page.hasMore) {
                break;
            }

            // FIX 1: Numeric cursor validation
            expect(Number.isSafeInteger(page.nextCursor))
                .toBe(true);

            expect(page.nextCursor)
                .toBeGreaterThan(0);

            expect(
                seenCursors.has(page.nextCursor)
            ).toBe(false);

            seenCursors.add(page.nextCursor);

            cursor = page.nextCursor;
        }

        expect(collected).toHaveLength(65);

        expect(
            new Set(collected).size
        ).toBe(65);

        expect(
            [...collected].sort()
        ).toEqual(
            seeded.map(item => item.content).sort()
        );
    });

    // ========================================================
    // TEST 4 - CUSTOM PAGINATION LIMIT
    // FIXED: nextCursor IS A NUMBER
    // ========================================================

    test("an explicit limit of 2 returns two separate cursor pages", async () => {

        const id = await createAdminChat();

        await seedMessages(id, 6);

        const first = await request(app)
            .get(adminHistoryPath(id))
            .set(auth(adminA))
            .query({
                limit: 2
            });

        expect(first.status).toBe(200);

        const firstPage = historyData(first);

        expect(firstPage.messages).toHaveLength(2);
        expect(firstPage.hasMore).toBe(true);

        // FIX 2: Numeric cursor validation
        expect(Number.isSafeInteger(firstPage.nextCursor))
            .toBe(true);

        expect(firstPage.nextCursor)
            .toBeGreaterThan(0);

        const second = await request(app)
            .get(adminHistoryPath(id))
            .set(auth(adminA))
            .query({
                limit: 2,
                beforeSequence: firstPage.nextCursor
            });

        expect(second.status).toBe(200);

        const secondPage = historyData(second);

        expect(secondPage.messages).toHaveLength(2);

        const firstContents = firstPage.messages.map(
            item => item.content
        );

        const secondContents = secondPage.messages.map(
            item => item.content
        );

        expect(
            firstContents.filter(
                value => secondContents.includes(value)
            )
        ).toHaveLength(0);
    });

    // ========================================================
    // TEST 5 - MAXIMUM PAGE SIZE
    // ========================================================

    test("history never returns more than 50 messages in a page", async () => {

        const id = await createAdminChat();

        await seedMessages(id, 55);

        const response = await request(app)
            .get(adminHistoryPath(id))
            .set(auth(adminA))
            .query({
                limit: 51
            });

        if (response.status === 200) {
            expect(
                historyData(response).messages.length
            ).toBeLessThanOrEqual(50);
        } else {
            expect(response.status).toBe(400);
        }
    });

    // ========================================================
    // TEST 6 - ADMIN OWNERSHIP
    // ========================================================

    test("Admin B cannot read Admin A's stored message history", async () => {

        const id = await createAdminChat(adminA);

        await seedMessages(id, 3);

        const response = await request(app)
            .get(adminHistoryPath(id))
            .set(auth(adminB));

        expect(response.status).toBe(404);
    });

    // ========================================================
    // TEST 7 - DAILY SESSION RESTORATION
    // ========================================================

    test("daily history persists when the same Customer session is restored", async () => {

        const id = await openDailyChat(customer);

        await seedMessages(id, 4);

        const reopened = await request(app)
            .post("/chat/daily/session")
            .set(auth(customer))
            .send({});

        expect(reopened.status).toBe(200);

        expect(
            reopened.body.data.conversation.id
        ).toBe(id);

        const response = await request(app)
            .get(dailyHistoryPath(id))
            .set(auth(customer));

        expect(response.status).toBe(200);

        expect(
            historyData(response).messages.map(
                m => m.content
            )
        ).toEqual([
            "History message 001",
            "History message 002",
            "History message 003",
            "History message 004"
        ]);
    });

    // ========================================================
    // TEST 8 - DAILY MESSAGE EXPIRY
    // ========================================================

    test("daily stored messages inherit the conversation TTL date", async () => {

        const id = await openDailyChat(customer);

        const seeded = await seedMessages(id, 2);

        const conversation =
            await conversations().findOne({
                _id: new ObjectId(id)
            });

        const stored = await messages()
            .find({
                conversationId: conversation._id
            })
            .toArray();

        expect(seeded).toHaveLength(2);
        expect(stored).toHaveLength(2);

        for (const message of stored) {
            expect(message.expiresAt)
                .toBeInstanceOf(Date);

            expect(
                message.expiresAt.getTime()
            ).toBe(
                conversation.expiresAt.getTime()
            );
        }
    });

    // ========================================================
    // TEST 9 - CLEAR CHAT AND NEW MEMORY VERSION
    // ========================================================

    test("Clear Chat removes current-day history and permits new-version messages", async () => {

        const id = await openDailyChat(customer);

        await seedMessages(id, 3);

        const cleared = await request(app)
            .delete(dailyHistoryPath(id))
            .set(auth(customer));

        expect(cleared.status).toBe(200);

        const afterClear = await request(app)
            .get(dailyHistoryPath(id))
            .set(auth(customer));

        expect(afterClear.status).toBe(200);

        expect(
            historyData(afterClear).messages
        ).toEqual([]);

        expect(
            await messages().countDocuments({
                conversationId: new ObjectId(id)
            })
        ).toBe(0);

        const doc = await conversations().findOne({
            _id: new ObjectId(id)
        });

        expect(doc.memoryVersion).toBe(1);

        await seedMessages(id, 1, {
            startSequence: doc.lastSequence + 1
        });

        const nextHistory = await request(app)
            .get(dailyHistoryPath(id))
            .set(auth(customer));

        expect(nextHistory.status).toBe(200);

        expect(
            historyData(nextHistory).messages.map(
                m => m.content
            )
        ).toEqual([
            `History message ${String(
                doc.lastSequence + 1
            ).padStart(3, "0")}`
        ]);
    });

    // ========================================================
    // TEST 10 - STALE MEMORY PROTECTION
    // ========================================================

    test("Clear Chat does not reveal stale messages from the older memory version", async () => {

        const id = await openDailyChat(customer);

        await seedMessages(id, 2);

        const cleared = await request(app)
            .delete(dailyHistoryPath(id))
            .set(auth(customer));

        expect(cleared.status).toBe(200);

        const doc = await conversations().findOne({
            _id: new ObjectId(id)
        });

        expect(doc.memoryVersion).toBe(1);

        // Simulate a delayed stale AI message.
        await seedMessages(id, 1, {
            startSequence: doc.lastSequence + 10,
            memoryVersion: 0
        });

        const response = await request(app)
            .get(dailyHistoryPath(id))
            .set(auth(customer));

        expect(response.status).toBe(200);

        expect(
            historyData(response).messages
        ).toEqual([]);
    });

    // ========================================================
    // TEST 11 - ADMIN MESSAGE DELETION
    // ========================================================

    test("deleting an Admin conversation also removes its stored messages", async () => {

        const id = await createAdminChat();

        await seedMessages(id, 4);

        const deleted = await request(app)
            .delete(
                `/chat/admin/conversations/${id}`
            )
            .set(auth(adminA));

        expect(deleted.status).toBe(200);

        expect(
            await conversations().findOne({
                _id: new ObjectId(id)
            })
        ).toBeNull();

        expect(
            await messages().countDocuments({
                conversationId: new ObjectId(id)
            })
        ).toBe(0);
    });

});
