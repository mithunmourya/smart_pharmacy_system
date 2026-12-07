
"use strict";

// Read-only Admin Gemini diagnostic.
// Tests five API-key slots independently.
// Does not execute pharmacy tools or modify MongoDB.

require("dotenv").config({ quiet: true });

const { loadGeminiCredentials } =
  require("../ai/config/geminiKeys");

const { DEFAULT_GEMINI_MODEL } =
  require("../ai/services/gemini.runtime");

const { createGeminiAdapter } =
  require("../ai/services/gemini.adapter");

const { createAdminGeminiReasoner } =
  require("../ai/agents/admin.gemini-reasoning");

const { getToolDefinitionsForRole } =
  require("../ai/tools/tool.registry");

function safeCode(error) {
  const value = String(
    error?.code ?? error?.name ?? "UNKNOWN"
  );

  return /^[A-Za-z0-9_]{1,60}$/.test(value)
    ? value
    : "UNKNOWN";
}

function safeStatus(error) {
  const value = Number(
    error?.status ?? error?.statusCode
  );

  return Number.isInteger(value) &&
    value >= 400 &&
    value <= 599
    ? value
    : "UNKNOWN";
}

async function main() {
  const credentials = loadGeminiCredentials(process.env);

  const modelName =
    process.env.GEMINI_MODEL?.trim() ||
    DEFAULT_GEMINI_MODEL;

  const toolDefinitions =
    getToolDefinitionsForRole("Admin");

  if (!Array.isArray(credentials) ||
      credentials.length !== 5) {
    throw new Error("Expected five credential slots");
  }

  if (!Array.isArray(toolDefinitions) ||
      toolDefinitions.length === 0) {
    throw new Error("Admin tool definitions missing");
  }

  console.log(
    "Admin Gemini first-round diagnostic"
  );

  console.log(
    `Tool definitions loaded: ${toolDefinitions.length}`
  );

  console.log(
    "No tool execution or database writes will occur."
  );

  const { ChatGoogle } =
    await import("@langchain/google/node");

  const adapter = createGeminiAdapter({
    timeoutMs: 15000
  });

  for (let index = 0;
       index < credentials.length;
       index += 1) {

    try {
      const model = new ChatGoogle({
        apiKey: credentials[index].apiKey,
        model: modelName,
        maxRetries: 0,
        maxOutputTokens: 1024
      });

      const reasoner = createAdminGeminiReasoner({
        model,
        adapter
      });

      const decision = await reasoner({
        question: "What is the most recent sale?",
        toolDefinitions,
        exchanges: []
      });

      const kind =
        decision?.type === "tool_calls"
          ? "tool_calls"
          : decision?.type === "answer"
            ? "answer"
            : "unexpected";

      console.log(
        `Slot ${index + 1}: SUCCESS; decision=${kind}`
      );

    } catch (error) {
      console.log(
        `Slot ${index + 1}: FAILED; ` +
        `status=${safeStatus(error)}; ` +
        `code=${safeCode(error)}`
      );
    }
  }
}

main().catch((error) => {
  console.error(
    `Diagnostic setup failed; code=${safeCode(error)}`
  );

  process.exitCode = 1;
});
