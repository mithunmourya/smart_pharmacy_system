
"use strict";

// ======================================================
// PHASE 6 - STEP 3E
// GEMINI MEDICAL RAG EMBEDDINGS
//
// Generates 768-dimensional normalized vectors.
//
// Uses:
// - gemini-embedding-001
// - RETRIEVAL_DOCUMENT for approved chunks
// - RETRIEVAL_QUERY for search queries
//
// Does not write to MongoDB or publish chunks.
// ======================================================

const {
  createHash,
} = require("node:crypto");

const {
  DEFAULT_RAG_SETTINGS,
} = require("./rag.config");

// ======================================================
// 1. CONFIGURATION
// ======================================================

const DEFAULT_EMBEDDING_OPTIONS =
  Object.freeze({
    model:
      DEFAULT_RAG_SETTINGS.embeddingModel,

    dimensions:
      DEFAULT_RAG_SETTINGS.embeddingDimensions,

    documentTaskType:
      DEFAULT_RAG_SETTINGS.documentTaskType,

    queryTaskType:
      DEFAULT_RAG_SETTINGS.queryTaskType,

    maxDocumentChars: 2800,

    maxQueryChars:
      DEFAULT_RAG_SETTINGS.maximumQueryLength,

    timeoutMs: 30000,
  });

// ======================================================
// 2. SAFE ERRORS
// ======================================================

class RagEmbeddingError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "RagEmbeddingError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new RagEmbeddingError(
    status,
    code,
    message
  );
}

// ======================================================
// 3. LAZY GOOGLE SDK CLIENT
//
// The SDK is loaded only when needed.
// ======================================================

function createGoogleClient({ apiKey }) {
  const {
    GoogleGenAI,
  } = require("@google/genai");

  return new GoogleGenAI({
    apiKey,
  });
}

// ======================================================
// 4. HASH HELPER
// ======================================================

function sha256(text) {
  return createHash("sha256")
    .update(text, "utf8")
    .digest("hex");
}

// ======================================================
// 5. VALIDATE QUERY TEXT
// ======================================================

function validateQuery(query) {
  if (typeof query !== "string") {
    fail(
      400,
      "RAG_EMBEDDING_QUERY_INVALID",
      "Invalid medical knowledge search query"
    );
  }

  const normalized = query
    .normalize("NFC")
    .trim();

  if (
    normalized.length < 1 ||
    normalized.length >
      DEFAULT_EMBEDDING_OPTIONS.maxQueryChars ||
    normalized.includes("\u0000")
  ) {
    fail(
      400,
      "RAG_EMBEDDING_QUERY_INVALID",
      "Invalid medical knowledge search query"
    );
  }

  return normalized;
}

// ======================================================
// 6. VALIDATE STAGED DOCUMENT CHUNK
//
// Chunks must come from the approved-document
// chunking pipeline.
//
// Embedding does not mean publication.
// ======================================================

function validateChunk(chunk) {
  if (
    !chunk ||
    typeof chunk !== "object" ||
    Array.isArray(chunk)
  ) {
    fail(
      400,
      "RAG_EMBEDDING_CHUNK_INVALID",
      "Invalid medical reference chunk"
    );
  }

  if (
    chunk.approvalStatus !== "pending" ||
    chunk.embeddingStatus !== "pending"
  ) {
    fail(
      409,
      "RAG_EMBEDDING_CHUNK_NOT_PENDING",
      "Medical reference chunk is not pending embedding"
    );
  }

  if (
    typeof chunk.chunkKey !== "string" ||
    !/^[a-f0-9]{64}$/.test(chunk.chunkKey) ||

    typeof chunk.title !== "string" ||
    chunk.title.trim().length < 5 ||
    chunk.title.length > 200 ||

    typeof chunk.content !== "string" ||
    chunk.content.length < 1 ||
    chunk.content.length >
      DEFAULT_EMBEDDING_OPTIONS.maxDocumentChars ||

    chunk.content !== chunk.content.trim() ||
    chunk.content.includes("\u0000") ||

    chunk.language !== "en" ||

    typeof chunk.contentHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(
      chunk.contentHash
    )
  ) {
    fail(
      400,
      "RAG_EMBEDDING_CHUNK_INVALID",
      "Invalid medical reference chunk"
    );
  }

  if (
    sha256(chunk.content) !==
    chunk.contentHash
  ) {
    fail(
      409,
      "RAG_EMBEDDING_CONTENT_MISMATCH",
      "Medical reference chunk content has changed"
    );
  }

  return Object.freeze({
    chunkKey: chunk.chunkKey,
    title: chunk.title.trim(),
    content: chunk.content,
  });
}

