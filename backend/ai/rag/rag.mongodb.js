
"use strict";

// ======================================================
// PHASE 6 - STEP 3B
// MEDICAL RAG MONGODB ATLAS CONNECTION
//
// Smart Pharmacy AI Chatbot
//
// Uses a separate Atlas database connection.
// Does not modify the existing chat database.
// ======================================================

const { MongoClient } = require("mongodb");

const {
  loadRagConfig,
} = require("./rag.config");

// ======================================================
// 1. SAFE DATABASE ERROR
// ======================================================

class RagMongoError extends Error {
  constructor(code, message) {
    super(message);

    this.name = "RagMongoError";
    this.code = code;
    this.status = 503;
  }
}

// ======================================================
// 2. CREATE RAG DATABASE CONNECTION
// ======================================================

function createRagMongoConnection({
  config = loadRagConfig(),
  MongoClientClass = MongoClient,
} = {}) {

  if (
    !config ||
    !config.mongo ||
    typeof config.mongo.uri !== "string" ||
    typeof config.mongo.databaseName !== "string" ||
    !config.mongo.clientOptions ||
    !config.collections ||
    !config.vector ||
    typeof MongoClientClass !== "function"
  ) {
    throw new Error(
      "Invalid Medical RAG database configuration"
    );
  }

  let client = null;
  let database = null;
  let connecting = null;

  // ====================================================
  // 3. CONNECT TO MONGODB ATLAS
  //
  // A concurrent request shares the same
  // in-progress connection attempt.
  // ====================================================

  async function connect() {

    if (database !== null) {
      return database;
    }

    if (connecting !== null) {
      return connecting;
    }

    const attempt = (async () => {

      let candidate = null;

      try {

        candidate = new MongoClientClass(
          config.mongo.uri,
          config.mongo.clientOptions
        );

        await candidate.connect();

        const selectedDatabase =
          candidate.db(
            config.mongo.databaseName
          );

        // Confirm an authenticated connection.
        // This command does not modify data.

        await selectedDatabase.command({
          ping: 1,
        });

        client = candidate;
        database = selectedDatabase;

        return database;

      } catch (_) {

        if (candidate !== null) {
          try {
            await candidate.close();
          } catch (_) {
            // Ignore cleanup failure.
          }
        }

        throw new RagMongoError(
          "RAG_DATABASE_UNAVAILABLE",
          "Medical knowledge database is temporarily unavailable"
        );
      }

    })();

    connecting = attempt;

    try {
      return await attempt;
    } finally {
      if (connecting === attempt) {
        connecting = null;
      }
    }
  }

  // ====================================================
  // 4. GET APPROVED RAG COLLECTIONS
  //
  // Collection handles do not automatically create
  // or modify any MongoDB documents.
  // ====================================================

  async function getCollections() {

    const db = await connect();

    return Object.freeze({

      documents: db.collection(
        config.collections.documents
      ),

      chunks: db.collection(
        config.collections.chunks
      ),

    });
  }

  // ====================================================
  // 5. VERIFY VECTOR SEARCH INDEX
  //
  // The existing Atlas index must be:
  // - vectorSearch
  // - READY
  // - Queryable
  //
  // This function never creates or deletes indexes.
  // ====================================================

  async function verifyVectorIndex() {

    const { chunks } =
      await getCollections();

    let indexes;

    try {

      indexes = await chunks
        .listSearchIndexes(
          config.vector.indexName
        )
        .toArray();

    } catch (_) {

      throw new RagMongoError(
        "RAG_VECTOR_INDEX_CHECK_FAILED",
        "Unable to verify the medical knowledge search index"
      );
    }

    const index = indexes.find(
      (item) =>
        item.name ===
        config.vector.indexName
    );

    if (
      !index ||
      index.type !== "vectorSearch" ||
      index.status !== "READY" ||
      index.queryable !== true
    ) {
      throw new RagMongoError(
        "RAG_VECTOR_INDEX_NOT_READY",
        "Medical knowledge search index is not ready"
      );
    }

    // Verify available index field definitions
    // match our approved RAG configuration.

    const fields =
      index.latestDefinition?.fields ??
      index.definition?.fields;

    if (Array.isArray(fields)) {

      const vectorField = fields.find(
        (field) =>
          field.type === "vector" &&
          field.path === config.vector.field
      );

      const dimensions =
        config.embedding?.dimensions;

      if (
        !vectorField ||
        vectorField.numDimensions !== dimensions ||
        vectorField.similarity !==
          config.vector.similarity
      ) {
        throw new RagMongoError(
          "RAG_VECTOR_INDEX_MISMATCH",
          "Medical knowledge search index configuration does not match"
        );
      }

      const filterFields = new Set(
        fields
          .filter(
            (field) =>
              field.type === "filter"
          )
          .map(
            (field) => field.path
          )
      );

      if (
        !filterFields.has("approvalStatus") ||
        !filterFields.has("language")
      ) {
        throw new RagMongoError(
          "RAG_VECTOR_INDEX_MISMATCH",
          "Medical knowledge search filters are not configured"
        );
      }
    }

    // Return only safe metadata.
    // Do not expose database credentials.

    return Object.freeze({
      connected: true,

      database:
        config.mongo.databaseName,

      collection:
        config.collections.chunks,

      indexName:
        config.vector.indexName,

      status: "READY",

      queryable: true,

      dimensions:
        config.embedding.dimensions,
    });
  }

  // ====================================================
  // 6. CLOSE ATLAS CONNECTION
  // ====================================================

  async function close() {

    // Let an in-progress connection finish
    // before closing its client.

    if (connecting !== null) {
      try {
        await connecting;
      } catch (_) {
        // Failed connection was already cleaned up.
      }
    }

    const currentClient = client;

    client = null;
    database = null;

    if (currentClient !== null) {
      await currentClient.close();
    }
  }

  // ====================================================
  // 7. PUBLIC INTERFACE
  // ====================================================

  return Object.freeze({
    connect,
    getCollections,
    verifyVectorIndex,
    close,
  });
}

