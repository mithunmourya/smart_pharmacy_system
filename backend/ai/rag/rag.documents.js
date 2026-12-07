
"use strict";

// PHASE 6 - STEP 3C
// Medical reference document storage and review.
// No Gemini calls, web downloads, or embeddings here.

const { createHash } = require("node:crypto");
const { ObjectId } = require("mongodb");

const SOURCE_HOSTS = Object.freeze({
  "medlineplus.gov": "MedlinePlus",
  "www.medlineplus.gov": "MedlinePlus",
  "dailymed.nlm.nih.gov": "DailyMed",
  "www.dailymed.nlm.nih.gov": "DailyMed",
});

const DOCUMENT_STATUSES = Object.freeze([
  "draft",
  "approved",
  "rejected",
  "revoked",
]);

class RagDocumentError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "RagDocumentError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new RagDocumentError(status, code, message);
}

function requireAdmin(trustedAuthContext) {
  const context = trustedAuthContext;

  if (
    !context ||
    !Number.isSafeInteger(context.userId) ||
    context.userId <= 0
  ) {
    fail(
      401,
      "RAG_AUTH_REQUIRED",
      "Authenticated administrator context is required"
    );
  }

  if (context.role !== "Admin") {
    fail(
      403,
      "RAG_FORBIDDEN",
      "You are not authorized to manage medical references"
    );
  }

  return context.userId;
}

function requiredText(value, name, min, max) {
  if (typeof value !== "string") {
    fail(
      400,
      "RAG_DOCUMENT_INVALID",
      `Invalid ${name}`
    );
  }

  const normalized = value.normalize("NFC").trim();

  if (
    normalized.length < min ||
    normalized.length > max ||
    /\u0000/.test(normalized)
  ) {
    fail(
      400,
      "RAG_DOCUMENT_INVALID",
      `Invalid ${name}`
    );
  }

  return normalized;
}

function validateSourceUrl(value) {
  const raw = requiredText(
    value,
    "source URL",
    15,
    1600
  );

  let url;

  try {
    url = new URL(raw);
  } catch (_) {
    fail(
      400,
      "RAG_SOURCE_NOT_ALLOWED",
      "The medical reference URL is not approved"
    );
  }

  const host = url.hostname.toLowerCase();

  const sourceName = Object.hasOwn(
    SOURCE_HOSTS,
    host
  )
    ? SOURCE_HOSTS[host]
    : null;

  if (
    url.protocol !== "https:" ||
    !sourceName ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname === "/"
  ) {
    fail(
      400,
      "RAG_SOURCE_NOT_ALLOWED",
      "The medical reference URL is not approved"
    );
  }

  url.hash = "";

  return {
    sourceUrl: url.toString(),
    sourceName,
  };
}

function validateSourceDate(value) {
  if (
    value === undefined ||
    value === null
  ) {
    return null;
  }

  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    fail(
      400,
      "RAG_DOCUMENT_INVALID",
      "Invalid source revision date"
    );
  }

  const date = new Date(
    `${value}T00:00:00.000Z`
  );

  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    fail(
      400,
      "RAG_DOCUMENT_INVALID",
      "Invalid source revision date"
    );
  }

  return value;
}

function normalizeDocument(input) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    fail(
      400,
      "RAG_DOCUMENT_INVALID",
      "Invalid medical reference document"
    );
  }

  const {
    sourceUrl,
    sourceName,
  } = validateSourceUrl(input.sourceUrl);

  const title = requiredText(
    input.title,
    "document title",
    5,
    200
  );

  const text = requiredText(
    input.text,
    "document text",
    60,
    120000
  ).replace(/\r\n?/g, "\n");

  const language =
    input.language === undefined
      ? "en"
      : input.language;

  if (language !== "en") {
    fail(
      400,
      "RAG_DOCUMENT_INVALID",
      "Only English reference documents are supported"
    );
  }

  if (
    ![
      "public_domain",
      "permission_granted",
    ].includes(input.rightsBasis)
  ) {
    fail(
      400,
      "RAG_DOCUMENT_INVALID",
      "Medical reference reuse rights must be documented"
    );
  }

  const rightsEvidence = requiredText(
    input.rightsEvidence,
    "rights evidence",
    12,
    1000
  );

  return {
    title,
    sourceName,
    sourceUrl,

    publisher:
      "U.S. National Library of Medicine",

    language,
    text,

    contentHash: createHash("sha256")
      .update(text, "utf8")
      .digest("hex"),

    rightsBasis: input.rightsBasis,
    rightsEvidence,

    sourceUpdatedAt: validateSourceDate(
      input.sourceUpdatedAt
    ),
  };
}

