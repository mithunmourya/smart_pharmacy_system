
"use strict";

// =====================================================
// GEMINI + LANGCHAIN ADAPTER
//
// Supports:
// - Text-only generation
// - Existing tool-assisted chatbot generation
// - Admin single-round reasoning
// - Admin multi-round reasoning
//
// Existing chatbot generation remains independent
// of the new Admin LangGraph workflow.
// =====================================================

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

class GeminiAdapterError extends Error {
  constructor(code, message, status, details = {}) {
    super(message);

    this.name = "GeminiAdapterError";
    this.code = code;
    this.status = status;

    Object.assign(this, details);
  }
}

// =====================================================
// CONSTANTS
// =====================================================

const MAX_TOOL_ROUNDS = 6;
const MAX_TOOL_CALLS = 6;
const MAX_TOOL_DEFINITIONS = 30;

// =====================================================
// CREATE REAL GEMINI MODEL
// =====================================================

async function createLangChainModel(options) {
  if (process.env.NODE_ENV === "test") {
    throw new GeminiAdapterError(
      "AI_TEST_PROVIDER_DISABLED",
      "Live Gemini requests are disabled during automated tests",
      503
    );
  }

  const { ChatGoogle } = await import(
    "@langchain/google/node"
  );

  return new ChatGoogle(options);
}

// =====================================================
// NORMALIZE INITIAL CONVERSATION MESSAGES
// =====================================================

function normalizeMessages(input) {
  const raw =
    typeof input === "string"
      ? [{ role: "user", content: input }]
      : Array.isArray(input)
        ? input
        : input?.messages;

  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > 22
  ) {
    throw new GeminiAdapterError(
      "AI_INVALID_INPUT",
      "Invalid AI conversation input",
      400
    );
  }

  const roleMap = {
    system: "system",
    user: "human",
    assistant: "ai",
  };

  const messages = raw.map((item) => {
    const role = item?.role;
    const content = item?.content;

    if (
      !Object.hasOwn(roleMap, role) ||
      typeof content !== "string" ||
      !content.trim() ||
      content.length > 20000
    ) {
      throw new GeminiAdapterError(
        "AI_INVALID_INPUT",
        "Invalid AI conversation input",
        400
      );
    }

    return [
      roleMap[role],
      content.trim(),
    ];
  });

  if (messages.at(-1)[0] !== "human") {
    throw new GeminiAdapterError(
      "AI_INVALID_INPUT",
      "AI input must end with a user message",
      400
    );
  }

  return messages;
}

// =====================================================
// PROVIDER SAFETY BLOCK DETECTION
// =====================================================

function isBlocked(response) {
  const meta =
    response?.response_metadata || {};

  const reason = String(
    meta.finish_reason ??
    meta.finishReason ??
    meta.blockReason ??
    meta.promptFeedback?.blockReason ??
    ""
  ).toUpperCase();

  return [
    "SAFETY",
    "RECITATION",
    "PROHIBITED_CONTENT",
    "BLOCKLIST",
    "SPII",
  ].includes(reason);
}

// =====================================================
// EXTRACT FINAL TEXT
// =====================================================

function extractText(response) {
  if (typeof response?.text === "string") {
    return response.text.trim();
  }

  if (typeof response?.content === "string") {
    return response.content.trim();
  }

  if (Array.isArray(response?.content)) {
    return response.content
      .filter(
        (part) =>
          part?.type === "text" &&
          typeof part.text === "string"
      )
      .map((part) => part.text)
      .join("\n")
      .trim();
  }

  return "";
}

// =====================================================
// PROVIDER ERROR NORMALIZATION
// =====================================================

