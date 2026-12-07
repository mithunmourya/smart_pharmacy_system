
"use strict";

// Phase 6 - Step 3I.2C.1
// Fully mocked Gemini tool execution.
// No Atlas, TiDB or provider calls.

jest.mock(
  "../../../ai/tools/tool.registry",
  () => ({
    getToolDefinitionsForRole: jest.fn(),
    executeRegisteredTool: jest.fn(),
  })
);

const {
  MAX_TOOL_CALLS,
  MAX_ROUNDS,
  GeminiToolTurnError,
  createGeminiToolTurn,
} = require(
  "../../../ai/tools/gemini.tool-turn"
);

const ADMIN = {
  role: "Admin",
  userId: 11,
};

const PHARMACIST = {
  role: "Pharmacist",
  userId: 22,
};

const CUSTOMER = {
  role: "Customer",
  userId: 33,
};

const TOOL =
  "search_verified_medical_knowledge";

const STAFF_TOOL =
  "search_inventory";

const MESSAGES = [
  [
    "system",
    "Answer medical questions using verified evidence.",
  ],
  [
    "human",
    "What are medicine warnings?",
  ],
];

function definition(name) {
  return {
    name,

    description:
      "Read-only authorized tool",

    parameters: {
      type: "object",

      properties: {
        query: {
          type: "string",
        },
      },

      required: ["query"],
      additionalProperties: false,
    },
  };
}

function toolCall(
  id = "call-1",
  name = TOOL,
  args = {
    query: "medicine safety",
  }
) {
  return {
    id,
    name,
    args,
  };
}

function response(
  content = "A safe response.",
  tool_calls = []
) {
  return {
    content,
    tool_calls,
  };
}

function harness({
  replies = [
    response(),
  ],

  executeResult = {
    count: 0,
    matches: [],
  },
} = {}) {
  const queue = [...replies];

  const invoke = jest.fn(
    async () => {
      if (!queue.length) {
        throw new Error(
          "Unexpected provider invocation"
        );
      }

      return queue.shift();
    }
  );

  const bindTools = jest.fn(
    () => ({
      invoke,
    })
  );

  const model = {
    bindTools,
  };

  const getDefinitions = jest.fn(
    (role) =>
      role === "Customer"
        ? [
            definition(TOOL),
          ]
        : [
            definition(STAFF_TOOL),
            definition(TOOL),
          ]
  );

  const executeTool = jest.fn(
    async () =>
      executeResult
  );

  const makeToolMessage = jest.fn(
    (args) => ({
      type: "tool",
      ...args,
    })
  );

  const turn =
    createGeminiToolTurn({
      getDefinitions,
      executeTool,
      makeToolMessage,
    });

  const run = (
    options = {}
  ) =>
    turn.run({
      model,
      messages: MESSAGES,
      trustedAuthContext:
        CUSTOMER,
      ...options,
    });

  return {
    model,
    bindTools,
    invoke,
    getDefinitions,
    executeTool,
    makeToolMessage,
    turn,
    run,
  };
}

