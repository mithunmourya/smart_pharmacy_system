
"use strict";

// ======================================================
// PHASE 6 - STEP 3G + RELEVANCE FILTERING
// MEDICAL RAG VECTOR RETRIEVAL UNIT TESTS
//
// No real MongoDB Atlas connections.
// No real Gemini API calls.
// No MySQL/TiDB connections.
//
// All external dependencies are mocked.
// ======================================================

const { createHash } = require("node:crypto");
const { ObjectId } = require("mongodb");

const {
  RETRIEVAL_OPTIONS,
  RagRetrievalError,
  createRagRetrievalService,
} = require("../../../ai/rag/rag.retrieval");

// ======================================================
// 1. AUTHENTICATION FIXTURES
// ======================================================

const ADMIN = Object.freeze({
  userId: 10,
  role: "Admin",
});

const PHARMACIST = Object.freeze({
  userId: 20,
  role: "Pharmacist",
});

const CUSTOMER = Object.freeze({
  userId: 30,
  role: "Customer",
});

// ======================================================
// 2. MEDICAL DOCUMENT FIXTURES
// ======================================================

const DOCUMENT_ID = "507f1f77bcf86cd799439011";
const PUBLICATION_ID = "b".repeat(64);

const TEXT = (
  "This fictional medical information passage is for retrieval tests only. "
).repeat(12).trim();

function hash(value) {
  return createHash("sha256")
    .update(value, "utf8")
    .digest("hex");
}

// ======================================================
// 3. MOCK GEMINI QUERY EMBEDDING
// ======================================================

function queryEmbedding(overrides = {}) {
  const embedding = Array(768).fill(0);

  embedding[0] = 0.6;
  embedding[1] = 0.8;

  return {
    model: "gemini-embedding-001",
    taskType: "RETRIEVAL_QUERY",
    dimensions: 768,
    embedding,
    ...overrides,
  };
}

// ======================================================
// 4. MOCK APPROVED PARENT DOCUMENT
// ======================================================

function parentDocument(overrides = {}) {
  return {
    _id: new ObjectId(DOCUMENT_ID),

    status: "approved",
    reviewedAt: new Date("2026-11-12T00:00:00Z"),
    language: "en",

    title: "General medicine information reference",
    text: TEXT,
    contentHash: hash(TEXT),

    sourceName: "MedlinePlus",
    sourceUrl: "https://medlineplus.gov/druginformation.html",
    sourceUpdatedAt: "2026-10-20",

    publishedChunkSetId: PUBLICATION_ID,
    publishedChunkCount: 1,

    ...overrides,
  };
}

// ======================================================
// 5. MOCK PUBLISHED MEDICAL CHUNK
// ======================================================

function publishedRow(document = parentDocument(), overrides = {}) {
  const content = document.text;
  const chunkIndex = 0;

  return {
    documentId: document._id,
    documentHash: document.contentHash,
    publicationId: document.publishedChunkSetId,

    chunkIndex,
    chunkCount: document.publishedChunkCount,

    content,
    contentHash: hash(content),

    chunkKey: hash(
      `${document._id.toHexString()}:${document.contentHash}:${chunkIndex}:${content}`
    ),

    charStart: 0,
    charEnd: content.length,

    title: document.title,
    sourceName: document.sourceName,
    sourceUrl: document.sourceUrl,
    sourceUpdatedAt: document.sourceUpdatedAt,

    language: "en",
    approvalStatus: "approved",
    embeddingStatus: "ready",

    embeddingModel: "gemini-embedding-001",
    embeddingDimensions: 768,
    embeddingTaskType: "RETRIEVAL_DOCUMENT",

    score: 0.92,

    ...overrides,
  };
}

// ======================================================
// 6. MOCK DATABASE AND GEMINI HARNESS
// ======================================================

