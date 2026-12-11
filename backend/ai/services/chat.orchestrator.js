
"use strict";

// ============================================================
// PHASE 6 - CHAT ORCHESTRATOR
//
// MongoDB chat + Gemini + secure tools
// + deterministic medical safety
// + server-side medical citation validation
//
// ORDER BEFORE PERSISTENCE:
// 1. Generate Gemini response
// 2. Apply medical safety correction
// 3. Validate medical citations
// 4. Save final safe response to MongoDB
// ============================================================

const {
  buildGeminiMessages,
  validateNewUserQuestion,
  MAX_HISTORY_MESSAGES,
} = require("./chat.context");

const {
  applyBloodPressureSafety,
} = require("./chat.medical-safety");

const {
  validateMedicalCitations,
} = require("./chat.medical-citations");

const DEFAULT_GENERATION_TIMEOUT_MS = 110000;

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
    "[ai-chat][orchestrator]",
    JSON.stringify({ event, ...metadata })
  );
}


// ============================================================
// 1. STANDARD AI ERRORS
// ============================================================

class ChatAiError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "ChatAiError";
    this.status = status;
    this.statusCode = status;
    this.code = code;
  }
}

// ============================================================
// 2. SAFE PUBLIC ERROR MAPPING
// ============================================================

function publicError(error) {
  if (error instanceof ChatAiError) {
    return error;
  }

  if (
    error?.name === "ChatServiceError" &&
    Number.isInteger(error.status) &&
    typeof error.code === "string"
  ) {
    return error;
  }

  if (
    error?.message ===
    "Message contains sensitive credentials"
  ) {
    return new ChatAiError(
      400,
      "AI_SENSITIVE_INPUT",
      "Do not send credentials in chat messages"
    );
  }

  if (
    error?.message ===
    "Invalid current user message"
  ) {
    return new ChatAiError(
      400,
      "INVALID_MESSAGE",
      "Message must contain 1 to 2000 characters"
    );
  }

  if (
    error?.message ===
    "Current input exceeds chat token budget"
  ) {
    return new ChatAiError(
      400,
      "AI_INPUT_TOO_LARGE",
      "Message exceeds the AI input budget"
    );
  }

  // Reject unverified medical citations safely.

  if (
    error?.name ===
      "MedicalCitationValidationError" &&
    error.code ===
      "AI_MEDICAL_CITATION_INVALID"
  ) {
    return new ChatAiError(
      503,
      "AI_MEDICAL_CITATION_INVALID",
      "The AI response contains an unverified medical citation"
    );
  }

  if (error?.name === "GeminiKeyManagerError") {
    if (
      error.code === "AI_QUOTA_UNAVAILABLE"
    ) {
      return new ChatAiError(
        429,
        "AI_QUOTA_UNAVAILABLE",
        "AI capacity is temporarily unavailable"
      );
    }

    if (
      error.code === "AI_RESPONSE_BLOCKED"
    ) {
      return new ChatAiError(
        422,
        "AI_RESPONSE_BLOCKED",
        "The AI cannot respond to this request"
      );
    }
  }

  // Never expose raw Gemini, SQL, MongoDB
  // or provider failure details.

  return new ChatAiError(
    503,
    "AI_SERVICE_UNAVAILABLE",
    "The AI service is temporarily unavailable"
  );
}

// ============================================================
// 3. GENERATION DEADLINE AND CANCELLATION
// ============================================================

