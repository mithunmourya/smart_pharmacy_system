
"use strict";

require("dotenv").config();

const app = require("./app");

const {
  connectMongoDB,
  getMongoClient,
  closeMongoDB
} = require("./config/mongo");

const {
  ensureChatMessageIndexes
} = require("./models/chatMessage.model");

const {
  initializeAdminChatRuntime
} = require("./ai/services/admin.runtime-initializer");

const PORT = process.env.PORT || 5000;

let server;

// =====================================================
// START SERVER
// =====================================================

async function startServer() {
  try {

    // STEP 1 — CONNECT TO MONGODB
    await connectMongoDB();

    // STEP 2 — ENSURE REQUIRED MESSAGE INDEXES
    //
    // Uses the corrected chatMessage.model.js.
    //
    // Creates missing canonical MongoDB indexes.
    // Does NOT remove old indexes or modify messages.
    //
    // Must run BEFORE Admin pipeline readiness checks.

    await ensureChatMessageIndexes();

    // STEP 3 — INITIALIZE ADMIN LANGGRAPH PIPELINE
    //
    // Verifies index compatibility.
    // Verifies conversation schema.
    // Initializes MongoDBSaver.
    // Registers the Admin pipeline.
    // Registers checkpoint-safe deletion.

    await initializeAdminChatRuntime({
      mongoClient: getMongoClient(),
      dbName: process.env.MONGODB_DB_NAME
    });

    // STEP 4 — START EXPRESS ONLY AFTER READINESS

    server = app.listen(PORT, () => {
      console.log(
        `🚀 Server is successfully running on port ${PORT}`
      );
    });

  } catch (error) {

    console.error(
      "❌ Server startup failed:",
      error?.code || "STARTUP_FAILED"
    );

    process.exitCode = 1;

    await closeMongoDB().catch(() => {});
  }
}

// =====================================================
// GRACEFUL SHUTDOWN
// =====================================================

async function shutdown() {
  try {

    if (server) {
      await new Promise((resolve, reject) => {
        server.close(error =>
          error ? reject(error) : resolve()
        );
      });
    }

    await closeMongoDB();

    console.log("Server shut down gracefully");

  } catch (_) {

    console.error(
      "❌ Server shutdown failed"
    );

    process.exitCode = 1;
  }
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

startServer();
