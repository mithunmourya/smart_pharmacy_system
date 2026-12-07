"use strict";

// Live Admin runtime initialization. Must complete before app.listen().
// The daily-chat Gemini orchestrator is not changed here.

const {
  createAdminConversationSchemaReadiness
} = require("../memory/admin.conversation-schema-readiness");
const {
  createAdminPipelineBootstrap
} = require("../memory/admin.pipeline-bootstrap");
const {
  createAdminCheckpointCleanup
} = require("../memory/admin.checkpoint-cleanup");
const {
  createAdminGeminiDecisionRuntime
} = require("./admin.gemini-decision-runtime");
const {
  registerAdminCheckpointCleanup
} = require("./admin.checkpoint-delete.middleware");
const {
  registerAdminChatPipeline
} = require("./chat.runtime");

function failure(code) {
  const error = new Error(code);
  error.code = code;
  error.status = 503;
  return error;
}

async function initializeAdminChatRuntime({
  mongoClient,
  dbName,
  createSchemaAudit = createAdminConversationSchemaReadiness,
  createReasoner = createAdminGeminiDecisionRuntime,
  createBootstrap = createAdminPipelineBootstrap,
  createCleanup = createAdminCheckpointCleanup,
  registerCleanup = registerAdminCheckpointCleanup,
  registerPipeline = registerAdminChatPipeline
} = {}) {
  if (typeof mongoClient?.db !== "function" ||
      typeof dbName !== "string" || !dbName.trim() ||
      [createSchemaAudit, createReasoner, createBootstrap,
       createCleanup, registerCleanup, registerPipeline]
        .some(fn => typeof fn !== "function")) {
    throw failure("ADMIN_CHAT_STARTUP_CONFIG_INVALID");
  }

  const conversationsCollection = mongoClient.db(dbName)
    .collection("chat_conversations");

  // Fail closed on legacy Admin leases and missing checkpoint threads.
  const audit = createSchemaAudit({ conversationsCollection });
  const schemaReadiness = await audit.assertReady();
  if (schemaReadiness?.ready !== true) {
    throw failure("ADMIN_CHAT_CONVERSATION_SCHEMA_NOT_READY");
  }

  // No provider request occurs when this callback is created.
  const reasonAboutQuestion = createReasoner();
  if (typeof reasonAboutQuestion !== "function") {
    throw failure("ADMIN_CHAT_REASONER_NOT_READY");
  }

  // Checks required message indexes before allocating request services.
  const initialized = await createBootstrap({
    mongoClient,
    dbName,
    reasonAboutQuestion
  });
  if (typeof initialized?.pipeline?.send !== "function" ||
      typeof initialized?.checkpointer?.deleteThread !== "function" ||
      initialized?.indexReadiness?.ready !== true) {
    throw failure("ADMIN_CHAT_PIPELINE_NOT_READY");
  }

  // Register cleanup before enabling the new Admin execution path.
  // Both registrations occur BEFORE the HTTP server begins listening.
  const cleanup = createCleanup({
    conversationsCollection,
    checkpointer: initialized.checkpointer
  });
  registerCleanup({ cleanup });
  registerPipeline({ pipeline: initialized.pipeline });

  return Object.freeze({
    ready: true,
    indexReadiness: initialized.indexReadiness,
    schemaReadiness
  });
}

module.exports = { initializeAdminChatRuntime };