async function withDeadline(
  run,
  externalSignal,
  timeoutMs
) {
  const controller = new AbortController();

  let timer;
  let rejectInterrupt;

  const interrupted = new Promise(
    (_, reject) => {
      rejectInterrupt = reject;
    }
  );

  const interrupt = (code) => {
    if (controller.signal.aborted) {
      return;
    }

    controller.abort();

    rejectInterrupt(
      new ChatAiError(
        503,
        code,
        code === "AI_TIMEOUT"
          ? "AI generation timed out"
          : "AI request cancelled"
      )
    );
  };

  const onAbort = () =>
    interrupt("AI_REQUEST_CANCELLED");

  try {
    if (externalSignal?.aborted) {
      throw new ChatAiError(
        503,
        "AI_REQUEST_CANCELLED",
        "AI request cancelled"
      );
    }

    if (externalSignal) {
      externalSignal.addEventListener(
        "abort",
        onAbort,
        { once: true }
      );
    }

    timer = setTimeout(
      () => interrupt("AI_TIMEOUT"),
      timeoutMs
    );

    // Late Gemini responses cannot be persisted.

    return await Promise.race([
      Promise.resolve().then(
        () => run(controller.signal)
      ),
      interrupted,
    ]);
  } finally {
    clearTimeout(timer);

    externalSignal?.removeEventListener(
      "abort",
      onAbort
    );
  }
}

// ============================================================
// 4. CREATE CHAT ORCHESTRATOR
// ============================================================