// ======================================================
// 8. SHARED CONNECTION SINGLETON
// ======================================================

let sharedConnection = null;

function getRagMongoConnection() {

  if (sharedConnection === null) {
    sharedConnection =
      createRagMongoConnection();
  }

  return sharedConnection;
}

// ======================================================
// 9. SAFE APPLICATION SHUTDOWN
// ======================================================

async function closeRagMongoConnection() {

  const current = sharedConnection;

  sharedConnection = null;

  if (current !== null) {
    await current.close();
  }
}

// ======================================================
// 10. OPTIONAL COMMAND-LINE HEALTH CHECK
//
// Running this file directly verifies the
// connection and existing Vector Search index.
//
// Does not modify documents or create indexes.
// ======================================================

if (require.main === module) {

  require("dotenv").config();

  (async () => {

    try {

      const connection =
        getRagMongoConnection();

      const result =
        await connection.verifyVectorIndex();

      console.log(
        "RAG ATLAS CONNECTION SUCCESSFUL"
      );

      console.log(
        "Database:", result.database
      );

      console.log(
        "Collection:", result.collection
      );

      console.log(
        "Vector Index:", result.indexName
      );

      console.log(
        "Index Status:", result.status
      );

      console.log(
        "Queryable:", result.queryable
      );

      console.log(
        "Dimensions:", result.dimensions
      );

    } catch (error) {

      console.error(
        "RAG CONNECTION FAILED:",
        error.code || "RAG_SETUP_FAILED"
      );

      console.error(
        error.message
      );

      process.exitCode = 1;

    } finally {

      try {
        await closeRagMongoConnection();
      } catch (_) {
        process.exitCode = 1;
      }
    }

  })();
}

// ======================================================
// 11. EXPORTS
// ======================================================

module.exports = {
  RagMongoError,
  createRagMongoConnection,
  getRagMongoConnection,
  closeRagMongoConnection,
};
