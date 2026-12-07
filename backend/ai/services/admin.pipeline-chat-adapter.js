"use strict";

// Phase 7.29.1A — Translate the request-bound Admin pipeline
// into the existing chat.controller.js sendMessage contract.
// Does not start the legacy beginMessageRequest lifecycle.

const { ChatAiError } = require("./chat.orchestrator");

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function reject(status, code, message) {
  throw new ChatAiError(status, code, message);
}

function validMessage(message) {
  return Boolean(
    message &&
    typeof message === "object" &&
    typeof message.id === "string" &&
    OBJECT_ID.test(message.id) &&
    typeof message.content === "string" &&
    message.content.trim() &&
    Number.isSafeInteger(message.sequence) &&
    message.sequence > 0
  );
}

function safePipelineError(error) {
  if (error?.status === 400) {
    return new ChatAiError(400, "INVALID_MESSAGE", "Invalid Admin chat request");
  }

  if (error?.status === 401 || error?.status === 403) {
    // Authenticated Admin requests can still encounter Gemini 401/403 errors.
    // Provider permission errors are NOT proof of a role or JWT problem.
    // Only explicitly recognized backend authorization codes may be shown
    // as authentication/authorization failures to the caller.
    if (error?.status === 401 && error?.code === "AUTH_REQUIRED") {
      return new ChatAiError(401, "AUTH_REQUIRED", "Authentication is required");
    }
    if (
      error?.status === 403 &&
      ["CHAT_ROLE_FORBIDDEN", "ADMIN_ROLE_FORBIDDEN", "ADMIN_ACCESS_REQUIRED"].includes(error?.code)
    ) {
      return new ChatAiError(403, "CHAT_ROLE_FORBIDDEN", "Admin access required");
    }
    return new ChatAiError(
      503,
      "AI_SERVICE_UNAVAILABLE",
      "The AI service is temporarily unavailable"
    );
  }

  if (error?.status === 404) {
    return new ChatAiError(404, "CHAT_NOT_FOUND", "Conversation not found");
  }

  if (error?.status === 409) {
    return new ChatAiError(
      409,
      "ADMIN_REQUEST_CONFLICT",
      "Admin chat request is busy or requires recovery"
    );
  }

  return new ChatAiError(
    503,
    "AI_SERVICE_UNAVAILABLE",
    "The AI service is temporarily unavailable"
  );
}

// Temporary opt-in diagnostics for a backend-only investigation.
// Do not log the error object or stack: those may contain prompts,
// credentials, checkpoint identifiers, or sensitive data.
// Nothing is disclosed to the API client. Set ADMIN_CHAT_DIAGNOSTICS=1
// in the backend process to enable this safe status/code-only log.
function logPipelineFailure(error) {
  if (process.env.ADMIN_CHAT_DIAGNOSTICS !== "1") {
    return;
  }

  const status =
    Number.isInteger(error?.status) &&
    error.status >= 400 &&
    error.status <= 599
      ? error.status
      : null;

  const code =
    typeof error?.code === "string" &&
    /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)
      ? error.code
      : "UNKNOWN";

  console.error("[admin-chat][pipeline.send]", { status, code });
}

function createAdminPipelineChatAdapter({ pipeline } = {}) {
  if (typeof pipeline?.send !== "function") {
    throw new TypeError(
      "ADMIN_PIPELINE_CHAT_ADAPTER_CONFIG_INVALID"
    );
  }

  async function sendMessage({
    user,
    conversationId,
    content,
    clientRequestId,
    signal
  } = {}) {
    // Authenticated identity comes from existing JWT middleware.
    if (
      !user ||
      !Number.isSafeInteger(user.userId) ||
      user.userId <= 0
    ) {
      reject(401, "AUTH_REQUIRED", "Authentication is required");
    }

    if (user.role !== "Admin") {
      reject(403, "CHAT_ROLE_FORBIDDEN", "Admin access required");
    }

    if (
      typeof conversationId !== "string" ||
      !OBJECT_ID.test(conversationId)
    ) {
      reject(400, "INVALID_CONVERSATION_ID", "Invalid conversation ID");
    }

    if (
      typeof clientRequestId !== "string" ||
      !UUID_V4.test(clientRequestId)
    ) {
      reject(400, "INVALID_REQUEST_ID", "A UUID v4 clientRequestId is required");
    }

    if (
      typeof content !== "string" ||
      !content.trim() ||
      content.length > 2000
    ) {
      reject(400, "INVALID_MESSAGE", "Message must contain 1 to 2000 characters");
    }

    // =================================================
    // EXECUTE NEW ADMIN LANGGRAPH PIPELINE
    // =================================================
    let result;

    try {
      result = await pipeline.send({
        trustedAuthContext: Object.freeze({
          userId: user.userId,
          role: "Admin"
        }),
        conversationId,
        clientRequestId,
        content,
        ...(signal ? { signal } : {})
      });
    } catch (error) {
      // Preserve the public error contract while making the underlying
      // server error code available in opt-in backend diagnostics.
      logPipelineFailure(error);
      throw safePipelineError(error);
    }

    // =================================================
    // PROCESSING — RETURN 202
    // =================================================
    if (result?.status === "processing") {
      return {
        status: 202,
        data: {
          conversationId,
          state: "processing"
        }
      };
    }

    // =================================================
    // FAILED — REQUIRE EXPLICIT RECOVERY
    // =================================================
    if (result?.status === "failed") {
      reject(
        409,
        "ADMIN_REQUEST_RECOVERY_REQUIRED",
        "Admin request requires explicit recovery"
      );
    }

    // =================================================
    // VALIDATE DURABLE MONGODB RESULT
    // =================================================
    if (
      result?.status !== "completed" ||
      typeof result.reused !== "boolean" ||
      !validMessage(result.userMessage) ||
      !validMessage(result.assistantMessage) ||
      result.userMessage.content !== content ||
      result.assistantMessage.sequence <=
        result.userMessage.sequence
    ) {
      reject(
        503,
        "AI_RESPONSE_INVALID",
        "The AI service returned an invalid result"
      );
    }

    // =================================================
    // PRESERVE EXISTING CONTROLLER RESPONSE CONTRACT
    // No fabricated timestamps.
    // No lease IDs or checkpoint metadata in HTTP.
    // =================================================
    return {
      status: result.reused ? 200 : 201,
      data: {
        conversationId,
        state: "completed",
        reused: result.reused,
        userMessage: {
          id: result.userMessage.id,
          conversationId,
          sender: "user",
          sequence: result.userMessage.sequence,
          content: result.userMessage.content
        },
        assistantMessage: {
          id: result.assistantMessage.id,
          conversationId,
          sender: "assistant",
          sequence: result.assistantMessage.sequence,
          content: result.assistantMessage.content
        }
      }
    };
  }

  return Object.freeze({
    sendMessage
  });
}

module.exports = {
  createAdminPipelineChatAdapter
};
