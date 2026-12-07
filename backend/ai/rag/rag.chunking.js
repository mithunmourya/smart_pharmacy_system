
"use strict";

// ======================================================
// PHASE 6 - STEP 3D
// MEDICAL RAG DOCUMENT CHUNKING
//
// Smart Pharmacy AI Chatbot
//
// Responsibilities:
// - Accept only reviewed, approved documents
// - Verify approved document content hashes
// - Split medical text into bounded passages
// - Preserve source and citation metadata
// - Create deterministic chunk identifiers
// - Preserve character offsets
// - Prepare chunks for future embeddings
//
// Does NOT:
// - Call Gemini
// - Access MongoDB
// - Store documents or embeddings
// - Publish chunks for retrieval
// ======================================================

const {
  createHash,
} = require("node:crypto");

const {
  ObjectId,
} = require("mongodb");

// ======================================================
// 1. CHUNKING CONFIGURATION
//
// Character limits approximate token budgets.
// Actual tokens vary with text and tokenizer.
//
// Default target: approximately 550 tokens,
// assuming four characters per token.
// ======================================================

const DEFAULT_CHUNKING_OPTIONS =
  Object.freeze({
    minChars: 1400,
    targetChars: 2200,
    maxChars: 2800,
    overlapChars: 320,
    maxChunks: 100,
  });

// ======================================================
// 2. APPROVED SOURCE HOSTS
// ======================================================

const APPROVED_HOSTS = Object.freeze({
  "medlineplus.gov": "MedlinePlus",

  "www.medlineplus.gov":
    "MedlinePlus",

  "dailymed.nlm.nih.gov":
    "DailyMed",

  "www.dailymed.nlm.nih.gov":
    "DailyMed",
});

// ======================================================
// 3. STANDARD CHUNKING ERROR
// ======================================================

class RagChunkingError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "RagChunkingError";
    this.status = status;
    this.code = code;
  }
}

function reject(status, code, message) {
  throw new RagChunkingError(
    status,
    code,
    message
  );
}

// ======================================================
// 4. SHA-256 HASHING
// ======================================================

function sha256(value) {
  return createHash("sha256")
    .update(value, "utf8")
    .digest("hex");
}

// ======================================================
// 5. NORMALIZE MEDICAL TEXT
//
// Must match normalization performed by
// rag.documents.js before document hashing.
// ======================================================

function normalizeText(value) {
  if (typeof value !== "string") {
    reject(
      400,
      "RAG_CHUNK_DOCUMENT_INVALID",
      "Invalid medical reference content"
    );
  }

  const text = value
    .normalize("NFC")
    .trim()
    .replace(/\r\n?/g, "\n");

  if (
    text.length < 60 ||
    text.length > 120000 ||
    text.includes("\u0000")
  ) {
    reject(
      400,
      "RAG_CHUNK_DOCUMENT_INVALID",
      "Invalid medical reference content"
    );
  }

  return text;
}

// ======================================================
// 6. VALIDATE CHUNKING OPTIONS
// ======================================================

function validateOptions(settings) {
  if (
    !settings ||
    typeof settings !== "object" ||
    Array.isArray(settings)
  ) {
    throw new Error(
      "Invalid medical RAG chunking configuration"
    );
  }

  const options = {
    ...DEFAULT_CHUNKING_OPTIONS,
    ...settings,
  };

  const {
    minChars,
    targetChars,
    maxChars,
    overlapChars,
    maxChunks,
  } = options;

  if (
    ![
      minChars,
      targetChars,
      maxChars,
      overlapChars,
      maxChunks,
    ].every(Number.isSafeInteger) ||

    minChars < 400 ||
    minChars > targetChars ||

    targetChars > maxChars ||
    maxChars > 4000 ||

    overlapChars < 0 ||
    overlapChars >= minChars ||

    maxChunks < 1 ||
    maxChunks > 200
  ) {
    throw new Error(
      "Invalid medical RAG chunking configuration"
    );
  }

  return Object.freeze({
    minChars,
    targetChars,
    maxChars,
    overlapChars,
    maxChunks,
  });
}

// ======================================================
// 7. VALIDATE APPROVED MEDICAL DOCUMENT
//
// Expected input comes from the trusted
// Medical RAG document service.
//
// A draft or revoked reference must never
// enter the embedding pipeline.
// ======================================================

