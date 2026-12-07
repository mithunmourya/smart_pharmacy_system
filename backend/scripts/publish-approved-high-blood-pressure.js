"use strict";

// Phase 6 - Local Admin maintenance CLI.
// Uses the existing reviewed-document, chunking, embedding,
// and chunk-publication services. Not an HTTP endpoint.
//
// Commands:
//   node scripts/publish-approved-high-blood-pressure.js plan
//   node scripts/publish-approved-high-blood-pressure.js stage
//   node scripts/publish-approved-high-blood-pressure.js publish
//
// "stage" is resumable: previously staged, verified chunks
// are skipped instead of being embedded again.

require("dotenv").config({ quiet: true });

const { createHash } = require("node:crypto");
const { ObjectId } = require("mongodb");
const { createRagChunker } = require("../ai/rag/rag.chunking");
const { createRagEmbeddingService } = require("../ai/rag/rag.embeddings");
const { createRagChunkStorageService } = require("../ai/rag/rag.chunks");
const { DEFAULT_RAG_SETTINGS } = require("../ai/rag/rag.config");

const DOCUMENT_ID = "6af740a4d3ad613693dd00d4";
const CONTENT_HASH =
  "f24a95c35b1fe37496ba3849d365625f31e2b2fe70cb2ad17e8afb8c67615da9";
const SOURCE_URL = "https://medlineplus.gov/highbloodpressure.html";
const MAX_EMBED_ATTEMPTS = 4;

