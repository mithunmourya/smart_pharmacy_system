
"use strict";

// Phase 7.29.1B — role-aware chat runtime.
// Existing daily chat and MongoDB rate limiting remain unchanged.
// Admin uses the request-bound pipeline ONLY after explicit registration.
// Never run both the old and new Admin request lifecycles for one request.

const {
  createChatOrchestrator,
  ChatAiError
} = require("./chat.orchestrator");

const { getGeminiRuntime } = require("./gemini.runtime");

// ============================================================
// 1. ORIGINAL RATE-LIMITER CONTRACT — UNCHANGED
// ============================================================

function createRateLimitedOrchestrator({
  orchestrator,
  reserve = (args) =>
    require("./chat.rateLimit").reserveAiMessage(args)
} = {}) {
  if (
    !orchestrator ||
    typeof orchestrator.sendMessage !== "function" ||
    typeof reserve !== "function"
  ) {
    throw new Error(
      "Invalid rate-limited chat runtime configuration"
    );
  }

  return Object.freeze({
    async sendMessage(args) {
      // Reserve exactly once, before either AI path.
      await reserve({
        user: args?.user,
        conversationId: args?.conversationId,
        clientRequestId: args?.clientRequestId
      });

      return orchestrator.sendMessage(args);
    }
  });
}

// ============================================================
// 2. ONE-TIME ADMIN PIPELINE REGISTRATION
//
// The real pipeline is constructed during backend bootstrap,
// only after MongoDB indexes, ownership, and checkpointer
// dependencies are verified. Nothing is constructed here.
// ============================================================

let adminChatAdapter = null;
let sharedOrchestrator = null;

function registerAdminChatPipeline({ pipeline } = {}) {
  if (adminChatAdapter !== null) {
    throw new Error("ADMIN_CHAT_PIPELINE_ALREADY_REGISTERED");
  }

  const {
    createAdminPipelineChatAdapter
  } = require("./admin.pipeline-chat-adapter");

  // Constructor throws for missing/invalid pipeline.
  // Never mark registration complete on failure.
  const adapter = createAdminPipelineChatAdapter({ pipeline });

  if (!adapter || typeof adapter.sendMessage !== "function") {
    throw new Error("ADMIN_CHAT_ADAPTER_INVALID");
  }

  adminChatAdapter = adapter;
}

// ============================================================
// 3. SHARED APPLICATION ORCHESTRATOR
//
// The outer rate limiter remains a SINGLE shared wrapper.
// Until registerAdminChatPipeline is called, all roles
// continue using the existing legacy orchestrator.
// Once registered, Admin cannot fall back to the legacy
// workflow, including when the new pipeline fails.
// ============================================================

function getChatOrchestrator() {
  if (sharedOrchestrator !== null) {
    return sharedOrchestrator;
  }

  try {
    const keyManager = getGeminiRuntime();

    const legacy = createChatOrchestrator({
      keyManager,
      enablePharmacyTools: true
    });

    if (typeof legacy?.sendMessage !== "function") {
      throw new Error("INVALID_LEGACY_CHAT_ORCHESTRATOR");
    }

    const dispatch = Object.freeze({
      async sendMessage(args) {
        if (args?.user?.role === "Admin" && adminChatAdapter) {
          // New Admin request-bound MongoDB/LangGraph lifecycle.
          return adminChatAdapter.sendMessage(args);
        }

        // Existing Pharmacist/Customer workflow. Before the
        // new Admin pipeline is enabled, Admin also retains
        // the previous behavior (migration compatibility).
        return legacy.sendMessage(args);
      }
    });

    sharedOrchestrator = createRateLimitedOrchestrator({
      orchestrator: dispatch
    });

    return sharedOrchestrator;
  } catch (_) {
    throw new ChatAiError(
      503,
      "AI_SERVICE_UNAVAILABLE",
      "The AI service is temporarily unavailable"
    );
  }
}

module.exports = {
  createRateLimitedOrchestrator,
  registerAdminChatPipeline,
  getChatOrchestrator
};
