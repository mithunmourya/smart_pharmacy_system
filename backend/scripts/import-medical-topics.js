"use strict";

// Phase 6 - Reusable MedlinePlus medical knowledge draft importer.
// LOCAL ADMIN MAINTENANCE ONLY. Never expose this CLI via HTTP.
// This script does NOT approve, embed, or publish documents.
// Requires the HTML-cleaned rag.ingestion.js from the Asthma fix.

require("dotenv").config({ quiet: true });

const TOPICS = Object.freeze([
  { id: "diabetes", query: "diabetes", titles: ["Diabetes"] },
  { id: "high-blood-pressure", query: "high blood pressure", titles: ["High Blood Pressure"] },
  { id: "common-cold", query: "common cold", titles: ["Common Cold"] },
  { id: "allergy", query: "allergy", titles: ["Allergy"] },
  { id: "headache", query: "headache", titles: ["Headache"] },
  { id: "migraine", query: "migraine", titles: ["Migraine"] },
  { id: "diarrhea", query: "diarrhea", titles: ["Diarrhea"] },
  { id: "dehydration", query: "dehydration", titles: ["Dehydration"] },
  { id: "anemia", query: "anemia", titles: ["Anemia"] },
  { id: "fever", query: "fever", titles: ["Fever"] },
  { id: "acid-reflux", query: "acid reflux", titles: ["GERD", "Acid Reflux", "Gastroesophageal Reflux Disease (GERD)"] },
  { id: "type-2-diabetes", query: "type 2 diabetes", titles: ["Type 2 Diabetes"] },
].map((topic) => Object.freeze({ ...topic, titles: Object.freeze(topic.titles) })));

const REQUIRED_CONFIRMATION = "IMPORT MEDICAL DRAFTS";
const MEDLINEPLUS_HOST = "medlineplus.gov";

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function safeCode(error) {
  const code = String(error?.code ?? "RAG_BATCH_IMPORT_FAILED");
  return /^[A-Za-z0-9_]{1,80}$/.test(code)
    ? code
    : "RAG_BATCH_IMPORT_FAILED";
}

function normalizeTitle(title) {
  return typeof title === "string"
    ? title.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase()
    : "";
}

function hasHtml(value) {
  return typeof value !== "string" || /<\/?[a-z][^>]*>/i.test(value);
}

function safeTopicUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      [MEDLINEPLUS_HOST, `www.${MEDLINEPLUS_HOST}`].includes(url.hostname.toLowerCase()) &&
      !url.username && !url.password && !url.port &&
      !url.search && !url.hash &&
      url.pathname.toLowerCase().endsWith(".html")
    );
  } catch (_) {
    return false;
  }
}

function selectTopics(only) {
  if (only === undefined || only === null) {
    return TOPICS;
  }

  if (typeof only !== "string" || !only.trim()) fail("RAG_TOPIC_SELECTION_INVALID");
  const ids = only.split(",").map((x) => x.trim());
  if (!ids.length || ids.some((x) => !x)) fail("RAG_TOPIC_SELECTION_INVALID");
  const unique = [...new Set(ids)];
  const selected = unique.map((id) => TOPICS.find((topic) => topic.id === id));
  if (selected.some((topic) => !topic)) fail("RAG_UNKNOWN_TOPIC");
  return Object.freeze(selected);
}

function chooseExactTopic(topic, response) {
  const records = response?.topics;
  if (!Array.isArray(records)) return null;

  const names = new Set(topic.titles.map(normalizeTitle));
  const matches = records.filter((record) => (
    names.has(normalizeTitle(record?.title)) &&
    !hasHtml(record?.title) &&
    !hasHtml(record?.summaryPreview) &&
    Number.isSafeInteger(record?.summaryLength) &&
    record.summaryLength >= 60 &&
    safeTopicUrl(record?.sourceUrl)
  ));

  // Neither guess between two matching URLs nor import a loosely related topic.
  return matches.length === 1 ? matches[0] : null;
}