function validateApprovedDocument(document) {
  if (
    !document ||
    typeof document !== "object" ||
    Array.isArray(document)
  ) {
    reject(
      400,
      "RAG_CHUNK_DOCUMENT_INVALID",
      "Invalid medical reference document"
    );
  }

  // ==================================================
  // APPROVAL STATUS
  // ==================================================

  if (document.status !== "approved") {
    reject(
      409,
      "RAG_DOCUMENT_NOT_APPROVED",
      "Medical reference is not approved for chunking"
    );
  }

  // ==================================================
  // DOCUMENT IDENTIFIER
  // ==================================================

  const rawId =
    document.id ?? document._id;

  const id =
    rawId instanceof ObjectId
      ? rawId.toHexString()
      : rawId;

  if (
    typeof id !== "string" ||
    !/^[0-9a-fA-F]{24}$/.test(id)
  ) {
    reject(
      400,
      "RAG_CHUNK_DOCUMENT_INVALID",
      "Invalid medical reference document ID"
    );
  }

  // ==================================================
  // REVIEW TIMESTAMP
  // ==================================================

  if (
    !(
      document.reviewedAt instanceof Date
    ) ||
    !Number.isFinite(
      document.reviewedAt.getTime()
    )
  ) {
    reject(
      409,
      "RAG_DOCUMENT_NOT_REVIEWED",
      "Medical reference approval review is missing"
    );
  }

  // ==================================================
  // LANGUAGE
  // ==================================================

  if (document.language !== "en") {
    reject(
      400,
      "RAG_CHUNK_DOCUMENT_INVALID",
      "Only English medical references are supported"
    );
  }

  // ==================================================
  // SOURCE METADATA
  // ==================================================

  if (
    typeof document.title !== "string" ||
    document.title.trim().length < 5 ||
    document.title.length > 200 ||

    typeof document.sourceUrl !== "string"
  ) {
    reject(
      400,
      "RAG_CHUNK_DOCUMENT_INVALID",
      "Invalid medical reference source metadata"
    );
  }

  let url;

  try {
    url = new URL(document.sourceUrl);
  } catch (_) {
    reject(
      400,
      "RAG_CHUNK_DOCUMENT_INVALID",
      "Invalid medical reference source metadata"
    );
  }

  const hostname =
    url.hostname.toLowerCase();

  const expectedSource =
    Object.hasOwn(APPROVED_HOSTS, hostname)
      ? APPROVED_HOSTS[hostname]
      : null;

  if (
    url.protocol !== "https:" ||

    !expectedSource ||

    url.username ||
    url.password ||
    url.port ||

    url.pathname === "/" ||

    document.sourceName !== expectedSource
  ) {
    reject(
      400,
      "RAG_CHUNK_DOCUMENT_INVALID",
      "Invalid medical reference source metadata"
    );
  }

  // ==================================================
  // CONTENT INTEGRITY
  //
  // The content must match the exact version
  // that was previously approved.
  // ==================================================

  const text = normalizeText(
    document.text
  );

  const calculatedHash = sha256(text);

  if (
    typeof document.contentHash !==
      "string" ||

    !/^[0-9a-f]{64}$/.test(
      document.contentHash
    ) ||

    document.contentHash !==
      calculatedHash
  ) {
    reject(
      409,
      "RAG_DOCUMENT_CONTENT_MISMATCH",
      "Medical reference content has changed since approval"
    );
  }

  return Object.freeze({
    id: id.toLowerCase(),

    title: document.title.trim(),

    sourceName: expectedSource,
    sourceUrl: url.toString(),

    sourceUpdatedAt:
      document.sourceUpdatedAt ?? null,

    language: "en",

    contentHash: calculatedHash,

    text,
  });
}

// ======================================================
// 8. SAFE UNICODE CHUNK BOUNDARIES
//
// Do not split UTF-16 surrogate pairs.
// ======================================================

function safeCut(text, position) {
  if (
    position > 0 &&
    position < text.length &&

    text.charCodeAt(position - 1) >=
      0xd800 &&

    text.charCodeAt(position - 1) <=
      0xdbff &&

    text.charCodeAt(position) >=
      0xdc00 &&

    text.charCodeAt(position) <=
      0xdfff
  ) {
    return position - 1;
  }

  return position;
}

// ======================================================
// 9. CHOOSE A SUITABLE CHUNK END
//
// Preference order:
// 1. End of document
// 2. Sentence or paragraph boundary
// 3. Word boundary
// 4. Safe maximum-length cut
// ======================================================

