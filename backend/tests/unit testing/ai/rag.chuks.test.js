
"use strict";

// ======================================================
// PHASE 6 - STEP 3F
// MEDICAL RAG CHUNK STORAGE UNIT TESTS
//
// Tests:
// - Chunk staging
// - Duplicate prevention
// - Trusted Admin authorization
// - Embedding validation
// - Source document integrity
// - Complete chunk publication
// - Publication retries
// - Revocation protection
// - Safe storage error handling
//
// No live MongoDB Atlas connections.
// No Gemini API requests.
// ======================================================

const {
  createHash,
} = require("node:crypto");

const {
  ObjectId,
} = require("mongodb");

const {
  RagChunkStorageError,
  createRagChunkStorageService,
} = require(
  "../../../ai/rag/rag.chunks"
);

// ======================================================
// 1. TEST FIXTURES
// ======================================================

const ADMIN = {
  userId: 11,
  role: "Admin",
};

const ID =
  "507f1f77bcf86cd799439011";

const TEXT = (
  "General medicine safety guidance and warning information. "
).repeat(9).trim();

function hash(text) {
  return createHash("sha256")
    .update(text, "utf8")
    .digest("hex");
}

const DOCUMENT_HASH =
  hash(TEXT);

// ======================================================
// 2. SAMPLE NORMALIZED VECTOR
// ======================================================

function vector() {
  const values =
    Array(768).fill(0);

  values[0] = 0.6;
  values[1] = 0.8;

  return values;
}

// ======================================================
// 3. SAMPLE MEDICAL CHUNK
// ======================================================

function chunk({
  index = 0,
  count = 1,
  start = 0,
  end = TEXT.length,
} = {}) {
  const slice =
    TEXT.slice(start, end);

  const charStart =
    start +
    slice.length -
    slice.trimStart().length;

  const charEnd =
    end -
    (
      slice.length -
      slice.trimEnd().length
    );

  const content =
    TEXT.slice(
      charStart,
      charEnd
    );

  return {
    chunkKey: hash(
      `${ID}:${DOCUMENT_HASH}:${index}:${content}`
    ),

    documentId:
      new ObjectId(ID),

    documentHash:
      DOCUMENT_HASH,

    chunkIndex: index,

    chunkCount: count,

    content,

    contentHash:
      hash(content),

    charStart,
    charEnd,

    title:
      "General medicine safety",

    sourceName:
      "MedlinePlus",

    sourceUrl:
      "https://medlineplus.gov/druginformation.html",

    sourceUpdatedAt: null,

    language: "en",

    approvalStatus:
      "pending",

    embeddingStatus:
      "pending",
  };
}

// ======================================================
// 4. SAMPLE GEMINI EMBEDDING RESULT
// ======================================================

function embeddingResult(
  sourceChunk,
  overrides = {}
) {
  return {
    chunkKey:
      sourceChunk.chunkKey,

    model:
      "gemini-embedding-001",

    dimensions: 768,

    taskType:
      "RETRIEVAL_DOCUMENT",

    embeddingStatus:
      "ready",

    embedding: vector(),

    ...overrides,
  };
}

// ======================================================
// 5. MOCK MONGODB HARNESS
// ======================================================

