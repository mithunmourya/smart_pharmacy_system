
"use strict";

// ======================================================
// PHASE 6 - STEP 3H.1
// MEDLINEPLUS MEDICAL REFERENCE INGESTION
//
// Smart Pharmacy AI Chatbot
//
// Responsibilities:
// - Search the official MedlinePlus Health Topic API
// - Import only English health-topic summaries
// - Restrict external requests to a fixed API URL
// - Reject redirects and unsafe XML
// - Preserve source attribution and reuse evidence
// - Create drafts through rag.documents.js
// - Require trusted Admin authentication
//
// Does NOT:
// - Import copyrighted drug monographs
// - Import arbitrary websites
// - Automatically approve documents
// - Generate Gemini embeddings
// - Publish medical content
// ======================================================

const {
  DOMParser,
  XMLSerializer,
} = require("@xmldom/xmldom");

const { cleanMedlinePlusText } = require("./rag.medlineplus-text");

const {
  createRagDocumentService,
  RagDocumentError,
} = require("./rag.documents");

// ======================================================
// 1. FIXED OFFICIAL PROVIDER CONFIGURATION
// ======================================================

const INGESTION_OPTIONS = Object.freeze({
  endpoint:
    "https://wsearch.nlm.nih.gov/ws/query",

  database:
    "healthTopics",

  tool:
    "SmartPharmacyAI",

  maxResults: 5,

  maxQueryLength: 100,

  maxResponseBytes: 1048576,

  timeoutMs: 10000,

  sourcePolicyUrl:
    "https://medlineplus.gov/about/using/usingcontent/",
});

// ======================================================
// 2. SOURCE RIGHTS RECORD
//
// MedlinePlus states that health-topic summaries
// are public-domain content.
//
// This evidence applies to health-topic summaries,
// NOT to licensed drug monographs, encyclopedia
// articles, images, or other copyrighted content.
// ======================================================

const SUMMARY_RIGHTS_EVIDENCE =
  "MedlinePlus identifies health-topic summaries " +
  "as public-domain content in its official reuse " +
  "policy: " +
  INGESTION_OPTIONS.sourcePolicyUrl;

// ======================================================
// 3. SAFE ERROR TYPE
// ======================================================

class RagIngestionError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "RagIngestionError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new RagIngestionError(
    status,
    code,
    message
  );
}

// ======================================================
// 4. TRUSTED ADMIN AUTHORIZATION
// ======================================================

function requireAdmin(context) {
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
      "Medical reference ingestion is restricted to administrators"
    );
  }
}

// ======================================================
// 5. VALIDATE SEARCH QUERY
// ======================================================

function validateQuery(query) {
  if (typeof query !== "string") {
    fail(
      400,
      "RAG_INGESTION_QUERY_INVALID",
      "Invalid medical topic search query"
    );
  }

  const normalized = query
    .normalize("NFC")
    .trim();

  if (
    normalized.length < 3 ||
    normalized.length >
      INGESTION_OPTIONS.maxQueryLength ||
    /[\u0000-\u001f\u007f]/.test(normalized)
  ) {
    fail(
      400,
      "RAG_INGESTION_QUERY_INVALID",
      "Invalid medical topic search query"
    );
  }

  return normalized;
}

// ======================================================
// 6. VALIDATE TOPIC RESULT LIMIT
// ======================================================

function validateLimit(limit) {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > INGESTION_OPTIONS.maxResults
  ) {
    fail(
      400,
      "RAG_INGESTION_LIMIT_INVALID",
      "Invalid medical topic result limit"
    );
  }

  return limit;
}

// ======================================================
// 7. VALIDATE MEDLINEPLUS TOPIC URL
//
// Only official MedlinePlus HTTPS topic pages.
//
// This URL is used for provenance and selection.
// It is NEVER used as a fetch destination.
// ======================================================

function normalizeTopicUrl(value) {
  if (
    typeof value !== "string" ||
    value.length > 1600
  ) {
    fail(
      400,
      "RAG_SOURCE_NOT_ALLOWED",
      "Medical reference source is not allowed"
    );
  }

  let url;

  try {
    url = new URL(value);
  } catch (_) {
    fail(
      400,
      "RAG_SOURCE_NOT_ALLOWED",
      "Medical reference source is not allowed"
    );
  }

  const allowedHosts = new Set([
    "medlineplus.gov",
    "www.medlineplus.gov",
  ]);

  if (
    url.protocol !== "https:" ||
    !allowedHosts.has(
      url.hostname.toLowerCase()
    ) ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    !url.pathname.toLowerCase()
      .endsWith(".html")
  ) {
    fail(
      400,
      "RAG_SOURCE_NOT_ALLOWED",
      "Medical reference source is not allowed"
    );
  }

  url.hash = "";

  return url.toString();
}

