
"use strict";

// =====================================================
// PHASE 7.28.6C2C — TEST DATABASE INDEX MIGRATION
//
// Removes the known legacy request index ONLY after
// confirming the replacement index is correct.
//
// - Test database only
// - No message deletion
// - No production database access
// - Does not remove unrelated indexes
// - Safe to rerun
// =====================================================

const path = require("node:path");

const {
  MongoClient
} = require("mongodb");

const dotenv = require("dotenv");

const {
  INDEX_NAME,
  ensureAdminRequestMessageIndex
} = require(
  "../ai/memory/admin.request-message-index"
);

// =====================================================
// LOAD TEST ENVIRONMENT
// =====================================================

dotenv.config({
  path: path.resolve(
    __dirname,
    "../.env.test"
  ),
  override: true,
  quiet: true
});

// =====================================================
// CONSTANTS
// =====================================================

const TEST_DB =
  "smart_pharmacy_ai_test";

const LEGACY_NAME =
  "unique_message_request_idx";

// =====================================================
// EXACT INDEX KEY COMPARISON
// =====================================================

function sameKeys(actual, expected) {
  if (
    !actual ||
    typeof actual !== "object"
  ) {
    return false;
  }

  const a = Object.entries(actual);
  const b = Object.entries(expected);

  return (
    a.length === b.length &&
    a.every(
      ([name, direction], i) =>
        name === b[i][0] &&
        direction === b[i][1]
    )
  );
}

// =====================================================
// VALIDATE REPLACEMENT INDEX
// =====================================================

function validReplacement(index) {
  const filter =
    index?.partialFilterExpression;

  return (
    index?.name === INDEX_NAME &&

    index.unique === true &&

    sameKeys(index.key, {
      conversationId: 1,
      memoryVersion: 1,
      clientRequestId: 1
    }) &&

    filter?.sender === "user" &&

    filter?.clientRequestId?.$type ===
      "string" &&

    Object.keys(filter).length === 2
  );
}

// =====================================================
// EXECUTE MIGRATION
// =====================================================

async function main() {
  const uri =
    process.env.MONGODB_TEST_URI;

  const dbName =
    process.env.MONGODB_TEST_DB_NAME;

  // ===============================================
  // PROTECT PRODUCTION DATABASE
  // ===============================================

  if (
    !uri ||
    !/^mongodb(\+srv)?:\/\//.test(uri)
  ) {
    throw new Error(
      "MONGODB_TEST_URI_REQUIRED"
    );
  }

  if (dbName !== TEST_DB) {
    throw new Error(
      "UNSAFE_DATABASE: Only smart_pharmacy_ai_test is allowed"
    );
  }

  const client = new MongoClient(
    uri,
    {
      serverSelectionTimeoutMS: 10000
    }
  );

  try {
    await client.connect();

    const messages =
      client
        .db(TEST_DB)
        .collection("chat_messages");

    // =============================================
    // STEP 1 — ENSURE REPLACEMENT INDEX EXISTS
    // =============================================

    await ensureAdminRequestMessageIndex({
      messagesCollection: messages
    });

    const before =
      await messages.indexes();

    const replacement =
      before.find(
        index =>
          index.name === INDEX_NAME
      );

    if (
      !validReplacement(replacement)
    ) {
      throw new Error(
        "NEW_REQUEST_INDEX_INVALID: Legacy index was not changed"
      );
    }

    // =============================================
    // STEP 2 — FIND LEGACY INDEX
    // =============================================

    const legacy =
      before.find(
        index =>
          index.name === LEGACY_NAME
      );

    if (!legacy) {
      console.log(
        "No legacy index to migrate. Replacement is ready."
      );

      return;
    }

    // =============================================
    // STEP 3 — VERIFY LEGACY INDEX DEFINITION
    //
    // Refuse to remove an unexpected index.
    // =============================================

    if (
      legacy.unique !== true ||

      !sameKeys(legacy.key, {
        conversationId: 1,
        sender: 1,
        clientRequestId: 1
      })
    ) {
      throw new Error(
        "LEGACY_INDEX_UNEXPECTED: No index was dropped"
      );
    }

    // =============================================
    // STEP 4 — REMOVE EXACT LEGACY INDEX
    //
    // No documents or other indexes are deleted.
    // =============================================

    await messages.dropIndex(
      LEGACY_NAME
    );

    // =============================================
    // STEP 5 — VERIFY FINAL INDEX STATE
    // =============================================

    const after =
      await messages.indexes();

    if (
      after.some(
        index =>
          index.name === LEGACY_NAME
      ) ||

      !validReplacement(
        after.find(
          index =>
            index.name === INDEX_NAME
        )
      )
    ) {
      throw new Error(
        "INDEX_MIGRATION_VERIFICATION_FAILED"
      );
    }

    console.log(
      "Test database index migration successful."
    );

    console.log(
      "Retired:",
      LEGACY_NAME
    );

    console.log(
      "Active:",
      INDEX_NAME
    );

    console.log(
      "Chat messages deleted: 0"
    );

  } finally {
    await client.close();
  }
}

// =====================================================
// ERROR HANDLING
// =====================================================

main().catch(error => {
  console.error(
    "Index migration stopped:",
    error.message
  );

  process.exitCode = 1;
});
