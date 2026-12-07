
"use strict";

// =====================================================
// PHASE 7.28.5C — ADMIN CHECKPOINT OWNERSHIP
// AND CONTROLLED RECOVERY
//
// Supports:
// - Authenticated Admin ownership
// - New Admin workflow execution
// - Safe reasoning checkpoint recovery
// - MongoDB conversation isolation
// - Server-owned LangGraph thread IDs
// - Prevention of pending tool replay
// - Cancellation handling
//
// Only call this runner with trusted req.user.
// Do not expose resume directly through HTTP yet.
// =====================================================

const {
  ObjectId
} = require("mongodb");

const {
  validateTrustedAdmin
} = require("../agents/admin.agent");

const {
  createAdminMultiStepGraph
} = require("../agents/admin.multi-step.agent");

const {
  MAX_TOOL_CALLS
} = require("../services/chat.tool-execution");

// =====================================================
// CONSTANTS
// =====================================================

const MAX_REASONING_ROUNDS = MAX_TOOL_CALLS + 1;

const OBJECT_ID_PATTERN =
  /^[0-9a-f]{24}$/i;

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// =====================================================
// ERROR HELPER
// =====================================================

function checkpointError(code, status = 500) {
  const error = new Error(code);

  error.code = code;
  error.status = status;

  return error;
}

// =====================================================
// REQUEST CANCELLATION
// =====================================================

function checkAbort(signal) {
  if (signal?.aborted) {
    throw checkpointError(
      "AI_REQUEST_CANCELLED",
      499
    );
  }
}

// =====================================================
// CREATE ADMIN CHECKPOINT RUNNER
// =====================================================

