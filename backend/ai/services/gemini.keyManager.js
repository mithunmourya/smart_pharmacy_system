
"use strict";

// ==========================================
// PHASE 5 - STEP 17E
// GEMINI FIVE-KEY FALLBACK MANAGER
//
// Supports ordinary text generation and
// optional authenticated pharmacy tools.
//
// Never rotate keys after a tool execution.
// No direct database or Gemini API access.
// ==========================================

// =====================================================
// OPTIONAL GEMINI CHAIN DIAGNOSTICS
//
// Enable only for troubleshooting with:
// AI_GEMINI_CHAIN_DIAGNOSTICS=1
//
// Logs fixed stage names and bounded error identifiers.
// Never log prompts, tool arguments, responses, API keys,
// project identifiers, provider messages or stack traces.
// =====================================================

function safeDiagnosticToken(value) {
  return typeof value === "string" &&
    /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(value)
      ? value
      : "unknown";
}

function safeDiagnosticCode(error) {
  const candidates = [
    error?.code,
    error?.response?.data?.error?.status,
    error?.error?.status,
  ];

  for (const candidate of candidates) {
    const token = safeDiagnosticToken(candidate);
    if (token !== "unknown") {
      return token;
    }
  }

  return "unknown";
}

function safeDiagnosticStatus(error) {
  const candidates = [
    error?.status,
    error?.statusCode,
    error?.response?.status,
    error?.code,
  ];

  for (const candidate of candidates) {
    const value = typeof candidate === "string" &&
      /^[1-5][0-9]{2}$/.test(candidate)
        ? Number(candidate)
        : candidate;

    if (Number.isInteger(value) && value >= 100 && value <= 599) {
      return value;
    }
  }

  return null;
}

function logGeminiDiagnostic(component, event, details = {}) {
  if (process.env.AI_GEMINI_CHAIN_DIAGNOSTICS !== "1") {
    return;
  }

  // Diagnostic logging must never interrupt a request.
  try {
    console.warn(
      `[gemini-chain][${component}]`,
      JSON.stringify({ event, ...details })
    );
  } catch (_) {
    // Never change provider or tool execution behavior.
  }
}

class GeminiKeyManagerError extends Error {
  constructor(code, message, status) {
    super(message);

    this.name = "GeminiKeyManagerError";
    this.code = code;
    this.status = status;
  }
}

// ==========================================
// PROVIDER ERROR STATUS
// ==========================================

function httpStatus(error) {
  const value =
    error?.status ??
    error?.statusCode ??
    error?.response?.status;

  if (Number.isInteger(value)) {
    return value;
  }

  if (Number.isInteger(error?.code)) {
    return error.code;
  }

  return null;
}

// ==========================================
// CLASSIFY PROVIDER ERRORS
// ==========================================

function classify(error) {
  const status = httpStatus(error);

  const code = String(
    error?.code ?? ""
  ).toUpperCase();

  const reason = String(
    error?.reason ?? ""
  ).toLowerCase();

  if (
    error?.kind === "safety" ||
    code === "SAFETY_BLOCKED"
  ) {
    return "safety";
  }

  if (
    status === 429 ||
    code === "RESOURCE_EXHAUSTED"
  ) {
    return "quota";
  }

  if (
    status === 402 ||
    reason === "payment_required"
  ) {
    return "billing";
  }

  if (
    status === 401 ||
    status === 403 ||
    code === "UNAUTHENTICATED" ||
    code === "PERMISSION_DENIED"
  ) {
    return "credential";
  }

  if (
    [408, 500, 502, 503, 504].includes(status) ||
    ["UNAVAILABLE", "DEADLINE_EXCEEDED"]
      .includes(code)
  ) {
    return "temporary";
  }

  return "stop";
}

// ==========================================
// CREATE FIVE-KEY MANAGER
// ==========================================