function harness() {
  const doc = {
    _id:
      new ObjectId(ID),

    status:
      "approved",

    reviewedAt:
      new Date(
        "2026-11-12T00:00:00Z"
      ),

    title:
      "General medicine safety",

    sourceName:
      "MedlinePlus",

    sourceUrl:
      "https://medlineplus.gov/druginformation.html",

    sourceUpdatedAt:
      null,

    language:
      "en",

    text:
      TEXT,

    contentHash:
      DOCUMENT_HASH,
  };

  const rows = [];

  // ==================================================
  // MOCK DOCUMENT COLLECTION
  // ==================================================

  const documents = {
    findOne: jest.fn(
      async () => doc
    ),

    updateOne: jest.fn(
      async (filter, change) => {
        if (
          doc.status !== "approved" ||
          doc.contentHash !==
            filter.contentHash ||
          Object.hasOwn(
            doc,
            "publishedChunkSetId"
          )
        ) {
          return {
            matchedCount: 0,
          };
        }

        Object.assign(
          doc,
          change.$set
        );

        return {
          matchedCount: 1,
        };
      }
    ),
  };

  // ==================================================
  // MOCK CHUNK COLLECTION
  // ==================================================

  const chunks = {
    createIndex: jest.fn(
      async () => "ok"
    ),

    updateOne: jest.fn(
      async (filter, update) => {
        const existing =
          rows.some(
            (item) =>
              item.chunkKey ===
              filter.chunkKey
          );

        if (existing) {
          return {
            upsertedCount: 0,
          };
        }

        rows.push({
          _id:
            new ObjectId(),

          ...update.$setOnInsert,
        });

        return {
          upsertedCount: 1,
        };
      }
    ),

    findOne: jest.fn(
      async (filter) =>
        rows.find(
          (row) =>
            row.chunkKey ===
            filter.chunkKey
        ) ?? null
    ),

    find: jest.fn(
      (filter) => ({
        sort: jest.fn(
          () => ({
            toArray: jest.fn(
              async () =>
                rows
                  .filter(
                    (row) =>
                      row.documentId.equals(
                        filter.documentId
                      ) &&
                      row.documentHash ===
                        filter.documentHash
                  )
                  .sort(
                    (a, b) =>
                      a.chunkIndex -
                      b.chunkIndex
                  )
            ),
          })
        ),
      })
    ),

    updateMany: jest.fn(
      async (filter, update) => {
        let modifiedCount = 0;

        for (const row of rows) {
          if (
            row.documentId.equals(
              filter.documentId
            ) &&
            row.documentHash ===
              filter.documentHash &&
            row.approvalStatus ===
              filter.approvalStatus &&
            row.embeddingStatus ===
              filter.embeddingStatus
          ) {
            Object.assign(
              row,
              update.$set
            );

            modifiedCount += 1;
          }
        }

        return {
          modifiedCount,
        };
      }
    ),

    countDocuments: jest.fn(
      async (filter) =>
        rows.filter(
          (row) =>
            row.documentId.equals(
              filter.documentId
            ) &&
            row.documentHash ===
              filter.documentHash &&
            row.approvalStatus ===
              filter.approvalStatus &&
            row.publicationId ===
              filter.publicationId
        ).length
    ),
  };

  // ==================================================
  // INJECT MOCK COLLECTIONS
  // ==================================================

  const getCollections =
    jest.fn(
      async () => ({
        documents,
        chunks,
      })
    );

  const service =
    createRagChunkStorageService({
      getCollections,

      now: () =>
        new Date(
          "2026-11-12T08:00:00Z"
        ),
    });

  // ==================================================
  // HELPERS
  // ==================================================

  const stage = (
    sourceChunk = chunk(),
    result =
      embeddingResult(
        sourceChunk
      )
  ) =>
    service.stageEmbeddedChunk({
      trustedAuthContext:
        ADMIN,

      documentId: ID,

      chunk:
        sourceChunk,

      embeddingResult:
        result,
    });

  const publish = () =>
    service.publishDocumentChunks({
      trustedAuthContext:
        ADMIN,

      documentId: ID,
    });

  return {
    doc,
    rows,
    documents,
    chunks,
    getCollections,
    service,
    stage,
    publish,
  };
}

// ======================================================
// 6. UNIT TESTS
// ======================================================

