
"use strict";

// PHASE 7.28.5B — ADMIN LANGGRAPH CONTROLLED RECOVERY
// Safe reasoning resume only. Never automatically
// replay a pending tool-execution node.

const {
  Annotation,
  StateGraph,
  START,
  END
} = require("@langchain/langgraph");

const { isDeepStrictEqual } = require("node:util");

const {
  validateAdminQuestion,
  validateTrustedAdmin,
  validateReasoningDecision
} = require("./admin.agent");

const {
  validateNewUserQuestion
} = require("../services/chat.context");

const {
  createToolCallSession,
  MAX_TOOL_CALLS
} = require("../services/chat.tool-execution");

const {
  getToolDefinitionsForRole
} = require("../tools/tool.registry");

const MAX_REASONING_ROUNDS = MAX_TOOL_CALLS + 1;
const GRAPH_RECURSION_LIMIT = 24;

// =====================================================
// CHECKPOINTABLE STATE
// =====================================================

const AdminMultiStepState = Annotation.Root({
  question: Annotation(),
  validatedQuestion: Annotation(),
  status: Annotation(),
  answer: Annotation(),
  toolResults: Annotation(),
  toolCallCount: Annotation(),
  reasoningRounds: Annotation(),
  exchanges: Annotation(),
  pendingDecision: Annotation(),
  conversationHistory: Annotation()
});

// =====================================================
// ERROR AND CANCELLATION HELPERS
// =====================================================

function agentError(code, status = 400) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
}

function checkAbort(signal) {
  if (signal?.aborted) {
    throw agentError("AI_REQUEST_CANCELLED", 499);
  }
}

// =====================================================
// VALIDATE REASONING TOOL DECISION
// =====================================================

function validateToolDecision(rawDecision, validatedDecision) {
  const assistantMessage = rawDecision?.assistantMessage;

  if (
    !assistantMessage ||
    typeof assistantMessage !== "object" ||
    Array.isArray(assistantMessage) ||
    !Array.isArray(assistantMessage.tool_calls) ||
    !isDeepStrictEqual(
      assistantMessage.tool_calls,
      validatedDecision.toolCalls
    )
  ) {
    throw agentError("ADMIN_REASONING_RESULT_INVALID", 503);
  }

  return {
    assistantMessage,
    toolCalls: validatedDecision.toolCalls
  };
}

// =====================================================
// VALIDATE TOOL RESULTS
// =====================================================

function validateToolResults(calls, results) {
  if (
    !Array.isArray(results) ||
    results.length !== calls.length
  ) {
    throw agentError("AI_TOOL_INVALID_RESULT", 503);
  }

  for (let i = 0; i < calls.length; i += 1) {
    const call = calls[i];
    const result = results[i];

    if (
      !result ||
      typeof result !== "object" ||
      result.tool_call_id !== call.id ||
      result.name !== call.name ||
      typeof result.content !== "string" ||
      !result.content.trim()
    ) {
      throw agentError("AI_TOOL_INVALID_RESULT", 503);
    }
  }

  return results;
}

// =====================================================
// DUPLICATE TOOL CALL PROTECTION
// =====================================================

function assertFreshToolCallIds(calls, exchanges) {
  const ids = new Set();

  for (const exchange of exchanges) {
    for (const call of exchange.assistantMessage.tool_calls) {
      ids.add(call.id);
    }
  }

  for (const call of calls) {
    if (ids.has(call.id)) {
      throw agentError("AI_TOOL_CALL_DUPLICATE", 400);
    }

    ids.add(call.id);
  }
}

// =====================================================
// VALIDATE CHECKPOINTER
// =====================================================

