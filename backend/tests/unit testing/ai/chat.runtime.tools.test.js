
"use strict";

// ============================================================
// PHASE 5 - STEP 17K
// SHARED CHAT RUNTIME + PHARMACY TOOLS
//
// Unit tests with mocked dependencies.
//
// No live Gemini API.
// No real MongoDB.
// No MySQL or TiDB connections.
// ============================================================

// ============================================================
// MOCK CHAT ORCHESTRATOR
// ============================================================

jest.mock(
  "../../../ai/services/chat.orchestrator",
  () => ({
    createChatOrchestrator: jest.fn(),

    ChatAiError: class ChatAiError extends Error {
      constructor(status, code, message) {
        super(message);

        this.name = "ChatAiError";
        this.status = status;
        this.statusCode = status;
        this.code = code;
      }
    },
  })
);

// ============================================================
// MOCK SHARED GEMINI RUNTIME
// ============================================================

jest.mock(
  "../../../ai/services/gemini.runtime",
  () => ({
    getGeminiRuntime: jest.fn(),
  })
);

// ============================================================
// MOCK MONGODB RATE LIMITER
// ============================================================

jest.mock(
  "../../../ai/services/chat.rateLimit",
  () => ({
    reserveAiMessage: jest.fn(),
  })
);

// ============================================================
// TEST DATA
// ============================================================

const USER = Object.freeze({
  role: "Customer",
  userId: 101,
});

const CONVERSATION_ID =
  "507f1f77bcf86cd799439011";

const REQUEST_ID =
  "e9ac6bf2-978f-482f-a90e-eebd693d92a8";

const CHAT_RESULT = {
  status: 201,

  data: {
    conversationId: CONVERSATION_ID,
    state: "completed",

    assistantMessage: {
      sender: "assistant",
      content:
        "Your pharmacy information is ready.",
    },
  },
};

// ============================================================
// TEST HARNESS
//
// Reload the module in every test to create
// a fresh application-level singleton.
// ============================================================

function createHarness() {
  jest.resetModules();

  const {
    createChatOrchestrator,
    ChatAiError,
  } = require(
    "../../../ai/services/chat.orchestrator"
  );

  const {
    getGeminiRuntime,
  } = require(
    "../../../ai/services/gemini.runtime"
  );

  const {
    reserveAiMessage,
  } = require(
    "../../../ai/services/chat.rateLimit"
  );

  // Mock the shared Gemini key manager.

  const keyManager = {
    generate: jest.fn(),
  };

  // Mock the core orchestrator.

  const sendMessage = jest.fn(
    async () => CHAT_RESULT
  );

  const coreOrchestrator = {
    sendMessage,
  };

  // Configure dependencies.

  getGeminiRuntime.mockReturnValue(
    keyManager
  );

  createChatOrchestrator.mockReturnValue(
    coreOrchestrator
  );

  reserveAiMessage.mockResolvedValue({
    allowed: true,
  });

  // Import only after configuring mocks.

  const runtime = require(
    "../../../ai/services/chat.runtime"
  );

  const request = {
    user: USER,
    conversationId: CONVERSATION_ID,
    content:
      "Show my recent purchases",
    clientRequestId: REQUEST_ID,
  };

  return {
    runtime,
    ChatAiError,

    createChatOrchestrator,
    getGeminiRuntime,
    reserveAiMessage,

    keyManager,
    coreOrchestrator,
    sendMessage,

    request,
  };
}

// ============================================================
// TEST SUITE
// ============================================================