function hash(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeCode(error) {
  const code = String(error?.code ?? "RAG_PIPELINE_FAILED");
  return /^[A-Za-z0-9_]{1,80}$/.test(code)
    ? code
    : "RAG_PIPELINE_FAILED";
}

function stop(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function requireLocalAdmin() {
  // Restricted to a trusted, locally operated CLI, not JWT auth.
  if (process.env.RAG_IMPORT_ADMIN_USER_ID !== "1") {
    stop("LOCAL_ADMIN_ID_REQUIRED");
  }

  return Object.freeze({ role: "Admin", userId: 1 });
}

function validateSource(document) {
  if (
    !document ||
    document._id?.toHexString() !== DOCUMENT_ID ||
    document.status !== "approved" ||
    !(document.reviewedAt instanceof Date) ||
    !Number.isFinite(document.reviewedAt.getTime()) ||
    document.title !== "High Blood Pressure" ||
    document.sourceName !== "MedlinePlus" ||
    document.sourceUrl !== SOURCE_URL ||
    document.language !== "en" ||
    document.rightsBasis !== "public_domain" ||
    typeof document.rightsEvidence !== "string" ||
    !document.rightsEvidence.includes(
      "https://medlineplus.gov/about/using/usingcontent/"
    ) ||
    typeof document.text !== "string" ||
    document.contentHash !== CONTENT_HASH ||
    hash(document.text) !== CONTENT_HASH
  ) {
    stop("APPROVED_SOURCE_MISMATCH");
  }
  return document;
}

function isValidStagedChunk(row, chunk) {
  if (!row) return false;

  const vector = row.embedding;
  return (
    row.documentId instanceof ObjectId &&
    row.documentId.equals(chunk.documentId) &&
    row.chunkKey === chunk.chunkKey &&
    row.documentHash === chunk.documentHash &&
    row.chunkIndex === chunk.chunkIndex &&
    row.chunkCount === chunk.chunkCount &&
    row.content === chunk.content &&
    row.contentHash === chunk.contentHash &&
    row.charStart === chunk.charStart &&
    row.charEnd === chunk.charEnd &&
    row.title === chunk.title &&
    row.sourceUrl === chunk.sourceUrl &&
    row.sourceName === chunk.sourceName &&
    row.language === "en" &&
    (row.sourceUpdatedAt ?? null) === (chunk.sourceUpdatedAt ?? null) &&
    ["pending", "approved"].includes(row.approvalStatus) &&
    row.embeddingStatus === "ready" &&
    row.embeddingModel === DEFAULT_RAG_SETTINGS.embeddingModel &&
    row.embeddingDimensions === DEFAULT_RAG_SETTINGS.embeddingDimensions &&
    row.embeddingTaskType === DEFAULT_RAG_SETTINGS.documentTaskType &&
    Array.isArray(vector) &&
    vector.length === DEFAULT_RAG_SETTINGS.embeddingDimensions &&
    vector.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    Math.abs(Math.hypot(...vector) - 1) <= 0.001 &&
    row.embeddingHash === hash(JSON.stringify(vector))
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function embedWithRetry(embeddingService, chunk, pause = sleep) {
  for (let attempt = 1; attempt <= MAX_EMBED_ATTEMPTS; attempt += 1) {
    console.log(
      `Chunk ${chunk.chunkIndex + 1}/${chunk.chunkCount}: embedding attempt ${attempt}/${MAX_EMBED_ATTEMPTS}`
    );

    try {
      return await embeddingService.embedDocumentChunk({ chunk });
    } catch (error) {
      const retryable = [
        "RAG_EMBEDDING_UNAVAILABLE",
        "RAG_EMBEDDING_TIMEOUT",
      ].includes(error?.code);

      console.log(`Embedding attempt failed: ${safeCode(error)}`);

      if (!retryable || attempt === MAX_EMBED_ATTEMPTS) {
        throw error;
      }

      await pause(750 * (2 ** (attempt - 1)));
    }
  }

  stop("EMBEDDING_RETRIES_EXHAUSTED");
}

async function run(action, {
  getCollections = () =>
    require("../ai/rag/rag.mongodb")
      .getRagMongoConnection()
      .getCollections(),
  chunker = createRagChunker(),
  storage = createRagChunkStorageService(),
  embeddingFactory = () => createRagEmbeddingService(),
} = {}) {
  if (!["plan", "stage", "publish"].includes(action)) {
    stop("USAGE_PLAN_STAGE_OR_PUBLISH");
  }

  const trustedAuthContext = requireLocalAdmin();
  const { documents, chunks: chunkCollection } = await getCollections();
  const document = validateSource(
    await documents.findOne({ _id: new ObjectId(DOCUMENT_ID) })
  );

  if (document.publishedChunkSetId) {
    console.log("ALREADY PUBLISHED");
    console.log("Publication ID:", document.publishedChunkSetId);
    console.log("Published chunk count:", document.publishedChunkCount);
    return;
  }

  const planned = chunker.chunkDocument(document);

  console.log("APPROVED SOURCE: High Blood Pressure");
  console.log("Document ID:", DOCUMENT_ID);
  console.log("Content hash verified:", CONTENT_HASH);
  console.log("Planned chunks:", planned.chunkCount);

  if (action === "plan") {
    for (const chunk of planned.chunks) {
      console.log(
        `Chunk ${chunk.chunkIndex + 1}: ${chunk.content.length} characters, offsets ${chunk.charStart}-${chunk.charEnd}`
      );
    }
    console.log("NO WRITES PERFORMED");
    return;
  }

  if (action === "stage") {
    let embeddingService;

    for (const chunk of planned.chunks) {
      const existing = await chunkCollection.findOne({
        chunkKey: chunk.chunkKey,
      });

      if (existing) {
        if (!isValidStagedChunk(existing, chunk)) {
          stop("STAGED_CHUNK_CONFLICT");
        }

        console.log(`Chunk ${chunk.chunkIndex + 1}: already staged; skipped`);
        continue;
      }

      if (!embeddingService) embeddingService = embeddingFactory();

      const embeddingResult = await embedWithRetry(
        embeddingService,
        chunk
      );

      const saved = await storage.stageEmbeddedChunk({
        trustedAuthContext,
        documentId: DOCUMENT_ID,
        chunk,
        embeddingResult,
      });

      console.log(
        `Chunk ${chunk.chunkIndex + 1}: ${saved.embeddingStatus}, ${saved.approvalStatus}`
      );
    }

    console.log("STAGING COMPLETED - NOT PUBLISHED");
    console.log("Next command: node scripts/publish-approved-high-blood-pressure.js publish");
    return;
  }

  if (process.env.RAG_PUBLISH_CONFIRM !== "PUBLISH HIGH BLOOD PRESSURE") {
    stop("PUBLICATION_CONFIRMATION_REQUIRED");
  }

  // The storage service rechecks the complete sequential chunk set,
  // correct vectors, document hash and approved parent before publishing.
  const result = await storage.publishDocumentChunks({
    trustedAuthContext,
    documentId: DOCUMENT_ID,
  });

  console.log("PUBLICATION COMPLETED");
  console.log("Publication ID:", result.publicationId);
  console.log("Published chunks:", result.chunkCount);
  console.log("Already published:", result.alreadyPublished);
}

if (require.main === module) {
  run(process.argv[2])
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(`RAG PIPELINE FAILED: ${safeCode(error)}`);
      process.exit(1);
    });
}

module.exports = {
  DOCUMENT_ID,
  CONTENT_HASH,
  validateSource,
  isValidStagedChunk,
  embedWithRetry,
  run,
};