function validateCheckpointOptions(checkpointer, graphThreadId) {
  const hasSaver = checkpointer != null;
  const hasThread = graphThreadId != null;

  if (hasSaver !== hasThread) {
    throw agentError("ADMIN_CHECKPOINT_CONFIG_INVALID", 500);
  }

  if (!hasSaver) {
    return;
  }

  if (
    typeof checkpointer.getTuple !== "function" ||
    typeof checkpointer.put !== "function" ||
    typeof checkpointer.putWrites !== "function" ||
    typeof checkpointer.list !== "function" ||
    typeof graphThreadId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      graphThreadId
    )
  ) {
    throw agentError("ADMIN_CHECKPOINT_CONFIG_INVALID", 500);
  }
}

// =====================================================
// VALIDATE BACKEND-SUPPLIED CONVERSATION CONTEXT
// =====================================================

function validateConversationHistory(history) {
  if (history == null) return [];
  if (!Array.isArray(history) || history.length > 8 || history.length % 2 !== 0) {
    throw agentError("ADMIN_CONVERSATION_HISTORY_INVALID", 503);
  }
  for (let i = 0; i < history.length; i += 1) {
    const item = history[i];
    const role = i % 2 === 0 ? "user" : "assistant";
    const max = role === "user" ? 2000 : 3200;
    if (
      !item || item.role !== role ||
      typeof item.content !== "string" ||
      !item.content.trim() || item.content.length > max
    ) {
      throw agentError("ADMIN_CONVERSATION_HISTORY_INVALID", 503);
    }
  }
  return history.map(({role, content}) => ({role, content: content.trim()}));
}

// =====================================================
// CREATE ADMIN MULTI-STEP GRAPH
// =====================================================

