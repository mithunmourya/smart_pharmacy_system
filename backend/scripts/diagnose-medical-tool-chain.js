
"use strict";

// Phase 6 - Read-only Gemini + medical RAG timing diagnostic.
// One live AI request; no chat messages or database records are written.
// Does not log API keys, prompts, answer text or retrieved passages.

require("dotenv").config({ quiet: true });

const { performance } = require("node:perf_hooks");

const {
  createGeminiRuntime,
} = require("../ai/services/gemini.runtime");

const {
  createGeminiAdapter,
} = require("../ai/services/gemini.adapter");

const {
  createToolCallSession,
} = require("../ai/services/chat.tool-execution");

const {
  getToolDefinitionsForRole,
  executeRegisteredTool,
} = require("../ai/tools/tool.registry");

const {
  getRoleSystemPrompt,
} = require("../ai/prompts/chat.prompts");

const TOOL = "search_verified_medical_knowledge";

const started = performance.now();

const stopwatch = () =>
  ((performance.now() - started) / 1000).toFixed(1);

const log = (text) =>
  console.log(`[${stopwatch()}s] ${text}`);

function safeCode(error) {
  const value = String(
    error?.code || error?.name || "UNKNOWN"
  );

  return /^[A-Za-z0-9_]{1,50}$/.test(value)
    ? value
    : "UNKNOWN";
}

let modelInvocations = 0;
let modelCreations = 0;
let medicalCalls = 0;

const validCitationIds = new Set();

const controller = new AbortController();

const abortTimer = setTimeout(() => {
  log("Diagnostic deadline reached: cancelling request");
  controller.abort();
}, 95000);

// Hard stop if an external SDK ignores cancellation.
const hardStop = setTimeout(() => {
  log("RESULT: HARD TIME LIMIT (105s)");
  process.exit(2);
}, 105000);

// ==================================================
// TIMED GEMINI INVOCATION
// ==================================================

