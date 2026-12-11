
"use strict";

// ============================================================
// PHASE 6 - SECURE GEMINI TOOL EXECUTION
// AND TRUSTED MEDICAL CITATION COLLECTION
//
// Preserves:
// - Authenticated role permissions
// - Registered read-only tools
// - Maximum 6 tool calls per session
// - Duplicate call ID protection
// - Safe tool errors
// - Tool response size limits
// - Cancellation checks
//
// Adds:
// - Collection of verified medical citation IDs
// - Successful medical retrieval tracking
// - Read-only citation snapshots
//
// Does not call Gemini directly.
// Does not modify MongoDB chat messages.
// Does not execute arbitrary SQL.
// ============================================================

const {
  executeRegisteredTool,
  getToolDefinitionsForRole,
} = require("../tools/tool.registry");

// ============================================================
// 1. SECURITY LIMITS
// ============================================================

const MAX_TOOL_CALLS = 6;

const MAX_TOOL_RESULT_BYTES = 24000;

const MEDICAL_TOOL_NAME =
  "search_verified_medical_knowledge";

const MEDICAL_CITATION_ID =
  /^medical-[0-9a-f]{24}-[1-9][0-9]{0,2}$/;

const MAX_MEDICAL_CITATIONS =
  MAX_TOOL_CALLS * 8;

// Optional production diagnostics. Never log questions, tool arguments,
// tool results, API keys, tokens, DB URLs, or raw exception messages.
function safeDiagnosticToken(value) {
  return typeof value === "string" &&
    /^[A-Za-z0-9_.-]{1,80}$/.test(value)
      ? value
      : "unknown";
}

function diagnosticErrorDetails(error) {
  const status = Number.isInteger(error?.status)
    ? error.status
    : error?.statusCode;

  return {
    errorName: safeDiagnosticToken(error?.name),
    errorCode: safeDiagnosticToken(error?.code),
    causeCode: safeDiagnosticToken(error?.cause?.code),
    status: Number.isInteger(status) && status >= 100 && status <= 599
      ? status
      : null,
  };
}

function logChatDiagnostic(event, metadata = {}) {
  if (process.env.AI_CHAT_DIAGNOSTICS !== "1") return;

  console.info(
    "[ai-chat][tools]",
    JSON.stringify({ event, ...metadata })
  );
}


// ============================================================
// 2. SAFE ERROR HELPER
// ============================================================

function toolExecutionError(
  status,
  code,
  message
) {
  const error = new Error(message);

  error.name = "ChatToolExecutionError";
  error.status = status;
  error.statusCode = status;
  error.code = code;

  return error;
}

// ============================================================
// 3. AUTHENTICATION VALIDATION
// ============================================================

function validateAuthContext(auth) {
  if (
    !auth ||
    typeof auth !== "object" ||
    !["Admin", "Pharmacist", "Customer"]
      .includes(auth.role) ||
    !Number.isSafeInteger(auth.userId) ||
    auth.userId <= 0
  ) {
    throw toolExecutionError(
      401,
      "AI_AUTH_CONTEXT_INVALID",
      "Authenticated AI context is invalid."
    );
  }
}

// ============================================================
// 4. CANCELLATION CHECK
// ============================================================

function checkAbort(signal) {
  if (signal?.aborted) {
    throw toolExecutionError(
      503,
      "AI_REQUEST_CANCELLED",
      "AI request was cancelled."
    );
  }
}

// ============================================================
// 5. TOOL CALL VALIDATION
// ============================================================

function validateToolCall(
  call,
  allowedNames,
  usedIds
) {
  if (
    !call ||
    typeof call !== "object" ||
    Array.isArray(call)
  ) {
    throw toolExecutionError(
      400,
      "AI_TOOL_CALL_INVALID",
      "Invalid AI tool call."
    );
  }

  // LangChain calls contain:
  // { id, name, args }

  if (
    typeof call.id !== "string" ||
    !call.id.trim() ||
    call.id.length > 200
  ) {
    throw toolExecutionError(
      400,
      "AI_TOOL_CALL_INVALID",
      "Invalid AI tool call ID."
    );
  }

  if (
    typeof call.name !== "string" ||
    !allowedNames.has(call.name)
  ) {
    throw toolExecutionError(
      403,
      "AI_TOOL_FORBIDDEN",
      "AI tool is not permitted."
    );
  }

  if (usedIds.has(call.id)) {
    throw toolExecutionError(
      400,
      "AI_TOOL_CALL_DUPLICATE",
      "Duplicate AI tool call ID."
    );
  }

  const args =
    call.args === undefined
      ? {}
      : call.args;

  if (
    args === null ||
    typeof args !== "object" ||
    Array.isArray(args)
  ) {
    throw toolExecutionError(
      400,
      "AI_TOOL_CALL_INVALID",
      "AI tool arguments must be an object."
    );
  }

  return {
    id: call.id,
    name: call.name,
    args,
  };
}