// ======================================================
// 8. PRESERVE FORMATTING INSIDE OFFICIAL XML CONTENT
//
// FullSummary may arrive as:
// - XML text / CDATA containing escaped HTML
// - Actual nested XML elements (table, tr, th, td)
//
// Flattening XML nodes before sanitization would merge
// medical table labels and blood-pressure values.
// Keep formatting until cleanMedlinePlusText() converts it
// to safe plain text with explicit row/cell separators.
// No URLs or markup are executed or fetched.
// ======================================================

function extractMarkupForMedicalCleanup(node) {
  const serializer = new XMLSerializer();
  const fragments = [];

  for (
    let child = node?.firstChild;
    child;
    child = child.nextSibling
  ) {
    if (child.nodeType === 3 || child.nodeType === 4) {
      fragments.push(child.nodeValue || "");
    } else if (child.nodeType === 1) {
      fragments.push(serializer.serializeToString(child));
    }
  }

  return fragments.join("");
}

// ======================================================
// 9. PARSE OFFICIAL MEDLINEPLUS XML
//
// Only the "FullSummary" field is accepted.
//
// Do not ingest:
// - Snippets
// - Linked external articles
// - Encyclopedia content
// - Drug monographs
// - Untrusted URLs
// ======================================================

function parseMedlinePlusXml(xml, retrievalType = "brief") {
  if (
    typeof xml !== "string" ||
    !xml.trim() ||
    xml.length >
      INGESTION_OPTIONS.maxResponseBytes ||
    /<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)
  ) {
    fail(
      502,
      "RAG_SOURCE_RESPONSE_INVALID",
      "Medical reference provider returned invalid XML"
    );
  }

  let parsed;

  try {
    const parser = new DOMParser({
      onError(level) {
        if (
          level === "error" ||
          level === "fatalError"
        ) {
          throw new Error(
            "Invalid provider XML"
          );
        }
      },
    });

    parsed = parser.parseFromString(
      xml,
      "text/xml"
    );
  } catch (_) {
    fail(
      502,
      "RAG_SOURCE_RESPONSE_INVALID",
      "Medical reference provider returned invalid XML"
    );
  }

  if (
    !parsed?.documentElement ||
    parsed.documentElement.nodeName !==
      "nlmSearchResult"
  ) {
    fail(
      502,
      "RAG_SOURCE_RESPONSE_INVALID",
      "Medical reference provider returned invalid XML"
    );
  }

  const entries = [];

  const records =
    parsed.getElementsByTagName(
      "document"
    );

  for (
    let i = 0;
    i < records.length &&
      entries.length <
        INGESTION_OPTIONS.maxResults;
    i += 1
  ) {
    const record = records.item(i);

    let sourceUrl;

    try {
      sourceUrl =
        normalizeTopicUrl(
          record.getAttribute("url")
        );
    } catch (_) {
      // Ignore references from unexpected hosts.
      continue;
    }

    let title = null;
    let summary = null;

    const contentNodes =
      record.getElementsByTagName(
        "content"
      );

    for (
      let j = 0;
      j < contentNodes.length;
      j += 1
    ) {
      const contentNode =
        contentNodes.item(j);

      const fieldName =
        String(
          contentNode.getAttribute(
            "name"
          ) || ""
        ).toLowerCase();

      // "brief" contains <content name="title"> and
      // <content name="FullSummary">, with search highlights.
      if (retrievalType === "brief") {
        if (fieldName === "title") {
          title = cleanMedlinePlusText(
            extractMarkupForMedicalCleanup(contentNode)
          );
        }

        if (fieldName === "fullsummary") {
          summary = cleanMedlinePlusText(
            extractMarkupForMedicalCleanup(contentNode)
          );
        }
      }

      // "topic" has a DIFFERENT schema:
      // <content name="healthTopic"><health-topic ...>
      //   <full-summary>...escaped HTML...</full-summary>
      // </health-topic></content>
      // Only use the full official topic summary. Never
      // mix it with snippets or brief search highlights.
      if (
        retrievalType === "topic" &&
        fieldName === "healthtopic"
      ) {
        const topicNodes =
          contentNode.getElementsByTagName("health-topic");

        if (topicNodes.length !== 1) {
          continue;
        }

        const topic = topicNodes.item(0);
        const language = topic.getAttribute("language");
        if (language !== "English") {
          continue;
        }

        let topicUrl;
        try {
          topicUrl = normalizeTopicUrl(topic.getAttribute("url"));
        } catch (_) {
          continue;
        }
        if (topicUrl !== sourceUrl) {
          continue;
        }

        const summaryNodes =
          topic.getElementsByTagName("full-summary");
        if (summaryNodes.length !== 1) {
          continue;
        }

        title = cleanMedlinePlusText(
          topic.getAttribute("title") || ""
        );
        summary = cleanMedlinePlusText(
          extractMarkupForMedicalCleanup(summaryNodes.item(0))
        );
      }
    }

    // A MedlinePlus search result is not enough.
    // It must contain a usable health-topic summary.

    if (
      !title ||
      title.length < 5 ||
      title.length > 200 ||
      !summary ||
      summary.length < 60 ||
      summary.length > 120000
    ) {
      continue;
    }

    entries.push(
      Object.freeze({
        title,
        sourceUrl,
        summary,
      })
    );
  }

  return Object.freeze(entries);
}