// ======================================================
// 7. VALIDATE AND NORMALIZE GEMINI VECTOR
//
// gemini-embedding-001 requires normalization
// when using reduced output dimensions.
// ======================================================

function normalizeVector(response) {
  const embeddings =
    response?.embeddings;

  if (
    !Array.isArray(embeddings) ||
    embeddings.length !== 1
  ) {
    fail(
      502,
      "RAG_EMBEDDING_RESPONSE_INVALID",
      "Gemini returned an invalid embedding"
    );
  }

  const values =
    embeddings[0]?.values;

  if (
    !Array.isArray(values) ||
    values.length !==
      DEFAULT_EMBEDDING_OPTIONS.dimensions ||
    !values.every(
      (value) =>
        typeof value === "number" &&
        Number.isFinite(value)
    )
  ) {
    fail(
      502,
      "RAG_EMBEDDING_RESPONSE_INVALID",
      "Gemini returned an invalid embedding"
    );
  }

  const magnitude =
    Math.hypot(...values);

  if (
    !Number.isFinite(magnitude) ||
    magnitude <= 0
  ) {
    fail(
      502,
      "RAG_EMBEDDING_RESPONSE_INVALID",
      "Gemini returned an invalid embedding"
    );
  }

  const normalized = values.map(
    (value) => value / magnitude
  );

  if (
    !normalized.every(Number.isFinite)
  ) {
    fail(
      502,
      "RAG_EMBEDDING_RESPONSE_INVALID",
      "Gemini returned an invalid embedding"
    );
  }

  return Object.freeze(normalized);
}

// ======================================================
// 8. EMBEDDING SERVICE FACTORY
// ======================================================

