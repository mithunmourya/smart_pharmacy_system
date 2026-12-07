
"use strict";

// Phase 6 - Step 3H.2: controlled DailyMed SPL ingestion.
// Uses only the official v2 API. Never auto-approves or publishes.

const { DOMParser } = require("@xmldom/xmldom");
const {
  createRagDocumentService,
  RagDocumentError,
} = require("./rag.documents");

const DAILYMED_OPTIONS = Object.freeze({
  apiBase: "https://dailymed.nlm.nih.gov/dailymed/services/v2/spls",
  pageBase: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm",
  maxResponseBytes: 3 * 1024 * 1024,
  maxDocumentChars: 120000,
  maxSections: 24,
  timeoutMs: 15000,
});

// Explicit clinical labeling sections. Excludes product marketing,
// images, package descriptions and arbitrary XML content.
const ALLOWED_SECTION_CODES = Object.freeze({
  "34066-1": "Boxed Warning",
  "34067-9": "Indications and Usage",
  "34068-7": "Dosage and Administration",
  "34070-3": "Contraindications",
  "43685-7": "Warnings and Precautions",
  "34084-4": "Adverse Reactions",
  "34073-7": "Drug Interactions",
  "42228-7": "Pregnancy",
  "34080-2": "Geriatric Use",
});

class RagDailyMedError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "RagDailyMedError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new RagDailyMedError(status, code, message);
}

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
      "DailyMed reference ingestion is restricted to administrators"
    );
  }
}

function validateSetId(setId) {
  if (
    typeof setId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      setId
    )
  ) {
    fail(
      400,
      "RAG_DAILYMED_SETID_INVALID",
      "Invalid DailyMed label Set ID"
    );
  }

  return setId.toLowerCase();
}

function directChild(node, name) {
  for (
    let child = node?.firstChild;
    child;
    child = child.nextSibling
  ) {
    if (
      child.nodeType === 1 &&
      child.localName === name
    ) {
      return child;
    }
  }

  return null;
}

function descendants(node, name, results = []) {
  for (
    let child = node?.firstChild;
    child;
    child = child.nextSibling
  ) {
    if (child.nodeType !== 1) continue;

    if (child.localName === name) {
      results.push(child);
    }

    descendants(child, name, results);
  }

  return results;
}

function plainText(node) {
  const parts = [];

  const breaks = new Set([
    "paragraph",
    "item",
    "list",
    "br",
    "tr",
    "p",
  ]);

  const ignored = new Set([
    "renderMultiMedia",
    "footnote",
    "script",
    "style",
    "linkHtml",
  ]);

  function walk(current) {
    if (!current) return;

    if (
      current.nodeType === 3 ||
      current.nodeType === 4
    ) {
      parts.push(current.nodeValue || "");
      return;
    }

    if (current.nodeType !== 1) return;

    const tag = current.localName;

    if (ignored.has(tag)) return;

    if (tag === "br") {
      parts.push("\n");
      return;
    }

    for (
      let child = current.firstChild;
      child;
      child = child.nextSibling
    ) {
      walk(child);
    }

    if (breaks.has(tag)) {
      parts.push("\n");
    }
  }

  walk(node);

  return parts
    .join("")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseDate(raw) {
  if (
    typeof raw !== "string" ||
    !/^\d{8}$/.test(raw)
  ) {
    fail(
      502,
      "RAG_DAILYMED_XML_INVALID",
      "DailyMed returned an invalid label"
    );
  }

  const date =
    `${raw.slice(0, 4)}-` +
    `${raw.slice(4, 6)}-` +
    raw.slice(6, 8);

  const parsed = new Date(
    `${date}T00:00:00.000Z`
  );

  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    fail(
      502,
      "RAG_DAILYMED_XML_INVALID",
      "DailyMed returned an invalid label"
    );
  }

  return date;
}

