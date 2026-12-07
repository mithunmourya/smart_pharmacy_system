
"use strict";

// PHASE 4 - STEP 13C
// Real orchestrator + real LOCAL test MongoDB.
// Gemini is simulated. No live API calls or SQL writes.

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

const {
    createChatOrchestrator
} = require("../../ai/services/chat.orchestrator");

jest.setTimeout(60000);

// ============================================================
// INTEGRATION TESTS
// ============================================================

describe(
    "Phase 4: orchestrator failure and late-response recovery",
    () => {

        const TEST_DB = "smart_pharmacy_ai_test";

        const admin = {
            userId: randomInt(
                500000000,
                1000000000
            ),
            role: "Admin"
        };

        const customer = {
            userId: randomInt(
                1000000000,
                2000000000
            ),
            role: "Customer"
        };

        const createdIds = [];

        let db;
        let connected = false;

        const conversations = () =>
            db.collection("chat_conversations");

        const messages = () =>
            db.collection("chat_messages");

        // ====================================================
        // CREATE TEST CONVERSATION
        // ====================================================

        async function createConversation(user) {

            const result =
                user.role === "Admin"
                    ? await chatService
                        .createAdminConversation({
                            user,
                            title:
                                `Orchestrator recovery ${randomUUID()}`
                        })

                    : await chatService.openDailySession({
                        user
                    });

            const id = result.conversation.id;

            const mongoId = new ObjectId(id);

            if (
                !createdIds.some(
                    item => item.equals(mongoId)
                )
            ) {
                createdIds.push(mongoId);
            }

            return id;
        }

        // ====================================================
        // EXECUTE ACTUAL ORCHESTRATOR
        // ====================================================

        function send({
            user,
            conversationId,
            clientRequestId,
            generate,
            content = "Explain safe storage."
        }) {

            const orchestrator =
                createChatOrchestrator({
                    chatService,

                    keyManager: {
                        generate
                    }
                });

            return orchestrator.sendMessage({
                user,
                conversationId,
                clientRequestId,
                content
            });
        }

        // ====================================================
        // QUERY SAVED MESSAGES
        // ====================================================

        async function ownMessages(id) {

            return messages()
                .find({
                    conversationId:
                        new ObjectId(id)
                })
                .sort({
                    sequence: 1
                })
                .toArray();
        }

        // ====================================================
        // VERIFY REQUEST LOCK RELEASED
        // ====================================================

        async function assertReleased(id) {

            const conversation =
                await conversations().findOne({
                    _id: new ObjectId(id)
                });

            expect(
                conversation.activeRequest
            ).toBeNull();
        }

        // ====================================================
        // WAIT UNTIL MODEL GENERATION BEGINS
        // ====================================================

        async function waitForModel(started) {

            let timer;

            try {

                await Promise.race([
                    started,

                    new Promise((_, reject) => {
                        timer = setTimeout(
                            () => reject(
                                new Error(
                                    "Model call did not start"
                                )
                            ),
                            10000
                        );
                    })
                ]);

            } finally {

                clearTimeout(timer);
            }
        }

        // ====================================================
        // CLEAN UP ONLY THIS SUITE'S DATA
        // ====================================================

        async function cleanup() {

            if (
                !connected ||
                !createdIds.length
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
        // REQUIRE LOCAL TEST MONGODB
        // ====================================================

        beforeAll(async () => {

            if (
                process.env.NODE_ENV !== "test" ||

                process.env.DB_NAME !==
                    "smart_pharmacy_test" ||

                process.env.MONGODB_DB_NAME !==
                    TEST_DB ||

                process.env.MONGODB_TEST_DB_NAME !==
                    TEST_DB ||

                !process.env.MONGODB_TEST_URI ||

                process.env.MONGODB_URI !==
                    process.env.MONGODB_TEST_URI
            ) {
                throw new Error(
                    "Unsafe test configuration: test databases required"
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

                uri.pathname !== `/${TEST_DB}`
            ) {
                throw new Error(
                    "Only local smart_pharmacy_ai_test is allowed"
                );
            }

            db = await connectMongoDB();

            if (db.databaseName !== TEST_DB) {
                throw new Error(
                    "Connected to the wrong MongoDB database"
                );
            }

            connected = true;

            await chatModel
                .ensureChatConversationIndexes();

            await messageModel
                .ensureChatMessageIndexes();

        }, 60000);

        afterEach(async () => {
            await cleanup();
        });

        afterAll(async () => {

            try {
                await cleanup();
            } finally {
                if (connected) {
                    await closeMongoDB();
                }
            }

        }, 60000);

        // ====================================================
        // TEST 1: GEMINI TIMEOUT ERROR
        // ====================================================

        test(
            "simulated Gemini timeout automatically marks the question failed and releases its lease",
            async () => {

                const id =
                    await createConversation(admin);

                const requestId =
                    `timeout-${randomUUID()}`;

                const secret =
                    "PRIVATE_GEMINI_KEY_SHOULD_NOT_APPEAR";

                const timeout = Object.assign(
                    new Error(
                        `Provider timed out: ${secret}`
                    ),
                    {
                        name: "TimeoutError",
                        code: "ETIMEDOUT"
                    }
                );

                const generate = jest.fn()
                    .mockRejectedValue(timeout);

                const thrown = await send({
                    user: admin,
                    conversationId: id,
                    clientRequestId: requestId,
                    generate
                }).then(
                    () => null,
                    error => error
                );

                expect(thrown)
                    .toBeInstanceOf(Error);

                expect(thrown.status)
                    .toBe(503);

                expect(thrown.message)
                    .not.toContain(secret);

                expect(generate)
                    .toHaveBeenCalledTimes(1);

                const stored =
                    await ownMessages(id);

                expect(stored).toHaveLength(1);

                expect(stored[0]).toMatchObject({
                    sender: "user",
                    clientRequestId: requestId,
                    requestStatus: "failed"
                });

                await assertReleased(id);
            }
        );

        // ====================================================
        // TEST 2: SUCCESSFUL RETRY AFTER TIMEOUT
        // ====================================================

        test(
            "a timeout can be retried with the same ID and saves exactly one answer",
            async () => {

                const id =
                    await createConversation(admin);

                const requestId =
                    `retry-${randomUUID()}`;

                const timeoutGenerate = jest.fn()
                    .mockRejectedValue(
                        Object.assign(
                            new Error("Timed out"),
                            {
                                name: "TimeoutError",
                                code: "ETIMEDOUT"
                            }
                        )
                    );

                await expect(
                    send({
                        user: admin,
                        conversationId: id,
                        clientRequestId: requestId,
                        generate: timeoutGenerate
                    })
                ).rejects.toBeInstanceOf(Error);

                const goodGenerate = jest.fn()
                    .mockResolvedValue({
                        text: "Recovered Gemini answer",
                        slot: 1
                    });

                const retryArgs = {
                    user: admin,
                    conversationId: id,
                    clientRequestId: requestId,
                    generate: goodGenerate
                };

                const completed =
                    await send(retryArgs);

                expect(completed.status)
                    .toBe(201);

                expect(completed.data.state)
                    .toBe("completed");

                const repeated =
                    await send(retryArgs);

                expect(repeated.status)
                    .toBe(200);

                expect(
                    repeated.data.assistantMessage.id
                ).toBe(
                    completed.data.assistantMessage.id
                );

                expect(goodGenerate)
                    .toHaveBeenCalledTimes(1);

                const stored =
                    await ownMessages(id);

                expect(
                    stored.map(item => item.sender)
                ).toEqual([
                    "user",
                    "assistant"
                ]);

                expect(
                    stored[0].requestStatus
                ).toBe("completed");

                await assertReleased(id);
            }
        );

        // ====================================================
        // TEST 3: DUPLICATE WHILE GENERATING
        // ====================================================

        test(
            "an in-flight duplicate reports 202 without a second model call",
            async () => {

                const id =
                    await createConversation(admin);

                const requestId =
                    `processing-${randomUUID()}`;

                let release;
                let signalStarted;

                const started =
                    new Promise(resolve => {
                        signalStarted = resolve;
                    });

                const generate = jest.fn()
                    .mockImplementation(() => {

                        signalStarted();

                        return new Promise(resolve => {
                            release = resolve;
                        });
                    });

                const args = {
                    user: admin,
                    conversationId: id,
                    clientRequestId: requestId,
                    generate
                };

                const pending = send(args);

                const settled = pending.then(
                    value => ({ value }),
                    error => ({ error })
                );

                try {

                    await waitForModel(started);

                    const duplicate =
                        await send(args);

                    expect(duplicate.status)
                        .toBe(202);

                    expect(duplicate.data.state)
                        .toBe("processing");

                    expect(generate)
                        .toHaveBeenCalledTimes(1);

                } finally {

                    if (release) {
                        release({
                            text: "One answer only",
                            slot: 1
                        });
                    }
                }

                const first = await settled;

                if (first.error) {
                    throw first.error;
                }

                expect(first.value.status)
                    .toBe(201);

                const stored =
                    await ownMessages(id);

                expect(
                    stored.map(item => item.sender)
                ).toEqual([
                    "user",
                    "assistant"
                ]);

                await assertReleased(id);
            }
        );

        // ====================================================
        // TEST 4: CLEAR CHAT DURING GEMINI EXECUTION
        // ====================================================

        test(
            "a late Gemini result after daily Clear Chat cannot recreate deleted messages",
            async () => {

                const id =
                    await createConversation(customer);

                const requestId =
                    `late-${randomUUID()}`;

                let release;
                let signalStarted;

                const started =
                    new Promise(resolve => {
                        signalStarted = resolve;
                    });

                const generate = jest.fn()
                    .mockImplementation(() => {

                        signalStarted();

                        return new Promise(resolve => {
                            release = resolve;
                        });
                    });

                const pending = send({
                    user: customer,
                    conversationId: id,
                    clientRequestId: requestId,
                    generate
                });

                // Attach rejection handling immediately.
                const settled = pending.then(
                    value => ({ value }),
                    error => ({ error })
                );

                try {

                    await waitForModel(started);

                    await chatService.clearDailyChat({
                        user: customer,
                        conversationId: id
                    });

                } finally {

                    if (release) {
                        release({
                            text: "This answer is now stale",
                            slot: 1
                        });
                    }
                }

                const outcome = await settled;

                expect(outcome.error)
                    .toBeInstanceOf(Error);

                expect(
                    await ownMessages(id)
                ).toHaveLength(0);

                await assertReleased(id);
            }
        );
    }
);
