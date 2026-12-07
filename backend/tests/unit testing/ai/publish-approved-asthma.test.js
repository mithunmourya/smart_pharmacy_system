"use strict";

// Phase 6 - approved Asthma publication CLI safety tests.
// No live MongoDB or Gemini calls.

const { createHash } = require("node:crypto");
const { ObjectId } = require("mongodb");
const {
  embedWithRetry,
  isValidStagedChunk,
  validateSource,
  CONTENT_HASH,
  DOCUMENT_ID,
} = require("../../../scripts/publish-approved-asthma");
const { DEFAULT_RAG_SETTINGS } = require("../../../ai/rag/rag.config");

function sha(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const VECTOR = Object.freeze([1, ...Array(767).fill(0)]);
const CHUNK = Object.freeze({
  documentId: new ObjectId(DOCUMENT_ID),
  documentHash: CONTENT_HASH,
  chunkKey: sha("test-chunk"),
  chunkIndex: 0,
  chunkCount: 1,
  content: "Asthma is a chronic lung disease.",
  contentHash: sha("Asthma is a chronic lung disease."),
  charStart: 0,
  charEnd: 32,
  title: "Asthma",
  sourceUrl: "https://medlineplus.gov/asthma.html",
  sourceName: "MedlinePlus",
  language: "en",
  sourceUpdatedAt: null,
  approvalStatus: "pending",
  embeddingStatus: "pending",
});

function savedChunk(overrides = {}) {
  return {
    ...CHUNK,
    approvalStatus: "pending",
    embeddingStatus: "ready",
    embeddingModel: DEFAULT_RAG_SETTINGS.embeddingModel,
    embeddingDimensions: DEFAULT_RAG_SETTINGS.embeddingDimensions,
    embeddingTaskType: DEFAULT_RAG_SETTINGS.documentTaskType,
    embedding: [...VECTOR],
    embeddingHash: sha(JSON.stringify(VECTOR)),
    ...overrides,
  };
}

describe("Phase 6 - approved Asthma publication CLI", () => {
  test("retries temporary embedding failures, then succeeds", async () => {
    const embedDocumentChunk = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error("temporary"), {
        code: "RAG_EMBEDDING_UNAVAILABLE",
      }))
      .mockRejectedValueOnce(Object.assign(new Error("timeout"), {
        code: "RAG_EMBEDDING_TIMEOUT",
      }))
      .mockResolvedValue({ embedding: [...VECTOR] });

    const pause = jest.fn(async () => {});

    const result = await embedWithRetry(
      { embedDocumentChunk }, CHUNK, pause
    );

    expect(result.embedding).toHaveLength(768);
    expect(embedDocumentChunk).toHaveBeenCalledTimes(3);
    expect(pause).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenNthCalledWith(1, 750);
    expect(pause).toHaveBeenNthCalledWith(2, 1500);
  });

  test("does not retry invalid or unauthorized embeddings", async () => {
    const error = Object.assign(new Error("invalid chunk"), {
      code: "RAG_EMBEDDING_CHUNK_INVALID",
    });
    const embedDocumentChunk = jest.fn().mockRejectedValue(error);
    const pause = jest.fn(async () => {});

    await expect(
      embedWithRetry({ embedDocumentChunk }, CHUNK, pause)
    ).rejects.toBe(error);

    expect(embedDocumentChunk).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  });

  test("stops after four temporary embedding failures", async () => {
    const error = Object.assign(new Error("unavailable"), {
      code: "RAG_EMBEDDING_UNAVAILABLE",
    });
    const embedDocumentChunk = jest.fn().mockRejectedValue(error);
    const pause = jest.fn(async () => {});

    await expect(
      embedWithRetry({ embedDocumentChunk }, CHUNK, pause)
    ).rejects.toBe(error);

    expect(embedDocumentChunk).toHaveBeenCalledTimes(4);
    expect(pause).toHaveBeenCalledTimes(3);
  });

  test("accepts an identical staged chunk for safe resume", () => {
    expect(isValidStagedChunk(savedChunk(), CHUNK)).toBe(true);
  });

  test("rejects corrupted or mismatched staged chunks", () => {
    expect(isValidStagedChunk(savedChunk({ content: "tampered" }), CHUNK))
      .toBe(false);
    expect(isValidStagedChunk(savedChunk({ embeddingHash: "bad" }), CHUNK))
      .toBe(false);
    expect(isValidStagedChunk(savedChunk({ approvalStatus: "revoked" }), CHUNK))
      .toBe(false);
    expect(isValidStagedChunk(null, CHUNK)).toBe(false);
  });

  test("refuses a document whose approved hash does not match", () => {
    const document = {
      _id: new ObjectId(DOCUMENT_ID),
      status: "approved",
      reviewedAt: new Date(),
      title: "Asthma",
      sourceName: "MedlinePlus",
      sourceUrl: "https://medlineplus.gov/asthma.html",
      language: "en",
      rightsBasis: "public_domain",
      rightsEvidence:
        "https://medlineplus.gov/about/using/usingcontent/",
      text: "Altered after approval",
      contentHash: CONTENT_HASH,
    };

    expect(() => validateSource(document)).toThrow(
      "APPROVED_SOURCE_MISMATCH"
    );
  });
});