// ============================================================
// 6. SANITIZE EXPECTED TOOL ERRORS
// ============================================================

function safeToolFailure(error) {
  if (
    error?.code ===
    "AI_TOOL_INVALID_ARGUMENTS"
  ) {
    return {
      error: {
        code:
          "AI_TOOL_INVALID_ARGUMENTS",

        message:
          "The requested tool arguments are invalid.",
      },
    };
  }

  if (
    error?.code ===
    "AI_PURCHASE_NOT_FOUND"
  ) {
    return {
      error: {
        code:
          "AI_PURCHASE_NOT_FOUND",

        message:
          "The requested purchase was not found.",
      },
    };
  }

  // Unexpected errors propagate to the orchestrator.
  // Database credentials, stack traces and provider
  // internals must never enter model-visible results.

  throw error;
}

// ============================================================
// 7. SERIALIZE APPROVED TOOL RESULTS
// ============================================================

function serializeToolResult(
  result,
  maxResultBytes
) {
  if (
    result === null ||
    typeof result !== "object" ||
    Array.isArray(result)
  ) {
    throw toolExecutionError(
      503,
      "AI_TOOL_INVALID_RESULT",
      "AI tool returned an invalid result."
    );
  }

  let content;

  try {
    content = JSON.stringify(result);
  } catch (_) {
    throw toolExecutionError(
      503,
      "AI_TOOL_INVALID_RESULT",
      "AI tool returned an invalid result."
    );
  }

  if (
    typeof content !== "string" ||
    Buffer.byteLength(
      content,
      "utf8"
    ) > maxResultBytes
  ) {
    throw toolExecutionError(
      503,
      "AI_TOOL_RESULT_TOO_LARGE",
      "AI tool response exceeds the allowed size."
    );
  }

  return content;
}

// ============================================================
// 8. EXTRACT TRUSTED MEDICAL CITATION IDS
//
// The medical tool already verifies:
// - Approved parent document
// - Publication ID
// - Document content integrity
// - Trusted medical source
// - Valid citation metadata
//
// This function checks the returned citation identity
// again before adding it to the request's allowlist.
//
// Never derive medical citation IDs from:
// - User messages
// - Gemini-generated answers
// - Previous conversation history
// - Untrusted arbitrary tool responses
// ============================================================

function extractMedicalCitationIds(result) {
  if (
    !result ||
    result.tool !== MEDICAL_TOOL_NAME ||
    !Array.isArray(result.matches) ||
    !Number.isSafeInteger(result.count) ||
    result.count !== result.matches.length ||
    result.count < 0 ||
    result.count > 8
  ) {
    throw toolExecutionError(
      503,
      "AI_TOOL_INVALID_RESULT",
      "AI tool returned an invalid result."
    );
  }

  const ids = new Set();

  for (const match of result.matches) {
    const citation = match?.citation;

    const id = citation?.citationId;

    if (
      typeof id !== "string" ||
      !MEDICAL_CITATION_ID.test(id) ||

      typeof citation.documentId !==
        "string" ||

      !/^[0-9a-f]{24}$/.test(
        citation.documentId
      ) ||

      !Number.isSafeInteger(
        citation.chunkIndex
      ) ||

      citation.chunkIndex < 0 ||
      citation.chunkIndex >= 200 ||

      id !==
        `medical-${citation.documentId}-${citation.chunkIndex + 1}` ||

      typeof citation.sourceUrl !==
        "string" ||

      typeof citation.sourceName !==
        "string" ||

      ids.has(id)
    ) {
      throw toolExecutionError(
        503,
        "AI_TOOL_INVALID_RESULT",
        "AI tool returned an invalid result."
      );
    }

    // Medical source validation is enforced by
    // medical.knowledge.tool.js before this point.

    ids.add(id);
  }

  return [...ids];
}