function createAdminCheckpointRunner({
  conversationsCollection,
  checkpointer,
  reasonAboutQuestion,
  makeToolSession
} = {}) {

  // ================================================
  // VALIDATE DEPENDENCIES
  // ================================================

  if (
    !conversationsCollection ||
    typeof conversationsCollection.findOne !==
      "function"
  ) {
    throw checkpointError(
      "ADMIN_CONVERSATION_STORE_INVALID",
      500
    );
  }

  if (
    !checkpointer ||
    [
      "getTuple",
      "put",
      "putWrites",
      "list"
    ].some(
      method =>
        typeof checkpointer[method] !== "function"
    )
  ) {
    throw checkpointError(
      "ADMIN_CHECKPOINT_CONFIG_INVALID",
      500
    );
  }

  if (
    typeof reasonAboutQuestion !== "function"
  ) {
    throw checkpointError(
      "INVALID_ADMIN_REASONING_FUNCTION",
      500
    );
  }

  if (
    makeToolSession !== undefined &&
    typeof makeToolSession !== "function"
  ) {
    throw checkpointError(
      "INVALID_ADMIN_TOOL_SESSION_FACTORY",
      500
    );
  }

  // ===================================================
  // LOAD AUTHENTICATED ADMIN CONVERSATION
  // ===================================================

  async function loadOwnedConversation(
    trustedAuthContext,
    conversationId
  ) {

    // Never trust a role from the HTTP request body.

    const auth =
      validateTrustedAdmin(
        trustedAuthContext
      );

    // ===============================================
    // VALIDATE CONVERSATION ID
    // ===============================================

    if (
      typeof conversationId !== "string" ||
      !OBJECT_ID_PATTERN.test(conversationId)
    ) {
      throw checkpointError(
        "ADMIN_CONVERSATION_ID_INVALID",
        400
      );
    }

    const id = conversationId.toLowerCase();

    let conversation;

    // ===============================================
    // FIND ONLY THE AUTHENTICATED ADMIN'S CHAT
    // ===============================================

    try {
      conversation =
        await conversationsCollection.findOne(
          {
            _id: new ObjectId(id),

            userId: auth.userId,

            role: "Admin",

            kind: "admin",

            status: {
              $nin: [
                "deleting",
                "deleted"
              ]
            }
          },

          {
            projection: {
              _id: 1,
              userId: 1,
              role: 1,
              kind: 1,
              status: 1,
              graphThreadId: 1
            }
          }
        );

    } catch (_) {
      throw checkpointError(
        "ADMIN_CONVERSATION_LOOKUP_FAILED",
        503
      );
    }

    // ===============================================
    // VERIFY OWNER, ROLE AND CONVERSATION STATUS
    // ===============================================

    if (
      !conversation ||
      String(conversation._id).toLowerCase() !== id ||
      conversation.userId !== auth.userId ||
      conversation.role !== "Admin" ||
      conversation.kind !== "admin" ||
      (
        conversation.status != null &&
        conversation.status !== "active"
      )
    ) {
      // Cross-Admin access and nonexistent chats
      // return the same error.

      throw checkpointError(
        "ADMIN_CONVERSATION_NOT_FOUND",
        404
      );
    }

    // ===============================================
    // VALIDATE SERVER-STORED GRAPH THREAD
    // ===============================================

    if (
      typeof conversation.graphThreadId !== "string" ||
      !UUID_V4_PATTERN.test(
        conversation.graphThreadId
      )
    ) {
      throw checkpointError(
        "ADMIN_CHECKPOINT_THREAD_INVALID",
        503
      );
    }

    return {
      auth,

      graphThreadId:
        conversation.graphThreadId
    };
  }

  // ===================================================
  // READ LATEST CHECKPOINT
  // ===================================================

  async function readLatestCheckpoint(
    graphThreadId,
    signal
  ) {
    let tuple;

    try {
      tuple =
        await checkpointer.getTuple({
          configurable: {
            thread_id: graphThreadId
          }
        });

    } catch (_) {
      checkAbort(signal);

      throw checkpointError(
        "ADMIN_CHECKPOINT_READ_FAILED",
        503
      );
    }

    checkAbort(signal);

    return tuple;
  }

  // ===================================================
  // EXTRACT SAVED CHECKPOINT VALUES
  // ===================================================

  function checkpointValues(tuple) {
    const values =
      tuple?.checkpoint?.channel_values;

    if (
      !values ||
      typeof values !== "object" ||
      Array.isArray(values)
    ) {
      throw checkpointError(
        "ADMIN_CHECKPOINT_STATE_INVALID",
        503
      );
    }

    return values;
  }

  // ===================================================
  // CHECK WHETHER A NEW QUESTION IS ALLOWED
  // ===================================================

  function assertCompletedOrFresh(tuple) {

    // New conversation, no checkpoint yet.

    if (tuple == null) {
      return;
    }

    const values =
      checkpointValues(tuple);

    // ===============================================
    // BLOCK PENDING TOOL EXECUTION
    // ===============================================

    if (
      values.status === "tool_calls_planned" ||
      values.pendingDecision != null
    ) {
      throw checkpointError(
        "ADMIN_CHECKPOINT_PENDING_TOOLS",
        409
      );
    }

    // ===============================================
    // BLOCK UNFINISHED WORKFLOWS
    // ===============================================

    if (
      values.status !== "completed" ||
      typeof values.answer !== "string" ||
      !values.answer.trim()
    ) {
      throw checkpointError(
        "ADMIN_CHECKPOINT_RECOVERY_REQUIRED",
        409
      );
    }
  }

  // ===================================================
  // VALIDATE SAFE REASONING RECOVERY
  // ===================================================

  function assertSafeReasoningCheckpoint(tuple) {

    // ===============================================
    // REJECT MISSING CHECKPOINT
    // ===============================================

    if (tuple == null) {
      throw checkpointError(
        "ADMIN_CHECKPOINT_NOT_FOUND",
        404
      );
    }

    const values =
      checkpointValues(tuple);

    // ===============================================
    // PERMITTED RECOVERY STATES
    //
    // ready:
    //   Initial Gemini reasoning was interrupted.
    //
    // tool_results_ready:
    //   Previous tools finished successfully,
    //   but subsequent Gemini reasoning failed.
    //
    // tool_calls_planned:
    //   Not safe to replay automatically.
    //
    // completed:
    //   Must not execute again.
    // ===============================================

    if (
      ![
        "ready",
        "tool_results_ready"
      ].includes(values.status) ||

      values.pendingDecision != null ||

      typeof values.validatedQuestion !==
        "string" ||

      !values.validatedQuestion.trim() ||

      !Array.isArray(values.exchanges) ||

      !Array.isArray(values.toolResults) ||

      !Number.isSafeInteger(
        values.toolCallCount
      ) ||

      values.toolCallCount < 0 ||

      values.toolCallCount > MAX_TOOL_CALLS ||

      !Number.isSafeInteger(
        values.reasoningRounds
      ) ||

      values.reasoningRounds < 0 ||

      values.reasoningRounds >=
        MAX_REASONING_ROUNDS
    ) {
      throw checkpointError(
        "ADMIN_CHECKPOINT_UNSAFE_RESUME",
        409
      );
    }
  }

  // ===================================================
  // BUILD AUTHORIZED ADMIN LANGGRAPH
  // ===================================================

  function buildOwnedGraph(
    auth,
    graphThreadId
  ) {

    return createAdminMultiStepGraph({
      trustedAuthContext: auth,

      reasonAboutQuestion,

      checkpointer,

      graphThreadId,

      ...(
        makeToolSession === undefined
          ? {}
          : { makeToolSession }
      )
    });
  }

  // ===================================================
  // NORMAL ADMIN WORKFLOW EXECUTION
  // ===================================================

  async function invoke({
    trustedAuthContext,
    conversationId,
    question,
    signal
  } = {}) {

    checkAbort(signal);

    // ===============================================
    // STEP 1 — VERIFY CONVERSATION OWNERSHIP
    // ===============================================

    const {
      auth,
      graphThreadId
    } = await loadOwnedConversation(
      trustedAuthContext,
      conversationId
    );

    checkAbort(signal);

    // ===============================================
    // STEP 2 — READ SAVED CHECKPOINT
    // ===============================================

    const tuple =
      await readLatestCheckpoint(
        graphThreadId,
        signal
      );

    // ===============================================
    // STEP 3 — PREVENT OVERWRITING UNFINISHED WORK
    // ===============================================

    assertCompletedOrFresh(tuple);

    checkAbort(signal);

    // ===============================================
    // STEP 4 — CREATE AUTHORIZED GRAPH
    // ===============================================

    const graph =
      buildOwnedGraph(
        auth,
        graphThreadId
      );

    // ===============================================
    // STEP 5 — EXECUTE NEW QUESTION
    //
    // Only the question is forwarded.
    //
    // Do not accept client-controlled graph state,
    // thread ID, checkpoints or user role.
    // ===============================================

    return graph.invoke(
      { question },

      ...(
        signal === undefined
          ? []
          : [{ signal }]
      )
    );
  }

  // ===================================================
  // CONTROLLED CHECKPOINT RECOVERY
  //
  // NEW IN PHASE 7.28.5C
  //
  // Resumes only authenticated Admin conversations.
  //
  // Never accept a client-selected thread ID.
  // Never accept a client-selected checkpoint ID.
  // Never automatically replay pending tools.
  // ===================================================

  async function resume({
    trustedAuthContext,
    conversationId,
    signal
  } = {}) {

    checkAbort(signal);

    // ===============================================
    // STEP 1 — VERIFY AUTHENTICATED OWNER
    // ===============================================

    const {
      auth,
      graphThreadId
    } = await loadOwnedConversation(
      trustedAuthContext,
      conversationId
    );

    checkAbort(signal);

    // ===============================================
    // STEP 2 — READ ONLY THE OWNED CHECKPOINT
    // ===============================================

    const tuple =
      await readLatestCheckpoint(
        graphThreadId,
        signal
      );

    // ===============================================
    // STEP 3 — VERIFY SAFE RECOVERY STATE
    // ===============================================

    assertSafeReasoningCheckpoint(
      tuple
    );

    checkAbort(signal);

    // ===============================================
    // STEP 4 — CREATE AUTHORIZED LANGGRAPH
    // ===============================================

    const graph =
      buildOwnedGraph(
        auth,
        graphThreadId
      );

    // ===============================================
    // STEP 5 — VERIFY RESUME METHOD EXISTS
    // ===============================================

    if (
      typeof graph.resume !== "function"
    ) {
      throw checkpointError(
        "ADMIN_CHECKPOINT_RESUME_UNAVAILABLE",
        503
      );
    }

    // ===============================================
    // STEP 6 — RESUME SAVED REASONING
    //
    // The agent resumes the existing thread.
    // It does not receive a new question.
    // ===============================================

    return graph.resume(
      signal === undefined
        ? {}
        : { signal }
    );
  }

  // ===================================================
  // PUBLIC RUNNER INTERFACE
  //
  // IMPORTANT:
  // Export BOTH methods.
  //
  // The previous 14 Jest failures happened because
  // the runner did not expose resume().
  // ===================================================

  return Object.freeze({
    invoke,
    resume
  });
}

// =====================================================
// MODULE EXPORTS
// =====================================================

module.exports = {
  createAdminCheckpointRunner
};
