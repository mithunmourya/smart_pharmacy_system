
"use strict";

// ============================================================
// CHAT CONVERSATION MODEL - UNIT TESTS
// ============================================================

const { ObjectId } = require("mongodb");

// Mock the existing MongoDB connection.
// No real Atlas connection will be opened.
jest.mock("../../config/mongo", () => ({
    getMongoDB: jest.fn()
}));

const { getMongoDB } = require("../../config/mongo");
const chatModel = require("../../models/chat.model");

describe("Chat Conversation Model Unit Tests", () => {

    const USER_ID = 101;
    const CONVERSATION_ID =
        "507f1f77bcf86cd799439011";

    const IST_DATE = "2026-11-10";

    let collection;
    let database;
    let cursor;

    function futureDate() {
        return new Date(Date.now() + 86400000);
    }

    function makeAdminConversation(overrides = {}) {
        return {
            _id: new ObjectId(CONVERSATION_ID),
            userId: USER_ID,
            role: "Admin",
            kind: "admin",
            adminSlot: 1,
            title: "Inventory Analysis",
            status: "active",
            memoryVersion: 0,
            ...overrides
        };
    }

    function makeDailyConversation(overrides = {}) {
        return {
            _id: new ObjectId(CONVERSATION_ID),
            userId: USER_ID,
            role: "Customer",
            kind: "daily",
            istDate: IST_DATE,
            expiresAt: futureDate(),
            status: "active",
            memoryVersion: 0,
            ...overrides
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();

        // Mock MongoDB cursor methods.
        cursor = {
            sort: jest.fn().mockReturnThis(),
            limit: jest.fn().mockReturnThis(),
            toArray: jest.fn().mockResolvedValue([])
        };

        // Mock the collection methods used by chat.model.js.
        collection = {
            createIndexes: jest.fn().mockResolvedValue([]),

            insertOne: jest.fn().mockResolvedValue({
                acknowledged: true,
                insertedId: new ObjectId()
            }),

            find: jest.fn().mockReturnValue(cursor),

            findOne: jest.fn().mockResolvedValue(null),

            findOneAndUpdate:
                jest.fn().mockResolvedValue(null),

            deleteOne: jest.fn().mockResolvedValue({
                acknowledged: true,
                deletedCount: 1
            }),

            updateOne: jest.fn().mockResolvedValue({
                acknowledged: true,
                matchedCount: 1,
                modifiedCount: 1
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
    // 1. GET CONVERSATION COLLECTION
    // ========================================================

    describe("getChatConversationsCollection", () => {

        test("uses the correct MongoDB collection", () => {
            const result =
                chatModel.getChatConversationsCollection();

            expect(getMongoDB).toHaveBeenCalled();

            expect(database.collection)
                .toHaveBeenCalledWith(
                    "chat_conversations"
                );

            expect(result).toBe(collection);
        });

    });

    // ========================================================
    // 2. CREATE INDEXES
    // ========================================================

    describe("ensureChatConversationIndexes", () => {

        test("creates all four required indexes", async () => {
            const names = [
                "user_role_updatedAt_idx",
                "unique_admin_slot_idx",
                "unique_daily_chat_idx",
                "conversation_expiry_ttl_idx"
            ];

            collection.createIndexes
                .mockResolvedValue(names);

            const result =
                await chatModel.ensureChatConversationIndexes();

            expect(result).toEqual(names);

            expect(collection.createIndexes)
                .toHaveBeenCalledTimes(1);

            const indexes =
                collection.createIndexes.mock.calls[0][0];

            expect(indexes).toHaveLength(4);

            expect(indexes).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        name: "user_role_updatedAt_idx",
                        key: {
                            userId: 1,
                            role: 1,
                            updatedAt: -1
                        }
                    }),

                    expect.objectContaining({
                        name: "unique_admin_slot_idx",
                        unique: true,
                        partialFilterExpression: {
                            kind: "admin"
                        }
                    }),

                    expect.objectContaining({
                        name: "unique_daily_chat_idx",
                        unique: true,
                        partialFilterExpression: {
                            kind: "daily"
                        }
                    }),

                    expect.objectContaining({
                        name: "conversation_expiry_ttl_idx",
                        key: { expiresAt: 1 },
                        expireAfterSeconds: 0
                    })
                ])
            );
        });

    });

    // ========================================================
    // 3. CREATE ADMIN CONVERSATION
    // ========================================================

    describe("createAdminConversation", () => {

        test.each([1, 2, 3, 4, 5])(
            "allows Admin slot %i",
            async (adminSlot) => {
                const result =
                    await chatModel.createAdminConversation({
                        userId: USER_ID,
                        adminSlot,
                        title: "Inventory Analysis"
                    });

                expect(collection.insertOne)
                    .toHaveBeenCalledTimes(1);

                const inserted =
                    collection.insertOne.mock.calls[0][0];

                expect(inserted).toEqual(
                    expect.objectContaining({
                        userId: USER_ID,
                        role: "Admin",
                        kind: "admin",
                        adminSlot,
                        title: "Inventory Analysis",
                        status: "active",
                        lastSequence: 0,
                        memoryVersion: 0,
                        activeRequest: null,
                        graphThreadId: expect.any(String),
                        createdAt: expect.any(Date),
                        updatedAt: expect.any(Date)
                    })
                );

                expect(inserted)
                    .not.toHaveProperty("expiresAt");

                expect(result._id)
                    .toBeInstanceOf(ObjectId);
            }
        );

        test.each([0, 6, -1])(
            "rejects invalid Admin slot %i",
            async (adminSlot) => {
                await expect(
                    chatModel.createAdminConversation({
                        userId: USER_ID,
                        adminSlot,
                        title: "Test"
                    })
                ).rejects.toThrow(
                    "Admin slot must be between 1 and 5"
                );

                expect(collection.insertOne)
                    .not.toHaveBeenCalled();
            }
        );

        test("rejects an invalid user ID", async () => {
            await expect(
                chatModel.createAdminConversation({
                    userId: -10,
                    adminSlot: 1,
                    title: "Test"
                })
            ).rejects.toThrow(
                "userId must be a positive integer"
            );
        });

        test("rejects an empty title", async () => {
            await expect(
                chatModel.createAdminConversation({
                    userId: USER_ID,
                    adminSlot: 1,
                    title: "  "
                })
            ).rejects.toThrow(
                "Conversation title must contain 1 to 120 characters"
            );
        });

        test("trims the conversation title", async () => {
            await chatModel.createAdminConversation({
                userId: USER_ID,
                adminSlot: 1,
                title: "  Sales Report  "
            });

            expect(collection.insertOne)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        title: "Sales Report"
                    })
                );
        });

    });

    // ========================================================
    // 4. LIST ADMIN CONVERSATIONS
    // ========================================================

    describe("listAdminConversations", () => {

        test("lists only active conversations of the Admin", async () => {
            const conversations = [
                makeAdminConversation()
            ];

            cursor.toArray.mockResolvedValue(
                conversations
            );

            const result =
                await chatModel.listAdminConversations(
                    USER_ID
                );

            expect(collection.find).toHaveBeenCalledWith({
                userId: USER_ID,
                role: "Admin",
                kind: "admin",
                status: "active"
            });

            expect(cursor.sort).toHaveBeenCalledWith({
                updatedAt: -1,
                _id: -1
            });

            expect(cursor.limit)
                .toHaveBeenCalledWith(5);

            expect(result).toEqual(conversations);
        });

    });

    // ========================================================
    // 5. FIND OWNED CONVERSATION
    // ========================================================

    describe("findOwnedConversation", () => {

        test("uses Admin ID and role in the query", async () => {
            const conversation =
                makeAdminConversation();

            collection.findOne.mockResolvedValue(
                conversation
            );

            const result =
                await chatModel.findOwnedConversation({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    role: "Admin"
                });

            expect(collection.findOne)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        _id: expect.any(ObjectId),
                        userId: USER_ID,
                        role: "Admin",
                        kind: "admin",
                        status: "active"
                    })
                );

            expect(result).toEqual(conversation);
        });

        test("requires a daily conversation to be unexpired", async () => {
            await chatModel.findOwnedConversation({
                conversationId: CONVERSATION_ID,
                userId: USER_ID,
                role: "Customer"
            });

            expect(collection.findOne)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        userId: USER_ID,
                        role: "Customer",
                        kind: "daily",
                        status: "active",
                        expiresAt: {
                            $gt: expect.any(Date)
                        }
                    })
                );
        });

        test("rejects an invalid conversation ID", async () => {
            await expect(
                chatModel.findOwnedConversation({
                    conversationId: "invalid-id",
                    userId: USER_ID,
                    role: "Admin"
                })
            ).rejects.toThrow(
                "Invalid conversation ID"
            );

            expect(collection.findOne)
                .not.toHaveBeenCalled();
        });

        test("returns null when no owned conversation exists", async () => {
            const result =
                await chatModel.findOwnedConversation({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    role: "Admin"
                });

            expect(result).toBeNull();
        });

    });

    // ========================================================
    // 6. RENAME ADMIN CONVERSATION
    // ========================================================

    describe("renameAdminConversation", () => {

        test("renames only the owner's active Admin chat", async () => {
            const updated = makeAdminConversation({
                title: "Monthly Sales"
            });

            collection.findOneAndUpdate
                .mockResolvedValue(updated);

            const result =
                await chatModel.renameAdminConversation({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    title: "  Monthly Sales  "
                });

            const [filter, update, options] =
                collection.findOneAndUpdate.mock.calls[0];

            expect(filter).toEqual(
                expect.objectContaining({
                    userId: USER_ID,
                    role: "Admin",
                    kind: "admin",
                    status: "active"
                })
            );

            expect(update.$set).toEqual({
                title: "Monthly Sales",
                updatedAt: expect.any(Date)
            });

            expect(options).toEqual({
                returnDocument: "after"
            });

            expect(result).toEqual(updated);
        });

    });

    // ========================================================
    // 7. MARK ADMIN CONVERSATION DELETING
    // ========================================================

    describe("markAdminConversationDeleting", () => {

        test("marks the chat deleting and cancels active request", async () => {
            const deleting = makeAdminConversation({
                status: "deleting"
            });

            collection.findOneAndUpdate
                .mockResolvedValue(deleting);

            await chatModel.markAdminConversationDeleting({
                conversationId: CONVERSATION_ID,
                userId: USER_ID
            });

            const [filter, update] =
                collection.findOneAndUpdate.mock.calls[0];

            expect(filter).toEqual(
                expect.objectContaining({
                    userId: USER_ID,
                    role: "Admin",
                    kind: "admin",
                    status: "active"
                })
            );

            expect(update.$set).toEqual({
                status: "deleting",
                activeRequest: null,
                updatedAt: expect.any(Date)
            });
        });

    });

    // ========================================================
    // 8. DELETE ADMIN CONVERSATION RECORD
    // ========================================================

    describe("deleteAdminConversationRecord", () => {

        test("deletes only a chat marked deleting", async () => {
            const result =
                await chatModel.deleteAdminConversationRecord({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID
                });

            expect(collection.deleteOne)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        _id: expect.any(ObjectId),
                        userId: USER_ID,
                        role: "Admin",
                        kind: "admin",
                        status: "deleting"
                    })
                );

            expect(result.deletedCount).toBe(1);
        });

    });

    // ========================================================
    // 9. FIND OR CREATE DAILY CONVERSATION
    // ========================================================

    describe("findOrCreateDailyConversation", () => {

        test("reuses an existing daily conversation", async () => {
            const existing =
                makeDailyConversation();

            collection.findOne.mockResolvedValue(
                existing
            );

            const result =
                await chatModel.findOrCreateDailyConversation({
                    userId: USER_ID,
                    role: "Customer",
                    istDate: IST_DATE,
                    expiresAt: futureDate()
                });

            expect(result.created).toBe(false);

            expect(result.conversation)
                .toEqual(existing);

            expect(collection.insertOne)
                .not.toHaveBeenCalled();
        });

        test("creates a new daily conversation", async () => {
            const expiresAt = futureDate();

            const result =
                await chatModel.findOrCreateDailyConversation({
                    userId: USER_ID,
                    role: "Pharmacist",
                    istDate: IST_DATE,
                    expiresAt
                });

            expect(collection.insertOne)
                .toHaveBeenCalledWith(
                    expect.objectContaining({
                        userId: USER_ID,
                        role: "Pharmacist",
                        kind: "daily",
                        istDate: IST_DATE,
                        expiresAt,
                        status: "active",
                        lastSequence: 0,
                        memoryVersion: 0,
                        activeRequest: null
                    })
                );

            expect(result.created).toBe(true);

            expect(result.conversation._id)
                .toBeInstanceOf(ObjectId);
        });

        test("handles duplicate daily chat creation", async () => {
            const existing =
                makeDailyConversation();

            collection.findOne
                .mockResolvedValueOnce(null)
                .mockResolvedValueOnce(existing);

            const duplicateError = new Error(
                "Duplicate key"
            );

            duplicateError.code = 11000;

            collection.insertOne
                .mockRejectedValueOnce(
                    duplicateError
                );

            const result =
                await chatModel.findOrCreateDailyConversation({
                    userId: USER_ID,
                    role: "Customer",
                    istDate: IST_DATE,
                    expiresAt: futureDate()
                });

            expect(result.created).toBe(false);

            expect(result.conversation)
                .toEqual(existing);

            expect(collection.findOne)
                .toHaveBeenCalledTimes(2);
        });

        test("does not hide unexpected database errors", async () => {
            const databaseError = new Error(
                "Database unavailable"
            );

            collection.insertOne
                .mockRejectedValueOnce(databaseError);

            await expect(
                chatModel.findOrCreateDailyConversation({
                    userId: USER_ID,
                    role: "Customer",
                    istDate: IST_DATE,
                    expiresAt: futureDate()
                })
            ).rejects.toThrow(
                "Database unavailable"
            );
        });

        test("rejects Admin role for daily chats", async () => {
            await expect(
                chatModel.findOrCreateDailyConversation({
                    userId: USER_ID,
                    role: "Admin",
                    istDate: IST_DATE,
                    expiresAt: futureDate()
                })
            ).rejects.toThrow(
                "Daily conversations require Pharmacist or Customer role"
            );
        });

        test("rejects an invalid IST date format", async () => {
            await expect(
                chatModel.findOrCreateDailyConversation({
                    userId: USER_ID,
                    role: "Customer",
                    istDate: "10-11-2026",
                    expiresAt: futureDate()
                })
            ).rejects.toThrow(
                "istDate must use YYYY-MM-DD format"
            );
        });

        test("rejects a newly created chat with past expiry", async () => {
            await expect(
                chatModel.findOrCreateDailyConversation({
                    userId: USER_ID,
                    role: "Customer",
                    istDate: IST_DATE,
                    expiresAt: new Date(
                        Date.now() - 60000
                    )
                })
            ).rejects.toThrow(
                "Daily conversation expiration must be future"
            );

            expect(collection.insertOne)
                .not.toHaveBeenCalled();
        });

    });

    // ========================================================
    // 10. CLEAR DAILY CONVERSATION
    // ========================================================

    describe("clearDailyConversation", () => {

        test("increments memoryVersion and clears active request", async () => {
            const updated = makeDailyConversation({
                memoryVersion: 1,
                activeRequest: null
            });

            collection.findOneAndUpdate
                .mockResolvedValue(updated);

            const result =
                await chatModel.clearDailyConversation({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    role: "Customer",
                    istDate: IST_DATE
                });

            const [filter, update] =
                collection.findOneAndUpdate.mock.calls[0];

            expect(filter).toEqual(
                expect.objectContaining({
                    userId: USER_ID,
                    role: "Customer",
                    kind: "daily",
                    istDate: IST_DATE,
                    status: "active",
                    expiresAt: {
                        $gt: expect.any(Date)
                    }
                })
            );

            expect(update.$inc).toEqual({
                memoryVersion: 1
            });

            expect(update.$set).toEqual({
                activeRequest: null,
                updatedAt: expect.any(Date)
            });

            expect(result.memoryVersion).toBe(1);
        });

    });

    // ========================================================
    // 11. INCREMENT MESSAGE SEQUENCE
    // ========================================================

    describe("incrementConversationSequence", () => {

        test("atomically increments the Admin message sequence", async () => {
            const updated = makeAdminConversation({
                lastSequence: 4
            });

            collection.findOneAndUpdate
                .mockResolvedValue(updated);

            const result =
                await chatModel.incrementConversationSequence({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    role: "Admin",
                    memoryVersion: 0
                });

            const [filter, update] =
                collection.findOneAndUpdate.mock.calls[0];

            expect(filter).toEqual(
                expect.objectContaining({
                    userId: USER_ID,
                    role: "Admin",
                    status: "active",
                    memoryVersion: 0
                })
            );

            expect(update.$inc).toEqual({
                lastSequence: 1
            });

            expect(result.lastSequence).toBe(4);
        });

        test("checks expiry when incrementing daily messages", async () => {
            await chatModel.incrementConversationSequence({
                conversationId: CONVERSATION_ID,
                userId: USER_ID,
                role: "Customer",
                memoryVersion: 0
            });

            const filter =
                collection.findOneAndUpdate
                    .mock.calls[0][0];

            expect(filter.expiresAt).toEqual({
                $gt: expect.any(Date)
            });
        });

    });

    // ========================================================
    // 12. CLAIM ACTIVE AI REQUEST
    // ========================================================

    describe("claimActiveRequest", () => {

        test("claims the conversation with a request lease", async () => {
            const leaseExpiresAt = new Date(
                Date.now() + 60000
            );

            const updated = makeAdminConversation({
                activeRequest: {
                    clientRequestId: "request-123",
                    memoryVersion: 0,
                    leaseExpiresAt
                }
            });

            collection.findOneAndUpdate
                .mockResolvedValue(updated);

            const result =
                await chatModel.claimActiveRequest({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    role: "Admin",
                    memoryVersion: 0,
                    clientRequestId: "request-123",
                    leaseExpiresAt
                });

            const [filter, update] =
                collection.findOneAndUpdate.mock.calls[0];

            expect(filter).toEqual(
                expect.objectContaining({
                    userId: USER_ID,
                    role: "Admin",
                    status: "active",
                    memoryVersion: 0,

                    $or: [
                        { activeRequest: null },
                        {
                            "activeRequest.leaseExpiresAt": {
                                $lte: expect.any(Date)
                            }
                        }
                    ]
                })
            );

            expect(update.$set.activeRequest)
                .toEqual({
                    clientRequestId: "request-123",
                    memoryVersion: 0,
                    startedAt: expect.any(Date),
                    leaseExpiresAt
                });

            expect(result).toEqual(updated);
        });

        test("returns null when request cannot be claimed", async () => {
            const result =
                await chatModel.claimActiveRequest({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    role: "Admin",
                    memoryVersion: 0,
                    clientRequestId: "request-123",
                    leaseExpiresAt: futureDate()
                });

            expect(result).toBeNull();
        });

        test("rejects an expired request lease", async () => {
            await expect(
                chatModel.claimActiveRequest({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    role: "Admin",
                    memoryVersion: 0,
                    clientRequestId: "request-123",
                    leaseExpiresAt: new Date(
                        Date.now() - 60000
                    )
                })
            ).rejects.toThrow(
                "Request lease must expire in the future"
            );

            expect(collection.findOneAndUpdate)
                .not.toHaveBeenCalled();
        });

    });

    // ========================================================
    // 13. RELEASE ACTIVE AI REQUEST
    // ========================================================

    describe("releaseActiveRequest", () => {

        test("releases only the matching request", async () => {
            const result =
                await chatModel.releaseActiveRequest({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    role: "Admin",
                    memoryVersion: 0,
                    clientRequestId: "request-123"
                });

            const [filter, update] =
                collection.updateOne.mock.calls[0];

            expect(filter).toEqual(
                expect.objectContaining({
                    userId: USER_ID,
                    role: "Admin",
                    memoryVersion: 0,

                    "activeRequest.clientRequestId":
                        "request-123",

                    "activeRequest.memoryVersion": 0
                })
            );

            expect(update.$set).toEqual({
                activeRequest: null,
                updatedAt: expect.any(Date)
            });

            expect(result.modifiedCount).toBe(1);
        });

        test("reports no modification when request does not match", async () => {
            collection.updateOne.mockResolvedValue({
                acknowledged: true,
                matchedCount: 0,
                modifiedCount: 0
            });

            const result =
                await chatModel.releaseActiveRequest({
                    conversationId: CONVERSATION_ID,
                    userId: USER_ID,
                    role: "Customer",
                    memoryVersion: 0,
                    clientRequestId: "wrong-request"
                });

            expect(result.modifiedCount).toBe(0);
        });

    });

});