describe(
  "Phase 6 - Step 3I.2C.1 - Gemini tool calling",
  () => {

    test(
      "Construction is lazy, immutable, and bounded",
      () => {
        const h = harness();

        expect(
          h.bindTools
        ).not.toHaveBeenCalled();

        expect(
          h.executeTool
        ).not.toHaveBeenCalled();

        expect(
          Object.keys(h.turn)
        ).toEqual(["run"]);

        expect(
          Object.isFrozen(h.turn)
        ).toBe(true);

        expect(MAX_TOOL_CALLS)
          .toBe(6);

        expect(MAX_ROUNDS)
          .toBe(7);

        expect(
          GeminiToolTurnError
        ).toBeInstanceOf(
          Function
        );
      }
    );

    test.each([
      ADMIN,
      PHARMACIST,
      CUSTOMER,
    ])(
      "Authorized $role receives only permitted tool definitions",
      async (auth) => {
        const h = harness();

        const result =
          await h.run({
            trustedAuthContext:
              auth,
          });

        expect(result)
          .toMatchObject({
            text:
              "A safe response.",

            toolCalls:
              0,
          });

        expect(
          h.getDefinitions
        ).toHaveBeenCalledWith(
          auth.role
        );

        const names =
          h.bindTools.mock.calls[0][0]
            .map(
              (item) =>
                item.name
            );

        expect(names)
          .toContain(TOOL);

        expect(
          names.includes(
            STAFF_TOOL
          )
        ).toBe(
          auth.role !== "Customer"
        );

        expect(
          h.executeTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Initial message warns Gemini about untrusted tool data",
      async () => {
        const h = harness();

        await h.run();

        const sent =
          h.invoke.mock.calls[0][0];

        expect(
          sent[0][0]
        ).toBe("system");

        expect(
          sent[0][1]
        ).toMatch(
          /untrusted DATA/i
        );

        expect(
          sent.slice(1)
        ).toEqual(MESSAGES);
      }
    );

    test(
      "Executes the medical tool with server-authenticated identity",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [toolCall()]
            ),

            response(
              "Clinical information."
            ),
          ],
        });

        const result =
          await h.run();

        expect(
          h.invoke
        ).toHaveBeenCalledTimes(
          2
        );

        expect(
          h.executeTool
        ).toHaveBeenCalledTimes(
          1
        );

        expect(
          h.executeTool
        ).toHaveBeenCalledWith({
          trustedAuthContext:
            CUSTOMER,

          toolName:
            TOOL,

          toolArguments: {
            query:
              "medicine safety",
          },
        });

        const history =
          h.invoke.mock.calls[1][0];

        expect(
          history[
            history.length - 2
          ].tool_calls
        ).toHaveLength(1);

        expect(
          history[
            history.length - 1
          ]
        ).toMatchObject({
          type:
            "tool",

          tool_call_id:
            "call-1",

          name:
            TOOL,
        });

        expect(
          history[
            history.length - 1
          ].content
        ).toContain(
          '"untrustedSourceData":true'
        );

        expect(result)
          .toEqual({
            text:
              "Clinical information.",

            toolCalls:
              1,

            medicalCitations: [],
          });
      }
    );

    test(
      "Collects verified medical citations from RAG results",
      async () => {
        const citation = {
          citationId:
            "medical-507f1f77bcf86cd799439011-1",

          sourceUrl:
            "https://medlineplus.gov/asthma.html",

          sourceName:
            "MedlinePlus",
        };

        const h = harness({
          replies: [
            response(
              "",
              [toolCall()]
            ),

            response(
              "Asthma general information."
            ),
          ],

          executeResult: {
            count:
              1,

            matches: [
              {
                content:
                  "Evidence",

                citation,
              },
            ],
          },
        });

        const result =
          await h.run();

        expect(
          result.medicalCitations
        ).toEqual([
          citation,
        ]);

        expect(
          Object.isFrozen(
            result.medicalCitations
          )
        ).toBe(true);
      }
    );

    test(
      "Non-medical tool results do not create medical citations",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [
                toolCall(
                  "call-1",
                  STAFF_TOOL,
                  {
                    query:
                      "medicine",
                  }
                ),
              ]
            ),

            response(
              "Inventory result"
            ),
          ],
        });

        const result =
          await h.run({
            trustedAuthContext:
              ADMIN,
          });

        expect(
          result.medicalCitations
        ).toEqual([]);
      }
    );

    test(
      "Multiple tool calls receive matching ToolMessages",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [
                toolCall(
                  "call-a"
                ),

                toolCall(
                  "call-b"
                ),
              ]
            ),

            response(
              "Both results are available"
            ),
          ],
        });

        const result =
          await h.run();

        const transcript =
          h.invoke.mock.calls[1][0];

        expect(
          h.executeTool
        ).toHaveBeenCalledTimes(
          2
        );

        expect(
          transcript
            .slice(-2)
            .map(
              (msg) =>
                msg.tool_call_id
            )
        ).toEqual([
          "call-a",
          "call-b",
        ]);

        expect(
          result.toolCalls
        ).toBe(2);
      }
    );

    test(
      "Unknown tool is rejected before the batch executes",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [
                toolCall(
                  "allowed",
                  TOOL
                ),

                toolCall(
                  "forbidden",
                  "delete_medicine"
                ),
              ]
            ),
          ],
        });

        await expect(
          h.run()
        ).rejects.toMatchObject({
          status: 422,

          code:
            "AI_TOOL_CALL_REJECTED",
        });

        expect(
          h.executeTool
        ).not.toHaveBeenCalled();
      }
    );

    test.each([
      toolCall(
        "",
        TOOL
      ),

      toolCall(
        "x".repeat(129),
        TOOL
      ),

      toolCall(
        "id",
        TOOL,
        null
      ),

      toolCall(
        "id",
        TOOL,
        []
      ),
    ])(
      "Malformed tool call %p is rejected",
      async (invalidCall) => {
        const h = harness({
          replies: [
            response(
              "",
              [
                invalidCall,
              ]
            ),
          ],
        });

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CALL_REJECTED",
        });

        expect(
          h.executeTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Duplicate tool call IDs are rejected",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [
                toolCall(
                  "same"
                ),
              ]
            ),

            response(
              "",
              [
                toolCall(
                  "same"
                ),
              ]
            ),
          ],
        });

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CALL_REJECTED",
        });

        expect(
          h.executeTool
        ).toHaveBeenCalledTimes(
          1
        );
      }
    );

    test(
      "More than six calls are rejected without executing the oversized batch",
      async () => {
        const calls =
          Array.from(
            {
              length: 7,
            },

            (_, i) =>
              toolCall(
                `id-${i}`
              )
          );

        const h = harness({
          replies: [
            response(
              "",
              calls
            ),
          ],
        });

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_LIMIT_EXCEEDED",
        });

        expect(
          h.executeTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Gemini cannot continue calling tools indefinitely",
      async () => {
        const calls =
          Array.from(
            {
              length: 6,
            },

            (_, i) =>
              response(
                "",
                [
                  toolCall(
                    `id-${i}`
                  ),
                ]
              )
          );

        const h = harness({
          replies: [
            ...calls,

            response(
              "",
              [
                toolCall(
                  "id-6"
                ),
              ]
            ),
          ],
        });

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_LIMIT_EXCEEDED",
        });

        expect(
          h.executeTool
        ).toHaveBeenCalledTimes(
          6
        );
      }
    );

    test.each([
      undefined,
      null,

      {
        userId: 0,
        role: "Customer",
      },

      {
        userId: "33",
        role: "Customer",
      },
    ])(
      "Invalid authentication %p is rejected before Gemini",
      async (auth) => {
        const h = harness();

        await expect(
          h.run({
            trustedAuthContext:
              auth,
          })
        ).rejects.toMatchObject({
          status: 401,

          code:
            "AI_AUTH_CONTEXT_INVALID",
        });

        expect(
          h.bindTools
        ).not.toHaveBeenCalled();
      }
    );

    test.each([
      "Visitor",
      "admin",
      "SuperAdmin",
      "__proto__",
    ])(
      "Unsupported role %s cannot call Gemini tools",
      async (role) => {
        const h = harness();

        await expect(
          h.run({
            trustedAuthContext: {
              role,
              userId: 1,
            },
          })
        ).rejects.toMatchObject({
          status: 403,

          code:
            "AI_TOOL_FORBIDDEN",
        });

        expect(
          h.bindTools
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Missing role tool definitions fail closed",
      async () => {
        const h = harness();

        h.getDefinitions
          .mockReturnValueOnce([]);

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_DEFINITIONS_INVALID",
        });

        expect(
          h.bindTools
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Duplicate tool definitions fail closed",
      async () => {
        const h = harness();

        h.getDefinitions
          .mockReturnValueOnce([
            definition(TOOL),
            definition(TOOL),
          ]);

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_DEFINITIONS_INVALID",
        });
      }
    );

    test(
      "Gemini model must support bindTools",
      async () => {
        const h = harness();

        await expect(
          h.run({
            model: {
              invoke: jest.fn(),
            },
          })
        ).rejects.toMatchObject({
          status: 400,

          code:
            "AI_TOOL_TURN_INVALID",
        });
      }
    );

    test(
      "Already cancelled requests never call Gemini",
      async () => {
        const h = harness();

        const controller =
          new AbortController();

        controller.abort();

        await expect(
          h.run({
            signal:
              controller.signal,
          })
        ).rejects.toMatchObject({
          status: 499,

          code:
            "AI_REQUEST_CANCELLED",
        });

        expect(
          h.bindTools
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Cancellation after Gemini response prevents tool execution",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [toolCall()]
            ),
          ],
        });

        const controller =
          new AbortController();

        h.invoke
          .mockImplementationOnce(
            async () => {
              controller.abort();

              return response(
                "",
                [toolCall()]
              );
            }
          );

        await expect(
          h.run({
            signal:
              controller.signal,
          })
        ).rejects.toMatchObject({
          code:
            "AI_REQUEST_CANCELLED",
        });

        expect(
          h.executeTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Tool failures do not expose private database details",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [toolCall()]
            ),
          ],
        });

        h.executeTool
          .mockRejectedValueOnce(
            new Error(
              "PRIVATE_ATLAS_PASSWORD"
            )
          );

        await expect(
          h.run()
        ).rejects.toMatchObject({
          status: 422,

          code:
            "AI_TOOL_EXECUTION_FAILED",

          message:
            "An authorized AI tool could not complete",
        });
      }
    );

    test(
      "Oversized tool output cannot be sent to Gemini",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [toolCall()]
            ),
          ],

          executeResult: {
            data:
              "x".repeat(25000),
          },
        });

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_RESULT_TOO_LARGE",
        });

        expect(
          h.invoke
        ).toHaveBeenCalledTimes(
          1
        );
      }
    );

    test(
      "Circular tool output fails safely",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [toolCall()]
            ),
          ],
        });

        const obj = {};
        obj.self = obj;

        h.executeTool
          .mockResolvedValueOnce(
            obj
          );

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_RESULT_INVALID",
        });
      }
    );

    test(
      "Empty final Gemini answer is rejected",
      async () => {
        const h = harness({
          replies: [
            response(""),
          ],
        });

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "AI_EMPTY_RESPONSE",
        });
      }
    );

    test(
      "Gemini safety block prevents tool execution",
      async () => {
        const h = harness({
          replies: [
            {
              content: "",

              tool_calls: [
                toolCall(),
              ],

              response_metadata: {
                finish_reason:
                  "SAFETY",
              },
            },
          ],
        });

        await expect(
          h.run()
        ).rejects.toMatchObject({
          code:
            "SAFETY_BLOCKED",

          kind:
            "safety",
        });

        expect(
          h.executeTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Provider failures propagate for five-key retry classification",
      async () => {
        const h = harness();

        const providerError =
          Object.assign(
            new Error(
              "Too many requests"
            ),
            {
              status: 429,
            }
          );

        h.invoke
          .mockRejectedValueOnce(
            providerError
          );

        await expect(
          h.run()
        ).rejects.toBe(
          providerError
        );
      }
    );

    test(
      "Model arguments cannot replace server authentication",
      async () => {
        const h = harness({
          replies: [
            response(
              "",
              [
                toolCall(
                  "call-1",
                  TOOL,
                  {
                    query:
                      "medicine",

                    role:
                      "Admin",

                    userId:
                      999,
                  }
                ),
              ]
            ),

            response(
              "finished"
            ),
          ],
        });

        await h.run();

        const executed =
          h.executeTool.mock.calls[0][0];

        expect(
          executed.trustedAuthContext
        ).toBe(CUSTOMER);

        expect(
          executed.toolArguments.role
        ).toBe("Admin");

        // The real registry rejects model-supplied
        // role and userId before running the handler.
      }
    );

    test(
      "Invalid service configuration is rejected",
      () => {
        expect(() =>
          createGeminiToolTurn({
            executeTool: null,
          })
        ).toThrow(
          "Invalid Gemini tool turn configuration"
        );

        expect(() =>
          createGeminiToolTurn({
            maxToolCalls: 7,
          })
        ).toThrow(
          "Invalid Gemini tool turn configuration"
        );

        expect(() =>
          createGeminiToolTurn({
            maxRounds: 1,
          })
        ).toThrow(
          "Invalid Gemini tool turn configuration"
        );
      }
    );

    test(
      "Public exports are explicit",
      () => {
        expect(
          Object.keys(
            require(
              "../../../ai/tools/gemini.tool-turn"
            )
          ).sort()
        ).toEqual([
          "MAX_TOOL_CALLS",
          "MAX_ROUNDS",
          "GeminiToolTurnError",
          "createGeminiToolTurn",
        ].sort());
      }
    );

  }
);