function createGeminiKeyManager({
  credentials,
  generateText,

  now = () => Date.now(),

  rateLimitCooldownMs = 60_000,
  dailyCooldownMs =
    24 * 60 * 60 * 1000,

  outageCooldownMs = 10_000,

  maxAttempts = 5,
}) {
  if (
    !Array.isArray(credentials) ||
    !credentials.length ||
    credentials.length > 5 ||
    typeof generateText !== "function" ||
    !Number.isInteger(maxAttempts) ||
    maxAttempts < 1 ||
    maxAttempts > 5
  ) {
    throw new Error(
      "Invalid Gemini key manager configuration"
    );
  }

  // ========================================
  // SORT GEMINI CREDENTIALS
  // ========================================

  const sorted = [...credentials].sort(
    (a, b) => a.slot - b.slot
  );

  // Invalid individual keys.
  const disabledKeys = new Set();

  // Blocked Google Cloud projects.
  const blockedProjects = new Set();

  // Project-specific cooldowns.
  const cooldownUntil = new Map();

  const currentTime = () => now();

  // ========================================
  // PROJECT COOLDOWN
  // ========================================

  function setCooldown(
    projectId,
    durationMs
  ) {
    const until =
      currentTime() + durationMs;

    cooldownUntil.set(
      projectId,
      Math.max(
        until,
        cooldownUntil.get(projectId) || 0
      )
    );
  }

  // ========================================
  // SAFE KEY STATUS
  // ========================================

  function getStatus() {
    const time = currentTime();

    return sorted.map(
      ({ slot, projectId }) => ({
        slot,
        projectId,

        state:
          disabledKeys.has(slot)
            ? "disabled"
            : blockedProjects.has(projectId)
              ? "blocked"
              : (
                  cooldownUntil.get(projectId) || 0
                ) > time
                ? "cooldown"
                : "available",

        retryAt:
          (
            cooldownUntil.get(projectId) || 0
          ) > time
            ? cooldownUntil.get(projectId)
            : null,
      })
    );
  }

  // ========================================
  // GENERATE WITH FIVE-KEY FALLBACK
  //
  // PHASE 4:
  // generate(input, { signal })
  //
  // PHASE 5:
  // generate(input, {
  //   signal,
  //   toolDefinitions,
  //   toolSession
  // })
  // ========================================

  async function generate(
    input,
    {
      signal,
      toolDefinitions,
      toolSession,
    } = {}
  ) {

    // ======================================
    // 1. DETERMINE TOOL MODE
    // ======================================

    const toolsRequested =
      toolDefinitions !== undefined ||
      toolSession !== undefined;

    // Ordinary Phase 4 calls do not need
    // any tool definitions or tool session.

    if (toolsRequested) {

      // ====================================
      // 2. VALIDATE TOOL CONFIGURATION
      // ====================================

      if (
        !Array.isArray(toolDefinitions) ||
        toolDefinitions.length === 0 ||
        !toolSession ||
        typeof toolSession.runToolCalls !==
          "function" ||
        typeof toolSession.getUsedCount !==
          "function" ||
        typeof toolSession.getRemainingCount !==
          "function"
      ) {
        throw new GeminiKeyManagerError(
          "AI_TOOL_CONFIGURATION_INVALID",
          "Invalid AI tool configuration",
          503
        );
      }

      // ====================================
      // 3. BLOCK REUSED EXECUTED SESSIONS
      //
      // A new generation may not restart
      // with an already-used tool session.
      //
      // Within this generation, fallback
      // attempts can share the session
      // only before any tool has executed.
      // ====================================

      if (
        toolSession.getUsedCount() !== 0
      ) {
        logGeminiDiagnostic("key-manager", "used_session_rejected", {
          executedToolCalls: toolSession.getUsedCount(),
        });

        throw new GeminiKeyManagerError(
          "AI_TOOL_CHAIN_INTERRUPTED",
          "Tool-assisted AI generation failed",
          503
        );
      }
    }

    // ======================================
    // 4. FALLBACK ATTEMPT STATE
    // ======================================

    let attempts = 0;
    let sawQuota = false;
    let sawOtherFailure = false;

    for (const credential of sorted) {

      // ====================================
      // 5. CHECK CANCELLATION
      // ====================================

      if (signal?.aborted) {
        throw new GeminiKeyManagerError(
          "AI_REQUEST_CANCELLED",
          "AI request was cancelled",
          499
        );
      }

      const {
        slot,
        projectId,
        apiKey,
      } = credential;

      // ====================================
      // 6. SKIP UNAVAILABLE KEYS
      // ====================================

      if (
        disabledKeys.has(slot) ||
        blockedProjects.has(projectId) ||
        (
          cooldownUntil.get(projectId) || 0
        ) > currentTime()
      ) {
        continue;
      }

      if (attempts >= maxAttempts) {
        break;
      }

      attempts += 1;

      try {

        // ==================================
        // 7. INVOKE GEMINI ADAPTER
        //
        // Forward the same session to all
        // permitted fallback attempts.
        //
        // Do not include tool properties
        // during ordinary Phase 4 chat.
        // ==================================

        const text = await generateText({
          apiKey,
          projectId,
          slot,
          input,
          signal,

          ...(toolsRequested
            ? {
                toolDefinitions,
                toolSession,
              }
            : {}),
        });

        // ==================================
        // 8. CHECK CANCELLATION
        // ==================================

        if (signal?.aborted) {
          throw new GeminiKeyManagerError(
            "AI_REQUEST_CANCELLED",
            "AI request was cancelled",
            499
          );
        }

        // ==================================
        // 9. VALIDATE GENERATED TEXT
        // ==================================

        if (
          typeof text !== "string" ||
          !text.trim()
        ) {
          throw new GeminiKeyManagerError(
            "AI_EMPTY_RESPONSE",
            "Gemini returned no usable text",
            502
          );
        }

        // Preserve the Phase 4 return format.

        return {
          text: text.trim(),
          slot,
        };

      } catch (error) {

        // ==================================
        // 10. KNOWN MANAGER ERRORS
        //
        // Never rotate keys for errors
        // already generated by this manager.
        // ==================================

        if (
          error instanceof
          GeminiKeyManagerError
        ) {
          throw error;
        }

        // ==================================
        // 11. STOP ON CANCELLATION
        // ==================================

        if (signal?.aborted) {
          throw new GeminiKeyManagerError(
            "AI_REQUEST_CANCELLED",
            "AI request was cancelled",
            499
          );
        }

        // ==================================
        // 12. PREVENT TOOL REPLAY
        //
        // If any tool executed, never
        // retry this generation with
        // another Gemini API key.
        //
        // This check also protects the
        // fallback manager independently
        // of the Gemini adapter.
        // ==================================

        if (
          toolsRequested &&
          toolSession.getUsedCount() > 0
        ) {
          logGeminiDiagnostic("key-manager", "fallback_blocked_after_tool", {
            slot,
            executedToolCalls: toolSession.getUsedCount(),
            errorName: safeDiagnosticToken(error?.name),
            errorCode: safeDiagnosticCode(error),
            errorStatus: safeDiagnosticStatus(error),
          });

          throw new GeminiKeyManagerError(
            "AI_TOOL_CHAIN_INTERRUPTED",
            "Tool-assisted AI generation failed",
            503
          );
        }

        // ==================================
        // 13. CLASSIFY PROVIDER FAILURE
        // ==================================

        const type = classify(error);

        // ==================================
        // SAFETY: NO KEY ROTATION
        // ==================================

        if (type === "safety") {
          throw new GeminiKeyManagerError(
            "AI_RESPONSE_BLOCKED",
            "Gemini blocked this response",
            422
          );
        }

        // ==================================
        // INVALID REQUEST: STOP
        // ==================================

        if (type === "stop") {
          throw new GeminiKeyManagerError(
            "AI_PROVIDER_REJECTED",
            "Gemini rejected the request",
            502
          );
        }

        // ==================================
        // INVALID CREDENTIAL
        // ==================================

        if (type === "credential") {
          disabledKeys.add(slot);
          sawOtherFailure = true;
        }

        // ==================================
        // BILLING ISSUE
        // ==================================

        else if (type === "billing") {
          blockedProjects.add(projectId);
          sawOtherFailure = true;
        }

        // ==================================
        // QUOTA / RATE LIMIT
        // ==================================

        else if (type === "quota") {
          sawQuota = true;

          const retryAfter =
            error?.retryAfterMs;

          const daily =
            error?.quotaScope === "daily" ||
            error?.reason ===
              "quota_exceeded";

          const duration =
            Number.isSafeInteger(
              retryAfter
            ) &&
            retryAfter > 0
              ? retryAfter
              : daily
                ? dailyCooldownMs
                : rateLimitCooldownMs;

          setCooldown(
            projectId,
            duration
          );
        }

        // ==================================
        // TEMPORARY PROVIDER FAILURE
        // ==================================

        else if (
          type === "temporary"
        ) {
          sawOtherFailure = true;

          setCooldown(
            projectId,
            outageCooldownMs
          );
        }
      }
    }

    // ======================================
    // 14. ALL PROVIDERS UNAVAILABLE
    // ======================================

    if (
      sawQuota &&
      !sawOtherFailure
    ) {
      throw new GeminiKeyManagerError(
        "AI_QUOTA_UNAVAILABLE",
        "Gemini quota is currently unavailable",
        429
      );
    }

    throw new GeminiKeyManagerError(
      "AI_PROVIDERS_UNAVAILABLE",
      "No Gemini project is currently available",
      503
    );
  }

  // ========================================
  // PUBLIC INTERFACE
  // ========================================

  return {
    generate,
    getStatus,
  };
}

// ==========================================
// EXPORTS
// ==========================================

module.exports = {
  createGeminiKeyManager,
  GeminiKeyManagerError,
};