function parseDailyMedLabel(xml, requestedSetId) {
  const setId = validateSetId(
    requestedSetId
  );

  if (
    typeof xml !== "string" ||
    !xml.trim() ||
    Buffer.byteLength(xml, "utf8") >
      DAILYMED_OPTIONS.maxResponseBytes ||
    /<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)
  ) {
    fail(
      502,
      "RAG_DAILYMED_XML_INVALID",
      "DailyMed returned an invalid label"
    );
  }

  let dom;

  try {
    dom = new DOMParser({
      onError(level) {
        if (
          level === "error" ||
          level === "fatalError"
        ) {
          throw new Error("Invalid XML");
        }
      },
    }).parseFromString(
      xml,
      "application/xml"
    );
  } catch (_) {
    fail(
      502,
      "RAG_DAILYMED_XML_INVALID",
      "DailyMed returned an invalid label"
    );
  }

  const root = dom?.documentElement;

  if (
    !root ||
    root.localName !== "document" ||
    root.namespaceURI !== "urn:hl7-org:v3"
  ) {
    fail(
      502,
      "RAG_DAILYMED_XML_INVALID",
      "DailyMed returned an invalid label"
    );
  }

  const xmlSetId =
    directChild(root, "setId")
      ?.getAttribute("root");

  if (
    typeof xmlSetId !== "string" ||
    xmlSetId.toLowerCase() !== setId
  ) {
    fail(
      502,
      "RAG_DAILYMED_SETID_MISMATCH",
      "DailyMed label identity did not match the request"
    );
  }

  const labelCode =
    directChild(root, "code")
      ?.getAttribute("code");

  const labelTypes = {
    "34391-3": "human_prescription",
    "34390-5": "human_otc",
  };

  const labelType =
    Object.hasOwn(labelTypes, labelCode)
      ? labelTypes[labelCode]
      : null;

  if (!labelType) {
    fail(
      422,
      "RAG_DAILYMED_LABEL_UNSUPPORTED",
      "Only human prescription and OTC drug labels are supported"
    );
  }

  const title = plainText(
    directChild(root, "title")
  );

  if (
    title.length < 5 ||
    title.length > 200
  ) {
    fail(
      502,
      "RAG_DAILYMED_XML_INVALID",
      "DailyMed returned an invalid label"
    );
  }

  const effectiveTime =
    directChild(root, "effectiveTime")
      ?.getAttribute("value");

  const sourceUpdatedAt =
    parseDate(effectiveTime);

  const sections = [];

  for (
    const section of
    descendants(root, "section")
  ) {
    const code =
      directChild(section, "code")
        ?.getAttribute("code");

    if (
      !Object.hasOwn(
        ALLOWED_SECTION_CODES,
        code
      )
    ) {
      continue;
    }

    const body =
      directChild(section, "text");

    if (!body) continue;

    const content = plainText(body);

    if (content.length < 30) {
      continue;
    }

    const heading =
      ALLOWED_SECTION_CODES[code];

    sections.push(
      Object.freeze({
        code,
        heading,
        content,
      })
    );

    if (
      sections.length >
      DAILYMED_OPTIONS.maxSections
    ) {
      fail(
        422,
        "RAG_DAILYMED_LABEL_TOO_LARGE",
        "DailyMed label has too many eligible sections"
      );
    }
  }

  // Never truncate a medical label silently.
  // Dropping warnings could make a reference unsafe.

  const text = sections
    .map(
      (section) =>
        `${section.heading}\n${section.content}`
    )
    .join("\n\n");

  if (text.length < 60) {
    fail(
      422,
      "RAG_DAILYMED_NO_SECTIONS",
      "No supported clinical label sections were found"
    );
  }

  if (
    text.length >
    DAILYMED_OPTIONS.maxDocumentChars
  ) {
    fail(
      422,
      "RAG_DAILYMED_LABEL_TOO_LARGE",
      "DailyMed label exceeds the document size limit"
    );
  }

  return Object.freeze({
    setId,
    labelType,
    title,

    sourceUrl:
      `${DAILYMED_OPTIONS.pageBase}?setid=${setId}`,

    sourceUpdatedAt,

    sections:
      Object.freeze(sections),

    text,
  });
}

async function readLimitedXml(response) {
  if (
    !response?.body ||
    typeof response.body.getReader !==
      "function"
  ) {
    fail(
      502,
      "RAG_DAILYMED_XML_INVALID",
      "DailyMed returned an invalid label"
    );
  }

  const lengthHeader =
    response.headers?.get(
      "content-length"
    );

  if (
    lengthHeader &&
    /^\d+$/.test(lengthHeader) &&
    Number(lengthHeader) >
      DAILYMED_OPTIONS.maxResponseBytes
  ) {
    fail(
      502,
      "RAG_DAILYMED_RESPONSE_TOO_LARGE",
      "DailyMed label response is too large"
    );
  }

  const reader =
    response.body.getReader();

  const buffers = [];
  let size = 0;

  try {
    while (true) {
      const {
        done,
        value,
      } = await reader.read();

      if (done) break;
      if (!value) continue;

      size += value.byteLength;

      if (
        size >
        DAILYMED_OPTIONS.maxResponseBytes
      ) {
        fail(
          502,
          "RAG_DAILYMED_RESPONSE_TOO_LARGE",
          "DailyMed label response is too large"
        );
      }

      buffers.push(
        Buffer.from(value)
      );
    }
  } finally {
    await reader
      .cancel()
      .catch(() => {});

    reader.releaseLock();
  }

  return Buffer.concat(buffers)
    .toString("utf8");
}

function validateRightsEvidence(
  rightsConfirmed,
  rightsEvidence
) {
  if (
    rightsConfirmed !== true ||
    typeof rightsEvidence !== "string" ||
    rightsEvidence.trim().length < 30 ||
    rightsEvidence.trim().length > 1000
  ) {
    fail(
      400,
      "RAG_DAILYMED_RIGHTS_REQUIRED",
      "Documented permission and explicit rights confirmation are required"
    );
  }

  return rightsEvidence
    .normalize("NFC")
    .trim();
}