function createChatOrchestrator({
  chatService: injectedChatService,

  makeMessages = buildGeminiMessages,

  validateQuestion =
    validateNewUserQuestion,

  keyManager,

  generationTimeoutMs =
    DEFAULT_GENERATION_TIMEOUT_MS,

  // Default false preserves text-only Phase 4 mode.

  enablePharmacyTools = false,

  // Lazy dependency injection for Jest tests.

  getToolDefinitions = (role) =>
    require("../tools/tool.registry")
      .getToolDefinitionsForRole(role),

  makeToolSession = (options) =>
    require("./chat.tool-execution")
      .createToolCallSession(options),

} = {}) {

  // ==========================================================
  // 5. VALIDATE CONFIGURATION
  // ==========================================================

  if (
    !keyManager ||
    typeof keyManager.generate !== "function" ||

    typeof makeMessages !== "function" ||

    typeof validateQuestion !== "function" ||

    typeof enablePharmacyTools !== "boolean" ||

    typeof getToolDefinitions !== "function" ||

    typeof makeToolSession !== "function" ||

    !Number.isSafeInteger(generationTimeoutMs) ||

    generationTimeoutMs < 1000 ||

    generationTimeoutMs > 150000
  ) {
    throw new Error(
      "Invalid chat AI orchestrator configuration"
    );
  }

  const chatService =
    injectedChatService ??
    require("../../services/chat.service");

  // ==========================================================
  // 6. HANDLE ONE CHAT MESSAGE
  // ==========================================================

  async function sendMessage({
    user,
    conversationId,
    content,
    clientRequestId,
    signal,
  }) {
    const diagnosticStart = Date.now();
    let diagnosticStage = "validate_question";

    // ========================================================
    // STEP 1 - VALIDATE USER QUESTION
    // ========================================================

    let safeContent;

    try {
      safeContent =
        validateQuestion(content);
    } catch (error) {
      logChatDiagnostic("failed", {
        stage: diagnosticStage,
        elapsedMs: Date.now() - diagnosticStart,
        ...diagnosticErrorDetails(error),
      });
      throw publicError(error);
    }

    // ========================================================
    // STEP 2 - BEGIN MONGODB REQUEST
    // ========================================================

    let request;
    diagnosticStage = "begin_message_request";

    try {
      request =
        await chatService.beginMessageRequest({
          user,
          conversationId,
          content: safeContent,
          clientRequestId,
        });
    } catch (error) {
      logChatDiagnostic("failed", {
        stage: diagnosticStage,
        elapsedMs: Date.now() - diagnosticStart,
        ...diagnosticErrorDetails(error),
      });
      throw publicError(error);
    }

    logChatDiagnostic("request_state", {
      state: ["started", "completed", "processing"].includes(request?.state)
        ? request.state
        : "other",
    });

    // ========================================================
    // STEP 3 - COMPLETED IDEMPOTENT REQUEST
    // ========================================================

    if (request.state === "completed") {
      return {
        status: 200,

        data: {
          conversationId,

          userMessage:
            request.userMessage,

          assistantMessage:
            request.assistantMessage,

          state: "completed",
        },
      };
    }

    // ========================================================
    // STEP 4 - REQUEST ALREADY PROCESSING
    // ========================================================

    if (request.state === "processing") {
      return {
        status: 202,

        data: {
          conversationId,

          userMessage:
            request.userMessage,

          state: "processing",
        },
      };
    }

    // ========================================================
    // STEP 5 - VERIFY STARTED REQUEST
    // ========================================================

    if (
      request.state !== "started" ||

      !request.userMessage ||

      !Number.isSafeInteger(
        request.memoryVersion
      )
    ) {
      throw new ChatAiError(
        503,
        "AI_REQUEST_STATE_ERROR",
        "Unable to start AI request"
      );
    }

    diagnosticStage = "read_conversation_history";
    try {

      // ======================================================
      // STEP 6 - READ AUTHORIZED CONVERSATION HISTORY
      // ======================================================

      const history =
        await chatService.getRecentContextMessages({
          user,
          conversationId,

          beforeSequence:
            request.userMessage.sequence,

          limit:
            MAX_HISTORY_MESSAGES,
        });

      // ======================================================
      // STEP 7 - BUILD GEMINI MESSAGES
      // ======================================================

      diagnosticStage = "build_gemini_messages";
      const input =
        makeMessages({
          role: user.role,

          currentMessage:
            request.userMessage,

          history,
        });

      // ======================================================
      // STEP 8 - PREPARE AUTHORIZED PHARMACY TOOLS
      // ======================================================

      diagnosticStage = "prepare_pharmacy_tools";
      let toolOptions = {};

      if (enablePharmacyTools) {

        // Authenticated identity must come from
        // Express middleware, never from Gemini.

        if (
          !user ||

          ![
            "Admin",
            "Pharmacist",
            "Customer",
          ].includes(user.role) ||

          !Number.isSafeInteger(user.userId) ||

          user.userId <= 0
        ) {
          throw new ChatAiError(
            401,
            "AI_AUTH_CONTEXT_INVALID",
            "Valid authenticated user context is required"
          );
        }

        const trustedAuthContext =
          Object.freeze({
            role: user.role,
            userId: user.userId,
          });

        const toolDefinitions =
          getToolDefinitions(
            trustedAuthContext.role
          );

        if (
          !Array.isArray(toolDefinitions) ||

          toolDefinitions.length === 0
        ) {
          throw new ChatAiError(
            503,
            "AI_TOOLS_UNAVAILABLE",
            "AI pharmacy tools are temporarily unavailable"
          );
        }

        // A new secure tool session belongs to
        // this chatbot request only.

        const toolSession =
          makeToolSession({
            trustedAuthContext,
          });

        if (
          !toolSession ||

          typeof toolSession.runToolCalls !==
            "function" ||

          typeof toolSession.getUsedCount !==
            "function" ||

          typeof toolSession.getRemainingCount !==
            "function"
        ) {
          throw new ChatAiError(
            503,
            "AI_TOOLS_UNAVAILABLE",
            "AI pharmacy tools are temporarily unavailable"
          );
        }

        // The same session is reused during
        // permitted Gemini API-key fallback.

        toolOptions = {
          toolDefinitions,
          toolSession,
        };
      }

      // ======================================================
      // STEP 9 - GENERATE GEMINI RESPONSE
      // ======================================================

      diagnosticStage = "gemini_generate";
      const generationStart = Date.now();
      logChatDiagnostic("generation_started", {
        role: ["Admin", "Pharmacist", "Customer"].includes(user?.role)
          ? user.role
          : "other",
        toolsEnabled: enablePharmacyTools,
        toolDefinitionCount: toolOptions.toolDefinitions?.length ?? 0,
      });

      const generated =
        await withDeadline(
          (generationSignal) =>
            keyManager.generate(
              input,
              {
                signal: generationSignal,
                ...toolOptions,
              }
            ),

          signal,

          generationTimeoutMs
        );

      logChatDiagnostic("generation_completed", {
        durationMs: Date.now() - generationStart,
      });
      diagnosticStage = "validate_generated_response";

      // ======================================================
      // STEP 10 - VALIDATE GENERATED RESPONSE
      // ======================================================

      if (
        typeof generated?.text !== "string" ||

        !generated.text.trim()
      ) {
        throw new ChatAiError(
          503,
          "AI_EMPTY_RESPONSE",
          "AI returned no usable answer"
        );
      }

      // ======================================================
      // STEP 11 - APPLY DETERMINISTIC MEDICAL SAFETY
      //
      // CRITICAL:
      //
      // This call was accidentally omitted in
      // the previous orchestrator replacement.
      //
      // It must run for Admin, Pharmacist and Customer,
      // even when pharmacy tools are disabled.
      //
      // It protects severe blood-pressure readings,
      // emergency symptoms, pregnancy/postpartum
      // and pediatric scenarios.
      //
      // Never save generated.text directly.
      // ======================================================

      diagnosticStage = "apply_medical_safety";
      let safeAssistantText =
        applyBloodPressureSafety({
          question: safeContent,

          generatedText:
            generated.text,

          history,
        });

      // ======================================================
      // STEP 12 - VALIDATE MEDICAL CITATIONS
      //
      // This must run AFTER medical safety correction,
      // because the final corrected response is what
      // will be saved.
      //
      // Citation IDs must come only from the current,
      // authenticated secure tool session.
      // ======================================================

      diagnosticStage = "validate_medical_citations";
      if (enablePharmacyTools) {

        const citationSession =
          toolOptions.toolSession;

        // Existing injected Jest mocks may not
        // expose the new citation getter.
        //
        // In that case, use an empty allowlist
        // rather than trusting model-generated IDs.

        const allowedCitationIds =
          typeof citationSession
            ?.getAllowedMedicalCitationIds ===
              "function"

            ? citationSession
                .getAllowedMedicalCitationIds()

            : [];

        safeAssistantText =
          validateMedicalCitations({
            text:
              safeAssistantText,

            allowedCitationIds,
          });
      }

      // ======================================================
      // STEP 13 - SAVE THE VALIDATED RESPONSE
      //
      // MongoDB service still enforces:
      // - Conversation ownership
      // - Active request lease
      // - Memory version
      // - Daily IST expiration
      //
      // Only the final safety-checked and
      // citation-checked response is saved.
      // ======================================================

      diagnosticStage = "complete_message_request";
      const saved =
        await chatService.completeMessageRequest({
          user,
          conversationId,
          clientRequestId,

          memoryVersion:
            request.memoryVersion,

          content:
            safeAssistantText,
        });

      logChatDiagnostic("completed", {
        elapsedMs: Date.now() - diagnosticStart,
      });

      // ======================================================
      // STEP 14 - RETURN PERSISTED MESSAGE
      // ======================================================

      return {
        status: 201,

        data: {
          conversationId,

          userMessage:
            saved.userMessage,

          assistantMessage:
            saved.assistantMessage,

          state: "completed",
        },
      };

    } catch (error) {
      logChatDiagnostic("failed", {
        stage: diagnosticStage,
        elapsedMs: Date.now() - diagnosticStart,
        ...diagnosticErrorDetails(error),
      });

      // ======================================================
      // STEP 15 - FAILURE RECOVERY
      //
      // Invalid citations must not reach MongoDB.
      // Medical safety errors must not save unsafe text.
      //
      // Release request lease and preserve safe error.
      // ======================================================

      try {
        await chatService.failMessageRequest({
          user,
          conversationId,
          clientRequestId,

          memoryVersion:
            request.memoryVersion,
        });
      } catch (cleanupError) {
        // Cleanup failure must not hide the original application error.
        logChatDiagnostic("request_cleanup_failed", {
          ...diagnosticErrorDetails(cleanupError),
        });
      }

      throw publicError(error);
    }
  }

  // ==========================================================
  // 7. PUBLIC ORCHESTRATOR INTERFACE
  // ==========================================================

  return {
    sendMessage,
  };
}

// ============================================================
// 8. MODULE EXPORTS
// ============================================================

module.exports = {
  createChatOrchestrator,
  ChatAiError,
  DEFAULT_GENERATION_TIMEOUT_MS,
};
