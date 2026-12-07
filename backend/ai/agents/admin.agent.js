
"use strict";

// =====================================================
// PHASE 7 - ADMIN LANGGRAPH ANALYTICS WORKFLOW
//
// Supported modes:
// 1. Validation only
// 2. Preplanned tool execution
// 3. Single-round reasoning
// 4. Bounded multi-step reasoning
// =====================================================

const {
  Annotation,
  StateGraph,
  START,
  END
} = require("@langchain/langgraph");

const {
  isDeepStrictEqual
} = require("node:util");

const {
  createToolCallSession
} = require("../services/chat.tool-execution");

const {
  getToolDefinitionsForRole
} = require("../tools/tool.registry");

// =====================================================
// CONFIGURATION
// =====================================================

const MAX_QUESTION_LENGTH = 2000;

const MAX_ADMIN_TOOL_ROUNDS = 6;

const MAX_ADMIN_REASONING_ROUNDS = 7;

// =====================================================
// GRAPH STATE
// =====================================================

const AdminAnalysisState = Annotation.Root({
  question: Annotation(),

  validatedQuestion: Annotation(),

  status: Annotation(),

  toolCalls: Annotation(),

  toolResults: Annotation(),

  answer: Annotation(),

  // Internal multi-step execution state.

  assistantMessage: Annotation(),

  toolRounds: Annotation(),

  reasoningRounds: Annotation()
});

// =====================================================
// STANDARD ERROR
// =====================================================

function agentError(code, status = 400) {
  const error = new Error(code);

  error.code = code;
  error.status = status;

  return error;
}

// =====================================================
// QUESTION VALIDATION
// =====================================================

function validateAdminQuestion(question) {
  if (typeof question !== "string") {
    throw agentError("ADMIN_QUESTION_INVALID");
  }

  const normalized = question.trim();

  if (
    normalized.length === 0 ||
    normalized.length > MAX_QUESTION_LENGTH
  ) {
    throw agentError("ADMIN_QUESTION_INVALID");
  }

  return normalized;
}

// =====================================================
// TRUSTED ADMIN AUTHENTICATION
// =====================================================

function validateTrustedAdmin(context) {
  if (
    !context ||
    context.role !== "Admin" ||
    !Number.isSafeInteger(context.userId) ||
    context.userId <= 0
  ) {
    throw agentError(
      "ADMIN_AUTH_REQUIRED",
      403
    );
  }

  return Object.freeze({
    role: "Admin",

    userId: context.userId
  });
}

// =====================================================
// REQUEST CANCELLATION
// =====================================================

function checkAbort(signal) {
  if (signal?.aborted) {
    throw agentError(
      "AI_REQUEST_CANCELLED",
      503
    );
  }
}

// =====================================================
// VALIDATE REASONING DECISION
// =====================================================

function validateReasoningDecision(decision) {
  if (
    !decision ||
    typeof decision !== "object" ||
    Array.isArray(decision)
  ) {
    throw agentError(
      "ADMIN_REASONING_RESULT_INVALID",
      503
    );
  }

  if (decision.type === "answer") {
    if (
      typeof decision.answer !== "string" ||
      !decision.answer.trim() ||
      Object.prototype.hasOwnProperty.call(
        decision,
        "toolCalls"
      )
    ) {
      throw agentError(
        "ADMIN_REASONING_RESULT_INVALID",
        503
      );
    }

    return {
      type: "answer",

      answer: decision.answer.trim()
    };
  }

  if (decision.type === "tool_calls") {
    if (
      !Array.isArray(decision.toolCalls) ||
      decision.toolCalls.length === 0 ||
      Object.prototype.hasOwnProperty.call(
        decision,
        "answer"
      )
    ) {
      throw agentError(
        "ADMIN_REASONING_RESULT_INVALID",
        503
      );
    }

    return {
      type: "tool_calls",

      toolCalls: decision.toolCalls
    };
  }

  throw agentError(
    "ADMIN_REASONING_RESULT_INVALID",
    503
  );
}

// =====================================================
// VALIDATE ORIGINAL ASSISTANT MESSAGE
//
// Gemini's original assistant response must be retained
// for subsequent model invocations.
//
// Do not reconstruct it from plain text because
// provider-specific metadata may be required.
// =====================================================

function validateAssistantMessage(
  message,
  calls
) {
  if (
    !message ||
    typeof message !== "object" ||
    Array.isArray(message) ||
    !Array.isArray(message.tool_calls) ||
    message.tool_calls.length !== calls.length
  ) {
    throw agentError(
      "ADMIN_ASSISTANT_MESSAGE_INVALID",
      503
    );
  }

  for (let i = 0; i < calls.length; i += 1) {
    const requested = calls[i];

    const original = message.tool_calls[i];

    if (
      !requested ||
      !original ||
      original.id !== requested.id ||
      original.name !== requested.name ||
      !isDeepStrictEqual(
        original.args,
        requested.args
      )
    ) {
      throw agentError(
        "ADMIN_ASSISTANT_MESSAGE_INVALID",
        503
      );
    }
  }

  return message;
}