// ============================================================
// 9. CREATE SECURE TOOL-CALL SESSION
//
// A fresh session is created for each authenticated
// chatbot message.
//
// This session must be shared across Gemini model
// rounds and allowed API-key fallback attempts.
// ============================================================

function createToolCallSession({
  trustedAuthContext,

  executeRegistered =
    executeRegisteredTool,

  maxToolCalls =
    MAX_TOOL_CALLS,

  maxResultBytes =
    MAX_TOOL_RESULT_BYTES,

} = {}) {

  // ==========================================================
  // STEP 1 - VALIDATE CONFIGURATION
  // ==========================================================

  validateAuthContext(
    trustedAuthContext
  );

  if (
    typeof executeRegistered !== "function" ||

    !Number.isSafeInteger(maxToolCalls) ||
    maxToolCalls < 1 ||
    maxToolCalls > MAX_TOOL_CALLS ||

    !Number.isSafeInteger(maxResultBytes) ||
    maxResultBytes < 1024 ||
    maxResultBytes > 100000
  ) {
    throw new Error(
      "Invalid AI tool execution configuration."
    );
  }

  // ==========================================================
  // STEP 2 - SNAPSHOT AUTHENTICATED IDENTITY
  //
  // Gemini must never modify this identity.
  // ==========================================================

  const auth = Object.freeze({
    role:
      trustedAuthContext.role,

    userId:
      trustedAuthContext.userId,
  });

  // ==========================================================
  // STEP 3 - RESOLVE ALLOWED TOOL NAMES
  // ==========================================================

  const allowedNames = new Set(
    getToolDefinitionsForRole(
      auth.role
    ).map(
      (tool) => tool.name
    )
  );

  // ==========================================================
  // STEP 4 - INITIALIZE PRIVATE SESSION STATE
  // ==========================================================

  let usedCalls = 0;

  const usedIds = new Set();

  // Phase 6 citation collection state.

  const allowedMedicalCitationIds =
    new Set();

  let successfulMedicalRetrievals = 0;

  // ==========================================================
  // STEP 5 - EXECUTE ONE BATCH OF TOOL CALLS
  // ==========================================================

  async function runToolCalls(
    toolCalls,
    { signal } = {}
  ) {
    const diagnosticStart = Date.now();
    let diagnosticStage = "validate_tool_batch";
    let diagnosticTool = null;

    try {
    checkAbort(signal);

    if (!Array.isArray(toolCalls)) {
      throw toolExecutionError(
        400,
        "AI_TOOL_CALL_INVALID",
        "AI tool calls must be an array."
      );
    }

    if (toolCalls.length === 0) {
      return [];
    }

    // ========================================================
    // STEP 6 - ENFORCE TOTAL TOOL-CALL BUDGET
    // ========================================================

    if (
      toolCalls.length >
      maxToolCalls - usedCalls
    ) {
      throw toolExecutionError(
        503,
        "AI_TOOL_LIMIT_REACHED",
        "AI tool call limit reached."
      );
    }

    // ========================================================
    // STEP 7 - PREFLIGHT VALIDATION
    //
    // All calls are validated before any tool executes.
    // ========================================================

    const batchIds = new Set();

    const validated = toolCalls.map(
      (call) => {

        const safeCall =
          validateToolCall(
            call,
            allowedNames,
            usedIds
          );

        if (
          batchIds.has(safeCall.id)
        ) {
          throw toolExecutionError(
            400,
            "AI_TOOL_CALL_DUPLICATE",
            "Duplicate AI tool call ID."
          );
        }

        batchIds.add(
          safeCall.id
        );

        return safeCall;
      }
    );

    logChatDiagnostic("batch_validated", {
      role: auth.role,
      toolCount: validated.length,
    });

    // ========================================================
    // STEP 8 - EXECUTE TOOL CALLS SEQUENTIALLY
    // ========================================================

    const results = [];

    for (const call of validated) {

      checkAbort(signal);

      // Count attempts before execution.
      // Failed attempts still consume the call budget.

      usedCalls += 1;

      usedIds.add(
        call.id
      );

      diagnosticStage = "execute_registered_tool";
      diagnosticTool = call.name;
      const toolStart = Date.now();
      logChatDiagnostic("tool_started", { tool: call.name });

      let result;

      try {

        // The registered tool performs an additional
        // authorization and argument validation.
        //
        // Customer ownership is enforced separately
        // in the appropriate backend data tool.

        result =
          await executeRegistered({
            trustedAuthContext:
              auth,

            toolName:
              call.name,

            toolArguments:
              call.args,
          });

      } catch (error) {
        logChatDiagnostic("handler_failed", {
          tool: call.name,
          elapsedMs: Date.now() - toolStart,
          ...diagnosticErrorDetails(error),
        });

        // Convert known failures to safe results.
        // Unexpected failures propagate.
        result =
          safeToolFailure(error);
      }

      // Do not use a tool result when the request
      // was cancelled while execution was running.

      checkAbort(signal);

      // ======================================================
      // STEP 9 - SERIALIZE VERIFIED TOOL RESULT
      // ======================================================

      diagnosticStage = "serialize_tool_result";
      const content =
        serializeToolResult(
          result,
          maxResultBytes
        );

      // ======================================================
      // STEP 10 - COLLECT VERIFIED MEDICAL CITATIONS
      //
      // Only collect from a successful medical tool.
      //
      // A result containing an error never grants
      // citation permissions.
      //
      // The citation allowlist is private to this
      // authenticated session.
      // ======================================================

      diagnosticStage = "validate_medical_citation_ids";
      if (
        call.name ===
          MEDICAL_TOOL_NAME &&

        result?.error === undefined
      ) {

        const ids =
          extractMedicalCitationIds(
            result
          );

        // Avoid exceeding the maximum number
        // of citations across all tool calls.

        const newIds = ids.filter(
          (id) =>
            !allowedMedicalCitationIds.has(id)
        );

        if (
          allowedMedicalCitationIds.size +
            newIds.length >
          MAX_MEDICAL_CITATIONS
        ) {
          throw toolExecutionError(
            503,
            "AI_TOOL_INVALID_RESULT",
            "AI tool returned an invalid result."
          );
        }

        for (const id of newIds) {
          allowedMedicalCitationIds.add(
            id
          );
        }

        // This counter increases even when the
        // successful retrieval returned zero matches.

        successfulMedicalRetrievals += 1;
      }

      // ======================================================
      // STEP 11 - BUILD MODEL-VISIBLE TOOL RESULT
      //
      // Keep the original LangChain result format.
      // Do not expose private citation session state.
      // ======================================================

      diagnosticStage = "build_tool_response";
      results.push({
        tool_call_id:
          call.id,

        name:
          call.name,

        content,
      });
      logChatDiagnostic("tool_completed", {
        tool: call.name,
        elapsedMs: Date.now() - toolStart,
        resultBytes: Buffer.byteLength(content, "utf8"),
        resultErrorCode: result?.error
          ? safeDiagnosticToken(result.error.code)
          : null,
      });
    }

    logChatDiagnostic("batch_completed", {
      toolCount: results.length,
      elapsedMs: Date.now() - diagnosticStart,
    });
    return results;
    } catch (error) {
      logChatDiagnostic("batch_failed", {
        stage: diagnosticStage,
        tool: diagnosticTool,
        elapsedMs: Date.now() - diagnosticStart,
        ...diagnosticErrorDetails(error),
      });
      throw error;
    }
  }

  // ==========================================================
  // 10. EXPOSE READ-ONLY SESSION INTERFACE
  // ==========================================================

  return Object.freeze({

    // Original method.
    runToolCalls,

    // Original method.
    getUsedCount() {
      return usedCalls;
    },

    // Original method.
    getRemainingCount() {
      return maxToolCalls - usedCalls;
    },

    // ========================================================
    // NEW PHASE 6 METHOD
    //
    // Returns a frozen snapshot of citations collected
    // from successful medical retrievals.
    //
    // Callers cannot modify the private Set.
    // ========================================================

    getAllowedMedicalCitationIds() {
      return Object.freeze([
        ...allowedMedicalCitationIds,
      ]);
    },

    // ========================================================
    // NEW PHASE 6 METHOD
    //
    // Returns how many medical retrievals succeeded.
    //
    // Example:
    //
    // 0 = No successful medical retrieval
    // 1 = One successful retrieval, possibly zero matches
    // ========================================================

    getMedicalRetrievalCount() {
      return successfulMedicalRetrievals;
    },

  });
}

// ============================================================
// 11. MODULE EXPORTS
//
// Preserve the original public exports.
// ============================================================

module.exports = {
  createToolCallSession,

  MAX_TOOL_CALLS,

  MAX_TOOL_RESULT_BYTES,
};
