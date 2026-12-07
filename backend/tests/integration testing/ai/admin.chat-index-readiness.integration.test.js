
"use strict";

// Phase 7.28.6C3D8 — real MongoDB readiness plus fail-closed tests.
// This suite is read-only; it does not create or remove indexes/documents.

const os = require("node:os");
const { MongoClient } = require("mongodb");

const {
  assertAdminChatIndexReadiness
} = require("../../../ai/memory/admin.chat-index-readiness");

const {
  INDEX_NAME: USER_REQUEST_INDEX
} = require("../../../ai/memory/admin.request-message-index");

const {
  ASSISTANT_INDEX
} = require("../../../ai/memory/admin.message-persistence");

jest.setTimeout(45000);

const URI = process.env.MONGODB_TEST_URI;
const DB_NAME = process.env.MONGODB_TEST_DB_NAME;

let client;
let messages;

// =====================================================
// EXPECTED INDEX DEFINITIONS
// =====================================================

const userIndex = () => ({
  name: USER_REQUEST_INDEX,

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
});

const assistantIndex = () => ({
  name: ASSISTANT_INDEX,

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
});

// =====================================================
// MOCK DATABASE INDEX LIST
// =====================================================

function fakeCollection(indexes) {
  return {
    indexes: jest.fn().mockResolvedValue(indexes),
    createIndex: jest.fn(),
    dropIndex: jest.fn(),
    deleteMany: jest.fn(),
    updateMany: jest.fn()
  };
}

const audit = collection =>
  assertAdminChatIndexReadiness({
    messagesCollection: collection
  });

// =====================================================
// REAL MONGODB TEST CONNECTION
// =====================================================

beforeAll(async () => {

  if (
    !URI ||
    !/^mongodb(\+srv)?:\/\//.test(URI)
  ) {
    throw new Error(
      "MONGODB_TEST_URI_REQUIRED"
    );
  }

  if (
    DB_NAME !== "smart_pharmacy_ai_test"
  ) {
    throw new Error(
      "UNSAFE_MONGODB_TEST_DATABASE"
    );
  }

  client = new MongoClient(URI, {
    serverSelectionTimeoutMS: 10000,

    runtimeAdapters: {
      os
    }
  });

  await client.connect();

  messages = client
    .db(DB_NAME)
    .collection("chat_messages");

}, 45000);

afterAll(async () => {
  if (client) {
    await client.close();
  }
}, 45000);

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.28.6C3D8 — Admin chat index readiness",
  () => {

    test(
      "real MongoDB has the required indexes and no conflicting legacy index",
      async () => {

        await expect(
          audit(messages)
        ).resolves.toEqual({
          ready: true,

          indexes: [
            USER_REQUEST_INDEX,
            ASSISTANT_INDEX
          ]
        });
      }
    );

    test(
      "real database audit is strictly read-only",
      async () => {

        const before =
          await messages.indexes();

        const count =
          await messages.countDocuments();

        await audit(messages);

        expect(
          await messages.indexes()
        ).toEqual(before);

        expect(
          await messages.countDocuments()
        ).toBe(count);
      }
    );

    test(
      "accepts the two required indexes alongside unrelated indexes",
      async () => {

        const db = fakeCollection([
          {
            name: "_id_",
            key: { _id: 1 },
            unique: true
          },
          {
            name: "message_sequence_idx",
            key: {
              conversationId: 1,
              sequence: 1
            },
            unique: true
          },
          userIndex(),
          assistantIndex()
        ]);

        await expect(
          audit(db)
        ).resolves.toMatchObject({
          ready: true
        });

        expect(
          db.createIndex
        ).not.toHaveBeenCalled();

        expect(
          db.dropIndex
        ).not.toHaveBeenCalled();

        expect(
          db.deleteMany
        ).not.toHaveBeenCalled();

        expect(
          db.updateMany
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects the old index by its known name",
      async () => {

        const db = fakeCollection([
          userIndex(),
          assistantIndex(),
          {
            name: "unique_message_request_idx",
            unique: true,

            key: {
              conversationId: 1,
              sender: 1,
              clientRequestId: 1
            }
          }
        ]);

        await expect(
          audit(db)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_LEGACY_REQUEST_INDEX_PRESENT",

          status: 503
        });

        expect(
          db.dropIndex
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects conflicting uniqueness under another index name",
      async () => {

        const db = fakeCollection([
          userIndex(),
          assistantIndex(),
          {
            name: "renamed_legacy",
            unique: true,

            key: {
              conversationId: 1,
              sender: 1,
              clientRequestId: 1
            }
          }
        ]);

        await expect(
          audit(db)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_LEGACY_REQUEST_INDEX_PRESENT",

          status: 503
        });
      }
    );

    test(
      "rejects a missing user-request index",
      async () => {

        await expect(
          audit(
            fakeCollection([
              assistantIndex()
            ])
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_USER_REQUEST_INDEX_NOT_READY"
        });
      }
    );

    test(
      "rejects a missing assistant-result index",
      async () => {

        await expect(
          audit(
            fakeCollection([
              userIndex()
            ])
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_ASSISTANT_INDEX_NOT_READY"
        });
      }
    );

    test(
      "rejects a nonunique user-request index",
      async () => {

        const wrong = {
          ...userIndex(),
          unique: false
        };

        await expect(
          audit(
            fakeCollection([
              wrong,
              assistantIndex()
            ])
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_USER_REQUEST_INDEX_NOT_READY"
        });
      }
    );

    test(
      "rejects a user index that includes assistant messages",
      async () => {

        const wrong = {
          ...userIndex(),

          partialFilterExpression: {
            clientRequestId: {
              $type: "string"
            }
          }
        };

        await expect(
          audit(
            fakeCollection([
              wrong,
              assistantIndex()
            ])
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_USER_REQUEST_INDEX_NOT_READY"
        });
      }
    );

    test(
      "rejects a user index without memoryVersion",
      async () => {

        const wrong = {
          ...userIndex(),

          key: {
            conversationId: 1,
            clientRequestId: 1
          }
        };

        await expect(
          audit(
            fakeCollection([
              wrong,
              assistantIndex()
            ])
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_USER_REQUEST_INDEX_NOT_READY"
        });
      }
    );

    test(
      "rejects an assistant index with incorrect sender filter",
      async () => {

        const wrong = {
          ...assistantIndex(),

          partialFilterExpression: {
            sender: "user",

            userMessageId: {
              $type: "objectId"
            }
          }
        };

        await expect(
          audit(
            fakeCollection([
              userIndex(),
              wrong
            ])
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_ASSISTANT_INDEX_NOT_READY"
        });
      }
    );

    test(
      "rejects an assistant index missing uniqueness",
      async () => {

        const wrong = {
          ...assistantIndex(),
          unique: false
        };

        await expect(
          audit(
            fakeCollection([
              userIndex(),
              wrong
            ])
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_ASSISTANT_INDEX_NOT_READY"
        });
      }
    );

    test(
      "database read errors fail closed",
      async () => {

        const db = fakeCollection([]);

        db.indexes.mockRejectedValueOnce(
          new Error(
            "MongoDB unavailable"
          )
        );

        await expect(
          audit(db)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_INDEX_AUDIT_READ_FAILED",

          status: 503
        });
      }
    );

    test(
      "invalid dependency fails before database access",
      async () => {

        await expect(
          audit({})
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHAT_INDEX_AUDIT_CONFIG_INVALID",

          status: 500
        });
      }
    );
  }
);
