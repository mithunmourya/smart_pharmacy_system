"use strict";

// Phase 6 - medical knowledge review, local Admin maintenance CLI.
// Read/list medical drafts and approve ONE manually reviewed document.
// Never mount as an HTTP handler. No embeddings, publication, or bulk approval.

const { createHash } = require("node:crypto");

const SOURCE_POLICY = "https://medlineplus.gov/about/using/usingcontent/";

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function safeCode(error) {
  const code = String(error?.code ?? "RAG_REVIEW_FAILED");
  return /^[A-Z0-9_]{3,80}$/.test(code) ? code : "RAG_REVIEW_FAILED";
}

function readAdmin(env) {
  const raw = env?.RAG_IMPORT_ADMIN_USER_ID;
  if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw)) {
    fail("RAG_LOCAL_ADMIN_ID_REQUIRED");
  }
  const userId = Number(raw);
  if (!Number.isSafeInteger(userId)) fail("RAG_LOCAL_ADMIN_ID_REQUIRED");
  // Trusted local maintenance shell only; not production authentication.
  return Object.freeze({ role: "Admin", userId });
}

function validId(id) {
  return typeof id === "string" && /^[0-9a-fA-F]{24}$/.test(id);
}

function validHash(hash) {
  return typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash);
}

function validateMedlinePlusDocument(doc, id) {
  if (!doc || !validId(id) || doc.id?.toLowerCase() !== id.toLowerCase()) {
    fail("RAG_REVIEW_DOCUMENT_INVALID");
  }

  let url;
  try { url = new URL(doc.sourceUrl); } catch (_) {
    fail("RAG_REVIEW_SOURCE_INVALID");
  }
  if (
    url.protocol !== "https:" ||
    !["medlineplus.gov", "www.medlineplus.gov"].includes(url.hostname.toLowerCase()) ||
    Boolean(url.username || url.password || url.port || url.search || url.hash) ||
    !url.pathname.toLowerCase().endsWith(".html") ||
    doc.sourceName !== "MedlinePlus" ||
    doc.rightsBasis !== "public_domain" ||
    typeof doc.rightsEvidence !== "string" ||
    !doc.rightsEvidence.includes(SOURCE_POLICY) ||
    doc.language !== "en"
  ) {
    fail("RAG_REVIEW_SOURCE_INVALID");
  }

  if (
    typeof doc.title !== "string" ||
    doc.title.trim().length < 5 ||
    typeof doc.text !== "string" ||
    doc.text.length < 60 ||
    typeof doc.contentHash !== "string" ||
    !validHash(doc.contentHash) ||
    /<\/?[a-z][^>]*>/i.test(doc.title + "\n" + doc.text) ||
    doc.text.includes("\u0000") ||
    createHash("sha256").update(doc.text, "utf8").digest("hex") !== doc.contentHash
  ) {
    fail("RAG_REVIEW_INTEGRITY_FAILED");
  }
  return doc;
}

function parseArgs(argv) {
  if (!Array.isArray(argv)) fail("RAG_REVIEW_USAGE_INVALID");
  const [command, id, expectedHash, ...extra] = argv;
  if (extra.length) fail("RAG_REVIEW_USAGE_INVALID");
  if (command === "list" && id === undefined && expectedHash === undefined) {
    return { command };
  }
  if (command === "show" && validId(id) && expectedHash === undefined) {
    return { command, id: id.toLowerCase() };
  }
  if (command === "approve" && validId(id) && validHash(expectedHash)) {
    return { command, id: id.toLowerCase(), expectedHash };
  }
  fail("RAG_REVIEW_USAGE_INVALID");
}

