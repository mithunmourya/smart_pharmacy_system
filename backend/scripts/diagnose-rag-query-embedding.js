
"use strict";

// Phase 6 - Read-only Gemini query embedding diagnostic.
// Does not connect to MongoDB or modify pharmacy records.
// Does not print API keys or sensitive provider errors.

require("dotenv").config({ quiet: true });

const { performance } = require("node:perf_hooks");

const {
  createRagEmbeddingService,
} = require("../ai/rag/rag.embeddings");

async function main() {
  const hasKey =
    typeof process.env.RAG_GEMINI_API_KEY === "string" &&
    process.env.RAG_GEMINI_API_KEY.trim().length >= 8;

  console.log("RAG_GEMINI_API_KEY configured:", hasKey);

  if (!hasKey) {
    process.exitCode = 1;
    return;
  }

  const controller = new AbortController();

  const watchdog = setTimeout(
    () => controller.abort(),
    35000
  );

  const start = performance.now();

  try {
    const embeddingService =
      createRagEmbeddingService();

    console.log(
      "Testing one real asthma query embedding..."
    );

    const result = await embeddingService.embedQuery({
      query: "What are the common symptoms of asthma?",
      signal: controller.signal,
    });

    console.log("RESULT: SUCCESS");

    console.log(
      "Elapsed ms:",
      Math.round(performance.now() - start)
    );

    console.log("Model:", result.model);
    console.log("Dimensions:", result.dimensions);
    console.log("Task type:", result.taskType);
  } catch (error) {
    console.log("RESULT: FAILURE");

    console.log(
      "Elapsed ms:",
      Math.round(performance.now() - start)
    );

    console.log(
      "Safe error code:",
      error?.code || "UNKNOWN"
    );

    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
  }
}

main().catch(() => {
  console.log("RESULT: UNEXPECTED FAILURE");
  process.exitCode = 1;
});