describe(
  "Phase 5 - Step 17K - Shared Chat Runtime Tools",
  () => {

    // ========================================================
    // 1. LAZY INITIALIZATION
    // ========================================================

    test(
      "Importing the runtime does not initialize Gemini",
      () => {
        const h = createHarness();

        expect(h.getGeminiRuntime)
          .not.toHaveBeenCalled();

        expect(h.createChatOrchestrator)
          .not.toHaveBeenCalled();

        expect(h.reserveAiMessage)
          .not.toHaveBeenCalled();
      }
    );

    // ========================================================
    // 2. ENABLE PHARMACY TOOLS
    // ========================================================

    test(
      "Shared runtime enables pharmacy tools",
      () => {
        const h = createHarness();

        h.runtime.getChatOrchestrator();

        expect(h.createChatOrchestrator)
          .toHaveBeenCalledTimes(1);

        expect(h.createChatOrchestrator)
          .toHaveBeenCalledWith({
            keyManager: h.keyManager,

            enablePharmacyTools: true,
          });
      }
    );

    test(
      "Shared runtime uses the existing Gemini runtime",
      () => {
        const h = createHarness();

        h.runtime.getChatOrchestrator();

        expect(h.getGeminiRuntime)
          .toHaveBeenCalledTimes(1);

        expect(h.createChatOrchestrator)
          .toHaveBeenCalledWith(
            expect.objectContaining({
              keyManager: h.keyManager,
            })
          );
      }
    );

    // ========================================================
    // 3. SINGLETON REUSE
    // ========================================================

    test(
      "Repeated runtime access reuses the same orchestrator",
      () => {
        const h = createHarness();

        const first =
          h.runtime.getChatOrchestrator();

        const second =
          h.runtime.getChatOrchestrator();

        expect(first).toBe(second);

        expect(h.getGeminiRuntime)
          .toHaveBeenCalledTimes(1);

        expect(h.createChatOrchestrator)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Shared runtime exposes a frozen orchestrator",
      () => {
        const h = createHarness();

        const orchestrator =
          h.runtime.getChatOrchestrator();

        expect(
          Object.isFrozen(orchestrator)
        ).toBe(true);

        expect(
          typeof orchestrator.sendMessage
        ).toBe("function");

        expect(
          Object.keys(orchestrator)
        ).toEqual(["sendMessage"]);
      }
    );

    // ========================================================
    // 4. MONGODB RATE LIMITING
    // ========================================================

    test(
      "Rate limiting runs before chat execution",
      async () => {
        const h = createHarness();

        const order = [];

        h.reserveAiMessage
          .mockImplementationOnce(
            async () => {
              order.push("rate-limit");
            }
          );

        h.sendMessage
          .mockImplementationOnce(
            async () => {
              order.push("chat");
              return CHAT_RESULT;
            }
          );

        const orchestrator =
          h.runtime.getChatOrchestrator();

        await orchestrator.sendMessage(
          h.request
        );

        expect(order).toEqual([
          "rate-limit",
          "chat",
        ]);
      }
    );

    test(
      "Rate limiter receives the authenticated request identity",
      async () => {
        const h = createHarness();

        const orchestrator =
          h.runtime.getChatOrchestrator();

        await orchestrator.sendMessage(
          h.request
        );

        expect(h.reserveAiMessage)
          .toHaveBeenCalledWith({
            user: USER,

            conversationId:
              CONVERSATION_ID,

            clientRequestId:
              REQUEST_ID,
          });
      }
    );

    test(
      "Rate limiter runs once for every incoming message",
      async () => {
        const h = createHarness();

        const orchestrator =
          h.runtime.getChatOrchestrator();

        await orchestrator.sendMessage(
          h.request
        );

        await orchestrator.sendMessage({
          ...h.request,

          clientRequestId:
            "7fb3bb4a-f12d-4327-a4ef-42d2d52ae538",
        });

        expect(h.reserveAiMessage)
          .toHaveBeenCalledTimes(2);

        expect(h.sendMessage)
          .toHaveBeenCalledTimes(2);

        expect(h.getGeminiRuntime)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ========================================================
    // 5. RATE-LIMIT REJECTION
    // ========================================================

    test(
      "Rate-limited requests never reach the chat orchestrator",
      async () => {
        const h = createHarness();

        const error = Object.assign(
          new Error(
            "AI message rate limit exceeded"
          ),
          {
            status: 429,

            code:
              "AI_RATE_LIMIT_EXCEEDED",
          }
        );

        h.reserveAiMessage
          .mockRejectedValueOnce(error);

        const orchestrator =
          h.runtime.getChatOrchestrator();

        await expect(
          orchestrator.sendMessage(
            h.request
          )
        ).rejects.toBe(error);

        expect(h.sendMessage)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "MongoDB rate limiter failures prevent AI execution",
      async () => {
        const h = createHarness();

        const error = new Error(
          "Mock MongoDB unavailable"
        );

        h.reserveAiMessage
          .mockRejectedValueOnce(error);

        const orchestrator =
          h.runtime.getChatOrchestrator();

        await expect(
          orchestrator.sendMessage(
            h.request
          )
        ).rejects.toBe(error);

        expect(h.sendMessage)
          .not.toHaveBeenCalled();
      }
    );

    // ========================================================
    // 6. CHAT REQUEST FORWARDING
    // ========================================================

    test(
      "Successful requests reach the core orchestrator unchanged",
      async () => {
        const h = createHarness();

        const orchestrator =
          h.runtime.getChatOrchestrator();

        await orchestrator.sendMessage(
          h.request
        );

        expect(h.sendMessage)
          .toHaveBeenCalledTimes(1);

        expect(h.sendMessage)
          .toHaveBeenCalledWith(
            h.request
          );

        expect(
          h.sendMessage.mock.calls[0][0]
        ).toBe(h.request);
      }
    );

    test(
      "Runtime preserves the existing chat response",
      async () => {
        const h = createHarness();

        const orchestrator =
          h.runtime.getChatOrchestrator();

        const response =
          await orchestrator.sendMessage(
            h.request
          );

        expect(response)
          .toEqual(CHAT_RESULT);

        expect(response.status)
          .toBe(201);

        expect(response.data.state)
          .toBe("completed");

        expect(response.data.assistantMessage.content)
          .toBe(
            "Your pharmacy information is ready."
          );
      }
    );

    test(
      "Abort signal reaches the core orchestrator",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        const request = {
          ...h.request,
          signal: controller.signal,
        };

        const orchestrator =
          h.runtime.getChatOrchestrator();

        await orchestrator.sendMessage(
          request
        );

        expect(h.sendMessage)
          .toHaveBeenCalledWith(
            expect.objectContaining({
              signal: controller.signal,
            })
          );
      }
    );

    test(
      "Runtime does not pass chat content to the rate limiter",
      async () => {
        const h = createHarness();

        const orchestrator =
          h.runtime.getChatOrchestrator();

        await orchestrator.sendMessage(
          h.request
        );

        const rateLimitArgs =
          h.reserveAiMessage.mock.calls[0][0];

        expect(rateLimitArgs)
          .not.toHaveProperty("content");

        expect(rateLimitArgs)
          .not.toHaveProperty("signal");

        expect(
          Object.keys(rateLimitArgs).sort()
        ).toEqual([
          "clientRequestId",
          "conversationId",
          "user",
        ]);
      }
    );

    // ========================================================
    // 7. CHAT EXECUTION FAILURES
    // ========================================================

    test(
      "Core orchestrator errors propagate after rate limiting",
      async () => {
        const h = createHarness();

        const error = Object.assign(
          new Error(
            "The AI service is temporarily unavailable"
          ),
          {
            status: 503,

            code:
              "AI_SERVICE_UNAVAILABLE",
          }
        );

        h.sendMessage
          .mockRejectedValueOnce(error);

        const orchestrator =
          h.runtime.getChatOrchestrator();

        await expect(
          orchestrator.sendMessage(
            h.request
          )
        ).rejects.toBe(error);

        expect(h.reserveAiMessage)
          .toHaveBeenCalledTimes(1);

        expect(h.sendMessage)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ========================================================
    // 8. DIRECT WRAPPER CONFIGURATION
    // ========================================================

    test(
      "Invalid orchestrator configuration is rejected",
      () => {
        const h = createHarness();

        expect(() =>
          h.runtime.createRateLimitedOrchestrator({
            orchestrator: null,

            reserve: jest.fn(),
          })
        ).toThrow(
          "Invalid rate-limited chat runtime configuration"
        );
      }
    );

    test(
      "Invalid injected rate limiter is rejected",
      () => {
        const h = createHarness();

        expect(() =>
          h.runtime.createRateLimitedOrchestrator({
            orchestrator:
              h.coreOrchestrator,

            reserve: null,
          })
        ).toThrow(
          "Invalid rate-limited chat runtime configuration"
        );
      }
    );

    test(
      "Custom rate limiter can be injected for testing",
      async () => {
        const h = createHarness();

        const customReserve =
          jest.fn().mockResolvedValue(
            { allowed: true }
          );

        const wrapper =
          h.runtime.createRateLimitedOrchestrator({
            orchestrator:
              h.coreOrchestrator,

            reserve:
              customReserve,
          });

        await wrapper.sendMessage(
          h.request
        );

        expect(customReserve)
          .toHaveBeenCalledTimes(1);

        expect(h.reserveAiMessage)
          .not.toHaveBeenCalled();

        expect(h.sendMessage)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ========================================================
    // 9. INITIALIZATION FAILURE SAFETY
    // ========================================================

    test(
      "Gemini initialization errors are sanitized",
      () => {
        const h = createHarness();

        h.getGeminiRuntime
          .mockImplementationOnce(
            () => {
              throw new Error(
                "PRIVATE_GEMINI_API_KEY_INFORMATION"
              );
            }
          );

        expect(() =>
          h.runtime.getChatOrchestrator()
        ).toThrow(
          "The AI service is temporarily unavailable"
        );

        try {
          h.runtime.getChatOrchestrator();
        } catch (_) {
          // The first assertion verifies the error.
        }

        expect(h.createChatOrchestrator)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Orchestrator construction errors are sanitized",
      () => {
        const h = createHarness();

        h.createChatOrchestrator
          .mockImplementationOnce(
            () => {
              throw new Error(
                "PRIVATE_DATABASE_CONFIGURATION"
              );
            }
          );

        let receivedError;

        try {
          h.runtime.getChatOrchestrator();
        } catch (error) {
          receivedError = error;
        }

        expect(receivedError)
          .toBeInstanceOf(h.ChatAiError);

        expect(receivedError)
          .toMatchObject({
            status: 503,
            code:
              "AI_SERVICE_UNAVAILABLE",

            message:
              "The AI service is temporarily unavailable",
          });

        expect(receivedError.message)
          .not.toContain(
            "PRIVATE_DATABASE_CONFIGURATION"
          );
      }
    );

    test(
      "Failed initialization can be retried",
      () => {
        const h = createHarness();

        h.getGeminiRuntime
          .mockImplementationOnce(
            () => {
              throw new Error(
                "Temporary initialization failure"
              );
            }
          );

        expect(() =>
          h.runtime.getChatOrchestrator()
        ).toThrow(
          "The AI service is temporarily unavailable"
        );

        const recovered =
          h.runtime.getChatOrchestrator();

        expect(
          typeof recovered.sendMessage
        ).toBe("function");

        expect(h.getGeminiRuntime)
          .toHaveBeenCalledTimes(2);

        expect(h.createChatOrchestrator)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ========================================================
    // 10. PUBLIC EXPORTS
    // ========================================================

    test(
      "Chat runtime preserves its original public exports",
      () => {
        const h = createHarness();

        expect(
          Object.keys(h.runtime).sort()
        ).toEqual([
          "createRateLimitedOrchestrator",
          "getChatOrchestrator",
          "registerAdminChatPipeline",
        ].sort());
      }
    );

  }
);
