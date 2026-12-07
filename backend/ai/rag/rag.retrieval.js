
"use strict";

// ======================================================
// PHASE 6 - STEP 3G
// MEDICAL RAG VECTOR SEARCH RETRIEVAL
//
// Smart Pharmacy AI Chatbot
//
// - Generate Gemini query embeddings
// - Run MongoDB Atlas Vector Search
// - Filter approved English chunks
// - Verify parent document approval
// - Verify published chunk set IDs
// - Verify original document content hashes
// - Return cited medical passages
//
// No database writes.
// No chatbot integration in this step.
// ======================================================

const {
  createHash,
} = require("node:crypto");

const {
  ObjectId,
} = require("mongodb");

const {
  DEFAULT_RAG_SETTINGS,
} = require("./rag.config");

// ======================================================
// 1. RETRIEVAL CONFIGURATION
// ======================================================

const RETRIEVAL_OPTIONS = Object.freeze({
  defaultLimit:
    DEFAULT_RAG_SETTINGS.defaultRetrievalLimit,

  maximumLimit:
    DEFAULT_RAG_SETTINGS.maximumRetrievalLimit,

  maximumQueryLength:
    DEFAULT_RAG_SETTINGS.maximumQueryLength,

  overfetchMultiplier: 4,

  candidateMultiplier: 20,

  // Provisional relevance floor: calibrated against the initial
  // live Asthma-versus-High-Blood-Pressure diagnostic set.
  // This is not a substitute for topic-aware relevance testing.
  minimumScore: 0.8,

  maxTimeMS: 8000,
});

// ======================================================
// 2. APPROVED MEDICAL SOURCES
// ======================================================

const TRUSTED_SOURCE_HOSTS = Object.freeze({
  "medlineplus.gov": "MedlinePlus",

  "www.medlineplus.gov":
    "MedlinePlus",

  "dailymed.nlm.nih.gov":
    "DailyMed",

  "www.dailymed.nlm.nih.gov":
    "DailyMed",
});

// ======================================================
// 3. SAFE RETRIEVAL ERRORS
// ======================================================

class RagRetrievalError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "RagRetrievalError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new RagRetrievalError(
    status,
    code,
    message
  );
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
// 5. AUTHENTICATION AND ROLES
//
// The context must come from trusted backend
// authentication, never from Gemini or user input.
// ======================================================

function assertAuthorized(context) {
  if (
    !context ||
    !Number.isSafeInteger(context.userId) ||
    context.userId <= 0
  ) {
    fail(
      401,
      "RAG_AUTH_REQUIRED",
      "Authenticated context is required"
    );
  }

  if (
    ![
      "Admin",
      "Pharmacist",
      "Customer",
    ].includes(context.role)
  ) {
    fail(
      403,
      "RAG_FORBIDDEN",
      "Medical knowledge search is not authorized"
    );
  }
}

// ======================================================
// 6. QUERY AND LIMIT VALIDATION
// ======================================================

function validateSearchInput(query, limit) {
  if (
    typeof query !== "string"
  ) {
    fail(
      400,
      "RAG_QUERY_INVALID",
      "Invalid medical knowledge query"
    );
  }

  const clean = query
    .normalize("NFC")
    .trim();

  if (
    !clean ||
    clean.length >
      RETRIEVAL_OPTIONS.maximumQueryLength ||
    clean.includes("\u0000")
  ) {
    fail(
      400,
      "RAG_QUERY_INVALID",
      "Invalid medical knowledge query"
    );
  }

  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > RETRIEVAL_OPTIONS.maximumLimit
  ) {
    fail(
      400,
      "RAG_LIMIT_INVALID",
      "Invalid medical knowledge result limit"
    );
  }

  return clean;
}

// ======================================================
// 7. VALIDATE GEMINI QUERY EMBEDDING
//
// Must use the same embedding model and dimensions
// as the medical document vectors.
// ======================================================

