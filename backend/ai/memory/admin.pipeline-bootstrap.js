"use strict";

// Compose the MongoDB-backed Admin pipeline. No routes or live Gemini
// requests here. Readiness is checked before allocating request services.

const { createAdminMongoCheckpointer } = require("./checkpoint");
const { assertAdminChatIndexReadiness } = require("./admin.chat-index-readiness");
const { createAdminRequestLease } = require("./admin.request-lease");
const { createAdminRequestLeaseRelease } = require("./admin.request-lease-release");
const { createAdminRequestIdempotency } = require("./admin.request-idempotency");
const { createAdminRequestPreflight } = require("./admin.request-preflight");
const { createAdminMessagePersistence } = require("./admin.message-persistence");
const { createAdminRequestBoundGraphFactory } = require("./admin.request-bound-graph-factory");
const { createAdminRequestPipeline } = require("./admin.request-pipeline");
const { createAdminMultiStepGraph } = require("../agents/admin.multi-step.agent");
const { createAdminRequestRecoveryInspection } = require("./admin.request-recovery-inspection");
const { createAdminSavedAnswerRecovery } = require("./admin.saved-answer-recovery");
const { createAdminSafeRequestFailure } = require("./admin.safe-request-failure");

function failure(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

async function createAdminPipelineBootstrap({
  mongoClient,
  dbName,
  reasonAboutQuestion,
  makeToolSession,
  createCheckpointer = createAdminMongoCheckpointer,
  buildGraph = createAdminMultiStepGraph
} = {}) {
  if (
    typeof mongoClient?.db !== "function" ||
    typeof dbName !== "string" || !dbName.trim() ||
    typeof reasonAboutQuestion !== "function" ||
    (makeToolSession !== undefined && typeof makeToolSession !== "function") ||
    typeof createCheckpointer !== "function" ||
    typeof buildGraph !== "function"
  ) {
    throw failure("ADMIN_PIPELINE_BOOTSTRAP_CONFIG_INVALID", 500);
  }

  let conversationsCollection;
  let messagesCollection;
  try {
    const db = mongoClient.db(dbName);
    conversationsCollection = db.collection("chat_conversations");
    messagesCollection = db.collection("chat_messages");
  } catch (_) {
    throw failure("ADMIN_PIPELINE_BOOTSTRAP_DATABASE_INVALID");
  }

  if (
    typeof conversationsCollection?.findOne !== "function" ||
    typeof conversationsCollection?.findOneAndUpdate !== "function" ||
    typeof messagesCollection?.findOne !== "function" ||
    typeof messagesCollection?.insertOne !== "function" ||
    typeof messagesCollection?.updateOne !== "function"
  ) {
    throw failure("ADMIN_PIPELINE_BOOTSTRAP_DATABASE_INVALID");
  }

  // Index verification is read-only.
  const readiness = await assertAdminChatIndexReadiness({ messagesCollection });

  let checkpointer;
  try {
    checkpointer = await createCheckpointer({ client: mongoClient, dbName });
  } catch (_) {
    throw failure("ADMIN_PIPELINE_CHECKPOINTER_UNAVAILABLE");
  }
  if (
    typeof checkpointer?.getTuple !== "function" ||
    typeof checkpointer?.put !== "function" ||
    typeof checkpointer?.putWrites !== "function" ||
    typeof checkpointer?.list !== "function"
  ) {
    throw failure("ADMIN_PIPELINE_CHECKPOINTER_UNAVAILABLE");
  }

  const idempotency = createAdminRequestIdempotency({
    conversationsCollection,
    messagesCollection
  });
  const requestLease = createAdminRequestLease({ conversationsCollection });
  const preflight = createAdminRequestPreflight({ idempotency, requestLease });
  const leaseRelease = createAdminRequestLeaseRelease({ conversationsCollection });
  const messagePersistence = createAdminMessagePersistence({
    conversationsCollection,
    messagesCollection
  });

  const createBoundGraph = createAdminRequestBoundGraphFactory({
    checkpointer,
    conversationsCollection,
    messagesCollection,
    buildGraph: ({ trustedAuthContext, graphThreadId, checkpointer: saver }) =>
      buildGraph({
        trustedAuthContext,
        graphThreadId,
        checkpointer: saver,
        reasonAboutQuestion,
        ...(makeToolSession ? { makeToolSession } : {})
      })
  });

  // A checkpoint-verified pre-tool failure may be finalized without ever
  // resuming LangGraph or replaying a pharmacy tool.
  const safeFailure = createAdminSafeRequestFailure({
    conversationsCollection,
    messagesCollection,
    checkpointer,
    leaseRelease
  });

  const primaryPipeline = createAdminRequestPipeline({
    preflight,
    messagePersistence,
    idempotency,
    leaseRelease,
    createBoundGraph,
    safeFailure
  });

  // Read-only inspection and durable saved-answer recovery are retained.
  const recoveryInspection = createAdminRequestRecoveryInspection({
    conversationsCollection,
    messagesCollection
  });
  const savedAnswerRecovery = createAdminSavedAnswerRecovery({
    recoveryInspection,
    conversationsCollection,
    messagesCollection,
    checkpointer,
    idempotency,
    leaseRelease
  });

  const pipeline = Object.freeze({
    async send(input) {
      const inspection = await savedAnswerRecovery.finalize(input);
      if (inspection.status === "completed") return inspection;
      if (inspection.status === "processing" || inspection.status === "reserved") {
        return { status: "processing" };
      }
      if (inspection.status === "failed") return { status: "failed" };
      if (inspection.status === "busy" || inspection.status === "recovery_required") {
        throw failure("ADMIN_REQUEST_RECOVERY_REQUIRED", 409);
      }
      if (inspection.status !== "new") {
        throw failure("ADMIN_REQUEST_RECOVERY_STATE_INVALID", 503);
      }
      return primaryPipeline.send(input);
    }
  });

  return Object.freeze({
    pipeline,
    checkpointer,
    indexReadiness: readiness
  });
}

module.exports = { createAdminPipelineBootstrap };