function parseDocumentId(documentId) {
  if (
    typeof documentId !== "string" ||
    !/^[0-9a-fA-F]{24}$/.test(documentId)
  ) {
    fail(
      400,
      "RAG_DOCUMENT_ID_INVALID",
      "Invalid medical reference document ID"
    );
  }

  return new ObjectId(documentId);
}

function metadata(document) {
  return Object.freeze({
    id: document._id.toString(),
    title: document.title,
    sourceName: document.sourceName,
    sourceUrl: document.sourceUrl,
    publisher: document.publisher,
    language: document.language,
    rightsBasis: document.rightsBasis,
    rightsEvidence: document.rightsEvidence,

    sourceUpdatedAt:
      document.sourceUpdatedAt ?? null,

    contentHash: document.contentHash,
    status: document.status,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    reviewedAt: document.reviewedAt ?? null,
  });
}

function createRagDocumentService({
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
      "Invalid RAG document service configuration"
    );
  }

  let indexesPromise = null;

  // ==================================================
  // INDEX INITIALIZATION
  // ==================================================

  async function ensureIndexes() {
    if (!indexesPromise) {
      indexesPromise = (async () => {
        const { documents } =
          await getCollections();

        await documents.createIndex(
          {
            sourceUrl: 1,
            language: 1,
          },
          {
            unique: true,
            name: "rag_source_language_unique",
          }
        );

        await documents.createIndex(
          {
            status: 1,
            createdAt: -1,
          },
          {
            name: "rag_status_created",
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

  function clock() {
    const date = now();

    if (
      !(date instanceof Date) ||
      !Number.isFinite(date.getTime())
    ) {
      throw new Error(
        "Invalid RAG document clock"
      );
    }

    return date;
  }

  // Never expose raw Atlas errors or credentials.
  async function protectedStorage(operation) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof RagDocumentError) {
        throw error;
      }

      fail(
        503,
        "RAG_DOCUMENT_STORAGE_UNAVAILABLE",
        "Medical reference storage is temporarily unavailable"
      );
    }
  }

  // ==================================================
  // CREATE DRAFT DOCUMENT
  //
  // Intake never automatically approves documents.
  // ==================================================

  async function createDraftDocument({
    trustedAuthContext,
    document,
  } = {}) {
    const adminId = requireAdmin(
      trustedAuthContext
    );

    const prepared = normalizeDocument(
      document
    );

    return protectedStorage(async () => {
      await ensureIndexes();

      const { documents } =
        await getCollections();

      const filter = {
        sourceUrl: prepared.sourceUrl,
        language: prepared.language,
      };

      const time = clock();
      let created = false;

      try {
        const result = await documents.updateOne(
          filter,
          {
            $setOnInsert: {
              ...prepared,
              status: "draft",
              createdByUserId: adminId,
              createdAt: time,
              updatedAt: time,
              reviewedAt: null,
            },
          },
          {
            upsert: true,
          }
        );

        created =
          result.upsertedCount === 1;
      } catch (error) {
        // Another request may have inserted
        // the same source concurrently.

        if (error?.code !== 11000) {
          throw error;
        }
      }

      const saved =
        await documents.findOne(filter);

      if (!saved) {
        fail(
          503,
          "RAG_DOCUMENT_STORAGE_UNAVAILABLE",
          "Medical reference storage is temporarily unavailable"
        );
      }

      if (
        saved.contentHash !==
        prepared.contentHash
      ) {
        fail(
          409,
          "RAG_DOCUMENT_REVISION_CONFLICT",
          "This source already has a different stored version"
        );
      }

      return Object.freeze({
        created,
        document: metadata(saved),
      });
    });
  }

  // ==================================================
  // GET DOCUMENT FOR ADMIN REVIEW
  // ==================================================

  async function getDocument({
    trustedAuthContext,
    documentId,
  } = {}) {
    requireAdmin(trustedAuthContext);

    const _id = parseDocumentId(
      documentId
    );

    return protectedStorage(async () => {
      const { documents } =
        await getCollections();

      const saved =
        await documents.findOne({ _id });

      if (!saved) {
        fail(
          404,
          "RAG_DOCUMENT_NOT_FOUND",
          "Medical reference document not found"
        );
      }

      return Object.freeze({
        ...metadata(saved),
        text: saved.text,
      });
    });
  }

  // ==================================================
  // LIST DOCUMENTS
  //
  // Source text is excluded from list results.
  // ==================================================

  async function listDocuments({
    trustedAuthContext,
    status = "draft",
    limit = 20,
  } = {}) {
    requireAdmin(trustedAuthContext);

    if (
      !DOCUMENT_STATUSES.includes(status) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 50
    ) {
      fail(
        400,
        "RAG_DOCUMENT_INVALID",
        "Invalid medical reference list filters"
      );
    }

    return protectedStorage(async () => {
      const { documents } =
        await getCollections();

      const rows = await documents
        .find(
          { status },
          { projection: { text: 0 } }
        )
        .sort({
          createdAt: -1,
          _id: -1,
        })
        .limit(limit)
        .toArray();

      return Object.freeze(
        rows.map(metadata)
      );
    });
  }

  // ==================================================
  // REVIEW DOCUMENT
  //
  // Requires:
  // - Trusted Admin
  // - Exact expected content hash
  // - Manual review note
  // - Rights confirmation when approving
  //
  // Chunk publication is a separate later step.
  // ==================================================

  async function reviewDocument({
    trustedAuthContext,
    documentId,
    decision,
    expectedContentHash,
    rightsConfirmed = false,
    reviewNote,
  } = {}) {
    const adminId = requireAdmin(
      trustedAuthContext
    );

    const _id = parseDocumentId(
      documentId
    );

    if (
      decision !== "approve" &&
      decision !== "reject"
    ) {
      fail(
        400,
        "RAG_REVIEW_INVALID",
        "Invalid medical reference review decision"
      );
    }

    if (
      typeof expectedContentHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(
        expectedContentHash
      )
    ) {
      fail(
        400,
        "RAG_REVIEW_INVALID",
        "Invalid medical reference content hash"
      );
    }

    if (
      decision === "approve" &&
      rightsConfirmed !== true
    ) {
      fail(
        400,
        "RAG_REVIEW_RIGHTS_REQUIRED",
        "Medical reference reuse rights must be confirmed"
      );
    }

    const note = requiredText(
      reviewNote,
      "review note",
      12,
      1000
    );

    return protectedStorage(async () => {
      const { documents } =
        await getCollections();

      const time = clock();

      const saved =
        await documents.findOneAndUpdate(
          {
            _id,
            status: "draft",
            contentHash:
              expectedContentHash,
          },
          {
            $set: {
              status:
                decision === "approve"
                  ? "approved"
                  : "rejected",

              reviewedByUserId: adminId,
              reviewNote: note,
              reviewedAt: time,
              updatedAt: time,
            },
          },
          {
            returnDocument: "after",
          }
        );

      if (!saved) {
        fail(
          409,
          "RAG_REVIEW_CONFLICT",
          "Medical reference is missing, changed or already reviewed"
        );
      }

      return metadata(saved);
    });
  }

  // ==================================================
  // REVOKE APPROVED DOCUMENT
  //
  // Mark published chunks as revoked first.
  // Retrieval must also verify parent approval.
  // ==================================================

  async function revokeDocument({
    trustedAuthContext,
    documentId,
    reason,
  } = {}) {
    const adminId = requireAdmin(
      trustedAuthContext
    );

    const _id = parseDocumentId(
      documentId
    );

    const revokeReason = requiredText(
      reason,
      "revocation reason",
      12,
      1000
    );

    return protectedStorage(async () => {
      const {
        documents,
        chunks,
      } = await getCollections();

      const existing =
        await documents.findOne({ _id });

      if (!existing) {
        fail(
          404,
          "RAG_DOCUMENT_NOT_FOUND",
          "Medical reference document not found"
        );
      }

      if (
        existing.status !== "approved"
      ) {
        fail(
          409,
          "RAG_REVIEW_CONFLICT",
          "Only approved medical references can be revoked"
        );
      }

      const time = clock();

      await chunks.updateMany(
        {
          documentId: _id,
          approvalStatus: "approved",
        },
        {
          $set: {
            approvalStatus: "revoked",
            updatedAt: time,
          },
        }
      );

      const updated =
        await documents.findOneAndUpdate(
          {
            _id,
            status: "approved",
          },
          {
            $set: {
              status: "revoked",

              revokedByUserId: adminId,
              revokedAt: time,
              revokeReason,
              updatedAt: time,
            },
          },
          {
            returnDocument: "after",
          }
        );

      if (!updated) {
        fail(
          409,
          "RAG_REVIEW_CONFLICT",
          "Medical reference review state changed"
        );
      }

      return metadata(updated);
    });
  }

  return Object.freeze({
    createDraftDocument,
    getDocument,
    listDocuments,
    reviewDocument,
    revokeDocument,
  });
}

module.exports = {
  createRagDocumentService,
  RagDocumentError,
};