// ======================================================
// 10. READ PROVIDER RESPONSE WITH SIZE LIMIT
//
// Prevent unexpectedly large provider responses.
// ======================================================

async function readBoundedResponse(response) {
  if (
    !response?.body ||
    typeof response.body.getReader !==
      "function"
  ) {
    fail(
      502,
      "RAG_SOURCE_RESPONSE_INVALID",
      "Medical reference response body is invalid"
    );
  }

  const reader =
    response.body.getReader();

  const parts = [];
  let size = 0;

  try {
    while (true) {
      const {
        done,
        value,
      } = await reader.read();

      if (done) {
        break;
      }

      if (!value) {
        continue;
      }

      size += value.byteLength;

      if (
        size >
        INGESTION_OPTIONS.maxResponseBytes
      ) {
        fail(
          502,
          "RAG_SOURCE_RESPONSE_TOO_LARGE",
          "Medical reference response exceeds the allowed size"
        );
      }

      parts.push(
        Buffer.from(value)
      );
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(parts)
    .toString("utf8");
}

// ======================================================
// 11. CREATE INGESTION SERVICE
// ======================================================

function createRagIngestionService({
  fetchImpl = globalThis.fetch,

  documentService,

  timeoutMs =
    INGESTION_OPTIONS.timeoutMs,

  // Default keeps all existing search and import behavior.
  // Use "topic" only when full-record fidelity is required.
  retrievalType = "brief",
} = {}) {
  if (
    typeof fetchImpl !== "function" ||
    (
      documentService !== undefined &&
      (
        !documentService ||
        typeof documentService
          .createDraftDocument !==
          "function"
      )
    ) ||
    !Number.isSafeInteger(
      timeoutMs
    ) ||
    timeoutMs < 100 ||
    timeoutMs > 30000 ||
    !["brief", "topic"].includes(retrievalType)
  ) {
    throw new Error(
      "Invalid medical reference ingestion configuration"
    );
  }

  let sharedDocumentService =
    documentService ?? null;

  function getDocumentService() {
    if (!sharedDocumentService) {
      sharedDocumentService =
        createRagDocumentService();
    }

    return sharedDocumentService;
  }

  // ====================================================
  // 12. FETCH ENGLISH HEALTH-TOPIC SUMMARIES
  //
  // The provider destination is fixed.
  // No user-provided fetch URLs are allowed.
  // ====================================================

  async function fetchTopics(
    query,
    limit
  ) {
    const url = new URL(
      INGESTION_OPTIONS.endpoint
    );

    url.searchParams.set(
      "db",
      INGESTION_OPTIONS.database
    );

    url.searchParams.set(
      "term",
      query
    );

    url.searchParams.set(
      "rettype",
      retrievalType
    );

    url.searchParams.set(
      "retmax",
      String(limit)
    );

    url.searchParams.set(
      "tool",
      INGESTION_OPTIONS.tool
    );

    const controller =
      new AbortController();

    const timer = setTimeout(
      () => controller.abort(),
      timeoutMs
    );

    try {
      const response =
        await fetchImpl(
          url.toString(),
          {
            method: "GET",

            headers: {
              Accept:
                "application/xml",
            },

            redirect: "error",

            signal:
              controller.signal,
          }
        );

      if (
        !response ||
        response.status !== 200 ||
        !response.ok
      ) {
        fail(
          503,
          "RAG_SOURCE_UNAVAILABLE",
          "Medical reference provider is temporarily unavailable"
        );
      }

      const contentType =
        response.headers?.get(
          "content-type"
        ) || "";

      if (
        !/xml/i.test(
          contentType
        )
      ) {
        fail(
          502,
          "RAG_SOURCE_RESPONSE_INVALID",
          "Medical reference provider returned an unexpected format"
        );
      }

      const xml =
        await readBoundedResponse(
          response
        );

      return parseMedlinePlusXml(
        xml,
        retrievalType
      ).slice(
        0,
        limit
      );

    } catch (error) {
      if (
        error instanceof RagIngestionError
      ) {
        throw error;
      }

      // Network, TLS and provider errors may
      // contain sensitive internal details.

      fail(
        503,
        "RAG_SOURCE_UNAVAILABLE",
        "Medical reference provider is temporarily unavailable"
      );

    } finally {
      clearTimeout(timer);
    }
  }

  // ====================================================
  // 13. SEARCH OFFICIAL MEDLINEPLUS TOPICS
  //
  // For Admin selection and review.
  // Returns metadata and a short preview.
  // ====================================================

  async function searchMedlinePlusTopics({
    trustedAuthContext,
    query,
    limit = 5,
  } = {}) {
    requireAdmin(
      trustedAuthContext
    );

    const cleanQuery =
      validateQuery(query);

    const safeLimit =
      validateLimit(limit);

    const records =
      await fetchTopics(
        cleanQuery,
        safeLimit
      );

    const topics =
      records.map(
        (record) =>
          Object.freeze({
            title:
              record.title,

            sourceName:
              "MedlinePlus",

            sourceUrl:
              record.sourceUrl,

            summaryPreview:
              record.summary.slice(
                0,
                300
              ),

            summaryLength:
              record.summary.length,
          })
      );

    return Object.freeze({
      query:
        cleanQuery,

      total:
        topics.length,

      topics:
        Object.freeze(
          topics
        ),
    });
  }

  // ====================================================
  // 14. IMPORT SELECTED SUMMARY AS DRAFT
  //
  // Admin must explicitly select a source URL
  // returned by the official provider.
  //
  // A freshly fetched summary is stored through
  // the existing RAG document service.
  //
  // No automatic approval or publication.
  // ====================================================

  async function importMedlinePlusSummary({
    trustedAuthContext,
    query,
    sourceUrl,
  } = {}) {
    requireAdmin(
      trustedAuthContext
    );

    const cleanQuery =
      validateQuery(query);

    const selectedUrl =
      normalizeTopicUrl(
        sourceUrl
      );

    const records =
      await fetchTopics(
        cleanQuery,
        INGESTION_OPTIONS.maxResults
      );

    const selected =
      records.find(
        (record) =>
          record.sourceUrl ===
          selectedUrl
      );

    if (!selected) {
      fail(
        404,
        "RAG_SOURCE_TOPIC_NOT_FOUND",
        "The selected medical topic was not found in the official provider response"
      );
    }

    let saved;

    try {
      saved =
        await getDocumentService()
          .createDraftDocument({
            trustedAuthContext,

            document: {
              title:
                selected.title,

              sourceUrl:
                selected.sourceUrl,

              text:
                selected.summary,

              language:
                "en",

              rightsBasis:
                "public_domain",

              rightsEvidence:
                SUMMARY_RIGHTS_EVIDENCE,

              // The search API does not provide
              // a verified revision date here.

              sourceUpdatedAt:
                null,
            },
          });

    } catch (error) {
      if (
        error instanceof RagDocumentError
      ) {
        throw error;
      }

      fail(
        503,
        "RAG_INGESTION_STORAGE_UNAVAILABLE",
        "Medical reference could not be stored"
      );
    }

    return Object.freeze({
      created:
        saved.created,

      sourceType:
        "medlineplus_health_topic_summary",

      document:
        saved.document,
    });
  }

  // ====================================================
  // 15. PUBLIC INTERFACE
  // ====================================================

  return Object.freeze({
    searchMedlinePlusTopics,
    importMedlinePlusSummary,
  });
}

// ======================================================
// 16. EXPORTS
// ======================================================

module.exports = {
  INGESTION_OPTIONS,
  RagIngestionError,
  createRagIngestionService,
};
