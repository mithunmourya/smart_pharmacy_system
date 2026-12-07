
"use strict";

// ==================================================
// PHASE 5 - STEP 17I
// CHAT ORCHESTRATOR + PHARMACY TOOL TESTS
//
// Mocked MongoDB chat service.
// Mocked Gemini key manager.
// Mocked pharmacy tool registry and executor.
//
// No external service connections.
// ==================================================

const {
  createChatOrchestrator,
  ChatAiError,
} = require(
  "../../../ai/services/chat.orchestrator"
);

// ==================================================
// TEST DATA
// ==================================================

const CONVERSATION_ID =
  "507f1f77bcf86cd799439011";

const REQUEST_ID =
  "ba85598f-a364-4cef-a507-41fd0e964917";

const CURRENT_MESSAGE = {
  sender: "user",
  sequence: 9,
  content: "Show my recent purchases",
  conversationId: CONVERSATION_ID,
};

const ASSISTANT_MESSAGE = {
  sender: "assistant",
  sequence: 10,
  content: "Here are your recent purchases.",
  conversationId: CONVERSATION_ID,
};

const HISTORY = [
  {
    sender: "user",
    sequence: 7,
    content: "Hello",
    conversationId: CONVERSATION_ID,
  },
  {
    sender: "assistant",
    sequence: 8,
    content: "Hello! How can I help?",
    conversationId: CONVERSATION_ID,
  },
];

const MODEL_INPUT = [
  {
    role: "system",
    content: "You are a pharmacy assistant.",
  },
  {
    role: "user",
    content: "Show my recent purchases",
  },
];

const USERS = {
  Admin: {
    role: "Admin",
    userId: 1,
  },
  Pharmacist: {
    role: "Pharmacist",
    userId: 2,
  },
  Customer: {
    role: "Customer",
    userId: 101,
  },
};

const ROLE_TO_DEFINITIONS = {
  Admin: [
    { name: "search_medicines" },
    { name: "get_inventory_summary" },
  ],
  Pharmacist: [
    { name: "search_medicines" },
    { name: "get_low_stock_medicines" },
  ],
  Customer: [
    { name: "search_public_medicines" },
    { name: "get_my_purchases" },
  ],
};

// ==================================================
// TEST HARNESS
// ==================================================

function createHarness({
  enablePharmacyTools = true,
} = {}) {

  // ----------------------------------------------
  // MOCK MONGODB CHAT LIFECYCLE
  // ----------------------------------------------

  const chatService = {
    beginMessageRequest: jest.fn(
      async () => ({
        state: "started",
        userMessage: CURRENT_MESSAGE,
        memoryVersion: 3,
      })
    ),

    getRecentContextMessages: jest.fn(
      async () => HISTORY
    ),

    completeMessageRequest: jest.fn(
      async () => ({
        userMessage: CURRENT_MESSAGE,
        assistantMessage:
          ASSISTANT_MESSAGE,
      })
    ),

    failMessageRequest: jest.fn(
      async () => undefined
    ),
  };

  // ----------------------------------------------
  // MOCK GEMINI KEY MANAGER
  // ----------------------------------------------

  const keyManager = {
    generate: jest.fn(
      async () => ({
        text:
          "  Here are your recent purchases.  ",
        slot: 1,
      })
    ),
  };

  // ----------------------------------------------
  // MOCK CONTEXT CREATION
  // ----------------------------------------------

  const validateQuestion = jest.fn(
    (content) => content.trim()
  );

  const makeMessages = jest.fn(
    () => MODEL_INPUT
  );

  // ----------------------------------------------
  // MOCK ROLE-AUTHORIZED REGISTRY
  // ----------------------------------------------

  const getToolDefinitions = jest.fn(
    (role) =>
      ROLE_TO_DEFINITIONS[role] || []
  );

  // ----------------------------------------------
  // MOCK SECURE TOOL SESSION
  // ----------------------------------------------

  const toolSession = {
    runToolCalls: jest.fn(
      async () => []
    ),

    getUsedCount: jest.fn(
      () => 0
    ),

    getRemainingCount: jest.fn(
      () => 6
    ),
  };

  const makeToolSession = jest.fn(
    () => toolSession
  );

  // ----------------------------------------------
  // CREATE TESTED ORCHESTRATOR
  // ----------------------------------------------

  const orchestrator =
    createChatOrchestrator({
      chatService,
      keyManager,
      validateQuestion,
      makeMessages,
      getToolDefinitions,
      makeToolSession,
      enablePharmacyTools,
    });

  // ----------------------------------------------
  // SEND MOCK CHAT REQUEST
  // ----------------------------------------------

  function send(overrides = {}) {
    return orchestrator.sendMessage({
      user: USERS.Customer,
      conversationId:
        CONVERSATION_ID,
      content:
        CURRENT_MESSAGE.content,
      clientRequestId: REQUEST_ID,
      ...overrides,
    });
  }

  return {
    orchestrator,
    chatService,
    keyManager,
    validateQuestion,
    makeMessages,
    getToolDefinitions,
    makeToolSession,
    toolSession,
    send,
  };
}

