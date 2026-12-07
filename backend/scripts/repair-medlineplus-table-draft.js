"use strict";

// Locally operated, draft-only maintenance script.
// Re-fetches OFFICIAL MedlinePlus via the existing ingestion service
// and repairs a single known High Blood Pressure draft.
// It never approves, embeds, or publishes medical documents.

require("dotenv").config({ quiet: true });

const { createHash } = require("node:crypto");
const { ObjectId } = require("mongodb");
const { createRagIngestionService } = require("../ai/rag/rag.ingestion");
const { createRagDocumentService } = require("../ai/rag/rag.documents");
const { getRagMongoConnection } = require("../ai/rag/rag.mongodb");

const DOCUMENT_ID = "6af740a4d3ad613693dd00d4";
const PREVIOUS_HASH = "71cde282a0dc4c2d9d53b2d87d3537ccb643b67b14c910f3bf8b3b5d212fc77c";
const TOPIC_URL = "https://medlineplus.gov/highbloodpressure.html";
const CONFIRMATION = "REPAIR HIGH BLOOD PRESSURE";

// Only this local maintenance preview has the longer provider deadline.
// The production ingestion service and chatbot are unchanged.
const SOURCE_TIMEOUT_MS = 30000;
const SOURCE_ATTEMPTS = 3;
const RETRY_DELAYS_MS = Object.freeze([1000, 2000]);

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function hash(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function validateTableRepair(original, replacement, storedChunkCount) {
  if (
    original?.id !== DOCUMENT_ID ||
    original.status !== "draft" ||
    original.reviewedAt !== null ||
    original.title !== "High Blood Pressure" ||
    original.sourceUrl !== TOPIC_URL ||
    original.sourceName !== "MedlinePlus" ||
    original.language !== "en" ||
    original.rightsBasis !== "public_domain" ||
    original.contentHash !== PREVIOUS_HASH ||
    hash(original.text) !== PREVIOUS_HASH ||
    storedChunkCount !== 0
  ) fail("DRAFT_STATE_OR_HASH_MISMATCH");

  if (
    replacement?.title !== original.title ||
    replacement?.sourceUrl !== TOPIC_URL ||
    replacement?.language !== "en" ||
    replacement?.rightsBasis !== "public_domain" ||
    typeof replacement.text !== "string" ||
    replacement.text.length < 2500 ||
    replacement.text.length > 120000 ||
    /<\/?[a-z][^>]*>/i.test(replacement.text)
  ) fail("OFFICIAL_REPLACEMENT_INVALID");

  const rows = replacement.text.split("\n").filter((line) => line.includes(" | "));
  const categories = [
    "Normal", "Elevated", "High Blood Pressure Stage 1",
    "High Blood Pressure Stage 2", "Hypertensive Crisis",
  ];
  if (
    rows.length < 5 ||
    !categories.every((label) =>
      rows.some((row) => row.toLowerCase().includes(label.toLowerCase()))) ||
    replacement.text.includes("Blood Pressure CategorySystolic Blood Pressure") ||
    hash(replacement.text) === PREVIOUS_HASH
  ) fail("BLOOD_PRESSURE_TABLE_NOT_PRESERVED");

  return Object.freeze({ rows, newHash: hash(replacement.text) });
}

// Retry ONLY transient provider-unavailable errors. Never retry
// authorization, invalid content, source selection, or database errors.
// No database writes occur during these source-fetch attempts.
async function importOfficialSummaryWithRetries(ingestion, parameters, {
  log = console.log,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (typeof ingestion?.importMedlinePlusSummary !== "function") {
    throw new Error("Invalid medical ingestion service");
  }

  for (let attempt = 1; attempt <= SOURCE_ATTEMPTS; attempt += 1) {
    try {
      return await ingestion.importMedlinePlusSummary(parameters);
    } catch (error) {
      if (error?.code !== "RAG_SOURCE_UNAVAILABLE" || attempt === SOURCE_ATTEMPTS) {
        throw error;
      }
      log(`Official MedlinePlus request unavailable (attempt ${attempt}/${SOURCE_ATTEMPTS}); retrying`);
      await wait(RETRY_DELAYS_MS[attempt - 1]);
    }
  }
}

async function run(mode, {
  env = process.env,
  getDocumentService = () => createRagDocumentService(),
  getCollections = () => getRagMongoConnection().getCollections(),
  // Full-topic XML contains the blood-pressure table; brief does not.
  getIngestion = (documentService) => createRagIngestionService({
    documentService,
    timeoutMs: SOURCE_TIMEOUT_MS,
    retrievalType: "topic",
  }),
  log = console.log,
} = {}) {
  if (env.NODE_ENV === "production") fail("LOCAL_MAINTENANCE_ONLY");
  if (mode !== "plan" && mode !== "apply") fail("USAGE_PLAN_OR_APPLY");
  if (!/^[1-9]\d*$/.test(String(env.RAG_IMPORT_ADMIN_USER_ID ?? ""))) {
    fail("RAG_ADMIN_ID_REQUIRED");
  }
  const userId = Number(env.RAG_IMPORT_ADMIN_USER_ID);
  if (!Number.isSafeInteger(userId)) fail("RAG_ADMIN_ID_REQUIRED");
  const admin = Object.freeze({ role: "Admin", userId });
  const document = await getDocumentService().getDocument({
    trustedAuthContext: admin,
    documentId: DOCUMENT_ID,
  });
  const { documents, chunks } = await getCollections();
  const id = new ObjectId(DOCUMENT_ID);
  const count = await chunks.countDocuments({ documentId: id });

  // Capture the imported *full summary* without storing a duplicate record.
  // The ingestion service still owns the official fixed endpoint, URL checks,
  // XML parsing, and text normalization.
  let captured = null;
  const ingestion = getIngestion({
    async createDraftDocument({ document: candidate }) {
      captured = candidate;
      return { created: false, document: { id: DOCUMENT_ID, status: "draft" } };
    },
  });
  await importOfficialSummaryWithRetries(ingestion, {
    trustedAuthContext: admin,
    query: "high blood pressure",
    sourceUrl: TOPIC_URL,
  }, { log });
  const { rows, newHash } = validateTableRepair(document, captured, count);

  log("DOCUMENT: High Blood Pressure");
  log("OLD HASH:", PREVIOUS_HASH);
  log("REPLACEMENT HASH:", newHash);
  log("REPAIRED TABLE (exact provider cell text):");
  for (const row of rows) log("  " + row);

  if (mode === "plan") {
    log("PLAN ONLY - NO DATABASE WRITES");
    return { repaired: false, newHash, rows };
  }
  if (env.RAG_TABLE_REPAIR_CONFIRM !== CONFIRMATION) {
    fail("REPAIR_CONFIRMATION_REQUIRED");
  }
  const time = new Date();
  const updated = await documents.updateOne(
    {
      _id: id,
      status: "draft",
      reviewedAt: null,
      sourceUrl: TOPIC_URL,
      contentHash: PREVIOUS_HASH,
    },
    {
      $set: {
        text: captured.text,
        contentHash: newHash,
        updatedAt: time,
        tableRepairedFromHash: PREVIOUS_HASH,
        tableRepairedAt: time,
        tableRepairedByUserId: userId,
      },
    }
  );
  if (updated.matchedCount !== 1 || updated.modifiedCount !== 1) {
    fail("DRAFT_CHANGED_DURING_REPAIR");
  }
  log("HIGH BLOOD PRESSURE DRAFT REPAIRED - STILL NOT APPROVED");
  log("NEW CONTENT HASH:", newHash);
  return { repaired: true, newHash, rows };
}

if (require.main === module) {
  run(process.argv[2]).then(() => process.exit(0)).catch((error) => {
    const code = String(error?.code ?? "TABLE_REPAIR_FAILED");
    console.error("TABLE REPAIR FAILED:", /^[A-Z0-9_]{3,80}$/.test(code) ? code : "TABLE_REPAIR_FAILED");
    process.exit(1);
  });
}

module.exports = { run, validateTableRepair, importOfficialSummaryWithRetries, DOCUMENT_ID, PREVIOUS_HASH, TOPIC_URL };