async function run(argv, {
  env = process.env,
  createService = () => require("../ai/rag/rag.documents").createRagDocumentService(),
  log = console.log,
} = {}) {
  const args = parseArgs(argv);
  const trustedAuthContext = readAdmin(env);
  const service = createService();
  if (
    !service ||
    typeof service.listDocuments !== "function" ||
    typeof service.getDocument !== "function" ||
    typeof service.reviewDocument !== "function" ||
    typeof log !== "function"
  ) fail("RAG_REVIEW_SERVICE_INVALID");

  if (args.command === "list") {
    const drafts = await service.listDocuments({
      trustedAuthContext, status: "draft", limit: 50,
    });
    if (!Array.isArray(drafts)) fail("RAG_REVIEW_RESPONSE_INVALID");
    log(`MEDICAL DRAFTS: ${drafts.length}`);
    for (const draft of drafts) {
      log(`- ${draft.title} | ID: ${draft.id} | SHA256: ${draft.contentHash}`);
      log(`  Source: ${draft.sourceUrl}`);
    }
    log("LIST ONLY - NO DATABASE WRITES");
    return { command: "list", count: drafts.length };
  }

  const doc = validateMedlinePlusDocument(
    await service.getDocument({ trustedAuthContext, documentId: args.id }),
    args.id
  );

  if (args.command === "show") {
    log(`DOCUMENT ID: ${doc.id}`);
    log(`TITLE: ${doc.title}`);
    log(`STATUS: ${doc.status}`);
    log(`SOURCE: ${doc.sourceUrl}`);
    log(`RIGHTS: ${doc.rightsBasis}`);
    log(`RIGHTS EVIDENCE: ${doc.rightsEvidence}`);
    log(`CONTENT HASH VERIFIED: ${doc.contentHash}`);
    log(`TEXT LENGTH: ${doc.text.length}`);
    log("===== BEGIN COMPLETE MEDICAL SUMMARY =====");
    log(doc.text);
    log("===== END COMPLETE MEDICAL SUMMARY =====");
    log("REVIEW THE FULL TEXT AND THE ORIGINAL SOURCE BEFORE APPROVING.");
    log("SHOW ONLY - NO DATABASE WRITES");
    return { command: "show", id: args.id, hash: doc.contentHash };
  }

  if (doc.status !== "draft") fail("RAG_REVIEW_NOT_DRAFT");
  if (doc.contentHash !== args.expectedHash) fail("RAG_REVIEW_HASH_MISMATCH");

  // Require a deliberate per-document Admin decision.
  // The operator must have inspected the complete summary and reuse policy.
  if (env.RAG_REVIEW_CONFIRM !== `APPROVE ${args.id}`) {
    fail("RAG_REVIEW_CONFIRMATION_REQUIRED");
  }
  const reviewNote = env.RAG_REVIEW_NOTE;
  if (
    typeof reviewNote !== "string" ||
    reviewNote.trim().length < 20 ||
    reviewNote.trim().length > 1000
  ) fail("RAG_REVIEW_NOTE_REQUIRED");

  const result = await service.reviewDocument({
    trustedAuthContext,
    documentId: args.id,
    decision: "approve",
    expectedContentHash: args.expectedHash,
    rightsConfirmed: true,
    reviewNote: reviewNote.trim(),
  });
  if (result?.status !== "approved" || result.contentHash !== args.expectedHash) {
    fail("RAG_REVIEW_APPROVAL_RESPONSE_INVALID");
  }
  log(`APPROVED: ${result.title}`);
  log(`DOCUMENT ID: ${result.id}`);
  log(`HASH: ${result.contentHash}`);
  log("NOT EMBEDDED OR PUBLISHED");
  return { command: "approve", id: args.id };
}

if (require.main === module) {
  require("dotenv").config({ quiet: true });
  run(process.argv.slice(2))
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(`REVIEW FAILED: ${safeCode(error)}`);
      console.error("Usage: node scripts/review-medical-topics.js list|show <id>|approve <id> <sha256>");
      process.exit(1);
    });
}

module.exports = {
  SOURCE_POLICY,
  readAdmin,
  validId,
  validHash,
  validateMedlinePlusDocument,
  parseArgs,
  run,
};
