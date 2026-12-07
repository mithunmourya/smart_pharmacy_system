
"use strict";

// Phase 7.29.2C — real MongoDB Admin schema verification.
// Uses ONLY the isolated smart_pharmacy_ai_test database.
// Does not create, update, migrate, or delete any document.

const os = require("node:os");
const { MongoClient } = require("mongodb");

const {
  createAdminConversationSchemaReadiness
} = require(
  "../../../ai/memory/admin.conversation-schema-readiness"
);

jest.setTimeout(45000);

const URI = process.env.MONGODB_TEST_URI;
const DATABASE = process.env.MONGODB_TEST_DB_NAME;

const FILTER = {
  role: "Admin",
  kind: "admin"
};

let client;
let conversations;

// =====================================================
// READ-ONLY ADMIN SCHEMA AUDIT
// =====================================================

function audit(now = () => new Date()) {
  return createAdminConversationSchemaReadiness({
    conversationsCollection: conversations,
    now
  }).assertReady();
}

// =====================================================
// CONNECT TO ISOLATED TEST MONGODB
// =====================================================

beforeAll(async () => {

  if (
    !URI ||
    !/^mongodb(\+srv)?:\/\//.test(URI)
  ) {
    throw new Error("MONGODB_TEST_URI_REQUIRED");
  }

  if (DATABASE !== "smart_pharmacy_ai_test") {
    throw new Error("UNSAFE_MONGODB_TEST_DATABASE");
  }

  client = new MongoClient(URI, {
    serverSelectionTimeoutMS: 10000,

    runtimeAdapters: {
      os
    }
  });

  await client.connect();

  conversations = client
    .db(DATABASE)
    .collection("chat_conversations");

}, 45000);

afterAll(async () => {
  if (client) {
    await client.close();
  }
}, 45000);

// =====================================================
// INTEGRATION TESTS
// =====================================================

describe(
  "Phase 7.29.2C — real Admin conversation schema readiness",
  () => {

    // ===============================================
    // TEST 1 — EXISTING ADMIN RECORDS
    // ===============================================

    test(
      "audits all existing test-database Admin conversations",
      async () => {

        const result = await audit();

        const total =
          await conversations.countDocuments(FILTER);

        expect(result).toMatchObject({
          ready: true,
          checked: total
        });

        if (total === 0) {
          console.warn(
            "ADMIN_SCHEMA_AUDIT_EMPTY: No existing Admin conversations; " +
            "creation-model compatibility still needs separate verification."
          );
        }
      }
    );

    // ===============================================
    // TEST 2 — ACTIVE AND EXPIRED LEASES
    // ===============================================

    test(
      "counts live, expired and deleting records accurately",
      async () => {

        const now = new Date();

        const docs = await conversations.find(
          FILTER,
          {
            projection: {
              status: 1,
              activeRequest: 1
            }
          }
        ).toArray();

        const result = await audit(() => now);

        expect(
          result.checked
        ).toBe(docs.length);

        expect(
          result.activeLeases
        ).toBe(
          docs.filter(
            doc => doc.activeRequest != null
          ).length
        );

        expect(
          result.expiredLeases
        ).toBe(
          docs.filter(
            doc =>
              doc.activeRequest != null &&
              doc.activeRequest.expiresAt <= now
          ).length
        );

        expect(
          result.deletingConversations
        ).toBe(
          docs.filter(
            doc => doc.status === "deleting"
          ).length
        );
      }
    );

    // ===============================================
    // TEST 3 — NO DOCUMENT MODIFICATION
    // ===============================================

    test(
      "never modifies existing Admin records",
      async () => {

        const before = await conversations
          .find(FILTER)
          .sort({ _id: 1 })
          .toArray();

        await audit();

        const after = await conversations
          .find(FILTER)
          .sort({ _id: 1 })
          .toArray();

        expect(after).toEqual(before);
      }
    );

    // ===============================================
    // TEST 4 — LEGACY LEASE DETECTION
    // ===============================================

    test(
      "detects obsolete leaseExpiresAt records without mutation",
      async () => {

        const obsolete =
          await conversations.countDocuments({
            ...FILTER,

            "activeRequest.leaseExpiresAt": {
              $exists: true
            }
          });

        expect(obsolete).toBe(0);
      }
    );

    // ===============================================
    // TEST 5 — EXISTING MODEL CONTRACT
    // ===============================================

    test(
      "existing chat model exposes the Admin conversation operations",
      () => {

        const model = require(
          "../../../models/chat.model"
        );

        for (const method of [
          "getChatConversationsCollection",
          "createAdminConversation",
          "findOwnedConversation",
          "markAdminConversationDeleting",
          "deleteAdminConversationRecord"
        ]) {
          expect(
            typeof model[method]
          ).toBe("function");
        }

        // We do not call createAdminConversation here.
        // Its database connection and write behavior
        // must be reviewed before enabling new writes.
      }
    );
  }
);