// =====================================================
// VALIDATE EXECUTED TOOL RESULTS
// =====================================================

function validateRoundResults(calls, results) {
  if (
    !Array.isArray(results) ||
    results.length !== calls.length
  ) {
    throw agentError(
      "AI_TOOL_INVALID_RESULT",
      503
    );
  }

  for (let i = 0; i < calls.length; i += 1) {
    const call = calls[i];

    const result = results[i];

    if (
      !result ||
      result.tool_call_id !== call.id ||
      result.name !== call.name ||
      typeof result.content !== "string" ||
      !result.content.trim()
    ) {
      throw agentError(
        "AI_TOOL_INVALID_RESULT",
        503
      );
    }
  }
}

// =====================================================
// CREATE ADMIN ANALYSIS GRAPH
// =====================================================

function createAdminAnalysisGraph({
  trustedAuthContext = null,

  makeToolSession = createToolCallSession,

  reasonAboutQuestion = null,

  multiStep = false
} = {}) {

  // ================================================
  // VALIDATE CONFIGURATION
  // ================================================

  if (typeof makeToolSession !== "function") {
    throw new Error(
      "INVALID_ADMIN_TOOL_SESSION_FACTORY"
    );
  }

  if (
    reasonAboutQuestion !== null &&
    typeof reasonAboutQuestion !== "function"
  ) {
    throw new Error(
      "INVALID_ADMIN_REASONING_FUNCTION"
    );
  }

  if (typeof multiStep !== "boolean") {
    throw new Error(
      "INVALID_ADMIN_MULTISTEP_CONFIGURATION"
    );
  }

  const auth = trustedAuthContext === null
    ? null
    : validateTrustedAdmin(trustedAuthContext);

  const reasoningEnabled =
    reasonAboutQuestion !== null;

  if (reasoningEnabled && !auth) {
    throw agentError(
      "ADMIN_AUTH_REQUIRED",
      403
    );
  }

  if (multiStep && !reasoningEnabled) {
    throw new Error(
      "ADMIN_MULTISTEP_REASONING_REQUIRED"
    );
  }

  // ================================================
  // CREATE AUTHORIZED TOOL SESSION
  // ================================================

  function newToolSession() {
    const session = makeToolSession({
      trustedAuthContext: auth
    });

    if (
      !session ||
      typeof session.runToolCalls !== "function"
    ) {
      throw new Error(
        "INVALID_ADMIN_TOOL_SESSION"
      );
    }

    return session;
  }

  // ================================================
  // BUILD GRAPH
  //
  // Multi-step mode builds a separate graph execution
  // instance per invocation.
  //
  // This keeps the tool session isolated from other
  // concurrent Admin requests.
  //
  // The session is never stored in graph state.
  // ================================================

  function buildGraph() {
    let sharedSession = null;

    const graph = new StateGraph(
      AdminAnalysisState
    )

      // =============================================
      // NODE 1 - VALIDATE REQUEST
      // =============================================

      .addNode(
        "validate_request",

        async (state, config) => {
          checkAbort(config?.signal);

          if (
            state.toolCalls !== undefined &&
            !Array.isArray(state.toolCalls)
          ) {
            throw agentError(
              "ADMIN_TOOL_CALLS_INVALID"
            );
          }

          if (
            reasoningEnabled &&
            state.toolCalls !== undefined
          ) {
            throw agentError(
              "ADMIN_PREPLANNED_TOOLS_NOT_ALLOWED"
            );
          }

          // Reset internal state.
          //
          // Caller-supplied answers, counters,
          // assistant messages and tool results
          // must never be trusted.

          return {
            validatedQuestion:
              validateAdminQuestion(state.question),

            toolResults: [],

            answer: null,

            assistantMessage: null,

            toolRounds: [],

            reasoningRounds: 0,

            status: "ready"
          };
        }
      )

      // =============================================
      // NODE 2 - GEMINI REASONING
      // =============================================

      .addNode(
        "reason_about_question",

        async (state, config) => {
          if (!auth) {
            throw agentError(
              "ADMIN_AUTH_REQUIRED",
              403
            );
          }

          checkAbort(config?.signal);

          // Prevent an unbounded reasoning loop.

          if (
            state.reasoningRounds >=
            MAX_ADMIN_REASONING_ROUNDS
          ) {
            throw agentError(
              "AI_TOOL_ROUND_LIMIT",
              400
            );
          }

          const toolDefinitions =
            getToolDefinitionsForRole(auth.role);

          // Preserve the existing callback contract
          // in single-round mode.

          const reasoningInput = {
            question: state.validatedQuestion,

            toolDefinitions,

            signal: config?.signal
          };

          // Only multi-step mode forwards completed
          // internal tool rounds.

          if (multiStep) {
            reasoningInput.toolRounds =
              state.toolRounds;
          }

          const rawDecision =
            await reasonAboutQuestion(
              reasoningInput
            );

          checkAbort(config?.signal);

          const decision =
            validateReasoningDecision(
              rawDecision
            );

          const reasoningRounds =
            state.reasoningRounds + 1;

          // -----------------------------------------
          // OPTION A - FINAL ANSWER
          // -----------------------------------------

          if (decision.type === "answer") {
            return {
              answer: decision.answer,

              toolCalls: [],

              assistantMessage: null,

              reasoningRounds,

              status: "completed"
            };
          }

          // -----------------------------------------
          // OPTION B - MORE TOOLS REQUIRED
          // -----------------------------------------

          if (
            multiStep &&
            state.toolRounds.length >=
              MAX_ADMIN_TOOL_ROUNDS
          ) {
            throw agentError(
              "AI_TOOL_ROUND_LIMIT",
              400
            );
          }

          let assistantMessage = null;

          if (multiStep) {
            assistantMessage =
              validateAssistantMessage(
                rawDecision.assistantMessage,

                decision.toolCalls
              );
          }

          return {
            toolCalls: decision.toolCalls,

            assistantMessage,

            reasoningRounds,

            answer: null,

            status: "tool_calls_planned"
          };
        }
      )

      // =============================================
      // NODE 3 - SECURE TOOL EXECUTION
      // =============================================

      .addNode(
        "execute_admin_tools",

        async (state, config) => {
          if (!auth) {
            throw agentError(
              "ADMIN_AUTH_REQUIRED",
              403
            );
          }

          checkAbort(config?.signal);

          // -----------------------------------------
          // SESSION LIFECYCLE
          // -----------------------------------------

          let session;

          if (multiStep) {
            if (!sharedSession) {
              sharedSession = newToolSession();
            }

            session = sharedSession;

          } else {
            session = newToolSession();
          }

          // The shared session enforces a maximum
          // of six tool calls for the whole turn.
          //
          // Used call IDs remain reserved across
          // every reasoning round.

          const results =
            await session.runToolCalls(
              state.toolCalls,

              {
                signal: config?.signal
              }
            );

          checkAbort(config?.signal);

          // -----------------------------------------
          // ORIGINAL SINGLE-ROUND EXECUTION
          // -----------------------------------------

          if (!multiStep) {
            return {
              toolResults: results,

              status: "tool_results_ready"
            };
          }

          // -----------------------------------------
          // MULTI-STEP EXECUTION
          // -----------------------------------------

          validateRoundResults(
            state.toolCalls,

            results
          );

          const completedRound = {
            assistantMessage:
              state.assistantMessage,

            toolResults: results
          };

          return {
            toolResults: [
              ...state.toolResults,

              ...results
            ],

            toolRounds: [
              ...state.toolRounds,

              completedRound
            ],

            toolCalls: [],

            assistantMessage: null,

            status: "tool_results_ready"
          };
        }
      )

      // =============================================
      // ENTRY POINT
      // =============================================

      .addEdge(
        START,
        "validate_request"
      )

      // =============================================
      // ROUTE VALIDATED QUESTION
      // =============================================

      .addConditionalEdges(
        "validate_request",

        (state) => {
          if (reasoningEnabled) {
            return "reason_about_question";
          }

          if (state.toolCalls?.length > 0) {
            return "execute_admin_tools";
          }

          return END;
        },

        [
          "reason_about_question",

          "execute_admin_tools",

          END
        ]
      )

      // =============================================
      // ROUTE GEMINI DECISION
      // =============================================

      .addConditionalEdges(
        "reason_about_question",

        (state) =>
          state.status === "tool_calls_planned"

            ? "execute_admin_tools"

            : END,

        [
          "execute_admin_tools",

          END
        ]
      )

      // =============================================
      // ROUTE COMPLETED TOOL EXECUTION
      //
      // Single round:
      //     execute_admin_tools -> END
      //
      // Multi-step:
      //     execute_admin_tools
      //           -> reason_about_question
      // =============================================

      .addConditionalEdges(
        "execute_admin_tools",

        () =>
          multiStep

            ? "reason_about_question"

            : END,

        [
          "reason_about_question",

          END
        ]
      );

    return graph.compile();
  }

  // ================================================
  // EXISTING GRAPH MODES
  // ================================================

  if (!multiStep) {
    return buildGraph();
  }

  // ================================================
  // MULTI-STEP INVOCATION INTERFACE
  //
  // Each invocation receives a new graph execution
  // instance and its own lazily created tool session.
  //
  // No session is shared between separate requests.
  // ================================================

  return Object.freeze({
    async invoke(input, config) {
      const graph = buildGraph();

      return graph.invoke(
        input,
        config
      );
    }
  });
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  MAX_QUESTION_LENGTH,

  MAX_ADMIN_TOOL_ROUNDS,

  MAX_ADMIN_REASONING_ROUNDS,

  AdminAnalysisState,

  validateAdminQuestion,

  validateTrustedAdmin,

  validateReasoningDecision,

  createAdminAnalysisGraph
};