function createAdminMultiStepGraph({
  trustedAuthContext,
  reasonAboutQuestion,
  makeToolSession = createToolCallSession,
  checkpointer,
  graphThreadId
} = {}) {
  const auth = validateTrustedAdmin(trustedAuthContext);

  if (typeof reasonAboutQuestion !== "function") {
    throw new Error("INVALID_ADMIN_REASONING_FUNCTION");
  }

  if (typeof makeToolSession !== "function") {
    throw new Error("INVALID_ADMIN_TOOL_SESSION_FACTORY");
  }

  validateCheckpointOptions(checkpointer, graphThreadId);

  // ===================================================
  // EXECUTE NORMAL OR RECOVERED GRAPH
  // ===================================================

  async function runGraph(
    input,
    { signal } = {},
    recovering = false
  ) {
    checkAbort(signal);

    if (recovering && !checkpointer) {
      throw agentError("ADMIN_CHECKPOINT_CONFIG_INVALID", 500);
    }

    // On recovery, the FIRST node must be reasoning.
    // An unfinished tool node must never run again
    // automatically.

    let firstRecoveryNodePending = recovering;

    // Tool sessions are local to this invocation.
    let toolSession = null;

    const graph = new StateGraph(AdminMultiStepState)

      // ===============================================
      // NODE 1 — VALIDATE REQUEST
      // ===============================================

      .addNode("validate_request", async (state, config) => {
        checkAbort(config?.signal ?? signal);

        if (firstRecoveryNodePending) {
          throw agentError("ADMIN_CHECKPOINT_UNSAFE_RESUME", 409);
        }

        const question = validateAdminQuestion(state.question);
        const validatedQuestion = validateNewUserQuestion(question);
        const conversationHistory = validateConversationHistory(state.conversationHistory);

        return {
          question,
          validatedQuestion,
          conversationHistory,
          status: "ready",
          answer: null,
          toolResults: [],
          toolCallCount: 0,
          reasoningRounds: 0,
          exchanges: [],
          pendingDecision: null
        };
      })

      // ===============================================
      // NODE 2 — GEMINI REASONING
      // ===============================================

      .addNode("reason_about_question", async (state, config) => {
        const activeSignal = config?.signal ?? signal;
        checkAbort(activeSignal);

        // Verify the actual first recovered node's
        // state before retrying Gemini.

        if (firstRecoveryNodePending) {
          if (
            !["ready", "tool_results_ready"].includes(state.status) ||
            state.pendingDecision != null ||
            typeof state.validatedQuestion !== "string" ||
            !state.validatedQuestion.trim() ||
            !Array.isArray(state.exchanges) ||
            !Array.isArray(state.toolResults) ||
            !Number.isSafeInteger(state.toolCallCount) ||
            state.toolCallCount < 0 ||
            state.toolCallCount > MAX_TOOL_CALLS ||
            !Number.isSafeInteger(state.reasoningRounds) ||
            state.reasoningRounds < 0 ||
            state.reasoningRounds >= MAX_REASONING_ROUNDS
          ) {
            throw agentError("ADMIN_CHECKPOINT_UNSAFE_RESUME", 409);
          }

          // A verified reasoning node has been reached.
          // Normal authorized tool rounds may follow.

          firstRecoveryNodePending = false;
        }

        const previousRounds = state.reasoningRounds ?? 0;
        const toolCallCount = state.toolCallCount ?? 0;
        const exchanges = state.exchanges ?? [];

        if (previousRounds >= MAX_REASONING_ROUNDS) {
          throw agentError("AI_TOOL_ROUND_LIMIT", 400);
        }

        const reasoningRounds = previousRounds + 1;

        const toolDefinitions =
          getToolDefinitionsForRole(auth.role);

        const history = validateConversationHistory(state.conversationHistory);
        const rawDecision = await reasonAboutQuestion({
          question: state.validatedQuestion,
          toolDefinitions,
          exchanges: [...exchanges],
          ...(history.length ? { conversationHistory: history } : {}),
          signal: activeSignal
        });

        checkAbort(activeSignal);

        const decision = validateReasoningDecision(rawDecision);

        // ===========================================
        // FINAL ANSWER
        // ===========================================

        if (decision.type === "answer") {
          return {
            status: "completed",
            answer: decision.answer,
            reasoningRounds,
            toolCallCount,
            toolResults: [...(state.toolResults ?? [])],
            pendingDecision: null
          };
        }

        // ===========================================
        // ENFORCE SIX TOOL CALLS
        // ===========================================

        if (
          toolCallCount + decision.toolCalls.length >
          MAX_TOOL_CALLS
        ) {
          throw agentError("AI_TOOL_LIMIT_REACHED", 503);
        }

        if (reasoningRounds >= MAX_REASONING_ROUNDS) {
          throw agentError("AI_TOOL_ROUND_LIMIT", 400);
        }

        const pendingDecision = validateToolDecision(
          rawDecision,
          decision
        );

        assertFreshToolCallIds(
          pendingDecision.toolCalls,
          exchanges
        );

        return {
          status: "tool_calls_planned",
          reasoningRounds,
          answer: null,
          pendingDecision
        };
      })

      // ===============================================
      // NODE 3 — SECURE TOOL EXECUTION
      // ===============================================

      .addNode("execute_admin_tools", async (state, config) => {
        const activeSignal = config?.signal ?? signal;
        checkAbort(activeSignal);

        // Never enter this node directly on recovery.

        if (firstRecoveryNodePending) {
          throw agentError("ADMIN_CHECKPOINT_UNSAFE_RESUME", 409);
        }

        const pendingDecision = state.pendingDecision;

        if (
          !pendingDecision ||
          !Array.isArray(pendingDecision.toolCalls) ||
          !pendingDecision.assistantMessage
        ) {
          throw agentError("ADMIN_REASONING_RESULT_INVALID", 503);
        }

        const {
          assistantMessage,
          toolCalls
        } = pendingDecision;

        const exchanges = state.exchanges ?? [];
        const previousResults = state.toolResults ?? [];
        const toolCallCount = state.toolCallCount ?? 0;

        // Revalidate limits on execution.

        if (
          toolCallCount + toolCalls.length >
          MAX_TOOL_CALLS
        ) {
          throw agentError("AI_TOOL_LIMIT_REACHED", 503);
        }

        assertFreshToolCallIds(toolCalls, exchanges);

        // Create one authorized session per invocation.

        if (!toolSession) {
          toolSession = makeToolSession({
            trustedAuthContext: auth
          });

          if (
            !toolSession ||
            typeof toolSession.runToolCalls !== "function"
          ) {
            throw new Error("INVALID_ADMIN_TOOL_SESSION");
          }
        }

        const rawResults = await toolSession.runToolCalls(
          toolCalls,
          { signal: activeSignal }
        );

        checkAbort(activeSignal);

        const results = validateToolResults(toolCalls, rawResults);

        // Save the completed exchange into LangGraph state.
        // The next reasoning round can reuse these results.

        return {
          status: "tool_results_ready",

          exchanges: [
            ...exchanges,
            {
              assistantMessage,
              toolResults: results
            }
          ],

          pendingDecision: null,

          toolResults: [
            ...previousResults,
            ...results
          ],

          toolCallCount: toolCallCount + toolCalls.length,
          reasoningRounds: state.reasoningRounds,
          answer: null
        };
      })

      // ===============================================
      // GRAPH ROUTING
      // ===============================================

      .addEdge(START, "validate_request")
      .addEdge("validate_request", "reason_about_question")

      .addConditionalEdges(
        "reason_about_question",
        state =>
          state.status === "tool_calls_planned"
            ? "execute_admin_tools"
            : END,
        ["execute_admin_tools", END]
      )

      .addEdge("execute_admin_tools", "reason_about_question");

    // ================================================
    // COMPILE GRAPH
    // ================================================

    const compiledGraph = graph.compile(
      checkpointer ? { checkpointer } : {}
    );

    try {
      return await compiledGraph.invoke(
        // Null means resume the current checkpoint.
        // A new question is used for ordinary execution.
        recovering
          ? null
          : {
              question: input?.question,
              // Always override checkpointed history for a new turn.
              conversationHistory: input?.conversationHistory ?? []
            },

        {
          recursionLimit: GRAPH_RECURSION_LIMIT,

          ...(checkpointer
            ? {
                configurable: {
                  thread_id: graphThreadId
                }
              }
            : {}),

          ...(signal ? { signal } : {})
        }
      );

    } catch (error) {
      if (signal?.aborted) {
        checkAbort(signal);
      }

      throw error;
    }
  }

  // ===================================================
  // NORMAL INVOCATION
  // ===================================================

  async function invoke(input = {}, options = {}) {
    return runGraph(input, options, false);
  }

  // ===================================================
  // CONTROLLED RECOVERY
  //
  // Internal operation only.
  // The authenticated ownership runner must authorize
  // the conversation before exposing this capability.
  // ===================================================

  async function resume({ signal } = {}) {
    checkAbort(signal);

    if (!checkpointer) {
      throw agentError("ADMIN_CHECKPOINT_CONFIG_INVALID", 500);
    }

    let tuple;

    try {
      tuple = await checkpointer.getTuple({
        configurable: {
          thread_id: graphThreadId
        }
      });
    } catch (_) {
      throw agentError("ADMIN_CHECKPOINT_READ_FAILED", 503);
    }

    checkAbort(signal);

    if (!tuple) {
      throw agentError("ADMIN_CHECKPOINT_NOT_FOUND", 404);
    }

    const saved = tuple.checkpoint?.channel_values;

    // Only the reasoning-ready states are eligible.
    // Never retry a previously planned tool batch.

    if (
      !saved ||
      !["ready", "tool_results_ready"].includes(saved.status) ||
      saved.pendingDecision != null
    ) {
      throw agentError("ADMIN_CHECKPOINT_UNSAFE_RESUME", 409);
    }

    // No checkpoint_id is accepted from the caller.
    // LangGraph reads the latest saved checkpoint.

    return runGraph(null, { signal }, true);
  }

  return Object.freeze({
    invoke,
    resume
  });
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  MAX_REASONING_ROUNDS,
  GRAPH_RECURSION_LIMIT,
  AdminMultiStepState,
  createAdminMultiStepGraph
};