function createRagDailyMedIngestionService({
  fetchImpl = globalThis.fetch,
  documentService,
  timeoutMs =
    DAILYMED_OPTIONS.timeoutMs,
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
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 100 ||
    timeoutMs > 30000
  ) {
    throw new Error(
      "Invalid DailyMed ingestion service configuration"
    );
  }

  let currentDocumentService =
    documentService ?? null;

  function getDocumentService() {
    if (!currentDocumentService) {
      currentDocumentService =
        createRagDocumentService();
    }

    return currentDocumentService;
  }

  async function fetchLabel(setId) {
    const controller =
      new AbortController();

    const timer = setTimeout(
      () => controller.abort(),
      timeoutMs
    );

    const endpoint =
      `${DAILYMED_OPTIONS.apiBase}/${setId}.xml`;

    try {
      const response =
        await fetchImpl(
          endpoint,
          {
            method: "GET",

            headers: {
              Accept:
                "application/xml",
            },

            redirect:
              "error",

            signal:
              controller.signal,
          }
        );

      if (
        response?.status === 404
      ) {
        fail(
          404,
          "RAG_DAILYMED_NOT_FOUND",
          "DailyMed label was not found"
        );
      }

      if (
        !response?.ok ||
        response.status !== 200
      ) {
        fail(
          503,
          "RAG_DAILYMED_UNAVAILABLE",
          "DailyMed label service is temporarily unavailable"
        );
      }

      if (
        !/xml/i.test(
          response.headers?.get(
            "content-type"
          ) || ""
        )
      ) {
        fail(
          502,
          "RAG_DAILYMED_XML_INVALID",
          "DailyMed returned an invalid label"
        );
      }

      return parseDailyMedLabel(
        await readLimitedXml(response),
        setId
      );

    } catch (error) {
      if (
        error instanceof RagDailyMedError
      ) {
        throw error;
      }

      fail(
        503,
        "RAG_DAILYMED_UNAVAILABLE",
        "DailyMed label service is temporarily unavailable"
      );

    } finally {
      clearTimeout(timer);
    }
  }

  // Preview never creates or approves a document.

  async function previewDailyMedLabel({
    trustedAuthContext,
    setId,
  } = {}) {
    requireAdmin(
      trustedAuthContext
    );

    const cleanId =
      validateSetId(setId);

    const label =
      await fetchLabel(cleanId);

    return Object.freeze({
      setId:
        label.setId,

      labelType:
        label.labelType,

      title:
        label.title,

      sourceName:
        "DailyMed",

      sourceUrl:
        label.sourceUrl,

      sourceUpdatedAt:
        label.sourceUpdatedAt,

      sections:
        Object.freeze(
          label.sections.map(
            (section) =>
              Object.freeze({
                code:
                  section.code,

                heading:
                  section.heading,

                preview:
                  section.content.slice(
                    0,
                    250
                  ),

                length:
                  section.content.length,
              })
          )
        ),

      documentLength:
        label.text.length,

      rightsStatus:
        "manual_permission_review_required",
    });
  }

  // Import only after Admin records actual
  // permission to reuse the label content.
  //
  // The document service saves this as a DRAFT.
  // Approval and publication are separate steps.

  async function importDailyMedLabel({
    trustedAuthContext,
    setId,
    rightsConfirmed = false,
    rightsEvidence,
  } = {}) {
    requireAdmin(
      trustedAuthContext
    );

    const cleanId =
      validateSetId(setId);

    const evidence =
      validateRightsEvidence(
        rightsConfirmed,
        rightsEvidence
      );

    const label =
      await fetchLabel(cleanId);

    try {
      const saved =
        await getDocumentService()
          .createDraftDocument({
            trustedAuthContext,

            document: {
              title:
                label.title,

              sourceUrl:
                label.sourceUrl,

              text:
                label.text,

              language:
                "en",

              sourceUpdatedAt:
                label.sourceUpdatedAt,

              rightsBasis:
                "permission_granted",

              rightsEvidence:
                evidence,
            },
          });

      return Object.freeze({
        created:
          saved.created,

        sourceType:
          "dailymed_human_drug_spl",

        setId:
          cleanId,

        labelType:
          label.labelType,

        document:
          saved.document,
      });

    } catch (error) {
      if (
        error instanceof RagDocumentError
      ) {
        throw error;
      }

      fail(
        503,
        "RAG_DAILYMED_STORAGE_UNAVAILABLE",
        "DailyMed reference could not be stored"
      );
    }
  }

  return Object.freeze({
    previewDailyMedLabel,
    importDailyMedLabel,
  });
}

module.exports = {
  DAILYMED_OPTIONS,
  ALLOWED_SECTION_CODES,
  RagDailyMedError,
  createRagDailyMedIngestionService,
};