function assertQueryEmbedding(result) {
  const values =
    result?.embedding;

  if (
    result?.model !==
      DEFAULT_RAG_SETTINGS.embeddingModel ||

    result?.dimensions !==
      DEFAULT_RAG_SETTINGS.embeddingDimensions ||

    result?.taskType !==
      DEFAULT_RAG_SETTINGS.queryTaskType ||

    !Array.isArray(values) ||

    values.length !==
      DEFAULT_RAG_SETTINGS.embeddingDimensions ||

    !values.every(
      (n) =>
        typeof n === "number" &&
        Number.isFinite(n)
    ) ||

    Math.abs(
      Math.hypot(...values) - 1
    ) > 0.001
  ) {
    fail(
      502,
      "RAG_QUERY_EMBEDDING_INVALID",
      "Medical query embedding is invalid"
    );
  }

  return values;
}

// ======================================================
// 8. VERIFY PUBLISHED PARENT DOCUMENT
//
// A vector search hit alone is never trusted.
//
// The original document must still be:
// - Approved
// - Reviewed
// - Content-integrity verified
// - Published with an active chunk set
// - From a trusted medical source
// ======================================================

function isPublishedParent(parent) {
  if (
    !parent ||
    !(parent._id instanceof ObjectId) ||

    parent.status !== "approved" ||
    parent.language !== "en" ||

    !(
      parent.reviewedAt instanceof Date
    ) ||

    !Number.isFinite(
      parent.reviewedAt.getTime()
    ) ||

    typeof parent.text !== "string" ||

    typeof parent.contentHash !== "string" ||

    sha256(parent.text) !==
      parent.contentHash ||

    typeof parent.title !== "string" ||

    parent.title.trim().length < 5 ||

    !/^[a-f0-9]{64}$/.test(
      parent.publishedChunkSetId
    ) ||

    !Number.isSafeInteger(
      parent.publishedChunkCount
    ) ||

    parent.publishedChunkCount < 1 ||
    parent.publishedChunkCount > 200 ||

    typeof parent.sourceUrl !== "string"
  ) {
    return false;
  }

  try {
    const url =
      new URL(parent.sourceUrl);

    const source =
      Object.hasOwn(
        TRUSTED_SOURCE_HOSTS,
        url.hostname.toLowerCase()
      )
        ? TRUSTED_SOURCE_HOSTS[
            url.hostname.toLowerCase()
          ]
        : null;

    return (
      url.protocol === "https:" &&

      !url.username &&
      !url.password &&
      !url.port &&

      url.pathname !== "/" &&

      source === parent.sourceName
    );
  } catch (_) {
    return false;
  }
}

// ======================================================
// 9. VERIFY SEARCH RESULT AGAINST PARENT
//
// Require the exact active publication ID,
// reviewed source content and Gemini model.
// ======================================================

function verifiedMatch(row, parent) {
  if (
    !isPublishedParent(parent) ||

    !(row.documentId instanceof ObjectId) ||

    !row.documentId.equals(parent._id) ||

    row.approvalStatus !== "approved" ||

    row.embeddingStatus !== "ready" ||

    row.language !== "en" ||

    row.documentHash !==
      parent.contentHash ||

    row.publicationId !==
      parent.publishedChunkSetId ||

    row.chunkCount !==
      parent.publishedChunkCount ||

    !Number.isSafeInteger(
      row.chunkIndex
    ) ||

    row.chunkIndex < 0 ||

    row.chunkIndex >= row.chunkCount ||

    !Number.isSafeInteger(
      row.charStart
    ) ||

    row.charStart < 0 ||

    !Number.isSafeInteger(
      row.charEnd
    ) ||

    row.charEnd <= row.charStart ||

    row.charEnd > parent.text.length ||

    typeof row.content !== "string" ||

    !row.content ||

    row.content.length > 2800 ||

    row.content !== row.content.trim() ||

    row.content !== parent.text.slice(
      row.charStart,
      row.charEnd
    ) ||

    row.contentHash !==
      sha256(row.content) ||

    row.chunkKey !== sha256(
      `${parent._id.toHexString()}:${parent.contentHash}:${row.chunkIndex}:${row.content}`
    ) ||

    row.embeddingModel !==
      DEFAULT_RAG_SETTINGS.embeddingModel ||

    row.embeddingDimensions !==
      DEFAULT_RAG_SETTINGS.embeddingDimensions ||

    row.embeddingTaskType !==
      DEFAULT_RAG_SETTINGS.documentTaskType ||

    row.title !== parent.title ||

    row.sourceName !== parent.sourceName ||

    row.sourceUrl !== parent.sourceUrl ||

    (
      row.sourceUpdatedAt ?? null
    ) !== (
      parent.sourceUpdatedAt ?? null
    ) ||

    typeof row.score !== "number" ||

    !Number.isFinite(row.score) ||

    row.score <
      RETRIEVAL_OPTIONS.minimumScore ||

    row.score > 1
  ) {
    return null;
  }

  // ==================================================
  // CONSTRUCT CITATION FROM VERIFIED PARENT
  // ==================================================

  const citation = Object.freeze({
    citationId:
      `medical-${parent._id.toHexString()}-${row.chunkIndex + 1}`,

    title:
      parent.title,

    sourceName:
      parent.sourceName,

    sourceUrl:
      parent.sourceUrl,

    sourceUpdatedAt:
      parent.sourceUpdatedAt ?? null,

    documentId:
      parent._id.toHexString(),

    chunkIndex:
      row.chunkIndex,
  });

  // Do not return MongoDB embeddings, private
  // document fields or authentication context.

  return Object.freeze({
    chunkKey:
      row.chunkKey,

    content:
      row.content,

    score:
      row.score,

    citation,
  });
}

