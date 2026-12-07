
"use strict";

// =====================================================
// PHASE 7.28.2 — ADMIN MONGODB CHECKPOINTER
//
// Responsibilities:
// - Reuse an existing MongoDB client
// - Create the official MongoDBSaver
// - Initialize required checkpoint indexes
// - Report initialization failures safely
//
// No new MongoDB connection is created here.
// Admin checkpoints have no automatic TTL.
// =====================================================

const {
  MongoDBSaver
} = require("@langchain/langgraph-checkpoint-mongodb");

// =====================================================
// ERROR HELPER
// =====================================================

function checkpointError(code, status = 503) {
  const error = new Error(code);

  error.code = code;
  error.status = status;

  return error;
}

// =====================================================
// CREATE ADMIN MONGODB CHECKPOINTER
// =====================================================

async function createAdminMongoCheckpointer({
  client,
  dbName
} = {}) {

  // Validate the injected MongoDB client.

  if (
    !client ||
    typeof client.db !== "function"
  ) {
    throw checkpointError(
      "ADMIN_CHECKPOINTER_CLIENT_INVALID",
      500
    );
  }

  // Require an explicitly selected database.
  // Do not silently use the production database
  // when running tests.

  if (
    typeof dbName !== "string" ||
    !/^[a-zA-Z0-9_-]{1,63}$/.test(dbName)
  ) {
    throw checkpointError(
      "ADMIN_CHECKPOINTER_DATABASE_INVALID",
      500
    );
  }

  try {
    // Use LangGraph's official MongoDB checkpointer.

    const checkpointer = new MongoDBSaver({
      client,
      dbName,

      checkpointCollectionName:
        "checkpoints",

      checkpointWritesCollectionName:
        "checkpoint_writes"
    });

    // Create the indexes required by MongoDBSaver.
    // setup() returns an array of errors.

    const setupErrors =
      await checkpointer.setup();

    if (
      !Array.isArray(setupErrors) ||
      setupErrors.length > 0
    ) {
      throw new Error(
        "CHECKPOINTER_SETUP_UNSUCCESSFUL"
      );
    }

    return checkpointer;

  } catch (_) {

    // Never expose MongoDB connection strings
    // or internal database errors to API clients.

    throw checkpointError(
      "ADMIN_CHECKPOINTER_INIT_FAILED",
      503
    );
  }
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  createAdminMongoCheckpointer
};
