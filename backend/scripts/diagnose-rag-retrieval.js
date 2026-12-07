
"use strict";

// Phase 6 - Read-only medical RAG retrieval diagnostic.
//
// Tests:
// 1. Real Gemini query embedding
// 2. MongoDB Atlas connection
// 3. Atlas vector search
// 4. Approved parent-document verification
//
// No database writes. No chat messages saved.
// Does not print API keys, tokens, or MongoDB URIs.

require("dotenv").config({ quiet: true });

const { performance } = require("node:perf_hooks");

const {
  createRagEmbeddingService,
} = require("../ai/rag/rag.embeddings");

const {
  createRagRetrievalService,
} = require("../ai/rag/rag.retrieval");

const {
  getRagMongoConnection,
} = require("../ai/rag/rag.mongodb");

const started = performance.now();

function seconds() {
  return (
    (performance.now() - started) / 1000
  ).toFixed(1);
}

function report(label) {
  console.log(`[${seconds()}s] ${label}`);
}

// Prevent the standalone diagnostic from hanging
// indefinitely if an external service never responds.

const watchdog = setTimeout(() => {
  report("RESULT: TIME LIMIT REACHED (65 seconds)");
  process.exit(2);
}, 65000);

async function main() {
  const embeddingService =
    createRagEmbeddingService();

  const connection =
    getRagMongoConnection();

  const retrieval =
    createRagRetrievalService({

      embedQuery: async (params) => {
        report("Starting Gemini query embedding");

        const result =
          await embeddingService.embedQuery(params);

        report(
          `Embedding OK (${result.dimensions} dimensions)`
        );

        return result;
      },

      getCollections: async () => {
        report("Opening MongoDB Atlas collections");

        const {
          chunks,
          documents,
        } = await connection.getCollections();

        report("Atlas collections ready");

        return {

          chunks: {
            aggregate(pipeline, options) {
              report("Starting Atlas vector search");

              const cursor =
                chunks.aggregate(pipeline, options);

              return {
                async toArray() {
                  const rows = await cursor.toArray();

                  report(
                    `Atlas vector search OK (${rows.length} candidates)`
                  );

                  return rows;
                },
              };
            },
          },

          documents: {
            find(filter, options) {
              report(
                "Checking approved parent documents"
              );

              const cursor =
                documents.find(filter, options);

              return {
                async toArray() {
                  const parents =
                    await cursor.toArray();

                  report(
                    `Parent lookup OK (${parents.length} documents)`
                  );

                  return parents;
                },
              };
            },
          },

        };
      },
    });

  const result =
    await retrieval.searchMedicalKnowledge({
      trustedAuthContext: {
        role: "Customer",
        userId: 1,
      },

query: "What are the common symptoms of high blood pressure?",
      limit: 3,
    });

  report(
    `RESULT: SUCCESS (${result.total} verified matches)`
  );

  for (const match of result.matches) {
    console.log("Similarity Score:", match.score);
console.log("Document Title:", match.citation.title);
  }
}

main()
  .then(() => {
    clearTimeout(watchdog);

    // Exit the standalone diagnostic after completion.
    // MongoDB client connections can keep Node.js open.
    process.exit(0);
  })
  .catch((error) => {
    clearTimeout(watchdog);

    report("RESULT: FAILURE");

    console.log(
      "Safe error code:",
      error?.code || "UNKNOWN"
    );

    process.exit(1);
  });