function safeErrorMessage(error) {
  let message = String(error?.message || "No message");

  // Remove configured secrets before logging.
  for (const [name, value] of Object.entries(process.env)) {
    if (
      /(KEY|TOKEN|SECRET|PASSWORD|URI)/i.test(name) &&
      typeof value === "string" &&
      value.length >= 6
    ) {
      message = message.split(value).join("[REDACTED]");
    }
  }

  return message
    .replace(/AIza[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(/https?:\/\/\S+/g, "[URL_REDACTED]")
    .replace(/[A-Za-z0-9_-]{40,}/g, "[REDACTED]")
    .replace(/[\r\n]+/g, " ")
    .slice(0, 180);
}

function safeCauseCode(error) {
  const code =
    error?.cause?.code ??
    error?.cause?.cause?.code ??
    "NONE";

  const value = String(code);

  return /^[A-Za-z0-9_]{1,60}$/.test(value)
    ? value
    : "UNKNOWN";
}

async function timedInvoke(
  runnable,
  messages,
  options
) {
  const count = ++modelInvocations;

  log(`Gemini invocation #${count} started`);

  try {
    const answer = await runnable.invoke(
      messages,
      options
    );

    const toolCount =
      Array.isArray(answer?.tool_calls)
        ? answer.tool_calls.length
        : 0;

    log(
      `Gemini invocation #${count} completed; ` +
      `tool calls=${toolCount}`
    );

    return answer;

  } catch (error) {
    log(
      `Gemini invocation #${count} failed; ` +
      `code=${safeCode(error)}`
    );

    log(
      `Error message: ${safeErrorMessage(error)}`
    );

    log(
      `Underlying cause: ${safeCode(error?.cause)}`
    );

    log(
      `Underlying code: ${safeCauseCode(error)}`
    );

    throw error;
  }
}

// ==================================================
// MAIN DIAGNOSTIC
// ==================================================

async function main() {
  const customerTools =
    getToolDefinitionsForRole("Customer");

  if (
    !customerTools.some(
      (definition) => definition.name === TOOL
    )
  ) {
    log("RESULT: MEDICAL TOOL NOT REGISTERED FOR CUSTOMER");
    process.exitCode = 1;
    return;
  }

  // This identity is used only by the standalone
  // diagnostic to retrieve public medical references.
  // It is not an HTTP login or a real customer session.

  const trustedAuthContext = Object.freeze({
    role: "Customer",
    userId: 1,
  });

  // ==================================================
  // SECURE TOOL SESSION WITH TIMING
  // ==================================================

  const session = createToolCallSession({
    trustedAuthContext,

    executeRegistered: async (args) => {
      // This diagnostic must not execute any
      // purchase or private pharmacy tools.

      if (args.toolName !== TOOL) {
        throw new Error("Unexpected diagnostic tool");
      }

      medicalCalls += 1;

      log(
        `Medical retrieval #${medicalCalls} started`
      );

      try {
        const result =
          await executeRegisteredTool(args);

        for (const match of result?.matches || []) {
          const id = match?.citation?.citationId;

          if (typeof id === "string") {
            validCitationIds.add(id);
          }
        }

        log(
          `Medical retrieval #${medicalCalls} completed; ` +
          `matches=${result?.count ?? "unknown"}`
        );

        return result;

      } catch (error) {
        log(
          `Medical retrieval #${medicalCalls} failed; ` +
          `code=${safeCode(error)}`
        );

        throw error;
      }
    },
  });

  const timedSession = {
    getUsedCount: () =>
      session.getUsedCount(),

    getRemainingCount: () =>
      session.getRemainingCount(),

    runToolCalls: async (calls, options) => {
      const names = Array.isArray(calls)
        ? calls.map((call) => call?.name)
        : [];

      if (
        !Array.isArray(calls) ||
        names.some((name) => name !== TOOL)
      ) {
        throw new Error(
          "Nonmedical tool requested in diagnostic"
        );
      }

      log(
        `Tool batch received; calls=${calls.length}`
      );

      return session.runToolCalls(
        calls,
        options
      );
    },
  };

  // ==================================================
  // REAL GEMINI RUNTIME WITH TIMING WRAPPERS
  // ==================================================

  const runtime = createGeminiRuntime({
    adapterFactory: (options) =>
      createGeminiAdapter({
        ...options,

        createModel: async (modelOptions) => {
          modelCreations += 1;

          log(
            `Gemini model attempt #${modelCreations} created`
          );

          const { ChatGoogle } =
            await import("@langchain/google/node");

          const model = new ChatGoogle(
            modelOptions
          );

          return {
            invoke: (messages, invokeOptions) =>
              timedInvoke(
                model,
                messages,
                invokeOptions
              ),

            bindTools(definitions) {
              const bound =
                model.bindTools(definitions);

              return {
                invoke: (messages, invokeOptions) =>
                  timedInvoke(
                    bound,
                    messages,
                    invokeOptions
                  ),
              };
            },
          };
        },
      }),
  });

  log(
    "Starting real Gemini + medical-tool diagnostic"
  );

  const generated = await runtime.generate(
    [
      {
        role: "system",
        content:
          getRoleSystemPrompt("Customer"),
      },
      {
        role: "user",
        content:
          "What are the common symptoms of asthma? " +
          "Use verified medical sources.",
      },
    ],
    {
      signal: controller.signal,

      toolDefinitions:
        customerTools,

      toolSession:
        timedSession,
    }
  );

  const cited = [...validCitationIds].filter(
    (id) =>
      generated.text.includes(`[${id}]`)
  );

  log(
    `RESULT: SUCCESS; ` +
    `model invocations=${modelInvocations}; ` +
    `medical calls=${medicalCalls}`
  );

  log(
    `Approved citations returned=${validCitationIds.size}; ` +
    `cited in answer=${cited.length}`
  );

  if (medicalCalls === 0) {
    log(
      "NOTE: Gemini answered without medical retrieval"
    );
  }
}

// ==================================================
// FINISH SAFELY
// ==================================================

main()
  .catch((error) => {
    log(
      `RESULT: FAILURE; safe code=${safeCode(error)}`
    );

    log(
      `Model invocations=${modelInvocations}; ` +
      `medical calls=${medicalCalls}`
    );

    process.exitCode = 1;
  })
  .finally(() => {
    clearTimeout(abortTimer);
    clearTimeout(hardStop);

    // Exit the standalone diagnostic even if
    // MongoDB has persistent connections.

    process.exit(process.exitCode || 0);
  });