function normalizeProviderError(error) {
  const source =
    error?.response?.data?.error ??
    error?.error ??
    error;

  const statusValue = [
    error?.status,
    error?.statusCode,
    error?.response?.status,
    source?.code,
    source?.statusCode,
  ].find(
    (value) =>
      Number.isInteger(value) ||
      (
        typeof value === "string" &&
        /^[1-5]\d\d$/.test(value)
      )
  );

  let status =
    statusValue == null
      ? null
      : Number(statusValue);

  const providerCode = String(
    (
      typeof source?.status === "string"
        ? source.status
        : null
    ) ??
    (
      typeof source?.code === "string"
        ? source.code
        : null
    ) ??
    (
      typeof error?.code === "string"
        ? error.code
        : null
    ) ??
    ""
  ).toUpperCase();

  const providerReason = String(
    source?.reason ??
    error?.reason ??
    ""
  ).toLowerCase();

  if ([
    "SAFETY",
    "RECITATION",
    "PROHIBITED_CONTENT",
    "BLOCKLIST",
    "SPII",
  ].includes(providerCode)) {
    return new GeminiAdapterError(
      "SAFETY_BLOCKED",
      "Gemini blocked the response",
      422,
      { kind: "safety" }
    );
  }

  const codeToStatus = {
    RATE_LIMIT_EXCEEDED: 429,
    QUOTA_EXCEEDED: 429,
    TOO_MANY_REQUESTS: 429,
    RESOURCE_EXHAUSTED: 429,
    AUTHENTICATION: 401,
    UNAUTHENTICATED: 401,
    PERMISSION_DENIED: 403,
    PAYMENT_REQUIRED: 402,
    INVALID_REQUEST: 400,
    SERVICE_UNAVAILABLE: 503,
    UNAVAILABLE: 503,
    API_ERROR: 500,
    DEADLINE_EXCEEDED: 504,
  };

  if (
    status === null &&
    Object.hasOwn(codeToStatus, providerCode)
  ) {
    status = codeToStatus[providerCode];
  }

  if (
    error?.name === "AbortError" ||
    error?.name === "TimeoutError" ||
    providerCode === "ETIMEDOUT"
  ) {
    status = 504;
  }

  if (status === null) {
    status = 502;
  }

  const details = Array.isArray(source?.details)
    ? source.details
    : [];

  const retryInfo = details.find(
    (detail) =>
      typeof detail?.["@type"] === "string" &&
      detail["@type"].endsWith("RetryInfo")
  );

  const seconds =
    /^([0-9]+(?:\.[0-9]+)?)s$/.exec(
      retryInfo?.retryDelay || ""
    );

  const retryAfterMs =
    Number.isSafeInteger(error?.retryAfterMs) &&
    error.retryAfterMs > 0
      ? error.retryAfterMs
      : seconds
        ? Math.ceil(
            Number(seconds[1]) * 1000
          )
        : undefined;

  return new GeminiAdapterError(
    providerCode ||
      (
        status === 504
          ? "DEADLINE_EXCEEDED"
          : "AI_PROVIDER_ERROR"
      ),

    "Gemini provider request failed",

    status,

    {
      ...(retryAfterMs
        ? { retryAfterMs }
        : {}),

      ...(
        providerCode === "QUOTA_EXCEEDED" ||
        providerReason === "quota_exceeded"
          ? {
              quotaScope: "daily",
              reason: "quota_exceeded",
            }
          : {}
      ),
    }
  );
}

// =====================================================
// LANGCHAIN TOOL MESSAGE FACTORY
// =====================================================

async function makeLangChainToolMessage({
  name,
  tool_call_id,
  content,
}) {
  const { ToolMessage } = await import(
    "@langchain/core/messages"
  );

  return new ToolMessage({
    name,
    tool_call_id,
    content,
  });
}

// =====================================================
// NORMALIZE AUTHORIZED TOOL DEFINITIONS
// =====================================================

function normalizeToolDefinitions(definitions) {
  if (
    !Array.isArray(definitions) ||
    definitions.length < 1 ||
    definitions.length > MAX_TOOL_DEFINITIONS
  ) {
    throw new GeminiAdapterError(
      "AI_TOOL_CONFIGURATION_INVALID",
      "Invalid Gemini tool configuration",
      400
    );
  }

  const seen = new Set();

  return definitions.map((definition) => {
    const name = definition?.name;

    if (
      typeof name !== "string" ||
      !/^[a-z][a-z0-9_]*$/.test(name) ||
      seen.has(name) ||
      typeof definition.description !== "string" ||
      !definition.description.trim() ||
      definition.parameters?.type !== "object" ||
      !definition.parameters.properties ||
      typeof definition.parameters.properties !== "object" ||
      Array.isArray(
        definition.parameters.properties
      )
    ) {
      throw new GeminiAdapterError(
        "AI_TOOL_CONFIGURATION_INVALID",
        "Invalid Gemini tool configuration",
        400
      );
    }

    seen.add(name);

    return {
      type: "function",

      function: {
        name,

        description: definition.description,

        parameters: definition.parameters,
      },
    };
  });
}

// =====================================================
// CANCELLATION
// =====================================================

function cancelled() {
  return new GeminiAdapterError(
    "AI_REQUEST_CANCELLED",
    "AI request was cancelled",
    499
  );
}

// =====================================================
// INVALID ADMIN TOOL EXCHANGE
// =====================================================

function invalidExchange() {
  return new GeminiAdapterError(
    "AI_TOOL_EXCHANGE_INVALID",
    "Invalid previous AI tool exchange",
    400
  );
}

