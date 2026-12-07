
"use strict";

// ======================================================
// PHASE 6 - STEP 3F
// MEDICAL RAG CHUNK STORAGE AND PUBLICATION
//
// Smart Pharmacy AI Chatbot
//
// - Stage generated embeddings in MongoDB Atlas
// - Prevent duplicate medical chunks
// - Verify document approval and content integrity
// - Verify complete chunk sets
// - Publish chunks with a parent document marker
// - Prevent incomplete sets from being retrieved
//
// Never call this service with identity or roles
// supplied directly by a chatbot/model/user.
// Use trusted server-side authentication context.
// ======================================================

const { createHash } = require("node:crypto");
const { ObjectId } = require("mongodb");

const {
  DEFAULT_RAG_SETTINGS,
} = require("./rag.config");

// ======================================================
// 1. APPROVED EMBEDDING CONFIGURATION
// ======================================================

const EMBEDDING_MODEL =
  DEFAULT_RAG_SETTINGS.embeddingModel;

const DIMENSIONS =
  DEFAULT_RAG_SETTINGS.embeddingDimensions;

const TASK_TYPE =
  DEFAULT_RAG_SETTINGS.documentTaskType;

// ======================================================
// 2. SAFE ERROR TYPE
// ======================================================

class RagChunkStorageError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "RagChunkStorageError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new RagChunkStorageError(
    status,
    code,
    message
  );
}

// ======================================================
// 3. ADMIN AUTHORIZATION
// ======================================================

function requireAdmin(auth) {
  if (
    !auth ||
    !Number.isSafeInteger(auth.userId) ||
    auth.userId <= 0
  ) {
    fail(
      401,
      "RAG_AUTH_REQUIRED",
      "Authenticated administrator context is required"
    );
  }

  if (auth.role !== "Admin") {
    fail(
      403,
      "RAG_FORBIDDEN",
      "Medical reference management is restricted to administrators"
    );
  }
}

// ======================================================
// 4. SHA-256 HELPER
// ======================================================

function sha256(value) {
  return createHash("sha256")
    .update(value, "utf8")
    .digest("hex");
}

// ======================================================
// 5. DOCUMENT ID VALIDATION
// ======================================================

function documentObjectId(value) {
  if (
    typeof value !== "string" ||
    !/^[0-9a-fA-F]{24}$/.test(value)
  ) {
    fail(
      400,
      "RAG_DOCUMENT_ID_INVALID",
      "Invalid medical reference document ID"
    );
  }

  return new ObjectId(value);
}

// ======================================================
// 6. VECTOR VALIDATION
//
// - Exactly 768 dimensions
// - Finite numeric values
// - Unit-length normalized vector
// ======================================================

function checkVector(vector) {
  if (
    !Array.isArray(vector) ||
    vector.length !== DIMENSIONS ||
    !vector.every(
      (value) =>
        typeof value === "number" &&
        Number.isFinite(value)
    )
  ) {
    fail(
      400,
      "RAG_EMBEDDING_INVALID",
      "Invalid medical reference embedding"
    );
  }

  const magnitude = Math.hypot(...vector);

  if (
    !Number.isFinite(magnitude) ||
    Math.abs(magnitude - 1) > 0.001
  ) {
    fail(
      400,
      "RAG_EMBEDDING_INVALID",
      "Medical reference embedding must be normalized"
    );
  }
}

// ======================================================
// 7. APPROVED DOCUMENT VALIDATION
//
// A document cannot be processed if it is:
// - Draft
// - Rejected
// - Revoked
// - Modified after approval
// ======================================================

function checkApprovedDocument(document) {
  if (
    !document ||
    document.status !== "approved" ||
    !(document.reviewedAt instanceof Date) ||
    !Number.isFinite(
      document.reviewedAt.getTime()
    ) ||
    typeof document.text !== "string" ||
    typeof document.contentHash !== "string" ||
    sha256(document.text) !==
      document.contentHash ||
    document.language !== "en"
  ) {
    fail(
      409,
      "RAG_DOCUMENT_NOT_APPROVED",
      "Medical reference is not approved or has changed"
    );
  }
}