describe(
  "Phase 6 - Step 3F - Medical RAG chunk storage",
  () => {

    test(
      "Service construction is lazy and API is frozen",
      () => {
        const h = harness();

        expect(
          h.getCollections
        ).not.toHaveBeenCalled();

        expect(
          Object.isFrozen(
            h.service
          )
        ).toBe(true);
      }
    );

    // ==================================================
    // STAGING
    // ==================================================

    test(
      "Stages one complete 768-dimensional embedding without publishing it",
      async () => {
        const h = harness();

        const result =
          await h.stage();

        expect(result)
          .toMatchObject({
            created: true,

            approvalStatus:
              "pending",

            embeddingStatus:
              "ready",
          });

        expect(h.rows)
          .toHaveLength(1);

        expect(
          h.rows[0].embedding
        ).toHaveLength(768);

        expect(
          h.rows[0].embeddingModel
        ).toBe(
          "gemini-embedding-001"
        );

        expect(h.doc)
          .not.toHaveProperty(
            "publishedChunkSetId"
          );

        expect(
          h.chunks.createIndex
        ).toHaveBeenCalledTimes(3);

        expect(
          h.chunks.updateOne
        ).toHaveBeenCalledWith(
          {
            chunkKey:
              chunk().chunkKey,
          },

          expect.any(Object),

          {
            upsert: true,
          }
        );
      }
    );

    test(
      "Repeated identical stages are idempotent",
      async () => {
        const h = harness();

        expect(
          (await h.stage()).created
        ).toBe(true);

        expect(
          (await h.stage()).created
        ).toBe(false);

        expect(h.rows)
          .toHaveLength(1);

        expect(
          h.chunks.createIndex
        ).toHaveBeenCalledTimes(3);
      }
    );

    test(
      "A different embedding cannot silently overwrite an existing chunk",
      async () => {
        const h = harness();

        const source =
          chunk();

        await h.stage(
          source
        );

        const other =
          vector();

        other[0] = 0.8;
        other[1] = 0.6;

        await expect(
          h.stage(
            source,

            embeddingResult(
              source,
              {
                embedding:
                  other,
              }
            )
          )
        ).rejects.toMatchObject({
          code:
            "RAG_CHUNK_CONFLICT",

          status: 409,
        });

        expect(h.rows)
          .toHaveLength(1);
      }
    );

    // ==================================================
    // AUTHORIZATION
    // ==================================================

    test(
      "Only a trusted Admin can stage or publish",
      async () => {
        const h = harness();

        const source =
          chunk();

        await expect(
          h.service.stageEmbeddedChunk({
            trustedAuthContext: {
              userId: 3,
              role: "Customer",
            },

            documentId: ID,

            chunk: source,

            embeddingResult:
              embeddingResult(
                source
              ),
          })
        ).rejects.toMatchObject({
          status: 403,

          code:
            "RAG_FORBIDDEN",
        });

        await expect(
          h.service.publishDocumentChunks({
            documentId: ID,
          })
        ).rejects.toMatchObject({
          status: 401,

          code:
            "RAG_AUTH_REQUIRED",
        });

        expect(
          h.getCollections
        ).not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // EMBEDDING VALIDATION
    // ==================================================

    test(
      "Rejects embeddings with wrong dimensions, magnitude or model",
      async () => {
        const h = harness();

        const source =
          chunk();

        for (
          const invalid of [
            {
              dimensions: 1536,
            },

            {
              model:
                "another-model",
            },

            {
              embedding:
                Array(768).fill(0),
            },

            {
              embedding:
                Array(500).fill(0.1),
            },
          ]
        ) {
          await expect(
            h.stage(
              source,

              embeddingResult(
                source,
                invalid
              )
            )
          ).rejects.toMatchObject({
            code:
              "RAG_EMBEDDING_INVALID",
          });
        }

        expect(h.rows)
          .toHaveLength(0);
      }
    );

    // ==================================================
    // CHUNK INTEGRITY
    // ==================================================

    test(
      "Rejects a modified chunk, source URL, and mismatched document ID",
      async () => {
        const h = harness();

        for (
          const modified of [
            {
              content:
                "Changed after approval",
            },

            {
              sourceUrl:
                "https://evil.example/medical",
            },

            {
              documentId:
                new ObjectId(),
            },

            {
              chunkKey:
                "f".repeat(64),
            },
          ]
        ) {
          const source = {
            ...chunk(),
            ...modified,
          };

          await expect(
            h.stage(
              source,

              embeddingResult(
                source
              )
            )
          ).rejects.toMatchObject({
            code:
              "RAG_CHUNK_INVALID",
          });
        }
      }
    );

    // ==================================================
    // DOCUMENT INTEGRITY
    // ==================================================

    test(
      "Rejects documents that are revoked or changed after review",
      async () => {
        const h = harness();

        h.doc.status =
          "revoked";

        await expect(
          h.stage()
        ).rejects.toMatchObject({
          code:
            "RAG_DOCUMENT_NOT_APPROVED",
        });

        h.doc.status =
          "approved";

        h.doc.text +=
          " altered";

        await expect(
          h.publish()
        ).rejects.toMatchObject({
          code:
            "RAG_DOCUMENT_NOT_APPROVED",
        });
      }
    );

    // ==================================================
    // INCOMPLETE PUBLICATION
    // ==================================================

    test(
      "Publication refuses absent or incomplete chunk sets",
      async () => {
        const h = harness();

        await expect(
          h.publish()
        ).rejects.toMatchObject({
          code:
            "RAG_CHUNKS_INCOMPLETE",
        });

        await h.stage(
          chunk({
            index: 0,
            count: 2,
            start: 0,
            end: 180,
          })
        );

        await expect(
          h.publish()
        ).rejects.toMatchObject({
          code:
            "RAG_CHUNKS_INCOMPLETE",
        });

        expect(h.doc)
          .not.toHaveProperty(
            "publishedChunkSetId"
          );
      }
    );

    // ==================================================
    // SUCCESSFUL PUBLICATION
    // ==================================================

    test(
      "Publishes a fully verified set and writes parent marker last",
      async () => {
        const h = harness();

        await h.stage();

        const result =
          await h.publish();

        expect(result)
          .toMatchObject({
            chunkCount: 1,

            alreadyPublished:
              false,
          });

        expect(
          result.publicationId
        ).toMatch(
          /^[a-f0-9]{64}$/
        );

        expect(
          h.rows[0].approvalStatus
        ).toBe(
          "approved"
        );

        expect(
          h.rows[0].publicationId
        ).toBe(
          result.publicationId
        );

        expect(
          h.doc.publishedChunkSetId
        ).toBe(
          result.publicationId
        );

        expect(
          h.doc.publishedChunkCount
        ).toBe(1);

        expect(
          h.chunks.countDocuments
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Multiple overlapping chunks cover the source before publication",
      async () => {
        const h = harness();

        await h.stage(
          chunk({
            index: 0,
            count: 2,
            start: 0,
            end: 190,
          })
        );

        await h.stage(
          chunk({
            index: 1,
            count: 2,
            start: 175,
            end: TEXT.length,
          })
        );

        const published =
          await h.publish();

        expect(
          published.chunkCount
        ).toBe(2);

        expect(
          h.rows.every(
            (row) =>
              row.approvalStatus ===
              "approved"
          )
        ).toBe(true);
      }
    );

    // ==================================================
    // IDEMPOTENT PUBLICATION
    // ==================================================

    test(
      "Published documents cannot be staged again and repeat publish is safe",
      async () => {
        const h = harness();

        await h.stage();

        const first =
          await h.publish();

        await expect(
          h.stage()
        ).rejects.toMatchObject({
          code:
            "RAG_ALREADY_PUBLISHED",
        });

        const second =
          await h.publish();

        expect(
          second.alreadyPublished
        ).toBe(true);

        expect(
          second.publicationId
        ).toBe(
          first.publicationId
        );
      }
    );

    // ==================================================
    // FAILED PUBLICATION RECOVERY
    // ==================================================

    test(
      "A failed document marker leaves chunks invisible until successful retry",
      async () => {
        const h = harness();

        await h.stage();

        h.documents.updateOne
          .mockRejectedValueOnce(
            new Error(
              "PRIVATE_CONNECTION_STRING"
            )
          );

        await expect(
          h.publish()
        ).rejects.toMatchObject({
          status: 503,

          code:
            "RAG_CHUNK_STORAGE_UNAVAILABLE",

          message:
            "Medical chunk storage is temporarily unavailable",
        });

        expect(h.doc)
          .not.toHaveProperty(
            "publishedChunkSetId"
          );

        expect(
          h.rows[0].approvalStatus
        ).toBe("approved");

        const recovered =
          await h.publish();

        expect(
          h.doc.publishedChunkSetId
        ).toBe(
          recovered.publicationId
        );
      }
    );

    // ==================================================
    // REVOCATION PROTECTION
    // ==================================================

    test(
      "Revocation before publication blocks parent marker",
      async () => {
        const h = harness();

        await h.stage();

        h.doc.status =
          "revoked";

        await expect(
          h.publish()
        ).rejects.toMatchObject({
          code:
            "RAG_DOCUMENT_NOT_APPROVED",
        });

        expect(h.doc)
          .not.toHaveProperty(
            "publishedChunkSetId"
          );
      }
    );

    // ==================================================
    // INVALID CONFIGURATION
    // ==================================================

    test(
      "Invalid IDs and faulty storage configuration are rejected",
      async () => {
        const h = harness();

        await expect(
          h.service.publishDocumentChunks({
            trustedAuthContext:
              ADMIN,

            documentId:
              "not-an-id",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_DOCUMENT_ID_INVALID",
        });

        expect(() =>
          createRagChunkStorageService({
            getCollections: null,
          })
        ).toThrow(
          "Invalid RAG chunk storage configuration"
        );
      }
    );

    // ==================================================
    // PUBLIC EXPORTS
    // ==================================================

    test(
      "Module exports are explicit",
      () => {
        expect(
          RagChunkStorageError
        ).toBeInstanceOf(
          Function
        );

        expect(
          Object.keys(
            require(
              "../../../ai/rag/rag.chunks"
            )
          ).sort()
        ).toEqual([
          "RagChunkStorageError",
          "createRagChunkStorageService",
        ]);
      }
    );

  }
);
