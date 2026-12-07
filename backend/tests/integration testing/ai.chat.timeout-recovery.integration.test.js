
"use strict";

// ============================================================
// PHASE 4 - STEP 13C
// REAL MONGODB TIMEOUT / FAILURE RECOVERY TESTS
//
// Uses only local test MongoDB.
// No Gemini calls.
// No SQL writes.
// No production database changes.
// ============================================================

const {
    randomInt,
    randomUUID
} = require("node:crypto");

const { ObjectId } = require("mongodb");

const {
    connectMongoDB,
    closeMongoDB
} = require("../../config/mongo");

const chatModel = require("../../models/chat.model");

const messageModel = require(
    "../../models/chatMessage.model"
);

const chatService = require(
    "../../services/chat.service"
);

jest.setTimeout(60000);

// ============================================================
// TEST SUITE
// ============================================================

describe(
    "Phase 4 - MongoDB timeout and failure recovery",
    () => {

        const MONGO_DB = "smart_pharmacy_ai_test";

        const admin = {
            userId: randomInt(
                500000000,
                2000000000
            ),
            role: "Admin"
        };

        const customer = {
            userId: randomInt(
                500000000,
                2000000000
            ),
            role: "Customer"
        };

        let db;
        let connected = false;

        const createdIds = [];

        const conversations = () =>
            db.collection("chat_conversations");

        const messages = () =>
            db.collection("chat_messages");

        // ====================================================
        // CREATE TEMPORARY ADMIN CONVERSATION
        // ====================================================

        async function makeAdminConversation() {

            const result =
                await chatService.createAdminConversation({
                    user: admin,
                    title:
                        `Timeout recovery ${randomUUID()}`
                });

            const id = result.conversation.id;

            createdIds.push(new ObjectId(id));

            return id;
        }

        // ====================================================
        // CREATE TEMPORARY DAILY CONVERSATION
        // ====================================================

        async function makeDailyConversation() {

            const result =
                await chatService.openDailySession({
                    user: customer
                });

            const id = result.conversation.id;

            if (
                !createdIds.some(
                    item => item.toString() === id
                )
            ) {
                createdIds.push(new ObjectId(id));
            }

            return id;
        }

        // ====================================================
        // BEGIN MESSAGE
        // ====================================================

        async function begin(
            user,
            conversationId,
            clientRequestId,
            content = "Is this safe?"
        ) {
            return chatService.beginMessageRequest({
                user,
                conversationId,
                clientRequestId,
                content
            });
        }

        // ====================================================
        // SAFE CLEANUP: ONLY THIS TEST'S CONVERSATIONS
        // ====================================================

        async function cleanOnlyOwnConversations() {

            if (
                !connected ||
                createdIds.length === 0
            ) {
                return;
            }

            const ids = createdIds.splice(0);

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
                    $in: [
                        admin.userId,
                        customer.userId
                    ]
                }
            });
        }

        // ====================================================
        // VERIFY SAFE TEST DATABASE BEFORE WRITING
        // ====================================================

        beforeAll(async () => {

            if (
                process.env.NODE_ENV !== "test" ||
                process.env.DB_NAME !==
                    "smart_pharmacy_test" ||
                process.env.MONGODB_DB_NAME !==
                    MONGO_DB ||
                process.env.MONGODB_TEST_DB_NAME !==
                    MONGO_DB ||
                !process.env.MONGODB_TEST_URI ||
                process.env.MONGODB_URI !==
                    process.env.MONGODB_TEST_URI
            ) {
                throw new Error(
                    "Unsafe integration test environment"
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
                    "Only local MongoDB test database is permitted"
                );
            }

            db = await connectMongoDB();

            if (db.databaseName !== MONGO_DB) {
                throw new Error(
                    "Connected to incorrect MongoDB database"
                );
            }

            connected = true;

            await chatModel
                .ensureChatConversationIndexes();

            await messageModel
                .ensureChatMessageIndexes();

        }, 60000);

        afterEach(async () => {
            await cleanOnlyOwnConversations();
        });

        afterAll(async () => {
            try {
                await cleanOnlyOwnConversations();
            } finally {
                if (connected) {
                    await closeMongoDB();
                }
            }
        }, 60000);

        // ====================================================
        // TEST 1: IN-FLIGHT IDEMPOTENCY
        // ====================================================

        test(
            "in-flight duplicate reports processing without creating another question",
            async () => {

                const id =
                    await makeAdminConversation();

                const requestId =
                    `processing-${randomUUID()}`;

                const first = await begin(
                    admin,
                    id,
                    requestId
                );

                expect(first.state).toBe(
                    "started"
                );

                const duplicate = await begin(
                    admin,
                    id,
                    requestId
                );

                expect(duplicate.state).toBe(
                    "processing"
                );

                expect(
                    await messages().countDocuments({
                        conversationId:
                            new ObjectId(id)
                    })
                ).toBe(1);

                await chatService.failMessageRequest({
                    user: admin,
                    conversationId: id,
                    clientRequestId: requestId,
                    memoryVersion:
                        first.memoryVersion
                });
            }
        );

        // ====================================================
        // TEST 2: FAILED REQUEST RECOVERY
        // ====================================================

        test(
            "simulated provider failure preserves question and releases lease",
            async () => {

                const id =
                    await makeAdminConversation();

                const requestId =
                    `timeout-${randomUUID()}`;

                const started = await begin(
                    admin,
                    id,
                    requestId
                );

                // Simulate the recovery action performed
                // when Gemini fails or times out.

                const recovered =
                    await chatService.failMessageRequest({
                        user: admin,
                        conversationId: id,
                        clientRequestId: requestId,
                        memoryVersion:
                            started.memoryVersion
                    });

                expect(recovered).toEqual({
                    failed: true,
                    stale: false
                });

                const question =
                    await messages().findOne({
                        conversationId:
                            new ObjectId(id),
                        sender: "user",
                        clientRequestId: requestId
                    });

                expect(
                    question.requestStatus
                ).toBe("failed");

                // The question is preserved, but
                // no assistant answer is invented.

                expect(
                    await messages().countDocuments({
                        conversationId:
                            new ObjectId(id)
                    })
                ).toBe(1);

                const conversation =
                    await conversations().findOne({
                        _id: new ObjectId(id)
                    });

                expect(
                    conversation.activeRequest
                ).toBeNull();
            }
        );

        // ====================================================
        // TEST 3: RETRY AFTER FAILURE
        // ====================================================

        test(
            "same request ID recovers without duplicate user or assistant messages",
            async () => {

                const id =
                    await makeAdminConversation();

                const requestId =
                    `retry-${randomUUID()}`;

                const first = await begin(
                    admin,
                    id,
                    requestId
                );

                await chatService.failMessageRequest({
                    user: admin,
                    conversationId: id,
                    clientRequestId: requestId,
                    memoryVersion:
                        first.memoryVersion
                });

                // Retry with the SAME request ID.

                const retried = await begin(
                    admin,
                    id,
                    requestId
                );

                expect(retried.state).toBe(
                    "started"
                );

                expect(
                    retried.userMessage.id
                ).toBe(first.userMessage.id);

                // Simulate successful provider recovery.

                const completed =
                    await chatService.completeMessageRequest({
                        user: admin,
                        conversationId: id,
                        clientRequestId: requestId,
                        memoryVersion:
                            retried.memoryVersion,
                        content: "Recovered answer"
                    });

                expect(completed.state).toBe(
                    "completed"
                );

                expect(
                    completed.assistantMessage.content
                ).toBe("Recovered answer");

                // Repeat once again.
                // Must return the existing answer.

                const repeated = await begin(
                    admin,
                    id,
                    requestId
                );

                expect(repeated.state).toBe(
                    "completed"
                );

                expect(
                    repeated.assistantMessage.id
                ).toBe(
                    completed.assistantMessage.id
                );

                expect(
                    await messages().countDocuments({
                        conversationId:
                            new ObjectId(id)
                    })
                ).toBe(2);
            }
        );

        // ====================================================
        // TEST 4: CLEAR CHAT INVALIDATES LATE RESPONSES
        // ====================================================

        test(
            "Clear Chat prevents stale AI reply and stale failure cleanup",
            async () => {

                const id =
                    await makeDailyConversation();

                const requestId =
                    `late-${randomUUID()}`;

                const started = await begin(
                    customer,
                    id,
                    requestId
                );

                await chatService.clearDailyChat({
                    user: customer,
                    conversationId: id
                });

                // The previous AI request is no longer
                // allowed to save an assistant answer.

                await expect(
                    chatService.completeMessageRequest({
                        user: customer,
                        conversationId: id,
                        clientRequestId: requestId,
                        memoryVersion:
                            started.memoryVersion,
                        content:
                            "This outdated answer must not be saved"
                    })
                ).rejects.toMatchObject({
                    status: 409,
                    code: "CHAT_REQUEST_STALE"
                });

                const failed =
                    await chatService.failMessageRequest({
                        user: customer,
                        conversationId: id,
                        clientRequestId: requestId,
                        memoryVersion:
                            started.memoryVersion
                    });

                expect(failed).toEqual({
                    failed: false,
                    stale: true
                });

                expect(
                    await messages().countDocuments({
                        conversationId:
                            new ObjectId(id)
                    })
                ).toBe(0);
            }
        );

        // ====================================================
        // TEST 5: REQUEST ID CONFLICT PROTECTION
        // ====================================================

        test(
            "reusing a request ID with different content is rejected",
            async () => {

                const id =
                    await makeAdminConversation();

                const requestId =
                    `conflict-${randomUUID()}`;

                const started = await begin(
                    admin,
                    id,
                    requestId,
                    "First question"
                );

                await expect(
                    begin(
                        admin,
                        id,
                        requestId,
                        "Changed question"
                    )
                ).rejects.toMatchObject({
                    status: 409,
                    code: "REQUEST_ID_CONFLICT"
                });

                expect(
                    await messages().countDocuments({
                        conversationId:
                            new ObjectId(id)
                    })
                ).toBe(1);

                await chatService.failMessageRequest({
                    user: admin,
                    conversationId: id,
                    clientRequestId: requestId,
                    memoryVersion:
                        started.memoryVersion
                });
            }
        );
    }
);