function chooseEnd(text, start, options) {
  if (
    text.length - start <=
    options.maxChars
  ) {
    return text.length;
  }

  const minimum =
    start + options.minChars;

  const target =
    start + options.targetChars;

  const maximum =
    start + options.maxChars;

  // ==================================================
  // PREFER SENTENCE OR PARAGRAPH END
  // ==================================================

  for (
    let at = target;
    at >= minimum;
    at -= 1
  ) {
    const prior = text[at - 1];

    if (
      (
        prior === "." ||
        prior === "!" ||
        prior === "?" ||
        prior === "\n"
      ) &&
      /\s/.test(text[at] ?? "")
    ) {
      return at;
    }
  }

  // ==================================================
  // FIND EARLIER WORD BOUNDARY
  // ==================================================

  for (
    let at = target;
    at >= minimum;
    at -= 1
  ) {
    if (
      /\s/.test(
        text[at - 1] ?? ""
      )
    ) {
      return safeCut(text, at);
    }
  }

  // ==================================================
  // FIND LATER WORD BOUNDARY
  // ==================================================

  for (
    let at = target + 1;
    at <= maximum;
    at += 1
  ) {
    if (
      /\s/.test(
        text[at - 1] ?? ""
      )
    ) {
      return safeCut(text, at);
    }
  }

  // ==================================================
  // LAST RESORT: SAFE HARD BOUNDARY
  // ==================================================

  return safeCut(
    text,
    maximum
  );
}

// ======================================================
// 10. SELECT NEXT CHUNK START
//
// Include overlap while avoiding a partial word
// at the start of the next chunk.
// ======================================================

function chooseNextStart(
  text,
  start,
  end,
  overlapChars
) {
  if (overlapChars === 0) {
    return end;
  }

  let next = Math.max(
    start + 1,
    end - overlapChars
  );

  while (
    next < end &&

    !/\s/.test(
      text[next - 1] ?? ""
    ) &&

    !/\s/.test(
      text[next] ?? ""
    )
  ) {
    next += 1;
  }

  while (
    next < end &&
    /\s/.test(text[next] ?? "")
  ) {
    next += 1;
  }

  return next;
}

// ======================================================
// 11. CREATE MEDICAL RAG CHUNKER
// ======================================================

function createRagChunker(settings = {}) {
  const options =
    validateOptions(settings);

  function chunkDocument(document) {
    const source =
      validateApprovedDocument(document);

    const chunks = [];

    let start = 0;

    // ==================================================
    // SPLIT SOURCE TEXT
    // ==================================================

    while (start < source.text.length) {
      if (
        chunks.length >=
        options.maxChunks
      ) {
        reject(
          422,
          "RAG_CHUNK_LIMIT_EXCEEDED",
          "Medical reference exceeds the permitted chunk count"
        );
      }

      const end = chooseEnd(
        source.text,
        start,
        options
      );

      const raw =
        source.text.slice(start, end);

      // Trim surrounding whitespace while
      // preserving exact character offsets.

      const leading =
        raw.length -
        raw.trimStart().length;

      const trailing =
        raw.length -
        raw.trimEnd().length;

      const charStart =
        start + leading;

      const charEnd =
        end - trailing;

      const content =
        source.text.slice(
          charStart,
          charEnd
        );

      if (content) {
        const chunkIndex =
          chunks.length;

        chunks.push({
          // Stable key for future
          // idempotent Atlas upserts.

          chunkKey: sha256(
            `${source.id}:${source.contentHash}:${chunkIndex}:${content}`
          ),

          // BSON ObjectId must match
          // the existing document ID.

          documentId:
            new ObjectId(source.id),

          documentHash:
            source.contentHash,

          chunkIndex,

          content,

          contentHash:
            sha256(content),

          charStart,
          charEnd,

          title:
            source.title,

          sourceName:
            source.sourceName,

          sourceUrl:
            source.sourceUrl,

          sourceUpdatedAt:
            source.sourceUpdatedAt,

          language:
            source.language,

          // Not queryable until the future
          // publishing step approves chunks
          // and verifies document status.

          approvalStatus:
            "pending",

          embeddingStatus:
            "pending",
        });
      }

      // ==================================================
      // DOCUMENT COMPLETED
      // ==================================================

      if (
        end >= source.text.length
      ) {
        break;
      }

      const next =
        chooseNextStart(
          source.text,
          start,
          end,
          options.overlapChars
        );

      if (next <= start) {
        reject(
          422,
          "RAG_CHUNKING_FAILED",
          "Unable to split the medical reference safely"
        );
      }

      start = next;
    }

    if (chunks.length === 0) {
      reject(
        422,
        "RAG_CHUNKING_FAILED",
        "Unable to split the medical reference safely"
      );
    }

    // ==================================================
    // ADD FINAL CHUNK COUNT AND FREEZE RESULT
    // ==================================================

    const frozenChunks =
      Object.freeze(
        chunks.map(
          (chunk) =>
            Object.freeze({
              ...chunk,

              chunkCount:
                chunks.length,
            })
        )
      );

    return Object.freeze({
      documentId: source.id,

      documentHash:
        source.contentHash,

      chunkCount:
        frozenChunks.length,

      chunks:
        frozenChunks,
    });
  }

  return Object.freeze({
    chunkDocument,
  });
}

// ======================================================
// 12. EXPORTS
// ======================================================

module.exports = {
  DEFAULT_CHUNKING_OPTIONS,
  RagChunkingError,
  createRagChunker,
};
