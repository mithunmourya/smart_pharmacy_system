
"use strict";

// ==================================================
// PHASE 5 - STEP 17D
// GEMINI LANGCHAIN TOOL-CALLING UNIT TESTS
//
// No real Gemini API requests.
// No database or MongoDB connections.
// All model responses and tools are mocked.
// ==================================================

const {
  createGeminiAdapter,
  GeminiAdapterError,
} = require(
  "../../../ai/services/gemini.adapter"
);

// ==================================================
// TEST CONFIGURATION
// ==================================================

const API_KEY = "mock-gemini-key";

const MODEL_NAME = "gemini-test-model";

const INPUT = [
  {
    role: "system",
    content:
      "You are a pharmacy AI assistant.",
  },
  {
    role: "user",
    content:
      "Show my recent purchases.",
  },
];

const TOOL_DEFINITIONS = [
  {
    name: "get_my_purchases",

    description:
      "Read the authenticated customer's purchases.",

    parameters: {
      type: "object",

      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
        },
      },

      additionalProperties: false,
    },
  },
];

// ==================================================
// TEST HELPERS
// ==================================================

function makeCall(
  id = "call_1",
  name = "get_my_purchases",
  args = { limit: 5 }
) {
  return {
    id,
    name,
    args,
  };
}

function toolResponse(calls) {
  return {
    content: "",
    tool_calls: calls,
  };
}

function textResponse(text) {
  return {
    text,
    tool_calls: [],
  };
}

function createMockSession() {
  let usedCount = 0;

  const runToolCalls = jest.fn(
    async (calls) => {
      usedCount += calls.length;

      return calls.map((call) => ({
        tool_call_id: call.id,

        name: call.name,

        content: JSON.stringify({
          tool: call.name,
          purchases: [
            {
              saleId: 25,
              totalAmount: "145.50",
            },
          ],
        }),
      }));
    }
  );

  return {
    runToolCalls,

    getUsedCount: jest.fn(
      () => usedCount
    ),

    getRemainingCount: jest.fn(
      () => 6 - usedCount
    ),
  };
}

function createHarness() {
  const normalInvoke = jest.fn();

  const boundInvoke = jest.fn();

  const runnable = {
    invoke: boundInvoke,
  };

  const model = {
    invoke: normalInvoke,

    bindTools: jest.fn(
      () => runnable
    ),
  };

  const createModel = jest.fn(
    async () => model
  );

  // Avoid a real LangChain import.
  // Test the adapter's message construction
  // with an injectable mock.

  const makeToolMessage = jest.fn(
    async (result) => ({
      messageType: "tool",
      ...result,
    })
  );

  const adapter = createGeminiAdapter({
    modelName: MODEL_NAME,
    createModel,
    makeToolMessage,
    timeoutMs: 2000,
  });

  return {
    adapter,
    model,
    runnable,
    createModel,
    normalInvoke,
    boundInvoke,
    makeToolMessage,
  };
}

function requestOptions(
  session,
  overrides = {}
) {
  return {
    apiKey: API_KEY,
    input: INPUT,

    toolDefinitions:
      TOOL_DEFINITIONS,

    toolSession: session,

    ...overrides,
  };
}

// ==================================================
// UNIT TESTS
// ==================================================

