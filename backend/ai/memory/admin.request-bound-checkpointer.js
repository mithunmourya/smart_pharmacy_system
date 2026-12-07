
"use strict";

// Phase 7.28.6C3D3 — Bind LangGraph checkpoint metadata
// to an authenticated Admin request.
//
// Read-only recovery assessment is NOT execution permission.
// This service never calls graph.resume().

const { ObjectId } = require("mongodb");

const {
  validateTrustedAdmin
} = require("../agents/admin.agent");

const HEX = /^[0-9a-f]{24}$/i;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const BINDING_KEY = "adminRequestBinding";

function fail(code, status = 503) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function createAdminRequestBoundCheckpointer({
  checkpointer,
  conversationsCollection,
  messagesCollection,
  trustedAuthContext,
  conversationId,
  clientRequestId,
  leaseId,
  graphThreadId,
  memoryVersion,
  now = () => new Date()
} = {}) {

  if (
    typeof checkpointer?.getTuple !== "function" ||
    typeof checkpointer?.put !== "function" ||
    typeof checkpointer?.putWrites !== "function" ||
    typeof checkpointer?.list !== "function" ||
    typeof conversationsCollection?.findOne !== "function" ||
    typeof messagesCollection?.findOne !== "function" ||
    typeof now !== "function"
  ) {
    throw fail(
      "ADMIN_CHECKPOINT_BINDING_CONFIG_INVALID",
      500
    );
  }

  const auth =
    validateTrustedAdmin(trustedAuthContext);

  if (
    typeof conversationId !== "string" ||
    !HEX.test(conversationId) ||
    !UUID.test(clientRequestId ?? "") ||
    !UUID.test(leaseId ?? "") ||
    !UUID.test(graphThreadId ?? "") ||
    !Number.isSafeInteger(memoryVersion) ||
    memoryVersion < 0
  ) {
    throw fail(
      "ADMIN_CHECKPOINT_BINDING_TOKEN_INVALID",
      400
    );
  }

  const conversationObjectId =
    new ObjectId(conversationId);

  const binding = Object.freeze({
    clientRequestId,
    leaseId,
    graphThreadId,
    memoryVersion
  });

  // ===================================================
  // ENFORCE AUTHORITATIVE THREAD
  // ===================================================

  function checkThread(config) {
    if (
      !config ||
      typeof config !== "object" ||
      config.configurable?.thread_id !== graphThreadId
    ) {
      throw fail(
        "ADMIN_CHECKPOINT_THREAD_MISMATCH",
        409
      );
    }
  }

  // ===================================================
  // VERIFY CONVERSATION AND CURRENT LEASE
  //
  // Expired leases may be inspected, but they cannot
  // write new checkpoint data.
  // ===================================================

  async function checkLease(requireLive) {
    const timestamp = now();

    if (
      !(timestamp instanceof Date) ||
      !Number.isFinite(timestamp.getTime())
    ) {
      throw fail(
        "ADMIN_REQUEST_CLOCK_INVALID",
        500
      );
    }

    let conversation;

    try {
      conversation =
        await conversationsCollection.findOne({
          _id: conversationObjectId,
          userId: auth.userId,
          role: "Admin",
          kind: "admin",
          status: "active"
        });
    } catch (_) {
      throw fail(
        "ADMIN_CHECKPOINT_BINDING_READ_FAILED"
      );
    }

    if (!conversation) {
      throw fail(
        "ADMIN_CONVERSATION_NOT_FOUND",
        404
      );
    }

    const current =
      conversation.activeRequest;

    if (
      conversation.graphThreadId !== graphThreadId ||
      conversation.memoryVersion !== memoryVersion ||
      !current ||
      current.clientRequestId !== clientRequestId ||
      current.leaseId !== leaseId ||
      current.memoryVersion !== memoryVersion ||
      !(current.expiresAt instanceof Date)
    ) {
      throw fail(
        "ADMIN_REQUEST_LEASE_STALE",
        409
      );
    }

    if (
      requireLive &&
      current.expiresAt.getTime() <= timestamp.getTime()
    ) {
      throw fail(
        "ADMIN_REQUEST_LEASE_STALE",
        409
      );
    }

    return {
      timestamp,
      expired:
        current.expiresAt.getTime() <=
        timestamp.getTime()
    };
  }

  // ===================================================
  // STAMP EACH CHECKPOINT WITH REQUEST IDENTITY
  //
  // Preserve LangGraph's own metadata fields.
  // Override any untrusted binding supplied elsewhere.
  // ===================================================

  async function put(
    config,
    checkpoint,
    metadata,
    newVersions
  ) {
    checkThread(config);

    await checkLease(true);

    if (
      !metadata ||
      typeof metadata !== "object" ||
      Array.isArray(metadata)
    ) {
      throw fail(
        "ADMIN_CHECKPOINT_METADATA_INVALID"
      );
    }

    const stamped = {
      ...metadata,
      [BINDING_KEY]: {
        ...binding
      }
    };

    return checkpointer.put(
      config,
      checkpoint,
      stamped,
      newVersions
    );
  }

  // ===================================================
  // FENCE PENDING CHECKPOINT WRITES
  // ===================================================

  async function putWrites(
    config,
    writes,
    taskId,
    taskPath
  ) {
    checkThread(config);

    await checkLease(true);

    return checkpointer.putWrites(
      config,
      writes,
      taskId,
      taskPath
    );
  }

  // ===================================================
  // RESTRICT CHECKPOINT READS TO OWNED THREAD
  // ===================================================

  async function getTuple(config) {
    checkThread(config);

    await checkLease(false);

    return checkpointer.getTuple(config);
  }

  async function get(config) {
    return (await getTuple(config))?.checkpoint;
  }

  async function* list(config, options) {
    checkThread(config);

    await checkLease(false);

    yield* checkpointer.list(
      config,
      options
    );
  }

  // ===================================================
  // READ-ONLY RECOVERY CANDIDATE INSPECTION
  //
  // Check all of:
  // - Current owned conversation and request lease
  // - Canonical saved user message
  // - Matching checkpoint request metadata
  // - Safe reasoning state
  // - No unapplied checkpoint writes
  //
  // A match is NOT authorization to run resume().
  // ===================================================

  async function inspectRecoveryCandidate() {
    const lease =
      await checkLease(false);

    let user;

    try {
      user =
        await messagesCollection.findOne({
          conversationId:
            conversationObjectId,

          memoryVersion,

          sender: "user",

          clientRequestId,

          leaseId
        });
    } catch (_) {
      throw fail(
        "ADMIN_CHECKPOINT_BINDING_READ_FAILED"
      );
    }

    if (
      !user ||
      !["pending", "processing"].includes(
        user.requestStatus
      ) ||
      typeof user.content !== "string" ||
      !user.content.trim()
    ) {
      throw fail(
        "ADMIN_CHECKPOINT_REQUEST_UNBOUND",
        409
      );
    }

    let tuple;

    try {
      tuple =
        await checkpointer.getTuple({
          configurable: {
            thread_id: graphThreadId
          }
        });
    } catch (_) {
      throw fail(
        "ADMIN_CHECKPOINT_READ_FAILED"
      );
    }

    const actual =
      tuple?.metadata?.[BINDING_KEY];

    if (
      !actual ||
      actual.clientRequestId !== clientRequestId ||
      actual.leaseId !== leaseId ||
      actual.graphThreadId !== graphThreadId ||
      actual.memoryVersion !== memoryVersion
    ) {
      throw fail(
        "ADMIN_CHECKPOINT_REQUEST_UNBOUND",
        409
      );
    }

    const state =
      tuple?.checkpoint?.channel_values;

    if (
      !state ||

      ![
        "ready",
        "tool_results_ready"
      ].includes(state.status) ||

      state.pendingDecision != null ||

      state.validatedQuestion !==
        user.content ||

      !Array.isArray(
        state.exchanges
      ) ||

      !Array.isArray(
        state.toolResults
      ) ||

      !Number.isSafeInteger(
        state.toolCallCount
      ) ||

      state.toolCallCount < 0 ||

      state.toolCallCount > 6 ||

      !Number.isSafeInteger(
        state.reasoningRounds
      ) ||

      state.reasoningRounds < 0 ||

      state.reasoningRounds >= 7 ||

      (
        tuple.pendingWrites != null &&
        (
          !Array.isArray(tuple.pendingWrites) ||
          tuple.pendingWrites.length > 0
        )
      )
    ) {
      throw fail(
        "ADMIN_CHECKPOINT_UNSAFE_RESUME",
        409
      );
    }

    // Explicit recovery approval and safe execution
    // must be implemented separately.

    return Object.freeze({
      status:
        "bound_reasoning_checkpoint",

      leaseExpired:
        lease.expired,

      nextAction:
        "manual_review"
    });
  }

  // ===================================================
  // WRAPPED SAVER
  //
  // Forward ordinary LangGraph saver methods with
  // their original `this` context.
  //
  // Never expose destructive deleteThread through
  // the request-scoped saver.
  // ===================================================

  const replacements = {
    put,
    putWrites,
    getTuple,
    get,
    list,
    inspectRecoveryCandidate
  };

  return new Proxy(checkpointer, {
    get(target, property) {
      if (
        property === "deleteThread"
      ) {
        return undefined;
      }

      if (
        Object.prototype.hasOwnProperty.call(
          replacements,
          property
        )
      ) {
        return replacements[property];
      }

      const value =
        Reflect.get(
          target,
          property,
          target
        );

      return typeof value === "function"
        ? value.bind(target)
        : value;
    }
  });
}

module.exports = {
  BINDING_KEY,
  createAdminRequestBoundCheckpointer
};