// =====================================================
// VALIDATE PREVIOUS TOOL EXCHANGES
//
// Exchanges originate from the internal Admin graph.
// Never accept exchanges directly from an HTTP request.
// =====================================================

function validateExchanges(exchanges) {
  if (
    !Array.isArray(exchanges) ||
    exchanges.length > MAX_TOOL_ROUNDS
  ) {
    throw invalidExchange();
  }

  const seenIds = new Set();

  let totalCalls = 0;

  for (const exchange of exchanges) {
    const assistantMessage =
      exchange?.assistantMessage;

    const calls =
      assistantMessage?.tool_calls;

    const results =
      exchange?.toolResults;

    if (
      !assistantMessage ||
      typeof assistantMessage !== "object" ||
      Array.isArray(assistantMessage) ||
      !Array.isArray(calls) ||
      calls.length === 0 ||
      !Array.isArray(results) ||
      results.length !== calls.length
    ) {
      throw invalidExchange();
    }

    totalCalls += calls.length;

    if (totalCalls > MAX_TOOL_CALLS) {
      throw invalidExchange();
    }

    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i];

      const result = results[i];

      if (
        !call ||
        typeof call.id !== "string" ||
        !call.id.trim() ||
        typeof call.name !== "string" ||
        seenIds.has(call.id) ||
        !result ||
        result.tool_call_id !== call.id ||
        result.name !== call.name ||
        typeof result.content !== "string" ||
        !result.content.trim()
      ) {
        throw invalidExchange();
      }

      seenIds.add(call.id);
    }
  }

  return exchanges;
}

// =====================================================
// CREATE GEMINI ADAPTER
// =====================================================