describe(
  "Phase 5 - Step 17D - Gemini Tool Calling",
  () => {

    // ==============================================
    // 1. PHASE 4 BACKWARD COMPATIBILITY
    // ==============================================

    test(
      "Ordinary Gemini chat still returns text",
      async () => {
        const h = createHarness();

        h.normalInvoke.mockResolvedValue(
          textResponse("Hello from Gemini!")
        );

        const result =
          await h.adapter.generateText({
            apiKey: API_KEY,
            input: "Hello",
          });

        expect(result).toBe(
          "Hello from Gemini!"
        );

        expect(h.createModel)
          .toHaveBeenCalledWith({
            apiKey: API_KEY,
            model: MODEL_NAME,
            maxRetries: 0,
            maxOutputTokens: 1024,
          });

        expect(h.model.bindTools)
          .not.toHaveBeenCalled();

        expect(h.normalInvoke)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Tool calls remain unavailable in text-only mode",
      async () => {
        const h = createHarness();

        h.normalInvoke.mockResolvedValue(
          toolResponse([
            makeCall(),
          ])
        );

        await expect(
          h.adapter.generateText({
            apiKey: API_KEY,
            input: INPUT,
          })
        ).rejects.toMatchObject({
          code: "AI_UNEXPECTED_TOOL_CALL",
          status: 502,
        });

        expect(h.model.bindTools)
          .not.toHaveBeenCalled();
      }
    );

    // ==============================================
    // 2. ROLE-AUTHORIZED TOOL BINDING
    // ==============================================

    test(
      "Gemini receives registered function definitions",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        h.boundInvoke.mockResolvedValue(
          textResponse(
            "I can help with your purchases."
          )
        );

        await h.adapter.generateText(
          requestOptions(session)
        );

        expect(h.model.bindTools)
          .toHaveBeenCalledTimes(1);

        expect(h.model.bindTools)
          .toHaveBeenCalledWith([
            {
              type: "function",

              function: {
                name: "get_my_purchases",

                description:
                  TOOL_DEFINITIONS[0]
                    .description,

                parameters:
                  TOOL_DEFINITIONS[0]
                    .parameters,
              },
            },
          ]);

        expect(h.normalInvoke)
          .not.toHaveBeenCalled();

        expect(h.boundInvoke)
          .toHaveBeenCalledTimes(1);

        expect(session.runToolCalls)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Gemini can return a direct answer without using tools",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        h.boundInvoke.mockResolvedValue(
          textResponse(
            "How can I help you?"
          )
        );

        const result =
          await h.adapter.generateText(
            requestOptions(session)
          );

        expect(result).toBe(
          "How can I help you?"
        );

        expect(session.runToolCalls)
          .not.toHaveBeenCalled();
      }
    );

    // ==============================================
    // 3. COMPLETE PHARMACY TOOL-CALL CYCLE
    // ==============================================

    test(
      "Gemini executes a tool and generates a final answer",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        const call = makeCall(
          "purchase_001"
        );

        const firstResponse =
          toolResponse([call]);

        h.boundInvoke
          .mockResolvedValueOnce(
            firstResponse
          )
          .mockResolvedValueOnce(
            textResponse(
              "Your recent purchase total was 145.50."
            )
          );

        const result =
          await h.adapter.generateText(
            requestOptions(session)
          );

        expect(result).toBe(
          "Your recent purchase total was 145.50."
        );

        expect(session.runToolCalls)
          .toHaveBeenCalledTimes(1);

        expect(session.runToolCalls)
          .toHaveBeenCalledWith(
            [call],
            { signal: undefined }
          );

        expect(h.boundInvoke)
          .toHaveBeenCalledTimes(2);

        expect(h.makeToolMessage)
          .toHaveBeenCalledTimes(1);

        const firstMessages =
          h.boundInvoke.mock.calls[0][0];

        const secondMessages =
          h.boundInvoke.mock.calls[1][0];

        expect(firstMessages).toEqual([
          [
            "system",
            "You are a pharmacy AI assistant.",
          ],
          [
            "human",
            "Show my recent purchases.",
          ],
        ]);

        expect(secondMessages)
          .toHaveLength(4);

        // The original Gemini response must
        // remain in the conversation so
        // tool-call IDs can be matched.

        expect(secondMessages[2])
          .toBe(firstResponse);

        const finalToolMessage =
          secondMessages[3];

        expect(finalToolMessage)
          .toMatchObject({
            messageType: "tool",

            name: "get_my_purchases",

            tool_call_id:
              "purchase_001",
          });

        expect(
          JSON.parse(
            finalToolMessage.content
          ).purchases[0].saleId
        ).toBe(25);
      }
    );

    test(
      "Multiple tool calls in one Gemini response are handled",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        const calls = [
          makeCall("call_1"),
          makeCall("call_2"),
        ];

        h.boundInvoke
          .mockResolvedValueOnce(
            toolResponse(calls)
          )
          .mockResolvedValueOnce(
            textResponse(
              "I found your purchases."
            )
          );

        const result =
          await h.adapter.generateText(
            requestOptions(session)
          );

        expect(result).toBe(
          "I found your purchases."
        );

        expect(session.runToolCalls)
          .toHaveBeenCalledTimes(1);

        expect(session.runToolCalls)
          .toHaveBeenCalledWith(
            calls,
            { signal: undefined }
          );

        expect(h.makeToolMessage)
          .toHaveBeenCalledTimes(2);

        const messages =
          h.boundInvoke.mock.calls[1][0];

        expect(messages)
          .toHaveLength(5);

        expect(messages[3].tool_call_id)
          .toBe("call_1");

        expect(messages[4].tool_call_id)
          .toBe("call_2");
      }
    );

    test(
      "Gemini can perform two consecutive tool rounds",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        h.boundInvoke
          .mockResolvedValueOnce(
            toolResponse([
              makeCall("round_1"),
            ])
          )
          .mockResolvedValueOnce(
            toolResponse([
              makeCall("round_2"),
            ])
          )
          .mockResolvedValueOnce(
            textResponse(
              "Here is your purchase information."
            )
          );

        const result =
          await h.adapter.generateText(
            requestOptions(session)
          );

        expect(result).toBe(
          "Here is your purchase information."
        );

        expect(h.boundInvoke)
          .toHaveBeenCalledTimes(3);

        expect(session.runToolCalls)
          .toHaveBeenCalledTimes(2);

        expect(h.makeToolMessage)
          .toHaveBeenCalledTimes(2);
      }
    );

    // ==============================================
    // 4. CONFIGURATION VALIDATION
    // ==============================================

    test(
      "Tool definitions without a session are rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.adapter.generateText({
            apiKey: API_KEY,
            input: INPUT,
            toolDefinitions:
              TOOL_DEFINITIONS,
          })
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CONFIGURATION_INVALID",
          status: 400,
        });

        expect(h.createModel)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Tool session without definitions is rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.adapter.generateText({
            apiKey: API_KEY,
            input: INPUT,

            toolSession:
              createMockSession(),
          })
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CONFIGURATION_INVALID",
          status: 400,
        });
      }
    );



    // ==============================================
    // GEMINI TOOL DEFINITION LIMIT TESTS
    // ==============================================

    test(
      "Empty tool definitions are rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.adapter.generateText(
            requestOptions(
              createMockSession(),
              {
                toolDefinitions: [],
              }
            )
          )
        ).rejects.toMatchObject({
          code: "AI_TOOL_CONFIGURATION_INVALID",
        });
      }
    );

    test.each([16, 30])(
      "Gemini adapter accepts %i authorized tool definitions",
      async (count) => {
        const h = createHarness();

        const definitions = Array.from(
          { length: count },
          (_, index) => ({
            ...TOOL_DEFINITIONS[0],
            name: `test_tool_${index + 1}`,
          })
        );

        h.boundInvoke.mockResolvedValue(
          textResponse("Authorized tools loaded.")
        );

        const result = await h.adapter.generateText(
          requestOptions(
            createMockSession(),
            {
              toolDefinitions: definitions,
            }
          )
        );

        expect(result).toBe(
          "Authorized tools loaded."
        );

        expect(h.model.bindTools)
          .toHaveBeenCalledTimes(1);

        const boundDefinitions =
          h.model.bindTools.mock.calls[0][0];

        expect(boundDefinitions)
          .toHaveLength(count);

        expect(
          new Set(
            boundDefinitions.map(
              (tool) => tool.function.name
            )
          ).size
        ).toBe(count);
      }
    );

    test(
      "Gemini adapter rejects more than 30 tool definitions",
      async () => {
        const h = createHarness();

        const definitions = Array.from(
          { length: 31 },
          (_, index) => ({
            ...TOOL_DEFINITIONS[0],
            name: `test_tool_${index + 1}`,
          })
        );

        await expect(
          h.adapter.generateText(
            requestOptions(
              createMockSession(),
              {
                toolDefinitions: definitions,
              }
            )
          )
        ).rejects.toMatchObject({
          status: 400,
          code: "AI_TOOL_CONFIGURATION_INVALID",
        });

        expect(h.createModel)
          .not.toHaveBeenCalled();

        expect(h.model.bindTools)
          .not.toHaveBeenCalled();
      }
    );


    test(
      "Duplicate tool names are rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.adapter.generateText(
            requestOptions(
              createMockSession(),
              {
                toolDefinitions: [
                  TOOL_DEFINITIONS[0],
                  TOOL_DEFINITIONS[0],
                ],
              }
            )
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CONFIGURATION_INVALID",
        });
      }
    );

    test(
      "Model without bindTools is rejected",
      async () => {
        const h = createHarness();

        h.model.bindTools = undefined;

        await expect(
          h.adapter.generateText(
            requestOptions(
              createMockSession()
            )
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_BINDING_UNAVAILABLE",
          status: 400,
        });
      }
    );

    test(
      "Invalid model response is rejected",
      async () => {
        const h = createHarness();

        h.normalInvoke.mockResolvedValue(
          {
            content: "",
          }
        );

        await expect(
          h.adapter.generateText({
            apiKey: API_KEY,
            input: "Hello",
          })
        ).rejects.toMatchObject({
          code: "AI_EMPTY_RESPONSE",
        });
      }
    );

    // ==============================================
    // 5. INVALID GEMINI TOOL CALLS
    // ==============================================

    test(
      "Malformed Gemini tool calls are rejected",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        h.boundInvoke.mockResolvedValue({
          invalid_tool_calls: [
            {
              name: "get_my_purchases",
              error: "Malformed arguments",
            },
          ],
        });

        await expect(
          h.adapter.generateText(
            requestOptions(session)
          )
        ).rejects.toMatchObject({
          code: "AI_TOOL_CALL_INVALID",
          status: 400,
        });

        expect(session.runToolCalls)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Forbidden tool requests stop generation",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        h.boundInvoke.mockResolvedValue(
          toolResponse([
            makeCall(
              "unsafe_1",
              "create_sale",
              {}
            ),
          ])
        );

        const forbiddenError =
          Object.assign(
            new Error(
              "Internal authorization details"
            ),
            {
              status: 403,
              code: "AI_TOOL_FORBIDDEN",
            }
          );

        session.runToolCalls
          .mockRejectedValueOnce(
            forbiddenError
          );

        await expect(
          h.adapter.generateText(
            requestOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_EXECUTION_FAILED",
          status: 400,
        });

        expect(h.boundInvoke)
          .toHaveBeenCalledTimes(1);

        expect(h.makeToolMessage)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Database failures do not leak raw error details",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        h.boundInvoke.mockResolvedValue(
          toolResponse([
            makeCall(),
          ])
        );

        session.runToolCalls
          .mockRejectedValueOnce(
            new Error(
              "Private SQL connection details"
            )
          );

        await expect(
          h.adapter.generateText(
            requestOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_EXECUTION_FAILED",
          message:
            "AI tool execution failed",
        });
      }
    );

    test(
      "Mismatched tool result count is rejected",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        h.boundInvoke.mockResolvedValue(
          toolResponse([
            makeCall(),
          ])
        );

        session.runToolCalls
          .mockResolvedValueOnce([]);

        await expect(
          h.adapter.generateText(
            requestOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_EXECUTION_FAILED",
        });
      }
    );

    // ==============================================
    // 6. TOOL ROUND LIMIT
    // ==============================================

    test(
      "More than six tool rounds are rejected",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        for (
          let index = 0;
          index < 7;
          index++
        ) {
          h.boundInvoke.mockResolvedValueOnce(
            toolResponse([
              makeCall(
                `call_${index + 1}`
              ),
            ])
          );
        }

        await expect(
          h.adapter.generateText(
            requestOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_ROUND_LIMIT",
          status: 400,
        });

        expect(h.boundInvoke)
          .toHaveBeenCalledTimes(7);

        expect(session.runToolCalls)
          .toHaveBeenCalledTimes(6);
      }
    );

    // ==============================================
    // 7. PROVIDER FAILURE HANDLING
    // ==============================================

    test(
      "Provider errors before tool execution preserve fallback status",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        h.boundInvoke.mockRejectedValue(
          Object.assign(
            new Error(
              "Provider rate limit"
            ),
            {
              status: 429,
              code:
                "RESOURCE_EXHAUSTED",
            }
          )
        );

        await expect(
          h.adapter.generateText(
            requestOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "RESOURCE_EXHAUSTED",
          status: 429,
        });

        expect(session.runToolCalls)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Provider failures after tool execution prevent key fallback",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        h.boundInvoke
          .mockResolvedValueOnce(
            toolResponse([
              makeCall(),
            ])
          )
          .mockRejectedValueOnce(
            Object.assign(
              new Error(
                "Provider temporarily unavailable"
              ),
              {
                status: 503,
                code: "UNAVAILABLE",
              }
            )
          );

        await expect(
          h.adapter.generateText(
            requestOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CHAIN_INTERRUPTED",
          status: 400,
        });

        expect(session.runToolCalls)
          .toHaveBeenCalledTimes(1);

        expect(h.boundInvoke)
          .toHaveBeenCalledTimes(2);
      }
    );

    test(
      "Previously used tool session prevents unsafe retry",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        session.getUsedCount
          .mockReturnValue(1);

        h.boundInvoke.mockRejectedValue(
          Object.assign(
            new Error(
              "Provider timeout"
            ),
            {
              status: 504,
              code:
                "DEADLINE_EXCEEDED",
            }
          )
        );

        await expect(
          h.adapter.generateText(
            requestOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CHAIN_INTERRUPTED",
          status: 400,
        });
      }
    );

    test(
      "Safety-blocked responses are never treated as successful",
      async () => {
        const h = createHarness();

        h.normalInvoke.mockResolvedValue({
          content: "",

          response_metadata: {
            finish_reason: "SAFETY",
          },
        });

        await expect(
          h.adapter.generateText({
            apiKey: API_KEY,
            input: INPUT,
          })
        ).rejects.toMatchObject({
          code: "SAFETY_BLOCKED",
          status: 422,
          kind: "safety",
        });
      }
    );

    // ==============================================
    // 8. CANCELLATION
    // ==============================================

    test(
      "Cancelled requests never create a Gemini model",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        controller.abort();

        await expect(
          h.adapter.generateText({
            apiKey: API_KEY,
            input: INPUT,
            signal:
              controller.signal,
          })
        ).rejects.toMatchObject({
          code:
            "AI_REQUEST_CANCELLED",
        });

        expect(h.createModel)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Abort signal is passed to Gemini and tool executor",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        const controller =
          new AbortController();

        h.boundInvoke
          .mockResolvedValueOnce(
            toolResponse([
              makeCall(),
            ])
          )
          .mockResolvedValueOnce(
            textResponse(
              "Purchase retrieved."
            )
          );

        const result =
          await h.adapter.generateText(
            requestOptions(
              session,
              {
                signal:
                  controller.signal,
              }
            )
          );

        expect(result).toBe(
          "Purchase retrieved."
        );

        expect(h.boundInvoke)
          .toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({
              timeout: 2000,

              signal:
                controller.signal,
            })
          );

        expect(session.runToolCalls)
          .toHaveBeenCalledWith(
            expect.any(Array),
            {
              signal:
                controller.signal,
            }
          );
      }
    );

    test(
      "Cancellation during tool execution stops further Gemini calls",
      async () => {
        const h = createHarness();

        const session =
          createMockSession();

        const controller =
          new AbortController();

        h.boundInvoke.mockResolvedValue(
          toolResponse([
            makeCall(),
          ])
        );

        session.runToolCalls
          .mockImplementationOnce(
            async () => {
              controller.abort();

              return [
                {
                  tool_call_id:
                    "call_1",

                  name:
                    "get_my_purchases",

                  content: "{}",
                },
              ];
            }
          );

        await expect(
          h.adapter.generateText(
            requestOptions(
              session,
              {
                signal:
                  controller.signal,
              }
            )
          )
        ).rejects.toMatchObject({
          code:
            "AI_REQUEST_CANCELLED",
        });

        expect(h.boundInvoke)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ==============================================
    // 9. PUBLIC API COMPATIBILITY
    // ==============================================

    // ==================================================
    // Phase 6 - Medical RAG adapter compatibility
    // ==================================================

    test(
      "Medical RAG definition binds and executes successfully",
      async () => {
        const h = createHarness();

        const session = createMockSession();

        const definition = {
          name: "search_verified_medical_knowledge",
          description:
            "Search approved medical references with citations.",
          parameters: {
            type: "object",
            properties: {
              query: {
                type: "string",
                minLength: 1,
                maxLength: 500,
              },
              limit: {
                type: "integer",
                minimum: 1,
                maximum: 8,
              },
            },
            required: ["query"],
            additionalProperties: false,
          },
        };

        const call = makeCall(
          "rag_call_1",
          "search_verified_medical_knowledge",
          {
            query: "What are asthma symptoms?",
            limit: 3,
          }
        );

        h.boundInvoke
          .mockResolvedValueOnce(
            toolResponse([call])
          )
          .mockResolvedValueOnce(
            textResponse(
              "Asthma is a condition affecting airways."
            )
          );

        const result = await h.adapter.generateText(
          requestOptions(session, {
            toolDefinitions: [definition],
          })
        );

        expect(result).toBe(
          "Asthma is a condition affecting airways."
        );

        expect(h.model.bindTools)
          .toHaveBeenCalledWith([
            {
              type: "function",
              function: {
                name: definition.name,
                description: definition.description,
                parameters: definition.parameters,
              },
            },
          ]);

        expect(session.runToolCalls)
          .toHaveBeenCalledWith(
            [call],
            { signal: undefined }
          );

        const messages =
          h.boundInvoke.mock.calls[1][0];

        expect(messages.at(-1)).toMatchObject({
          messageType: "tool",
          name: "search_verified_medical_knowledge",
          tool_call_id: "rag_call_1",
        });
      }
    );

    test(
      "Medical RAG execution errors remain sanitized",
      async () => {
        const h = createHarness();

        const session = createMockSession();

        const definition = {
          name: "search_verified_medical_knowledge",
          description:
            "Search approved medical references.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
            },
            required: ["query"],
            additionalProperties: false,
          },
        };

        h.boundInvoke.mockResolvedValue(
          toolResponse([
            makeCall(
              "rag_error",
              "search_verified_medical_knowledge",
              { query: "medicine warnings" }
            ),
          ])
        );

        session.runToolCalls
          .mockRejectedValueOnce(
            new Error("PRIVATE_ATLAS_CREDENTIALS")
          );

        await expect(
          h.adapter.generateText(
            requestOptions(session, {
              toolDefinitions: [definition],
            })
          )
        ).rejects.toMatchObject({
          code: "AI_TOOL_EXECUTION_FAILED",
          status: 400,
          message: "AI tool execution failed",
        });

        expect(h.makeToolMessage)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Fifteen registered tool definitions are accepted",
      async () => {
        const h = createHarness();

        const session = createMockSession();

        const definitions = Array.from(
          { length: 15 },
          (_, index) => ({
            name: `read_only_tool_${index}`,
            description: "Approved read-only tool",
            parameters: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
          })
        );

        h.boundInvoke.mockResolvedValue(
          textResponse("OK")
        );

        const result = await h.adapter.generateText(
          requestOptions(session, {
            toolDefinitions: definitions,
          })
        );

        expect(result).toBe("OK");

        expect(h.model.bindTools)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Adapter retains its Phase 4 public exports",
      () => {
        const adapterModule =
          require(
            "../../../ai/services/gemini.adapter"
          );

        expect(
          Object.keys(adapterModule).sort()
        ).toEqual([
          "GeminiAdapterError",
          "createGeminiAdapter",
        ].sort());

        expect(
          GeminiAdapterError
        ).toBeDefined();
      }
    );

  }
);