// ======================================================
// 10. CREATE RETRIEVAL SERVICE
//
// Dependencies are injectable for Jest tests.
//
// The actual Gemini embedding service and Atlas
// database are initialized lazily.
// ======================================================

function createRagRetrievalService({
  getCollections = () =>
    require("./rag.mongodb")
      .getRagMongoConnection()
      .getCollections(),

  embedQuery,
} = {}) {
  if (
    typeof getCollections !== "function" ||

    (
      embedQuery !== undefined &&
      typeof embedQuery !== "function"
    )
  ) {
    throw new Error(
      "Invalid medical RAG retrieval configuration"
    );
  }

  let embeddingService;

  const generateQueryEmbedding =
    embedQuery ??
    ((params) => {
      if (!embeddingService) {
        embeddingService =
          require("./rag.embeddings")
            .createRagEmbeddingService();
      }

      return embeddingService.embedQuery(
        params
      );
    });

  // ====================================================
  // 11. SEARCH VERIFIED MEDICAL KNOWLEDGE
  // ====================================================

  async function searchMedicalKnowledge({
    trustedAuthContext,

    query,

    limit =
      RETRIEVAL_OPTIONS.defaultLimit,
  } = {}) {
    // Authentication and validation must happen
    // before Gemini or MongoDB are called.

    assertAuthorized(
      trustedAuthContext
    );

    const cleanQuery =
      validateSearchInput(
        query,
        limit
      );

    try {
      // ================================================
      // GENERATE GEMINI QUERY VECTOR
      // ================================================

      const embedded =
        await generateQueryEmbedding({
          query: cleanQuery,
        });

      const queryVector =
        assertQueryEmbedding(embedded);

      const {
        chunks,
        documents,
      } = await getCollections();

      // Search more candidates than requested
      // because some hits may fail parent checks.

      const searchLimit =
        limit *
        RETRIEVAL_OPTIONS.overfetchMultiplier;

      const candidates =
        searchLimit *
        RETRIEVAL_OPTIONS.candidateMultiplier;

      // ================================================
      // 12. ATLAS VECTOR SEARCH PIPELINE
      //
      // $vectorSearch MUST be the first stage.
      //
      // approvalStatus and language are the
      // two filters already indexed in Atlas.
      // ================================================

      const pipeline = [
        {
          $vectorSearch: {
            index:
              DEFAULT_RAG_SETTINGS.vectorIndexName,

            path:
              DEFAULT_RAG_SETTINGS.vectorField,

            queryVector,

            numCandidates:
              candidates,

            limit:
              searchLimit,

            filter: {
              approvalStatus:
                "approved",

              language:
                "en",
            },
          },
        },
        {
          $project: {
            _id: 0,

            documentId: 1,
            documentHash: 1,
            publicationId: 1,

            chunkKey: 1,
            chunkIndex: 1,
            chunkCount: 1,

            content: 1,
            contentHash: 1,

            charStart: 1,
            charEnd: 1,

            title: 1,
            sourceName: 1,
            sourceUrl: 1,
            sourceUpdatedAt: 1,

            approvalStatus: 1,
            embeddingStatus: 1,

            embeddingModel: 1,
            embeddingDimensions: 1,
            embeddingTaskType: 1,

            language: 1,

            score: {
              $meta:
                "vectorSearchScore",
            },
          },
        },
      ];

      const rows = await chunks.aggregate(
        pipeline,
        {
          maxTimeMS:
            RETRIEVAL_OPTIONS.maxTimeMS,
        }
      ).toArray();

      if (!Array.isArray(rows)) {
        throw new Error(
          "Unexpected vector search response"
        );
      }

      // ================================================
      // 13. FILTER INVALID VECTOR SEARCH RESULTS
      // ================================================

      const shortlisted = rows.filter(
        (row) =>
          row &&

          row.documentId instanceof ObjectId &&

          typeof row.score === "number" &&

          Number.isFinite(row.score) &&

          row.score >=
            RETRIEVAL_OPTIONS.minimumScore &&

          row.score <= 1
      ).slice(
        0,
        searchLimit
      );

      if (
        shortlisted.length === 0
      ) {
        return Object.freeze({
          query:
            cleanQuery,

          total: 0,

          matches:
            Object.freeze([]),
        });
      }

      // ================================================
      // 14. FIND UNIQUE PARENT DOCUMENT IDS
      // ================================================

      const uniqueIds =
        new Map();

      for (
        const row of shortlisted
      ) {
        uniqueIds.set(
          row.documentId.toHexString(),
          row.documentId
        );
      }

      // ================================================
      // 15. FETCH ONLY CURRENTLY APPROVED PARENTS
      // ================================================

      const parents = await documents.find(
        {
          _id: {
            $in: [
              ...uniqueIds.values(),
            ],
          },

          status:
            "approved",
        },
        {
          projection: {
            _id: 1,
            status: 1,
            reviewedAt: 1,
            language: 1,

            title: 1,
            text: 1,
            contentHash: 1,

            sourceName: 1,
            sourceUrl: 1,
            sourceUpdatedAt: 1,

            publishedChunkSetId: 1,
            publishedChunkCount: 1,
          },
        }
      ).toArray();

      if (
        !Array.isArray(parents)
      ) {
        throw new Error(
          "Unexpected parent document response"
        );
      }

      // ================================================
      // 16. VALIDATE PUBLISHED PARENTS
      // ================================================

      const byId =
        new Map();

      for (
        const parent of parents
      ) {
        if (
          isPublishedParent(parent)
        ) {
          byId.set(
            parent._id.toHexString(),
            parent
          );
        }
      }

      // ================================================
      // 17. VERIFY MATCHES AND REMOVE DUPLICATES
      // ================================================

      const matches = [];
      const seen = new Set();

      for (
        const row of shortlisted.sort(
          (a, b) =>
            b.score - a.score
        )
      ) {
        const parent =
          byId.get(
            row.documentId.toHexString()
          );

        const match =
          verifiedMatch(
            row,
            parent
          );

        if (
          !match ||
          seen.has(match.chunkKey)
        ) {
          continue;
        }

        matches.push(match);

        seen.add(
          match.chunkKey
        );

        if (
          matches.length >= limit
        ) {
          break;
        }
      }

      // ================================================
      // 18. RETURN VERIFIED CITED PASSAGES
      // ================================================

      return Object.freeze({
        query:
          cleanQuery,

        total:
          matches.length,

        matches:
          Object.freeze(matches),
      });

    } catch (error) {
      if (
        error instanceof RagRetrievalError
      ) {
        throw error;
      }

      // Do not expose API keys, Atlas credentials,
      // provider errors or private stack traces.

      fail(
        503,
        "RAG_RETRIEVAL_UNAVAILABLE",
        "Verified medical knowledge search is temporarily unavailable"
      );
    }
  }

  // ====================================================
  // 19. PUBLIC SERVICE INTERFACE
  // ====================================================

  return Object.freeze({
    searchMedicalKnowledge,
  });
}

// ======================================================
// 20. MODULE EXPORTS
// ======================================================

module.exports = {
  RETRIEVAL_OPTIONS,
  RagRetrievalError,
  createRagRetrievalService,
};