function setup() {
  const parent = parentDocument();

  const parents = [parent];
  const rows = [publishedRow(parent)];

  const embedQuery = jest.fn(
    async () => queryEmbedding()
  );

  const aggregateToArray = jest.fn(
    async () => [...rows]
  );

  const aggregate = jest.fn(() => ({
    toArray: aggregateToArray,
  }));

  const parentToArray = jest.fn(
    async () =>
      parents.filter(
        (item) => item.status === "approved"
      )
  );

  const find = jest.fn(() => ({
    toArray: parentToArray,
  }));

  const chunks = {
    aggregate,
  };

  const documents = {
    find,
  };

  const getCollections = jest.fn(
    async () => ({
      chunks,
      documents,
    })
  );

  const service = createRagRetrievalService({
    getCollections,
    embedQuery,
  });

  async function search(overrides = {}) {
    return service.searchMedicalKnowledge({
      trustedAuthContext: CUSTOMER,
      query: "What are medicine safety warnings?",
      ...overrides,
    });
  }

  return {
    parent,
    parents,
    rows,

    embedQuery,
    aggregate,
    aggregateToArray,

    find,
    getCollections,

    service,
    search,
  };
}

// ======================================================
// 7. COMPLETE UNIT TEST SUITE
// ======================================================

describe(
  "Phase 6 - Medical RAG vector retrieval and relevance",
  () => {

    // ==================================================
    // TEST 1 - LAZY INITIALIZATION
    // ==================================================

    test(
      "Constructing retrieval service is lazy and exports a frozen interface",
      () => {
        const h = setup();

        expect(h.embedQuery)
          .not.toHaveBeenCalled();

        expect(h.getCollections)
          .not.toHaveBeenCalled();

        expect(Object.isFrozen(h.service))
          .toBe(true);

        expect(Object.keys(h.service)).toEqual([
          "searchMedicalKnowledge",
        ]);
      }
    );

    // ==================================================
    // TEST 2 - ROLE PERMISSIONS
    // ==================================================

    test(
      "All three authenticated roles can search verified medical knowledge",
      async () => {
        for (const trustedAuthContext of [
          ADMIN,
          PHARMACIST,
          CUSTOMER,
        ]) {
          const h = setup();

          const result = await h.search({
            trustedAuthContext,
          });

          expect(result.total).toBe(1);
          expect(result.matches[0].content).toBe(TEXT);
        }
      }
    );

    test(
      "Anonymous and unsupported roles are rejected before embedding or database",
      async () => {
        const h = setup();

        for (const trustedAuthContext of [
          undefined,
          {
            userId: 5,
            role: "Visitor",
          },
        ]) {
          await expect(
            h.search({ trustedAuthContext })
          ).rejects.toBeInstanceOf(RagRetrievalError);
        }

        expect(h.embedQuery)
          .not.toHaveBeenCalled();

        expect(h.getCollections)
          .not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // TEST 3 - QUERY VALIDATION
    // ==================================================

    test(
      "Query is normalized and passed to RETRIEVAL_QUERY embedder",
      async () => {
        const h = setup();

        await h.search({
          query: "  Medicine warnings?  ",
        });

        expect(h.embedQuery).toHaveBeenCalledWith({
          query: "Medicine warnings?",
        });
      }
    );

    test.each([
      null,
      "",
      "   ",
      15,
      "a".repeat(501),
      "abc\u0000def",
    ])(
      "Invalid medical query %p is rejected without Gemini or MongoDB",
      async (query) => {
        const h = setup();

        await expect(
          h.search({ query })
        ).rejects.toMatchObject({
          status: 400,
          code: "RAG_QUERY_INVALID",
        });

        expect(h.embedQuery)
          .not.toHaveBeenCalled();

        expect(h.getCollections)
          .not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // TEST 4 - RESULT LIMIT VALIDATION
    // ==================================================

    test.each([
      0,
      9,
      1.2,
      "5",
      null,
    ])(
      "Invalid result limit %p is rejected",
      async (limit) => {
        const h = setup();

        await expect(
          h.search({ limit })
        ).rejects.toMatchObject({
          status: 400,
          code: "RAG_LIMIT_INVALID",
        });

        expect(h.embedQuery)
          .not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // TEST 5 - ATLAS VECTOR SEARCH PIPELINE
    // ==================================================

    test(
      "Atlas pipeline uses first-stage vector search with safe indexed filters",
      async () => {
        const h = setup();

        await h.search({ limit: 3 });

        const [pipeline, options] =
          h.aggregate.mock.calls[0];

        expect(Object.keys(pipeline[0])).toEqual([
          "$vectorSearch",
        ]);

        expect(pipeline[0].$vectorSearch).toMatchObject({
          index: "medical_rag_vector_index",
          path: "embedding",

          filter: {
            approvalStatus: "approved",
            language: "en",
          },

          limit: 12,
          numCandidates: 240,
        });

        expect(
          pipeline[0].$vectorSearch.queryVector
        ).toHaveLength(768);

        expect(
          pipeline[1].$project.score
        ).toEqual({
          $meta: "vectorSearchScore",
        });

        expect(
          pipeline[1].$project.embedding
        ).toBeUndefined();

        expect(options).toEqual({
          maxTimeMS: 8000,
        });
      }
    );

    // ==================================================
    // TEST 6 - CITATIONS AND SAFE RESULTS
    // ==================================================

    test(
      "Returns source citations without embeddings or raw parent document",
      async () => {
        const h = setup();

        const result = await h.search();

        expect(result.total).toBe(1);

        expect(result.query).toBe(
          "What are medicine safety warnings?"
        );

        expect(result.matches[0]).toMatchObject({
          score: 0.92,
          content: TEXT,

          citation: {
            citationId: `medical-${DOCUMENT_ID}-1`,
            title: "General medicine information reference",
            sourceName: "MedlinePlus",

            sourceUrl:
              "https://medlineplus.gov/druginformation.html",

            documentId: DOCUMENT_ID,
            chunkIndex: 0,
            sourceUpdatedAt: "2026-10-20",
          },
        });

        expect(result.matches[0])
          .not.toHaveProperty("embedding");

        expect(result.matches[0])
          .not.toHaveProperty("parent.text");

        expect(Object.isFrozen(result))
          .toBe(true);

        expect(Object.isFrozen(result.matches))
          .toBe(true);

        expect(
          Object.isFrozen(result.matches[0].citation)
        ).toBe(true);
      }
    );

    // ==================================================
    // TEST 7 - DOCUMENT REVOCATION
    // ==================================================

    test(
      "Parent approval is rechecked after vector search",
      async () => {
        const h = setup();

        h.parent.status = "revoked";

        const result = await h.search();

        expect(result.matches).toEqual([]);
        expect(result.total).toBe(0);

        expect(h.find)
          .toHaveBeenCalledTimes(1);

        expect(
          h.find.mock.calls[0][0].status
        ).toBe("approved");
      }
    );

    // ==================================================
    // TEST 8 - UNPUBLISHED OR INVALID PARENTS
    // ==================================================

    test.each([
      {
        publishedChunkSetId: undefined,
      },
      {
        publishedChunkSetId: "f".repeat(64),
      },
      {
        publishedChunkCount: 2,
      },
      {
        contentHash: "0".repeat(64),
      },
      {
        reviewedAt: null,
      },
      {
        language: "fr",
      },
      {
        sourceUrl:
          "https://medlineplus.gov.evil.example/medicine",
      },
      {
        sourceName: "Untrusted",
      },
    ])(
      "Invalid or unpublished parent is never returned: %p",
      async (changes) => {
        const h = setup();

        Object.assign(h.parent, changes);

        const result = await h.search();

        expect(result.total).toBe(0);
        expect(result.matches).toEqual([]);
      }
    );

    // ==================================================
    // TEST 9 - INVALID CHUNK METADATA
    // ==================================================

    test.each([
      {
        publicationId: "f".repeat(64),
      },
      {
        approvalStatus: "pending",
      },
      {
        embeddingStatus: "pending",
      },
      {
        embeddingModel: "different-model",
      },
      {
        embeddingDimensions: 3072,
      },
      {
        embeddingTaskType: "RETRIEVAL_QUERY",
      },
      {
        documentHash: "0".repeat(64),
      },
      {
        language: "fr",
      },
      {
        sourceUrl: "https://untrusted.example",
      },
      {
        chunkKey: "0".repeat(64),
      },
      {
        content: "changed passage",
      },
      {
        contentHash: "f".repeat(64),
      },
      {
        charStart: 9,
      },
    ])(
      "Invalid chunk metadata is never returned: %p",
      async (changes) => {
        const h = setup();

        Object.assign(h.rows[0], changes);

        const result = await h.search();

        expect(result.total).toBe(0);
        expect(result.matches).toEqual([]);
      }
    );

    test(
      "A mismatched BSON document ID is rejected",
      async () => {
        const h = setup();

        h.rows[0].documentId = new ObjectId();

        const result = await h.search();

        expect(result.total).toBe(0);
      }
    );

    // ==================================================
    // TEST 10 - DUPLICATE RESULTS
    // ==================================================

    test(
      "Duplicate vector hits are de-duplicated",
      async () => {
        const h = setup();

        h.rows.push({
          ...h.rows[0],
          score: 0.85,
        });

        const result = await h.search();

        expect(result.total).toBe(1);
        expect(result.matches).toHaveLength(1);
      }
    );

    // ==================================================
    // TEST 11 - SIMILARITY FILTERING
    // ==================================================

    test(
      "Results below minimum score are excluded without parent read",
      async () => {
        const h = setup();

        h.rows[0].score = 0.2;

        const result = await h.search();

        expect(result.matches).toEqual([]);
        expect(result.total).toBe(0);

        expect(h.find)
          .not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // TEST 12 - NEW: IRRELEVANT MEDICAL EVIDENCE
    //
    // Score recorded from real Atlas diagnostic:
    //
    // Query:
    // "What are the common symptoms of high blood pressure?"
    //
    // Returned document:
    // Asthma
    //
    // Score: 0.778861403465271
    //
    // Expected:
    // No verified result above the provisional floor.
    // ==================================================

    test(
      "Unrelated high-blood-pressure query rejects lower-scoring Asthma evidence",
      async () => {
        const h = setup();

        h.rows[0].score = 0.778861403465271;

        const result = await h.search({
          query:
            "What are the common symptoms of high blood pressure?",
        });

        expect(result.total).toBe(0);
        expect(result.matches).toEqual([]);

        expect(h.find)
          .not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // TEST 13 - NEW: RELEVANT MEDICAL EVIDENCE
    //
    // Score recorded from real Atlas diagnostic:
    //
    // Query:
    // "What can trigger an asthma attack?"
    //
    // Returned document:
    // Asthma
    //
    // Score: 0.8564803600311279
    //
    // Expected:
    // Verified result is retained.
    // ==================================================

    test(
      "Relevant Asthma-trigger query retains a stronger verified passage",
      async () => {
        const h = setup();

        h.rows[0].score = 0.8564803600311279;

        const result = await h.search({
          query: "What can trigger an asthma attack?",
        });

        expect(result.total).toBe(1);
        expect(result.matches).toHaveLength(1);

        expect(
          result.matches[0].citation.citationId
        ).toBe(`medical-${DOCUMENT_ID}-1`);
      }
    );

    // ==================================================
    // TEST 14 - NEW: PROVISIONAL THRESHOLD BOUNDARY
    //
    // At 0.80 -> Accepted
    // Below 0.80 -> Rejected
    // ==================================================

    test(
      "Provisional similarity floor includes exact boundary but rejects lower scores",
      async () => {
        expect(
          RETRIEVAL_OPTIONS.minimumScore
        ).toBe(0.8);

        const atFloor = setup();

        atFloor.rows[0].score = 0.8;

        const accepted = await atFloor.search();

        expect(accepted.total).toBe(1);
        expect(accepted.matches).toHaveLength(1);

        const belowFloor = setup();

        belowFloor.rows[0].score = 0.799999;

        const rejected = await belowFloor.search();

        expect(rejected.total).toBe(0);
        expect(rejected.matches).toEqual([]);

        expect(belowFloor.find)
          .not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // TEST 15 - EMPTY SEARCH RESULTS
    // ==================================================

    test(
      "Empty vector search gives no evidence instead of invented citations",
      async () => {
        const h = setup();

        h.rows.length = 0;

        const result = await h.search();

        expect(result).toMatchObject({
          total: 0,
          matches: [],
        });

        expect(h.find)
          .not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // TEST 16 - QUERY EMBEDDING VALIDATION
    // ==================================================

    test.each([
      {
        embedding: Array(500).fill(0),
      },
      {
        dimensions: 1536,
      },
      {
        taskType: "RETRIEVAL_DOCUMENT",
      },
      {
        model: "wrong-model",
      },
      {
        embedding: Array(768).fill(0),
      },
    ])(
      "Incorrect query embedding is rejected: %p",
      async (changes) => {
        const h = setup();

        h.embedQuery.mockResolvedValueOnce(
          queryEmbedding(changes)
        );

        await expect(
          h.search()
        ).rejects.toMatchObject({
          status: 502,
          code: "RAG_QUERY_EMBEDDING_INVALID",
        });

        expect(h.getCollections)
          .not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // TEST 17 - GEMINI FAILURE HANDLING
    // ==================================================

    test(
      "Gemini failures are sanitized",
      async () => {
        const h = setup();

        h.embedQuery.mockRejectedValueOnce(
          new Error("PRIVATE_GEMINI_KEY")
        );

        await expect(
          h.search()
        ).rejects.toMatchObject({
          status: 503,
          code: "RAG_RETRIEVAL_UNAVAILABLE",
          message:
            "Verified medical knowledge search is temporarily unavailable",
        });
      }
    );

    // ==================================================
    // TEST 18 - ATLAS FAILURE HANDLING
    // ==================================================

    test(
      "Atlas failures are sanitized",
      async () => {
        const h = setup();

        h.aggregateToArray.mockRejectedValueOnce(
          new Error("PRIVATE_ATLAS_PASSWORD")
        );

        await expect(
          h.search()
        ).rejects.toMatchObject({
          status: 503,
          code: "RAG_RETRIEVAL_UNAVAILABLE",
        });
      }
    );

    // ==================================================
    // TEST 19 - INVALID SERVICE CONFIGURATION
    // ==================================================

    test(
      "Invalid dependencies are rejected at construction",
      () => {
        expect(
          () =>
            createRagRetrievalService({
              embedQuery: null,
            })
        ).toThrow(
          "Invalid medical RAG retrieval configuration"
        );

        expect(
          () =>
            createRagRetrievalService({
              getCollections: null,
            })
        ).toThrow(
          "Invalid medical RAG retrieval configuration"
        );
      }
    );

    // ==================================================
    // TEST 20 - CONFIGURATION AND EXPORTS
    // ==================================================

    test(
      "Exports and configured limits match the Phase 6 design",
      () => {
        expect(
          RETRIEVAL_OPTIONS.defaultLimit
        ).toBe(5);

        expect(
          RETRIEVAL_OPTIONS.maximumLimit
        ).toBe(8);

        expect(
          RETRIEVAL_OPTIONS.maximumQueryLength
        ).toBe(500);

        expect(
          RETRIEVAL_OPTIONS.minimumScore
        ).toBe(0.8);

        expect(
          Object.isFrozen(RETRIEVAL_OPTIONS)
        ).toBe(true);

        expect(
          Object.keys(
            require("../../../ai/rag/rag.retrieval")
          ).sort()
        ).toEqual([
          "RETRIEVAL_OPTIONS",
          "RagRetrievalError",
          "createRagRetrievalService",
        ]);
      }
    );
  }
);