// ==================================================
// OPTIONAL DIAGNOSTICS REGRESSION TESTS
// ==================================================

describe("Gemini adapter opt-in chain diagnostics", () => {
  const previousValue = process.env.AI_GEMINI_CHAIN_DIAGNOSTICS;
  let warning;

  beforeEach(() => {
    warning = jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warning.mockRestore();
    if (previousValue === undefined) {
      delete process.env.AI_GEMINI_CHAIN_DIAGNOSTICS;
    } else {
      process.env.AI_GEMINI_CHAIN_DIAGNOSTICS = previousValue;
    }
  });

  test("shows the provider failure stage, never raw provider messages", async () => {
    process.env.AI_GEMINI_CHAIN_DIAGNOSTICS = "1";
    const h = createHarness();
    const session = createMockSession();
    h.boundInvoke
      .mockResolvedValueOnce(toolResponse([makeCall()]))
      .mockRejectedValueOnce(Object.assign(
        new Error("SECRET_PRIVATE_PROVIDER_MESSAGE"),
        { status: 503, code: "UNAVAILABLE" }
      ));

    await expect(
      h.adapter.generateText(requestOptions(session))
    ).rejects.toMatchObject({
      code: "AI_TOOL_CHAIN_INTERRUPTED",
      status: 400,
    });

    const logs = warning.mock.calls.map((parts) => parts.join(" ")).join("\n");
    expect(logs).toContain('"event":"chain_failed"');
    expect(logs).toContain('"stage":"invoke_model"');
    expect(logs).toContain('"round":2');
    expect(logs).toContain('"completedToolBatch":true');
    expect(logs).toContain('"errorCode":"UNAVAILABLE"');
    expect(logs).toContain('"errorStatus":503');
    expect(logs).not.toContain("SECRET_PRIVATE_PROVIDER_MESSAGE");
    expect(session.runToolCalls).toHaveBeenCalledTimes(1);
    expect(h.boundInvoke).toHaveBeenCalledTimes(2);
  });

  test("diagnostics are silent when the flag is disabled", async () => {
    delete process.env.AI_GEMINI_CHAIN_DIAGNOSTICS;
    const h = createHarness();
    const session = createMockSession();
    h.boundInvoke
      .mockResolvedValueOnce(toolResponse([makeCall()]))
      .mockRejectedValueOnce(new Error("provider failed"));

    await expect(
      h.adapter.generateText(requestOptions(session))
    ).rejects.toHaveProperty("code", "AI_TOOL_CHAIN_INTERRUPTED");

    expect(warning).not.toHaveBeenCalled();
  });
});
