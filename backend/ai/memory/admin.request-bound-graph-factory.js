
"use strict";

// Phase 7.28.6C3D5
//
// Create request-bound LangGraph instances.
//
// The request-bound saver validates leases,
// stamps checkpoint metadata, and blocks
// unauthorized or stale checkpoint writes.

const {
  createAdminRequestBoundCheckpointer
} = require("./admin.request-bound-checkpointer");
const {
  loadAdminConversationHistory
} = require("./admin.conversation-history");

function fail(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function createAdminRequestBoundGraphFactory({
  checkpointer,
  conversationsCollection,
  messagesCollection,
  buildGraph
} = {}) {

  // =================================================
  // VALIDATE DEPENDENCIES
  // =================================================

  if (
    typeof checkpointer?.getTuple !== "function" ||
    typeof checkpointer?.put !== "function" ||
    typeof checkpointer?.putWrites !== "function" ||
    typeof checkpointer?.list !== "function" ||
    typeof conversationsCollection?.findOne !== "function" ||
    typeof messagesCollection?.findOne !== "function" ||
    typeof buildGraph !== "function"
  ) {
    throw fail(
      "ADMIN_BOUND_GRAPH_FACTORY_CONFIG_INVALID",
      500
    );
  }

  // =================================================
  // CONSTRUCT GRAPH FOR ONE VERIFIED REQUEST
  // =================================================

  return async function createBoundGraph({
    trustedAuthContext,
    conversationId,
    clientRequestId,
    leaseId,
    graphThreadId,
    memoryVersion
  } = {}) {

    // All fields originate from the trusted
    // Admin pipeline, not the frontend.

    const boundCheckpointer =
      createAdminRequestBoundCheckpointer({
        checkpointer,
        conversationsCollection,
        messagesCollection,
        trustedAuthContext,
        conversationId,
        clientRequestId,
        leaseId,
        graphThreadId,
        memoryVersion
      });

    // buildGraph is a trusted backend callback.
    // It must compile a LangGraph using the
    // provided request-bound checkpointer.

    const graph =
      await buildGraph({
        trustedAuthContext,
        graphThreadId,
        checkpointer: boundCheckpointer
      });

    if (typeof graph?.invoke !== "function") {
      throw fail(
        "ADMIN_BOUND_GRAPH_INVALID"
      );
    }

    // =================================================
    // ENFORCE SERVER-STORED THREAD ID
    //
    // Do not permit the caller to override
    // LangGraph's configurable.thread_id.
    // =================================================

    return Object.freeze({
      async invoke(input, options = {}) {

        if (
          !input ||
          typeof input.question !== "string" ||
          !input.question.trim()
        ) {
          throw fail(
            "ADMIN_BOUND_GRAPH_INPUT_INVALID",
            400
          );
        }

        // Load only canonical completed turns from this authenticated
        // Admin conversation. Older tool exchanges are never replayed.
        // MongoDB Collection.find() is present in production; the optional
        // fallback keeps legacy checkpointer-only unit mocks compatible.
        const hasMongoFind = typeof messagesCollection.find === "function";
        const conversationHistory = hasMongoFind
          ? await loadAdminConversationHistory({
              conversationsCollection,
              messagesCollection,
              trustedAuthContext,
              conversationId,
              clientRequestId,
              leaseId,
              graphThreadId,
              memoryVersion
            })
          : [];

        return graph.invoke(
          hasMongoFind ? { ...input, conversationHistory } : input,
          {
            configurable: {
              thread_id: graphThreadId
            },

            // Only forward the cancellation signal.

            ...(
              options?.signal
                ? { signal: options.signal }
                : {}
            )
          }
        );
      }
    });
  };
}

module.exports = {
  createAdminRequestBoundGraphFactory
};
