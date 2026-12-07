
"use strict";

// ======================================================
// PHASE 6 - STEP 3A
// MEDICAL RAG CONFIGURATION
//
// Smart Pharmacy AI Chatbot
//
// Responsibilities:
// - Separate Atlas connection for medical RAG
// - Approved medical reference collections
// - Gemini embedding configuration
// - MongoDB Atlas Vector Search settings
// - Safe retrieval defaults
//
// This module does not:
// - Connect to MongoDB
// - Call Gemini
// - Modify collections
// - Change existing chatbot memory
// ======================================================

// ======================================================
// 1. APPROVED RAG DEFAULTS
// ======================================================

const DEFAULT_RAG_SETTINGS = Object.freeze({
  databaseName: "smart_pharmacy_ai",

  documentsCollection: "rag_documents",
  chunksCollection: "rag_chunks",

  vectorIndexName: "medical_rag_vector_index",
  vectorField: "embedding",
  vectorSimilarity: "cosine",

  embeddingModel: "gemini-embedding-001",
  embeddingDimensions: 768,

  documentTaskType: "RETRIEVAL_DOCUMENT",
  queryTaskType: "RETRIEVAL_QUERY",

  approvalStatus: "approved",
  language: "en",

  defaultRetrievalLimit: 5,
  maximumRetrievalLimit: 8,

  maximumQueryLength: 500,
});

// ======================================================
// 2. CONFIGURATION ERROR
// ======================================================

class RagConfigurationError extends Error {
  constructor(code, message) {
    super(message);

    this.name = "RagConfigurationError";
    this.code = code;
  }
}

// ======================================================
// 3. VALIDATE MONGODB ATLAS URI
//
// Never include the URI in an error message.
// ======================================================

function validateAtlasUri(value) {
  if (
    typeof value !== "string" ||
    !value.trim()
  ) {
    throw new RagConfigurationError(
      "RAG_MONGODB_URI_MISSING",
      "Medical RAG MongoDB connection is not configured"
    );
  }

  const uri = value.trim();

  let parsed;

  try {
    parsed = new URL(uri);
  } catch (_) {
    throw new RagConfigurationError(
      "RAG_MONGODB_URI_INVALID",
      "Invalid Medical RAG MongoDB connection configuration"
    );
  }

  if (
    !["mongodb:", "mongodb+srv:"].includes(
      parsed.protocol
    ) ||
    !parsed.hostname ||
    !parsed.username ||
    !parsed.password
  ) {
    throw new RagConfigurationError(
      "RAG_MONGODB_URI_INVALID",
      "Invalid Medical RAG MongoDB connection configuration"
    );
  }

  // RAG must not accidentally connect to the
  // application's existing local chat database.

  const hostname = parsed.hostname.toLowerCase();

  if (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]"
  ) {
    throw new RagConfigurationError(
      "RAG_MONGODB_URI_INVALID",
      "Medical RAG requires the configured Atlas database"
    );
  }

  return uri;
}

// ======================================================
// 4. DATABASE NAME VALIDATION
// ======================================================

function validateDatabaseName(value) {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(value)
  ) {
    throw new RagConfigurationError(
      "RAG_DATABASE_INVALID",
      "Invalid Medical RAG database configuration"
    );
  }

  return value;
}

// ======================================================
// 5. LOAD RAG CONFIGURATION
//
// RAG_MONGODB_URI is intentionally separate
// from MONGODB_URI / MONGO_URI.
//
// No fallback to the existing chat database.
// ======================================================

function loadRagConfig(env = process.env) {
  if (
    !env ||
    typeof env !== "object" ||
    Array.isArray(env)
  ) {
    throw new RagConfigurationError(
      "RAG_ENV_INVALID",
      "Invalid Medical RAG environment configuration"
    );
  }

  const mongoUri = validateAtlasUri(
    env.RAG_MONGODB_URI
  );

const databaseName = validateDatabaseName(
  env.RAG_MONGODB_DB === undefined
    ? DEFAULT_RAG_SETTINGS.databaseName
    : env.RAG_MONGODB_DB
);

  // ====================================================
  // MONGODB ATLAS CONNECTION
  //
  // IPv4 was confirmed working on the developer's
  // network during Phase 6 Atlas verification.
  // ====================================================

  const mongo = Object.freeze({
    uri: mongoUri,

    databaseName,

    clientOptions: Object.freeze({
      family: 4,
      autoSelectFamily: false,
      serverSelectionTimeoutMS: 15000,
    }),
  });

  // ====================================================
  // APPROVED DOCUMENT COLLECTIONS
  // ====================================================

  const collections = Object.freeze({
    documents:
      DEFAULT_RAG_SETTINGS.documentsCollection,

    chunks:
      DEFAULT_RAG_SETTINGS.chunksCollection,
  });

  // ====================================================
  // VECTOR SEARCH
  // ====================================================

  const vector = Object.freeze({
    indexName:
      DEFAULT_RAG_SETTINGS.vectorIndexName,

    field:
      DEFAULT_RAG_SETTINGS.vectorField,

    similarity:
      DEFAULT_RAG_SETTINGS.vectorSimilarity,
  });

  // ====================================================
  // GEMINI EMBEDDINGS
  //
  // 768 must match the existing Atlas index.
  // The future embedding adapter must normalize
  // reduced-dimensional vectors before storage
  // and retrieval.
  // ====================================================

  const embedding = Object.freeze({
    model:
      DEFAULT_RAG_SETTINGS.embeddingModel,

    dimensions:
      DEFAULT_RAG_SETTINGS.embeddingDimensions,

    normalize: true,

    taskTypes: Object.freeze({
      document:
        DEFAULT_RAG_SETTINGS.documentTaskType,

      query:
        DEFAULT_RAG_SETTINGS.queryTaskType,
    }),
  });

  // ====================================================
  // SAFE RETRIEVAL POLICY
  //
  // Only approved English medical references.
  // No automatic access to unapproved material.
  // ====================================================

  const retrieval = Object.freeze({
    defaultLimit:
      DEFAULT_RAG_SETTINGS.defaultRetrievalLimit,

    maximumLimit:
      DEFAULT_RAG_SETTINGS.maximumRetrievalLimit,

    maximumQueryLength:
      DEFAULT_RAG_SETTINGS.maximumQueryLength,

    approvalStatus:
      DEFAULT_RAG_SETTINGS.approvalStatus,

    language:
      DEFAULT_RAG_SETTINGS.language,
  });

  // ====================================================
  // RETURN IMMUTABLE CONFIGURATION
  //
  // Keep mongo.uri private to backend services.
  // Never send this object to an HTTP client or log it.
  // ====================================================

  return Object.freeze({
    mongo,
    collections,
    vector,
    embedding,
    retrieval,
  });
}

// ======================================================
// 6. EXPORTS
// ======================================================

module.exports = {
  DEFAULT_RAG_SETTINGS,
  RagConfigurationError,
  loadRagConfig,
};