// ======================================================
// 8. CHUNK AND EMBEDDING VALIDATION
//
// Verify that the chunk came from the exact
// approved medical document and matches its
// generated Gemini embedding result.
// ======================================================

function checkChunk(chunk, result, document) {
  const id =
    document._id.toHexString();

  const chunkId =
    chunk?.documentId instanceof ObjectId
      ? chunk.documentId.toHexString()
      : null;

  if (
    !chunk ||
    chunkId !== id ||
    chunk.documentHash !==
      document.contentHash ||
    chunk.approvalStatus !== "pending" ||
    chunk.embeddingStatus !== "pending" ||
    chunk.language !== "en" ||
    !Number.isSafeInteger(
      chunk.chunkIndex
    ) ||
    chunk.chunkIndex < 0 ||
    !Number.isSafeInteger(
      chunk.chunkCount
    ) ||
    chunk.chunkCount < 1 ||
    chunk.chunkCount > 200 ||
    chunk.chunkIndex >= chunk.chunkCount ||
    !Number.isSafeInteger(
      chunk.charStart
    ) ||
    chunk.charStart < 0 ||
    !Number.isSafeInteger(
      chunk.charEnd
    ) ||
    chunk.charEnd <= chunk.charStart ||
    chunk.charEnd > document.text.length ||
    typeof chunk.content !== "string" ||
    chunk.content !==
      document.text.slice(
        chunk.charStart,
        chunk.charEnd
      ) ||
    chunk.content !== chunk.content.trim() ||
    chunk.content.length === 0 ||
    chunk.content.length > 2800 ||
    chunk.contentHash !== sha256(chunk.content) ||
    chunk.chunkKey !== sha256(
      `${id}:${document.contentHash}:${chunk.chunkIndex}:${chunk.content}`
    ) ||
    chunk.title !== document.title ||
    chunk.sourceUrl !== document.sourceUrl ||
    chunk.sourceName !== document.sourceName ||
    (
      chunk.sourceUpdatedAt ?? null
    ) !== (
      document.sourceUpdatedAt ?? null
    )
  ) {
    fail(
      400,
      "RAG_CHUNK_INVALID",
      "Medical reference chunk does not match its approved source"
    );
  }

  if (
    !result ||
    result.chunkKey !== chunk.chunkKey ||
    result.model !== EMBEDDING_MODEL ||
    result.dimensions !== DIMENSIONS ||
    result.taskType !== TASK_TYPE ||
    result.embeddingStatus !== "ready"
  ) {
    fail(
      400,
      "RAG_EMBEDDING_INVALID",
      "Embedding metadata does not match the approved configuration"
    );
  }

  checkVector(result.embedding);
}

// ======================================================
// 9. CREATE STORAGE SERVICE
// ======================================================

