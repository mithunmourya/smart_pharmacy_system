
"use strict";

// ============================================================
// CHAT MESSAGE MODEL - UNIT TESTS
// ============================================================

const { ObjectId } = require("mongodb");

// Mock MongoDB connection to prevent real database access.
jest.mock("../../config/mongo", () => ({
    getMongoDB: jest.fn()
}));

const { getMongoDB } = require("../../config/mongo");

const messageModel = require(
    "../../models/chatMessage.model"
);

describe("Chat Message Model Unit Tests", () => {

    const CONVERSATION_ID = "507f1f77bcf86cd799439011";
    const REQUEST_ID = "request-123";
    const MEMORY_VERSION = 0;

    let collection;
    let database;
    let cursor;

    function futureDate() {
        return new Date(Date.now() + 86400000);
    }

    function pastDate() {
        return new Date(Date.now() - 86400000);
    }

    function makeMessage(sequence, overrides = {}) {
        return {
            _id: new ObjectId(),
            conversationId: new ObjectId(CONVERSATION_ID),
            sequence,
            sender: "user",
            content: `Message ${sequence}`,
            memoryVersion: MEMORY_VERSION,
            createdAt: new Date(),
            ...overrides
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();

        // Mock the MongoDB cursor.
        cursor = {
            sort: jest.fn().mockReturnThis(),
            limit: jest.fn().mockReturnThis(),
            toArray: jest.fn().mockResolvedValue([])
        };

        // Mock the MongoDB collection.
        collection = {
            createIndexes: jest.fn().mockResolvedValue([]),

            insertOne: jest.fn().mockResolvedValue({
                acknowledged: true,
                insertedId: new ObjectId()
            }),

            findOne: jest.fn().mockResolvedValue(null),

            findOneAndUpdate:
                jest.fn().mockResolvedValue(null),

            find: jest.fn().mockReturnValue(cursor),

            deleteMany: jest.fn().mockResolvedValue({
                acknowledged: true,
                deletedCount: 3
            })
        };

        database = {
            collection: jest.fn().mockReturnValue(
                collection
            )
        };

        getMongoDB.mockReturnValue(database);
    });

    // ========================================================
    // 1. GET CHAT MESSAGES COLLECTION
    // ========================================================

    describe("getChatMessagesCollection", () => {

        test("uses the chat_messages collection", () => {
            const result =
                messageModel.getChatMessagesCollection();

            expect(getMongoDB).toHaveBeenCalled();

            expect(database.collection)
                .toHaveBeenCalledWith("chat_messages");

            expect(result).toBe(collection);
        });

    });

    // ========================================================
    // 2. ENSURE MESSAGE INDEXES
    // ========================================================

    describe("ensureChatMessageIndexes", () => {

        test("creates all five message indexes", async () => {
            const indexNames = [
                "unique_conversation_sequence_idx",
                "conversation_version_sequence_idx",
                "unique_chat_user_request_generation_idx",
                "unique_admin_assistant_user_turn_idx",
                "message_expiry_ttl_idx"
            ];

            collection.createIndexes
                .mockResolvedValue(indexNames);

            const result =
                await messageModel.ensureChatMessageIndexes();

            expect(result).toEqual(indexNames);

            expect(collection.createIndexes)
                .toHaveBeenCalledTimes(1);

            const indexes =
                collection.createIndexes.mock.calls[0][0];

            expect(indexes).toHaveLength(5);

            expect(indexes.map(index => index.name))
                .toEqual(indexNames);

            // Never recreate the obsolete unique index.
            expect(indexes.map(index => index.name))
                .not.toContain("unique_message_request_idx");

            expect(indexes).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        name: "unique_conversation_sequence_idx",
                        key: {
                            conversationId: 1,
                            sequence: 1
                        },
                        unique: true
                    }),

                    expect.objectContaining({
                        name: "conversation_version_sequence_idx",
                        key: {
                            conversationId: 1,
                            memoryVersion: 1,
                            sequence: -1
                        }
                    }),

                    // The user-request uniqueness is scoped
                    // to the current conversation generation.
                    expect.objectContaining({
                        name: "unique_chat_user_request_generation_idx",
                        key: {
                            conversationId: 1,
                            memoryVersion: 1,
                            clientRequestId: 1
                        },
                        unique: true,
                        partialFilterExpression: {
                            sender: "user",
                            clientRequestId: {
                                $type: "string"
                            }
                        }
                    }),

                    // Only assistants linked to a user
                    // message are covered by this index.
                    expect.objectContaining({
                        name: "unique_admin_assistant_user_turn_idx",
                        key: {
                            conversationId: 1,
                            memoryVersion: 1,
                            userMessageId: 1
                        },
                        unique: true,
                        partialFilterExpression: {
                            sender: "assistant",
                            userMessageId: {
                                $type: "objectId"
                            }
                        }
                    }),

                    expect.objectContaining({
                        name: "message_expiry_ttl_idx",
                        key: {
                            expiresAt: 1
                        },
                        expireAfterSeconds: 0
                    })
                ])
            );
        });

    });

    // ========================================================
    // 3. FIND USER MESSAGE BY REQUEST ID
    // ========================================================

    describe("findUserMessageByRequestId", () => {

        test("finds a user message using request ID and version", async () => {
            const message = makeMessage(1, {
                clientRequestId: REQUEST_ID
            });

            collection.findOne.mockResolvedValue(message);

            const result =
                await messageModel.findUserMessageByRequestId({
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION
                });

            expect(collection.findOne)
                .toHaveBeenCalledWith({
                    conversationId: expect.any(ObjectId),
                    sender: "user",
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION
                });

            expect(result).toEqual(message);
        });

        test("returns null when request does not exist", async () => {
            const result =
                await messageModel.findUserMessageByRequestId({
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION
                });

            expect(result).toBeNull();
        });

        test("rejects an empty request ID", async () => {
            await expect(
                messageModel.findUserMessageByRequestId({
                    conversationId: CONVERSATION_ID,
                    clientRequestId: "",
                    memoryVersion: MEMORY_VERSION
                })
            ).rejects.toThrow(
                "Invalid clientRequestId"
            );

            expect(collection.findOne)
                .not.toHaveBeenCalled();
        });

    });

    // ========================================================
    // 4. CREATE USER MESSAGE
    // ========================================================

    describe("createUserMessage", () => {

        test("creates a pending user message", async () => {
            const result =
                await messageModel.createUserMessage({
                    conversationId: CONVERSATION_ID,
                    sequence: 1,
                    content: "  Is Paracetamol available?  ",
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID
                });

            expect(collection.insertOne)
                .toHaveBeenCalledTimes(1);

            const inserted =
                collection.insertOne.mock.calls[0][0];

            expect(inserted).toEqual(
                expect.objectContaining({
                    conversationId: expect.any(ObjectId),
                    sequence: 1,
                    sender: "user",
                    content: "Is Paracetamol available?",
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID,
                    requestStatus: "pending",
                    createdAt: expect.any(Date)
                })
            );

            // Admin messages do not expire.
            expect(inserted)
                .not.toHaveProperty("expiresAt");

            expect(result._id)
                .toBeInstanceOf(ObjectId);
        });

        test("stores expiration for daily messages", async () => {
            const expiresAt = futureDate();

            await messageModel.createUserMessage({
                conversationId: CONVERSATION_ID,
                sequence: 1,
                content: "Check medicine stock",
                memoryVersion: MEMORY_VERSION,
                clientRequestId: REQUEST_ID,
                expiresAt
            });

            expect(collection.insertOne)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        expiresAt
                    })
                );
        });

        test("rejects empty message content", async () => {
            await expect(
                messageModel.createUserMessage({
                    conversationId: CONVERSATION_ID,
                    sequence: 1,
                    content: "   ",
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID
                })
            ).rejects.toThrow(
                "Message content must contain 1 to 2000 characters"
            );

            expect(collection.insertOne)
                .not.toHaveBeenCalled();
        });

        test("rejects messages longer than 2000 characters", async () => {
            await expect(
                messageModel.createUserMessage({
                    conversationId: CONVERSATION_ID,
                    sequence: 1,
                    content: "A".repeat(2001),
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID
                })
            ).rejects.toThrow(
                "Message content must contain 1 to 2000 characters"
            );
        });

        test("rejects invalid sequence numbers", async () => {
            await expect(
                messageModel.createUserMessage({
                    conversationId: CONVERSATION_ID,
                    sequence: 0,
                    content: "Hello",
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID
                })
            ).rejects.toThrow(
                "sequence must be a positive integer"
            );
        });

        test("rejects negative memory versions", async () => {
            await expect(
                messageModel.createUserMessage({
                    conversationId: CONVERSATION_ID,
                    sequence: 1,
                    content: "Hello",
                    memoryVersion: -1,
                    clientRequestId: REQUEST_ID
                })
            ).rejects.toThrow(
                "Invalid memoryVersion"
            );
        });

        test("rejects expired daily messages", async () => {
            await expect(
                messageModel.createUserMessage({
                    conversationId: CONVERSATION_ID,
                    sequence: 1,
                    content: "Hello",
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID,
                    expiresAt: pastDate()
                })
            ).rejects.toThrow(
                "expiresAt must be in the future"
            );

            expect(collection.insertOne)
                .not.toHaveBeenCalled();
        });

        test("propagates MongoDB duplicate-key errors", async () => {
            const error = new Error("Duplicate key");
            error.code = 11000;

            collection.insertOne
                .mockRejectedValueOnce(error);

            await expect(
                messageModel.createUserMessage({
                    conversationId: CONVERSATION_ID,
                    sequence: 1,
                    content: "Hello",
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID
                })
            ).rejects.toMatchObject({
                code: 11000
            });
        });

    });

    // ========================================================
    // 5. MARK USER MESSAGE PROCESSING
    // ========================================================

    describe("markUserMessageProcessing", () => {

        test("moves pending or failed messages to processing", async () => {
            const updated = makeMessage(1, {
                requestStatus: "processing",
                clientRequestId: REQUEST_ID
            });

            collection.findOneAndUpdate
                .mockResolvedValue(updated);

            const result =
                await messageModel.markUserMessageProcessing({
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION
                });

            const [filter, update, options] =
                collection.findOneAndUpdate.mock.calls[0];

            expect(filter).toEqual(
                expect.objectContaining({
                    conversationId: expect.any(ObjectId),
                    sender: "user",
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION,
                    requestStatus: {
                        $in: ["pending", "failed"]
                    }
                })
            );

            expect(update.$set).toEqual({
                requestStatus: "processing",
                updatedAt: expect.any(Date)
            });

            expect(update.$unset).toEqual({
                failedAt: ""
            });

            expect(options).toEqual({
                returnDocument: "after"
            });

            expect(result).toEqual(updated);
        });

        test("returns null if no eligible message exists", async () => {
            const result =
                await messageModel.markUserMessageProcessing({
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION
                });

            expect(result).toBeNull();
        });

    });

    // ========================================================
    // 6. CREATE ASSISTANT MESSAGE
    // ========================================================

    describe("createAssistantMessage", () => {

        test("creates a completed AI response record", async () => {
            const result =
                await messageModel.createAssistantMessage({
                    conversationId: CONVERSATION_ID,
                    sequence: 2,
                    content: "  Paracetamol is available.  ",
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID
                });

            const inserted =
                collection.insertOne.mock.calls[0][0];

            expect(inserted).toEqual(
                expect.objectContaining({
                    conversationId: expect.any(ObjectId),
                    sequence: 2,
                    sender: "assistant",
                    content: "Paracetamol is available.",
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID,
                    createdAt: expect.any(Date)
                })
            );

            expect(inserted)
                .not.toHaveProperty("requestStatus");

            expect(result._id)
                .toBeInstanceOf(ObjectId);
        });

        test("stores daily expiration for AI responses", async () => {
            const expiresAt = futureDate();

            await messageModel.createAssistantMessage({
                conversationId: CONVERSATION_ID,
                sequence: 2,
                content: "Medicine is available.",
                memoryVersion: MEMORY_VERSION,
                clientRequestId: REQUEST_ID,
                expiresAt
            });

            expect(collection.insertOne)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        expiresAt
                    })
                );
        });

        test("rejects AI responses longer than 20000 characters", async () => {
            await expect(
                messageModel.createAssistantMessage({
                    conversationId: CONVERSATION_ID,
                    sequence: 2,
                    content: "A".repeat(20001),
                    memoryVersion: MEMORY_VERSION,
                    clientRequestId: REQUEST_ID
                })
            ).rejects.toThrow(
                "Message content must contain 1 to 20000 characters"
            );
        });

    });

    // ========================================================
    // 7. MARK USER MESSAGE COMPLETED
    // ========================================================

    describe("markUserMessageCompleted", () => {

        test("marks a processing request as completed", async () => {
            const completed = makeMessage(1, {
                requestStatus: "completed"
            });

            collection.findOneAndUpdate
                .mockResolvedValue(completed);

            const result =
                await messageModel.markUserMessageCompleted({
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION
                });

            const [filter, update, options] =
                collection.findOneAndUpdate.mock.calls[0];

            expect(filter.requestStatus)
                .toBe("processing");

            expect(filter.clientRequestId)
                .toBe(REQUEST_ID);

            expect(update.$set).toEqual({
                requestStatus: "completed",
                completedAt: expect.any(Date),
                updatedAt: expect.any(Date)
            });

            expect(options).toEqual({
                returnDocument: "after"
            });

            expect(result).toEqual(completed);
        });

    });

    // ========================================================
    // 8. MARK USER MESSAGE FAILED
    // ========================================================

    describe("markUserMessageFailed", () => {

        test("marks a pending or processing request as failed", async () => {
            const failed = makeMessage(1, {
                requestStatus: "failed"
            });

            collection.findOneAndUpdate
                .mockResolvedValue(failed);

            const result =
                await messageModel.markUserMessageFailed({
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION
                });

            const [filter, update] =
                collection.findOneAndUpdate.mock.calls[0];

            expect(filter.requestStatus).toEqual({
                $in: ["pending", "processing"]
            });

            expect(update.$set).toEqual({
                requestStatus: "failed",
                failedAt: expect.any(Date),
                updatedAt: expect.any(Date)
            });

            expect(result).toEqual(failed);
        });

    });

    // ========================================================
    // 9. FIND ASSISTANT MESSAGE BY REQUEST ID
    // ========================================================

    describe("findAssistantMessageByRequestId", () => {

        test("finds the AI response for a request", async () => {
            const answer = makeMessage(2, {
                sender: "assistant",
                content: "Medicine is available.",
                clientRequestId: REQUEST_ID
            });

            collection.findOne.mockResolvedValue(answer);

            const result =
                await messageModel.findAssistantMessageByRequestId({
                    conversationId: CONVERSATION_ID,
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION
                });

            expect(collection.findOne)
                .toHaveBeenCalledWith({
                    conversationId: expect.any(ObjectId),
                    sender: "assistant",
                    clientRequestId: REQUEST_ID,
                    memoryVersion: MEMORY_VERSION
                });

            expect(result).toEqual(answer);
        });

    });

    // ========================================================
    // 10. LIST CONVERSATION MESSAGES
    // ========================================================

    describe("listConversationMessages", () => {

        test("returns messages in chronological order", async () => {
            // MongoDB returns newest first.
            cursor.toArray.mockResolvedValue([
                makeMessage(6),
                makeMessage(5),
                makeMessage(4),
                makeMessage(3)
            ]);

            const result =
                await messageModel.listConversationMessages({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: MEMORY_VERSION,
                    limit: 3
                });

            expect(cursor.sort)
                .toHaveBeenCalledWith({
                    sequence: -1
                });

            // One extra record checks whether
            // another page exists.
            expect(cursor.limit)
                .toHaveBeenCalledWith(4);

            expect(result.messages.map(m => m.sequence))
                .toEqual([4, 5, 6]);

            expect(result.hasMore).toBe(true);
            expect(result.nextCursor).toBe(4);
        });

        test("returns hasMore false for the last page", async () => {
            cursor.toArray.mockResolvedValue([
                makeMessage(2),
                makeMessage(1)
            ]);

            const result =
                await messageModel.listConversationMessages({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: MEMORY_VERSION,
                    limit: 30
                });

            expect(result.messages.map(m => m.sequence))
                .toEqual([1, 2]);

            expect(result.hasMore).toBe(false);
            expect(result.nextCursor).toBeNull();
        });

        test("uses beforeSequence for pagination", async () => {
            await messageModel.listConversationMessages({
                conversationId: CONVERSATION_ID,
                memoryVersion: MEMORY_VERSION,
                limit: 10,
                beforeSequence: 15
            });

            const filter =
                collection.find.mock.calls[0][0];

            expect(filter).toEqual(
                expect.objectContaining({
                    conversationId: expect.any(ObjectId),
                    memoryVersion: MEMORY_VERSION,
                    sequence: {
                        $lt: 15
                    }
                })
            );
        });

        test("filters expired messages", async () => {
            await messageModel.listConversationMessages({
                conversationId: CONVERSATION_ID,
                memoryVersion: MEMORY_VERSION
            });

            const filter =
                collection.find.mock.calls[0][0];

            expect(filter.$or).toEqual([
                {
                    expiresAt: {
                        $exists: false
                    }
                },
                {
                    expiresAt: {
                        $gt: expect.any(Date)
                    }
                }
            ]);
        });

        test("rejects page sizes above 50", async () => {
            await expect(
                messageModel.listConversationMessages({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: MEMORY_VERSION,
                    limit: 51
                })
            ).rejects.toThrow(
                "limit must be between 1 and 50"
            );
        });

        test("rejects invalid pagination cursors", async () => {
            await expect(
                messageModel.listConversationMessages({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: MEMORY_VERSION,
                    beforeSequence: 0
                })
            ).rejects.toThrow(
                "sequence must be a positive integer"
            );
        });

    });

    // ========================================================
    // 11. GET RECENT CONVERSATION MESSAGES
    // ========================================================

    describe("getRecentConversationMessages", () => {

        test("returns recent AI context in chronological order", async () => {
            cursor.toArray.mockResolvedValue([
                makeMessage(5),
                makeMessage(4),
                makeMessage(3)
            ]);

            const result =
                await messageModel.getRecentConversationMessages({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: MEMORY_VERSION,
                    limit: 3
                });

            expect(cursor.sort)
                .toHaveBeenCalledWith({
                    sequence: -1
                });

            expect(cursor.limit)
                .toHaveBeenCalledWith(3);

            expect(result.map(m => m.sequence))
                .toEqual([3, 4, 5]);
        });

        test("can exclude the current user question", async () => {
            await messageModel.getRecentConversationMessages({
                conversationId: CONVERSATION_ID,
                memoryVersion: MEMORY_VERSION,
                beforeSequence: 10,
                limit: 5
            });

            expect(collection.find)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        sequence: {
                            $lt: 10
                        }
                    })
                );
        });

        test("rejects context limits above 20", async () => {
            await expect(
                messageModel.getRecentConversationMessages({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: MEMORY_VERSION,
                    limit: 21
                })
            ).rejects.toThrow(
                "limit must be between 1 and 20"
            );
        });

    });

    // ========================================================
    // 12. DELETE ALL CONVERSATION MESSAGES
    // ========================================================

    describe("deleteConversationMessages", () => {

        test("deletes messages by conversation ID", async () => {
            const result =
                await messageModel.deleteConversationMessages({
                    conversationId: CONVERSATION_ID
                });

            expect(collection.deleteMany)
                .toHaveBeenCalledWith({
                    conversationId: expect.any(ObjectId)
                });

            expect(result.deletedCount).toBe(3);
        });

        test("rejects invalid conversation IDs", async () => {
            await expect(
                messageModel.deleteConversationMessages({
                    conversationId: "wrong-id"
                })
            ).rejects.toThrow(
                "Invalid conversationId"
            );

            expect(collection.deleteMany)
                .not.toHaveBeenCalled();
        });

    });

    // ========================================================
    // 13. DELETE OLD MEMORY VERSIONS
    // ========================================================

    describe("deleteMessagesBeforeVersion", () => {

        test("deletes messages older than current memoryVersion", async () => {
            const result =
                await messageModel.deleteMessagesBeforeVersion({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: 3
                });

            expect(collection.deleteMany)
                .toHaveBeenCalledWith({
                    conversationId: expect.any(ObjectId),

                    memoryVersion: {
                        $lt: 3
                    }
                });

            expect(result.deletedCount).toBe(3);
        });

        test("rejects negative memory versions", async () => {
            await expect(
                messageModel.deleteMessagesBeforeVersion({
                    conversationId: CONVERSATION_ID,
                    memoryVersion: -1
                })
            ).rejects.toThrow(
                "Invalid memoryVersion"
            );

            expect(collection.deleteMany)
                .not.toHaveBeenCalled();
        });

    });

});