function getLocalAdmin(env) {
  const rawId = env.RAG_IMPORT_ADMIN_USER_ID;
  if (typeof rawId !== "string" || !/^[1-9]\d*$/.test(rawId)) {
    fail("RAG_LOCAL_ADMIN_ID_REQUIRED");
  }
  const userId = Number(rawId);
  if (!Number.isSafeInteger(userId)) fail("RAG_LOCAL_ADMIN_ID_REQUIRED");
  // Only intended for a locally operated maintenance shell.
  // Actual HTTP requests must authenticate with server-verified JWTs.
  return Object.freeze({ userId, role: "Admin" });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run(action, {
  only,
  env = process.env,
  createService = () => require("../ai/rag/rag.ingestion").createRagIngestionService(),
  sleep = wait,
  log = console.log,
} = {}) {
  if (!["plan", "import"].includes(action)) fail("RAG_BATCH_USAGE_INVALID");
  const selectedTopics = selectTopics(only);
  const trustedAuthContext = getLocalAdmin(env);

  if (action === "import" && env.RAG_BATCH_IMPORT_CONFIRM !== REQUIRED_CONFIRMATION) {
    fail("RAG_BATCH_IMPORT_CONFIRMATION_REQUIRED");
  }

  const service = createService();
  if (
    !service ||
    typeof service.searchMedlinePlusTopics !== "function" ||
    typeof service.importMedlinePlusSummary !== "function" ||
    typeof sleep !== "function" ||
    typeof log !== "function"
  ) {
    fail("RAG_BATCH_SERVICE_INVALID");
  }

  const summary = { matched: 0, created: 0, existing: 0, skipped: 0, failed: 0 };
  log(`MODE: ${action.toUpperCase()} | TOPICS: ${selectedTopics.length}`);

  for (let index = 0; index < selectedTopics.length; index += 1) {
    const topic = selectedTopics[index];

    try {
      const response = await service.searchMedlinePlusTopics({
        trustedAuthContext,
        query: topic.query,
        limit: 5,
      });

      const match = chooseExactTopic(topic, response);
      if (!match) {
        summary.skipped += 1;
        log(`SKIP ${topic.id}: NO_UNAMBIGUOUS_CLEAN_EXACT_MATCH`);
        continue;
      }

      summary.matched += 1;
      log(`MATCH ${topic.id}: ${match.title}`);
      log(`  URL: ${match.sourceUrl}`);
      log(`  Summary length: ${match.summaryLength}`);
      log(`  Preview: ${match.summaryPreview.slice(0, 140).replace(/\s+/g, " ")}`);

      if (action === "import") {
        // The service fetches the official API again and verifies this exact URL.
        // It stores an unapproved draft; no automatic approval or publishing.
        await sleep(700);
        const imported = await service.importMedlinePlusSummary({
          trustedAuthContext,
          query: topic.query,
          sourceUrl: match.sourceUrl,
        });
        if (!imported?.document?.id || !["draft", "approved", "rejected", "revoked"].includes(imported.document.status)) {
          fail("RAG_BATCH_IMPORT_RESPONSE_INVALID");
        }
        if (imported.created && imported.document.status !== "draft") {
          fail("RAG_BATCH_IMPORT_RESPONSE_INVALID");
        }
        if (imported.created) summary.created += 1;
        else summary.existing += 1;

        log(`  ${imported.created ? "DRAFT CREATED" : "ALREADY EXISTS"}: ${imported.document.id} [${imported.document.status}]`);
        log(`  Hash: ${imported.document.contentHash}`);
      }
    } catch (error) {
      summary.failed += 1;
      log(`FAIL ${topic.id}: ${safeCode(error)}`);
    } finally {
      if (index < selectedTopics.length - 1) await sleep(900);
    }
  }

  log(`SUMMARY matched=${summary.matched} created=${summary.created} existing=${summary.existing} skipped=${summary.skipped} failed=${summary.failed}`);
  if (action === "plan") log("NO DATABASE WRITES PERFORMED");
  else log("DRAFT IMPORT FINISHED — NO DOCUMENTS APPROVED, EMBEDDED OR PUBLISHED BY THIS SCRIPT");

  return Object.freeze({ ...summary });
}

function getCliArgs(args) {
  const [action, ...rest] = args;
  if (!action || rest.length > 1) fail("RAG_BATCH_USAGE_INVALID");
  if (!rest.length) return { action, only: undefined };
  if (!rest[0].startsWith("--only=")) fail("RAG_BATCH_USAGE_INVALID");
  return { action, only: rest[0].slice("--only=".length) };
}

if (require.main === module) {
  (async () => {
    try {
      const { action, only } = getCliArgs(process.argv.slice(2));
      const summary = await run(action, { only });
      process.exit(summary.failed || summary.skipped ? 2 : 0);
    } catch (error) {
      console.error(`RAG BATCH FAILED: ${safeCode(error)}`);
      console.error("Usage: node scripts/import-medical-topics.js plan|import [--only=diabetes,migraine]");
      process.exit(1);
    }
  })();
}

module.exports = {
  TOPICS,
  REQUIRED_CONFIRMATION,
  selectTopics,
  chooseExactTopic,
  getLocalAdmin,
  getCliArgs,
  run,
};