function createRagEmbeddingService({
  apiKey = process.env.RAG_GEMINI_API_KEY,

  createClient = createGoogleClient,

  timeoutMs =
    DEFAULT_EMBEDDING_OPTIONS.timeoutMs,
} = {}) {
  if (
    typeof apiKey !== "string" ||
    apiKey.trim().length < 8
  ) {
    fail(
      503,
      "RAG_EMBEDDING_KEY_MISSING",
      "Medical embedding service is not configured"
    );
  }

  if (
    typeof createClient !== "function" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 10 ||
    timeoutMs > 120000
  ) {
    throw new Error(
      "Invalid medical RAG embedding configuration"
    );
  }

  const safeApiKey = apiKey.trim();

  let sharedClient = null;

  function getClient() {
    if (sharedClient === null) {
      const candidate = createClient({
        apiKey: safeApiKey,
      });

      if (
        !candidate ||
        !candidate.models ||
        typeof candidate.models.embedContent !==
          "function"
      ) {
        throw new Error(
          "Invalid Gemini embedding client"
        );
      }

      sharedClient = candidate;
    }

    return sharedClient;
  }

  // ==================================================
  // 9. RUN ONE EMBEDDING REQUEST
  //
  // The SDK receives an AbortSignal.
  // The explicit deadline also rejects requests
  // if the SDK does not settle promptly.
  // ==================================================

  async function generateEmbedding({
    text,
    taskType,
    title,
    signal,
  }) {
    if (signal?.aborted) {
      fail(
        499,
        "RAG_EMBEDDING_CANCELLED",
        "Medical embedding request was cancelled"
      );
    }

    const controller =
      new AbortController();

    let timer = null;
    let abortListener = null;

    const cancellation =
      new Promise((_, reject) => {
        abortListener = () => {
          controller.abort();

          reject(
            new RagEmbeddingError(
              499,
              "RAG_EMBEDDING_CANCELLED",
              "Medical embedding request was cancelled"
            )
          );
        };
      });

    const deadline =
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();

          reject(
            new RagEmbeddingError(
              504,
              "RAG_EMBEDDING_TIMEOUT",
              "Medical embedding request timed out"
            )
          );
        }, timeoutMs);
      });

    try {
      if (signal) {
        signal.addEventListener(
          "abort",
          abortListener,
          { once: true }
        );

        if (signal.aborted) {
          abortListener();
        }
      }

      if (controller.signal.aborted) {
        fail(
          499,
          "RAG_EMBEDDING_CANCELLED",
          "Medical embedding request was cancelled"
        );
      }

      const requestConfig = {
        taskType,

        outputDimensionality:
          DEFAULT_EMBEDDING_OPTIONS.dimensions,

        abortSignal:
          controller.signal,
      };

      if (
        taskType ===
        DEFAULT_EMBEDDING_OPTIONS.documentTaskType
      ) {
        requestConfig.title = title;
      }

      const providerRequest =
        Promise.resolve().then(() => {
          if (controller.signal.aborted) {
            fail(
              499,
              "RAG_EMBEDDING_CANCELLED",
              "Medical embedding request was cancelled"
            );
          }

          return getClient().models.embedContent({
            model:
              DEFAULT_EMBEDDING_OPTIONS.model,

            contents: text,

            config: requestConfig,
          });
        });

      const response = await Promise.race([
        providerRequest,
        cancellation,
        deadline,
      ]);

      if (signal?.aborted) {
        fail(
          499,
          "RAG_EMBEDDING_CANCELLED",
          "Medical embedding request was cancelled"
        );
      }

      return normalizeVector(response);

    } catch (error) {
      if (signal?.aborted) {
        fail(
          499,
          "RAG_EMBEDDING_CANCELLED",
          "Medical embedding request was cancelled"
        );
      }

      if (
        error instanceof RagEmbeddingError
      ) {
        throw error;
      }

      // Never expose API keys, provider errors,
      // request URLs or private stack details.

      fail(
        503,
        "RAG_EMBEDDING_UNAVAILABLE",
        "Medical embedding service is temporarily unavailable"
      );

    } finally {
      clearTimeout(timer);

      if (
        signal &&
        abortListener
      ) {
        signal.removeEventListener(
          "abort",
          abortListener
        );
      }
    }
  }

  // ==================================================
  // 10. EMBED AN APPROVED DOCUMENT CHUNK
  // ==================================================

  async function embedDocumentChunk({
    chunk,
    signal,
  } = {}) {
    const prepared =
      validateChunk(chunk);

    const embedding =
      await generateEmbedding({
        text: prepared.content,

        title: prepared.title,

        taskType:
          DEFAULT_EMBEDDING_OPTIONS.documentTaskType,

        signal,
      });

    return Object.freeze({
      chunkKey:
        prepared.chunkKey,

      model:
        DEFAULT_EMBEDDING_OPTIONS.model,

      dimensions:
        DEFAULT_EMBEDDING_OPTIONS.dimensions,

      taskType:
        DEFAULT_EMBEDDING_OPTIONS.documentTaskType,

      embeddingStatus: "ready",

      // Vector has been generated, but this
      // chunk is NOT yet published.

      embedding,
    });
  }

  // ==================================================
  // 11. EMBED A MEDICAL SEARCH QUERY
  // ==================================================

  async function embedQuery({
    query,
    signal,
  } = {}) {
    const text =
      validateQuery(query);

    const embedding =
      await generateEmbedding({
        text,

        taskType:
          DEFAULT_EMBEDDING_OPTIONS.queryTaskType,

        signal,
      });

    return Object.freeze({
      model:
        DEFAULT_EMBEDDING_OPTIONS.model,

      dimensions:
        DEFAULT_EMBEDDING_OPTIONS.dimensions,

      taskType:
        DEFAULT_EMBEDDING_OPTIONS.queryTaskType,

      embedding,
    });
  }

  return Object.freeze({
    embedDocumentChunk,
    embedQuery,
  });
}

// ======================================================
// 12. EXPORTS
// ======================================================

module.exports = {
  DEFAULT_EMBEDDING_OPTIONS,
  RagEmbeddingError,
  createRagEmbeddingService,
};