// ==================================================
// TEST SUITE
// ==================================================

describe(
  "Phase 5 - Step 17I - Chat Orchestrator Tools",
  () => {

    // ==============================================
    // 1. SUCCESSFUL AUTHENTICATED CHAT
    // ==============================================

    test(
      "Customer chat generates and persists an AI reply",
      async () => {
        const h = createHarness();

        const response =
          await h.send();

        expect(response.status).toBe(201);

        expect(response.data)
          .toEqual({
            conversationId:
              CONVERSATION_ID,

            userMessage:
              CURRENT_MESSAGE,

            assistantMessage:
              ASSISTANT_MESSAGE,

            state: "completed",
          });

        expect(h.keyManager.generate)
          .toHaveBeenCalledTimes(1);

        expect(
          h.chatService.completeMessageRequest
        ).toHaveBeenCalledTimes(1);

        expect(
          h.chatService.failMessageRequest
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Authenticated user and request ID reach MongoDB lifecycle",
      async () => {
        const h = createHarness();

        await h.send();

        expect(
          h.chatService.beginMessageRequest
        ).toHaveBeenCalledWith({
          user: USERS.Customer,

          conversationId:
            CONVERSATION_ID,

          content:
            CURRENT_MESSAGE.content,

          clientRequestId:
            REQUEST_ID,
        });
      }
    );

    test(
      "Recent history is requested with the correct sequence",
      async () => {
        const h = createHarness();

        await h.send();

        expect(
          h.chatService.getRecentContextMessages
        ).toHaveBeenCalledWith({
          user: USERS.Customer,

          conversationId:
            CONVERSATION_ID,

          beforeSequence: 9,

          limit: 20,
        });
      }
    );

    test(
      "Role and authorized history reach the prompt builder",
      async () => {
        const h = createHarness();

        await h.send();

        expect(h.makeMessages)
          .toHaveBeenCalledWith({
            role: "Customer",

            currentMessage:
              CURRENT_MESSAGE,

            history: HISTORY,
          });
      }
    );

    test(
      "Only the final Gemini answer is saved",
      async () => {
        const h = createHarness();

        await h.send();

        expect(
          h.chatService.completeMessageRequest
        ).toHaveBeenCalledWith({
          user: USERS.Customer,

          conversationId:
            CONVERSATION_ID,

          clientRequestId:
            REQUEST_ID,

          memoryVersion: 3,

          content:
            "Here are your recent purchases.",
        });
      }
    );

    // ==============================================
    // 2. ROLE-SPECIFIC TOOL REGISTRATION
    // ==============================================

    test.each([
      "Admin",
      "Pharmacist",
      "Customer",
    ])(
      "%s receives tools for its authenticated role",
      async (role) => {
        const h = createHarness();

        await h.send({
          user: USERS[role],
        });

        expect(
          h.getToolDefinitions
        ).toHaveBeenCalledTimes(1);

        expect(
          h.getToolDefinitions
        ).toHaveBeenCalledWith(
          role
        );

        const options =
          h.keyManager.generate
            .mock.calls[0][1];

        expect(
          options.toolDefinitions
        ).toBe(
          ROLE_TO_DEFINITIONS[role]
        );

        expect(
          options.toolSession
        ).toBe(h.toolSession);
      }
    );

    test(
      "Customer tool session receives trusted backend identity",
      async () => {
        const h = createHarness();

        await h.send();

        expect(
          h.makeToolSession
        ).toHaveBeenCalledTimes(1);

        expect(
          h.makeToolSession
        ).toHaveBeenCalledWith({
          trustedAuthContext: {
            role: "Customer",
            userId: 101,
          },
        });

        const auth =
          h.makeToolSession
            .mock.calls[0][0]
            .trustedAuthContext;

        expect(
          Object.isFrozen(auth)
        ).toBe(true);
      }
    );

    test(
      "Changing the original user does not change the tool identity snapshot",
      async () => {
        const h = createHarness();

        const user = {
          role: "Customer",
          userId: 101,
        };

        await h.send({ user });

        const auth =
          h.makeToolSession
            .mock.calls[0][0]
            .trustedAuthContext;

        user.role = "Admin";
        user.userId = 999;

        expect(auth).toEqual({
          role: "Customer",
          userId: 101,
        });
      }
    );

    test(
      "Gemini receives the conversation, tool definitions and session",
      async () => {
        const h = createHarness();

        await h.send();

        expect(
          h.keyManager.generate
        ).toHaveBeenCalledTimes(1);

        const [input, options] =
          h.keyManager.generate
            .mock.calls[0];

        expect(input).toBe(
          MODEL_INPUT
        );

        expect(
          options.toolDefinitions
        ).toBe(
          ROLE_TO_DEFINITIONS.Customer
        );

        expect(
          options.toolSession
        ).toBe(h.toolSession);

        expect(
          options.signal
        ).toBeInstanceOf(
          AbortSignal
        );
      }
    );

    test(
      "Different new requests receive different tool sessions",
      async () => {
        const h = createHarness();

        const sessions = [
          {
            runToolCalls:
              jest.fn(),
            getUsedCount:
              () => 0,
            getRemainingCount:
              () => 6,
          },
          {
            runToolCalls:
              jest.fn(),
            getUsedCount:
              () => 0,
            getRemainingCount:
              () => 6,
          },
        ];

        h.makeToolSession
          .mockReturnValueOnce(
            sessions[0]
          )
          .mockReturnValueOnce(
            sessions[1]
          );

        await h.send();

        await h.send({
          clientRequestId:
            "4bf1ec6e-04b2-4653-bc4f-c772408f7cd6",
        });

        expect(
          h.makeToolSession
        ).toHaveBeenCalledTimes(2);

        const firstOptions =
          h.keyManager.generate
            .mock.calls[0][1];

        const secondOptions =
          h.keyManager.generate
            .mock.calls[1][1];

        expect(
          firstOptions.toolSession
        ).toBe(sessions[0]);

        expect(
          secondOptions.toolSession
        ).toBe(sessions[1]);

        expect(
          firstOptions.toolSession
        ).not.toBe(
          secondOptions.toolSession
        );
      }
    );

    // ==============================================
    // 3. PHASE 4 COMPATIBILITY
    // ==============================================

    test(
      "Text-only mode does not create pharmacy tools",
      async () => {
        const h = createHarness({
          enablePharmacyTools: false,
        });

        await h.send();

        expect(
          h.getToolDefinitions
        ).not.toHaveBeenCalled();

        expect(
          h.makeToolSession
        ).not.toHaveBeenCalled();

        const options =
          h.keyManager.generate
            .mock.calls[0][1];

        expect(options)
          .not.toHaveProperty(
            "toolDefinitions"
          );

        expect(options)
          .not.toHaveProperty(
            "toolSession"
          );

        expect(
          options.signal
        ).toBeInstanceOf(
          AbortSignal
        );
      }
    );

    test(
      "Text-only chat still saves a successful reply",
      async () => {
        const h = createHarness({
          enablePharmacyTools: false,
        });

        const response =
          await h.send();

        expect(response.status)
          .toBe(201);

        expect(
          h.chatService.completeMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Tool configuration must use a boolean feature flag",
      () => {
        expect(() =>
          createChatOrchestrator({
            chatService: {},
            keyManager: {
              generate: jest.fn(),
            },
            enablePharmacyTools:
              "true",
          })
        ).toThrow(
          "Invalid chat AI orchestrator configuration"
        );
      }
    );

    // ==============================================
    // 4. DUPLICATE REQUEST SAFETY
    // ==============================================

    test(
      "Completed duplicate reuses the saved answer",
      async () => {
        const h = createHarness();

        h.chatService.beginMessageRequest
          .mockResolvedValueOnce({
            state: "completed",
            userMessage:
              CURRENT_MESSAGE,
            assistantMessage:
              ASSISTANT_MESSAGE,
          });

        const response =
          await h.send();

        expect(response.status)
          .toBe(200);

        expect(response.data.state)
          .toBe("completed");

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();

        expect(
          h.makeToolSession
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.completeMessageRequest
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Processing duplicate does not call Gemini or tools",
      async () => {
        const h = createHarness();

        h.chatService.beginMessageRequest
          .mockResolvedValueOnce({
            state: "processing",
            userMessage:
              CURRENT_MESSAGE,
          });

        const response =
          await h.send();

        expect(response.status)
          .toBe(202);

        expect(response.data.state)
          .toBe("processing");

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();

        expect(
          h.makeToolSession
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.getRecentContextMessages
        ).not.toHaveBeenCalled();
      }
    );

    // ==============================================
    // 5. INVALID AUTHENTICATION
    // ==============================================

    test.each([
      {
        role: "Unknown",
        userId: 101,
      },
      {
        role: "Customer",
        userId: 0,
      },
      {
        role: "Customer",
        userId: -1,
      },
      {
        role: "Customer",
        userId: "101",
      },
      {
        role: "Customer",
        userId: 1.5,
      },
    ])(
      "Invalid authenticated user %p cannot create a tool session",
      async (user) => {
        const h = createHarness();

        await expect(
          h.send({ user })
        ).rejects.toMatchObject({
          status: 401,
          code:
            "AI_AUTH_CONTEXT_INVALID",
        });

        expect(
          h.makeToolSession
        ).not.toHaveBeenCalled();

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ==============================================
    // 6. TOOL REGISTRATION FAILURES
    // ==============================================

    test(
      "Empty authorized tool definitions fail closed",
      async () => {
        const h = createHarness();

        h.getToolDefinitions
          .mockReturnValueOnce([]);

        await expect(
          h.send()
        ).rejects.toMatchObject({
          status: 503,
          code:
            "AI_TOOLS_UNAVAILABLE",
        });

        expect(
          h.makeToolSession
        ).not.toHaveBeenCalled();

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Invalid tool execution session fails closed",
      async () => {
        const h = createHarness();

        h.makeToolSession
          .mockReturnValueOnce({
            runToolCalls:
              jest.fn(),
          });

        await expect(
          h.send()
        ).rejects.toMatchObject({
          status: 503,
          code:
            "AI_TOOLS_UNAVAILABLE",
        });

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Unexpected registry errors are sanitized",
      async () => {
        const h = createHarness();

        h.getToolDefinitions
          .mockImplementationOnce(
            () => {
              throw new Error(
                "Private internal registry details"
              );
            }
          );

        await expect(
          h.send()
        ).rejects.toMatchObject({
          status: 503,
          code:
            "AI_SERVICE_UNAVAILABLE",
          message:
            "The AI service is temporarily unavailable",
        });

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ==============================================
    // 7. GEMINI FAILURE RECOVERY
    // ==============================================

    test(
      "Gemini failure releases the MongoDB request lease",
      async () => {
        const h = createHarness();

        h.keyManager.generate
          .mockRejectedValueOnce(
            new Error(
              "Private Gemini provider details"
            )
          );

        await expect(
          h.send()
        ).rejects.toMatchObject({
          status: 503,
          code:
            "AI_SERVICE_UNAVAILABLE",
        });

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledWith({
          user: USERS.Customer,

          conversationId:
            CONVERSATION_ID,

          clientRequestId:
            REQUEST_ID,

          memoryVersion: 3,
        });

        expect(
          h.chatService.completeMessageRequest
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Gemini quota failure returns a sanitized 429",
      async () => {
        const h = createHarness();

        const error = Object.assign(
          new Error(
            "Private Gemini quota details"
          ),
          {
            name:
              "GeminiKeyManagerError",

            status: 429,

            code:
              "AI_QUOTA_UNAVAILABLE",
          }
        );

        h.keyManager.generate
          .mockRejectedValueOnce(error);

        await expect(
          h.send()
        ).rejects.toMatchObject({
          status: 429,
          code:
            "AI_QUOTA_UNAVAILABLE",

          message:
            "AI capacity is temporarily unavailable",
        });

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Gemini safety block returns a sanitized error",
      async () => {
        const h = createHarness();

        h.keyManager.generate
          .mockRejectedValueOnce(
            Object.assign(
              new Error(
                "Provider safety details"
              ),
              {
                name:
                  "GeminiKeyManagerError",

                code:
                  "AI_RESPONSE_BLOCKED",

                status: 422,
              }
            )
          );

        await expect(
          h.send()
        ).rejects.toMatchObject({
          status: 422,
          code:
            "AI_RESPONSE_BLOCKED",
        });

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Empty Gemini answer is not persisted",
      async () => {
        const h = createHarness();

        h.keyManager.generate
          .mockResolvedValueOnce({
            text: " ",
            slot: 1,
          });

        await expect(
          h.send()
        ).rejects.toMatchObject({
          code:
            "AI_EMPTY_RESPONSE",
          status: 503,
        });

        expect(
          h.chatService.completeMessageRequest
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "MongoDB completion failure does not return unsaved AI text",
      async () => {
        const h = createHarness();

        h.chatService.completeMessageRequest
          .mockRejectedValueOnce(
            new Error(
              "Private MongoDB write details"
            )
          );

        await expect(
          h.send()
        ).rejects.toMatchObject({
          status: 503,
          code:
            "AI_SERVICE_UNAVAILABLE",
        });

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "MongoDB cleanup errors do not replace the original sanitized error",
      async () => {
        const h = createHarness();

        h.keyManager.generate
          .mockRejectedValueOnce(
            new Error(
              "Private provider error"
            )
          );

        h.chatService.failMessageRequest
          .mockRejectedValueOnce(
            new Error(
              "Private cleanup error"
            )
          );

        await expect(
          h.send()
        ).rejects.toMatchObject({
          code:
            "AI_SERVICE_UNAVAILABLE",

          message:
            "The AI service is temporarily unavailable",
        });
      }
    );

    // ==============================================
    // 8. INPUT VALIDATION
    // ==============================================

    test(
      "Sensitive input is rejected before MongoDB persistence",
      async () => {
        const h = createHarness();

        h.validateQuestion
          .mockImplementationOnce(
            () => {
              throw new Error(
                "Message contains sensitive credentials"
              );
            }
          );

        await expect(
          h.send()
        ).rejects.toMatchObject({
          status: 400,
          code:
            "AI_SENSITIVE_INPUT",
        });

        expect(
          h.chatService.beginMessageRequest
        ).not.toHaveBeenCalled();

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Invalid input is rejected before MongoDB persistence",
      async () => {
        const h = createHarness();

        h.validateQuestion
          .mockImplementationOnce(
            () => {
              throw new Error(
                "Invalid current user message"
              );
            }
          );

        await expect(
          h.send()
        ).rejects.toMatchObject({
          status: 400,
          code: "INVALID_MESSAGE",
        });

        expect(
          h.chatService.beginMessageRequest
        ).not.toHaveBeenCalled();
      }
    );

    // ==============================================
    // 9. CANCELLATION
    // ==============================================

    test(
      "Cancelled request does not execute Gemini",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        controller.abort();

        await expect(
          h.send({
            signal:
              controller.signal,
          })
        ).rejects.toMatchObject({
          code:
            "AI_REQUEST_CANCELLED",
          status: 503,
        });

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ==============================================
    // 10. EXISTING SERVICE ERRORS
    // ==============================================

    test(
      "Known chat service errors remain intact",
      async () => {
        const h = createHarness();

        const error = Object.assign(
          new Error(
            "Conversation not found"
          ),
          {
            name:
              "ChatServiceError",

            status: 404,

            code:
              "CHAT_CONVERSATION_NOT_FOUND",
          }
        );

        h.chatService.beginMessageRequest
          .mockRejectedValueOnce(error);

        await expect(
          h.send()
        ).rejects.toBe(error);

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();
      }
    );

    // ==============================================
    // 11. PUBLIC EXPORT COMPATIBILITY
    // ==============================================

    test(
      "Orchestrator preserves its public exports",
      () => {
        const moduleExports = require(
          "../../../ai/services/chat.orchestrator"
        );

        expect(
          Object.keys(moduleExports).sort()
        ).toEqual([
          "ChatAiError",
          "DEFAULT_GENERATION_TIMEOUT_MS",
          "createChatOrchestrator",
        ].sort());

        expect(
          ChatAiError
        ).toBeDefined();
      }
    );

  }
);