function createRagChunkStorageService({
  getCollections = () =>
    require("./rag.mongodb")
      .getRagMongoConnection()
      .getCollections(),

  now = () => new Date(),
} = {}) {
  if (
    typeof getCollections !== "function" ||
    typeof now !== "function"
  ) {
    throw new Error(
      "Invalid RAG chunk storage configuration"
    );
  }

  let indexesPromise = null;

  // ==================================================
  // 10. TIMESTAMP VALIDATION
  // ==================================================

  function timestamp() {
    const value = now();

    if (
      !(value instanceof Date) ||
      !Number.isFinite(
        value.getTime()
      )
    ) {
      throw new Error(
        "Invalid RAG chunk storage clock"
      );
    }

    return value;
  }

  // ==================================================
  // 11. SAFE DATABASE ERROR HANDLING
  // ==================================================

  async function protectedOperation(operation) {
    try {
      return await operation();
    } catch (error) {
      if (
        error instanceof RagChunkStorageError
      ) {
        throw error;
      }

      fail(
        503,
        "RAG_CHUNK_STORAGE_UNAVAILABLE",
        "Medical chunk storage is temporarily unavailable"
      );
    }
  }

  // ==================================================
  // 12. MONGODB INDEX INITIALIZATION
  //
  // Unique chunk keys prevent duplicates.
  // ==================================================

  async function ensureIndexes() {
    if (!indexesPromise) {
      indexesPromise = (async () => {
        const { chunks } =
          await getCollections();

        await chunks.createIndex(
          { chunkKey: 1 },
          {
            unique: true,
            name: "rag_chunk_key_unique",
          }
        );

        await chunks.createIndex(
          {
            documentId: 1,
            documentHash: 1,
            chunkIndex: 1,
          },
          {
            unique: true,
            name:
              "rag_document_chunk_index_unique",
          }
        );

        await chunks.createIndex(
          {
            documentId: 1,
            approvalStatus: 1,
          },
          {
            name:
              "rag_document_approval",
          }
        );
      })();
    }

    try {
      await indexesPromise;
    } catch (error) {
      indexesPromise = null;
      throw error;
    }
  }

  // ==================================================
  // 13. LOAD APPROVED SOURCE DOCUMENT
  // ==================================================

  async function approvedSource(documents, id) {
    const document =
      await documents.findOne({
        _id: id,
      });

    checkApprovedDocument(document);

    return document;
  }

  // ==================================================
  // 14. STAGE AN EMBEDDED MEDICAL CHUNK
  //
  // The chunk is inserted as:
  // approvalStatus: "pending"
  // embeddingStatus: "ready"
  //
  // It is NOT yet published for retrieval.
  // ==================================================

  async function stageEmbeddedChunk({
    trustedAuthContext,
    documentId,
    chunk,
    embeddingResult,
  } = {}) {
    requireAdmin(trustedAuthContext);

    const id =
      documentObjectId(documentId);

    return protectedOperation(async () => {
      await ensureIndexes();

      const {
        documents,
        chunks,
      } = await getCollections();

      const document =
        await approvedSource(
          documents,
          id
        );

      if (document.publishedChunkSetId) {
        fail(
          409,
          "RAG_ALREADY_PUBLISHED",
          "The medical reference has already been published"
        );
      }

      checkChunk(
        chunk,
        embeddingResult,
        document
      );

      const embeddingHash = sha256(
        JSON.stringify(
          embeddingResult.embedding
        )
      );

      const time = timestamp();

      let created = false;

      try {
        const operation =
          await chunks.updateOne(
            {
              chunkKey: chunk.chunkKey,
            },
            {
              $setOnInsert: {
                chunkKey:
                  chunk.chunkKey,

                documentId: id,

                documentHash:
                  document.contentHash,

                chunkIndex:
                  chunk.chunkIndex,

                chunkCount:
                  chunk.chunkCount,

                content:
                  chunk.content,

                contentHash:
                  chunk.contentHash,

                charStart:
                  chunk.charStart,

                charEnd:
                  chunk.charEnd,

                title:
                  document.title,

                sourceName:
                  document.sourceName,

                sourceUrl:
                  document.sourceUrl,

                sourceUpdatedAt:
                  document.sourceUpdatedAt ?? null,

                language: "en",

                approvalStatus:
                  "pending",

                embeddingStatus:
                  "ready",

                embeddingModel:
                  EMBEDDING_MODEL,

                embeddingDimensions:
                  DIMENSIONS,

                embeddingTaskType:
                  TASK_TYPE,

                embeddingHash,

                embedding: [
                  ...embeddingResult.embedding,
                ],

                createdAt: time,
                updatedAt: time,
              },
            },
            {
              upsert: true,
            }
          );

        created =
          operation.upsertedCount === 1;

      } catch (error) {
        // Handle concurrent duplicate inserts.
        if (error?.code !== 11000) {
          throw error;
        }
      }

      const saved =
        await chunks.findOne({
          chunkKey: chunk.chunkKey,
        });

      if (
        !saved ||
        !saved.documentId?.equals(id) ||
        saved.documentHash !==
          document.contentHash ||
        saved.chunkIndex !==
          chunk.chunkIndex ||
        saved.embeddingHash !==
          embeddingHash ||
        saved.embeddingStatus !==
          "ready" ||
        ![
          "pending",
          "approved",
        ].includes(
          saved.approvalStatus
        )
      ) {
        fail(
          409,
          "RAG_CHUNK_CONFLICT",
          "A different chunk already exists for this position"
        );
      }

      return Object.freeze({
        chunkKey:
          chunk.chunkKey,

        documentId:
          documentId.toLowerCase(),

        chunkIndex:
          chunk.chunkIndex,

        created,

        approvalStatus:
          saved.approvalStatus,

        embeddingStatus:
          saved.embeddingStatus,
      });
    });
  }

  // ==================================================
  // 15. VERIFY COMPLETE CHUNK SET
  //
  // All chunks must:
  // - Belong to the approved document
  // - Match the reviewed source hash
  // - Have sequential chunk indices
  // - Cover the entire source content
  // - Have valid normalized 768-dimensional vectors
  // - Use the correct Gemini model
  // ==================================================

  function verifyCompleteSet(document, rows) {
    if (
      !Array.isArray(rows) ||
      rows.length === 0 ||
      rows.length > 200
    ) {
      fail(
        409,
        "RAG_CHUNKS_INCOMPLETE",
        "Medical reference chunks are incomplete"
      );
    }

    const count =
      rows[0].chunkCount;

    if (
      !Number.isSafeInteger(count) ||
      count !== rows.length
    ) {
      fail(
        409,
        "RAG_CHUNKS_INCOMPLETE",
        "Medical reference chunks are incomplete"
      );
    }

    let previousEnd = 0;

    for (
      let index = 0;
      index < rows.length;
      index += 1
    ) {
      const row = rows[index];

      const expectedKey = sha256(
        `${document._id.toHexString()}:${document.contentHash}:${index}:${row.content}`
      );

      if (
        !row.documentId?.equals(document._id) ||
        row.documentHash !==
          document.contentHash ||
        row.chunkIndex !== index ||
        row.chunkCount !== count ||
        row.chunkKey !== expectedKey ||
        typeof row.content !== "string" ||
        row.contentHash !==
          sha256(row.content) ||
        !Number.isSafeInteger(
          row.charStart
        ) ||
        !Number.isSafeInteger(
          row.charEnd
        ) ||
        row.charStart < 0 ||
        row.charEnd > document.text.length ||
        row.charEnd <= row.charStart ||
        row.content !==
          document.text.slice(
            row.charStart,
            row.charEnd
          ) ||
        row.content !==
          row.content.trim() ||
        row.embeddingStatus !== "ready" ||
        ![
          "pending",
          "approved",
        ].includes(
          row.approvalStatus
        ) ||
        row.embeddingModel !==
          EMBEDDING_MODEL ||
        row.embeddingDimensions !==
          DIMENSIONS ||
        row.embeddingTaskType !==
          TASK_TYPE ||
        row.embeddingHash !==
          sha256(
            JSON.stringify(
              row.embedding
            )
          ) ||
        row.language !== "en" ||
        row.sourceUrl !==
          document.sourceUrl ||
        row.sourceName !==
          document.sourceName ||
        (
          row.sourceUpdatedAt ?? null
        ) !== (
          document.sourceUpdatedAt ?? null
        ) ||
        row.title !== document.title
      ) {
        fail(
          409,
          "RAG_CHUNK_SET_INVALID",
          "Medical reference chunks failed publication checks"
        );
      }

      checkVector(row.embedding);

      if (
        index === 0 &&
        row.charStart !== 0
      ) {
        fail(
          409,
          "RAG_CHUNKS_INCOMPLETE",
          "Medical reference chunks do not start at the source beginning"
        );
      }

      if (index > 0) {
        if (
          row.charStart <=
            rows[index - 1].charStart ||
          (
            row.charStart > previousEnd &&
            document.text
              .slice(
                previousEnd,
                row.charStart
              )
              .trim() !== ""
          )
        ) {
          fail(
            409,
            "RAG_CHUNKS_INCOMPLETE",
            "Medical reference chunks have a content gap"
          );
        }
      }

      previousEnd =
        row.charEnd;
    }

    if (
      previousEnd !==
      document.text.length
    ) {
      fail(
        409,
        "RAG_CHUNKS_INCOMPLETE",
        "Medical reference chunks do not cover the source ending"
      );
    }

    return sha256(
      `${document._id.toHexString()}:${document.contentHash}:${rows
        .map((row) => row.chunkKey)
        .join(":")}`
    );
  }

  // ==================================================
  // 16. PUBLISH THE COMPLETE DOCUMENT CHUNK SET
  //
  // The parent publication marker is written LAST.
  //
  // The retrieval service must require:
  // - Parent status === "approved"
  // - Chunk approvalStatus === "approved"
  // - Chunk publicationId ===
  //   parent.publishedChunkSetId
  // ==================================================

  async function publishDocumentChunks({
    trustedAuthContext,
    documentId,
  } = {}) {
    requireAdmin(trustedAuthContext);

    const id =
      documentObjectId(documentId);

    return protectedOperation(async () => {
      await ensureIndexes();

      const {
        documents,
        chunks,
      } = await getCollections();

      const document =
        await approvedSource(
          documents,
          id
        );

      if (document.publishedChunkSetId) {
        return Object.freeze({
          documentId:
            documentId.toLowerCase(),

          publicationId:
            document.publishedChunkSetId,

          chunkCount:
            document.publishedChunkCount,

          alreadyPublished: true,
        });
      }

      const rows = await chunks
        .find({
          documentId: id,
          documentHash:
            document.contentHash,
        })
        .sort({
          chunkIndex: 1,
        })
        .toArray();

      const publicationId =
        verifyCompleteSet(
          document,
          rows
        );

      const time =
        timestamp();

      // Update chunks first.
      // Without the parent marker, retrieval must
      // still consider them unpublished.

      await chunks.updateMany(
        {
          documentId: id,

          documentHash:
            document.contentHash,

          approvalStatus:
            "pending",

          embeddingStatus:
            "ready",
        },
        {
          $set: {
            approvalStatus:
              "approved",

            publicationId,

            publishedAt: time,
            updatedAt: time,
          },
        }
      );

      const complete =
        await chunks.countDocuments({
          documentId: id,

          documentHash:
            document.contentHash,

          approvalStatus:
            "approved",

          publicationId,
        });

      if (
        complete !== rows.length
      ) {
        fail(
          409,
          "RAG_PUBLISH_CONFLICT",
          "Medical reference publication was interrupted"
        );
      }

      // Activate the publication only after the
      // complete chunk set has been verified.

      const update =
        await documents.updateOne(
          {
            _id: id,

            status: "approved",

            contentHash:
              document.contentHash,

            publishedChunkSetId: {
              $exists: false,
            },
          },
          {
            $set: {
              publishedChunkSetId:
                publicationId,

              publishedChunkCount:
                rows.length,

              publishedAt: time,
              updatedAt: time,
            },
          }
        );

      if (
        update.matchedCount !== 1
      ) {
        const current =
          await documents.findOne({
            _id: id,
          });

        if (
          current?.status !==
            "approved" ||
          current.publishedChunkSetId !==
            publicationId
        ) {
          fail(
            409,
            "RAG_PUBLISH_CONFLICT",
            "Medical reference approval changed during publication"
          );
        }
      }

      return Object.freeze({
        documentId:
          documentId.toLowerCase(),

        publicationId,

        chunkCount:
          rows.length,

        alreadyPublished: false,
      });
    });
  }

  // ==================================================
  // 17. PUBLIC SERVICE INTERFACE
  // ==================================================

  return Object.freeze({
    stageEmbeddedChunk,
    publishDocumentChunks,
  });
}

// ======================================================
// 18. MODULE EXPORTS
// ======================================================

module.exports = {
  RagChunkStorageError,
  createRagChunkStorageService,
};