function createGeminiAdapter({
  modelName =
    process.env.GEMINI_MODEL ||
    "gemini-2.5-flash",

  createModel = createLangChainModel,

  makeToolMessage = makeLangChainToolMessage,

  timeoutMs = 15000,
} = {}) {
  if (
    typeof modelName !== "string" ||
    !modelName.trim() ||
    typeof createModel !== "function" ||
    typeof makeToolMessage !== "function" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 120000
  ) {
    throw new Error(
      "Invalid Gemini adapter configuration"
    );
  }

  // ===================================================
  // EXISTING CHATBOT GENERATION
  //
  // Used by the existing chatbot runtime and key manager.
  // ===================================================

  async function generateText({
    apiKey,
    input,
    signal,
    toolDefinitions,
    toolSession,
  } = {}) {
    if (
      typeof apiKey !== "string" ||
      !apiKey.trim()
    ) {
      throw new GeminiAdapterError(
        "AI_CONFIGURATION_ERROR",
        "Gemini API key is not configured",
        503
      );
    }

    const messages = normalizeMessages(input);

    if (signal?.aborted) {
      throw cancelled();
    }

    const toolsRequested =
      toolDefinitions !== undefined ||
      toolSession !== undefined;

    let boundTools = null;

    if (toolsRequested) {
      if (
        !toolSession ||
        typeof toolSession.runToolCalls !== "function" ||
        typeof toolSession.getUsedCount !== "function" ||
        typeof toolSession.getRemainingCount !== "function"
      ) {
        throw new GeminiAdapterError(
          "AI_TOOL_CONFIGURATION_INVALID",
          "Invalid Gemini tool configuration",
          400
        );
      }

      boundTools =
        normalizeToolDefinitions(toolDefinitions);
    }

    let toolsWereExecuted = false;
    let diagnosticStage = "create_model";
    let diagnosticRound = 0;

    try {
      const model = await createModel({
        apiKey,

        model: modelName,

        maxRetries: 0,

        maxOutputTokens: 1024,
      });

      if (
        !model ||
        typeof model.invoke !== "function"
      ) {
        throw new GeminiAdapterError(
          "AI_INVALID_MODEL",
          "Invalid Gemini model",
          400
        );
      }

      let runnable = model;

      diagnosticStage = "bind_tools";
      if (toolsRequested) {
        if (
          typeof model.bindTools !== "function"
        ) {
          throw new GeminiAdapterError(
            "AI_TOOL_BINDING_UNAVAILABLE",
            "Gemini tool binding is unavailable",
            400
          );
        }

        runnable = model.bindTools(boundTools);

        if (
          !runnable ||
          typeof runnable.invoke !== "function"
        ) {
          throw new GeminiAdapterError(
            "AI_TOOL_BINDING_UNAVAILABLE",
            "Gemini tool binding is unavailable",
            400
          );
        }
      }

      const conversation = [...messages];

      const invokeOptions = {
        timeout: timeoutMs,

        ...(signal ? { signal } : {}),
      };

      for (
        let round = 0;
        round <= MAX_TOOL_ROUNDS;
        round += 1
      ) {
        if (signal?.aborted) {
          throw cancelled();
        }

        diagnosticRound = round + 1;
        diagnosticStage = "invoke_model";

        if (toolsRequested) {
          logGeminiDiagnostic("adapter", "round_started", {
            round: diagnosticRound,
            afterCompletedToolBatch: toolsWereExecuted,
          });
        }

        const response =
          await runnable.invoke(
            [...conversation],
            invokeOptions
          );

        diagnosticStage = "inspect_model_response";

        if (signal?.aborted) {
          throw cancelled();
        }

        if (isBlocked(response)) {
          throw new GeminiAdapterError(
            "SAFETY_BLOCKED",
            "Gemini blocked the response",
            422,
            { kind: "safety" }
          );
        }

        if (
          Array.isArray(
            response?.invalid_tool_calls
          ) &&
          response.invalid_tool_calls.length > 0
        ) {
          throw new GeminiAdapterError(
            "AI_TOOL_CALL_INVALID",
            "Gemini returned an invalid tool call",
            400
          );
        }

        const calls =
          Array.isArray(response?.tool_calls)
            ? response.tool_calls
            : [];

        if (calls.length === 0) {
          diagnosticStage = "extract_final_answer";
          const text = extractText(response);

          if (!text) {
            throw new GeminiAdapterError(
              "AI_EMPTY_RESPONSE",
              "Gemini returned no usable text",
              502
            );
          }

          return text;
        }

        if (!toolsRequested) {
          throw new GeminiAdapterError(
            "AI_UNEXPECTED_TOOL_CALL",
            "AI tools are unavailable in Phase 4",
            502
          );
        }

        if (round === MAX_TOOL_ROUNDS) {
          throw new GeminiAdapterError(
            "AI_TOOL_ROUND_LIMIT",
            "Gemini tool round limit reached",
            400
          );
        }

        // Preserve original Gemini AIMessage.

        conversation.push(response);

        let toolResults;
        diagnosticStage = "execute_tool_batch";

        try {
          toolResults =
            await toolSession.runToolCalls(
              calls,
              { signal }
            );

        } catch (_) {
          if (signal?.aborted) {
            throw cancelled();
          }

          throw new GeminiAdapterError(
            "AI_TOOL_EXECUTION_FAILED",
            "AI tool execution failed",
            400
          );
        }

        toolsWereExecuted = true;

        if (signal?.aborted) {
          throw cancelled();
        }

        if (
          !Array.isArray(toolResults) ||
          toolResults.length !== calls.length
        ) {
          throw new GeminiAdapterError(
            "AI_TOOL_EXECUTION_FAILED",
            "AI tool execution failed",
            400
          );
        }

        diagnosticStage = "build_tool_messages";

        for (const result of toolResults) {
          const toolMessage =
            await makeToolMessage(result);

          if (signal?.aborted) {
            throw cancelled();
          }

          conversation.push(toolMessage);
        }
      }

      throw new GeminiAdapterError(
        "AI_TOOL_ROUND_LIMIT",
        "Gemini tool round limit reached",
        400
      );

    } catch (error) {
      if (toolsRequested) {
        logGeminiDiagnostic("adapter", "chain_failed", {
          stage: diagnosticStage,
          round: diagnosticRound,
          completedToolBatch: toolsWereExecuted,
          errorName: safeDiagnosticToken(error?.name),
          errorCode: safeDiagnosticCode(error),
          errorStatus: safeDiagnosticStatus(error),
          cancelled: Boolean(signal?.aborted),
        });
      }

      if (signal?.aborted) {
        throw cancelled();
      }

      if (error instanceof GeminiAdapterError) {
        if (
          error.code === "SAFETY_BLOCKED" ||
          error.code === "AI_REQUEST_CANCELLED"
        ) {
          throw error;
        }

        if (
          toolsWereExecuted &&
          error.status >= 500
        ) {
          throw new GeminiAdapterError(
            "AI_TOOL_CHAIN_INTERRUPTED",
            "Tool-assisted AI generation failed",
            400
          );
        }

        throw error;
      }

      if (
        toolsWereExecuted ||
        (
          toolsRequested &&
          toolSession.getUsedCount() > 0
        )
      ) {
        throw new GeminiAdapterError(
          "AI_TOOL_CHAIN_INTERRUPTED",
          "Tool-assisted AI generation failed",
          400
        );
      }

      throw normalizeProviderError(error);
    }
  }

  // ===================================================
  // ADMIN SINGLE-ROUND REASONING
  //
  // The graph supplies previous exchanges.
  // The adapter reconstructs the provider transcript.
  //
  // This method invokes Gemini exactly once.
  // Tool execution remains outside the adapter.
  // ===================================================

  async function reasonOnce({
    model,
    input,
    toolDefinitions,
    exchanges = [],
    signal,
  } = {}) {
    if (signal?.aborted) {
      throw cancelled();
    }

    if (
      !model ||
      typeof model.invoke !== "function" ||
      typeof model.bindTools !== "function"
    ) {
      throw new GeminiAdapterError(
        "AI_INVALID_MODEL",
        "Invalid Gemini reasoning model",
        400
      );
    }

    const messages =
      normalizeMessages(input);

    const boundTools =
      normalizeToolDefinitions(toolDefinitions);

    const previousExchanges =
      validateExchanges(exchanges);

    try {
      const conversation = [...messages];

      // ===============================================
      // RECONSTRUCT PREVIOUS TOOL EXCHANGES
      //
      // Correct LangChain sequence:
      //
      // SystemMessage
      // HumanMessage
      // AIMessage containing tool_calls
      // ToolMessage containing matching result
      // Additional AIMessage / ToolMessage pairs
      // ===============================================

      for (const exchange of previousExchanges) {
        if (signal?.aborted) {
          throw cancelled();
        }

        // Retain original AIMessage and metadata.
        // Never reconstruct it from text alone.

        conversation.push(
          exchange.assistantMessage
        );

        for (const result of exchange.toolResults) {
          const toolMessage =
            await makeToolMessage({
              name: result.name,

              tool_call_id: result.tool_call_id,

              content: result.content,
            });

          if (signal?.aborted) {
            throw cancelled();
          }

          conversation.push(toolMessage);
        }
      }

      // ===============================================
      // BIND AUTHORIZED TOOLS
      // ===============================================

      const runnable =
        model.bindTools(boundTools);

      if (
        !runnable ||
        typeof runnable.invoke !== "function"
      ) {
        throw new GeminiAdapterError(
          "AI_TOOL_BINDING_UNAVAILABLE",
          "Gemini tool binding is unavailable",
          400
        );
      }

      if (signal?.aborted) {
        throw cancelled();
      }

      // ===============================================
      // INVOKE EXACTLY ONE REASONING ROUND
      // ===============================================

      const response =
        await runnable.invoke(
          [...conversation],

          {
            timeout: timeoutMs,

            ...(signal ? { signal } : {}),
          }
        );

      if (signal?.aborted) {
        throw cancelled();
      }

      if (
        !response ||
        typeof response !== "object" ||
        Array.isArray(response)
      ) {
        throw new GeminiAdapterError(
          "AI_TOOL_RESPONSE_INVALID",
          "Gemini returned an invalid response",
          502
        );
      }

      if (isBlocked(response)) {
        throw new GeminiAdapterError(
          "SAFETY_BLOCKED",
          "Gemini blocked the response",
          422,
          { kind: "safety" }
        );
      }

      if (
        response.invalid_tool_calls != null &&
        (
          !Array.isArray(
            response.invalid_tool_calls
          ) ||
          response.invalid_tool_calls.length > 0
        )
      ) {
        throw new GeminiAdapterError(
          "AI_TOOL_CALL_INVALID",
          "Gemini returned an invalid tool call",
          400
        );
      }

      if (
        response.tool_calls !== undefined &&
        !Array.isArray(response.tool_calls)
      ) {
        throw new GeminiAdapterError(
          "AI_TOOL_RESPONSE_INVALID",
          "Gemini returned invalid tool calls",
          502
        );
      }

      const calls =
        response.tool_calls ?? [];

      // ===============================================
      // GEMINI REQUESTS MORE TOOL DATA
      // ===============================================

      if (calls.length > 0) {
        return {
          type: "tool_calls",

          toolCalls: calls,

          assistantMessage: response,
        };
      }

      // ===============================================
      // GEMINI RETURNS FINAL ANSWER
      // ===============================================

      const text = extractText(response);

      if (!text) {
        throw new GeminiAdapterError(
          "AI_EMPTY_RESPONSE",
          "Gemini returned no usable text",
          502
        );
      }

      return {
        type: "answer",

        answer: text,
      };

    } catch (error) {
      if (signal?.aborted) {
        throw cancelled();
      }

      if (error instanceof GeminiAdapterError) {
        throw error;
      }

      throw normalizeProviderError(error);
    }
  }

  // ===================================================
  // ADAPTER PUBLIC INTERFACE
  // ===================================================

  return {
    generateText,

    reasonOnce,
  };
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  createGeminiAdapter,

  GeminiAdapterError,
};
