
"use strict";

// ==================================================
// PHASE 5 - STEP 17G
// SHARED GEMINI RUNTIME TOOL PASS-THROUGH TESTS
//
// Verifies:
// - Five-key manager initialization
// - Existing Phase 4 chat compatibility
// - Phase 5 tool option forwarding
// - Abort signal forwarding
// - Shared runtime configuration
// - Safe initialization failures
//
// No real Gemini, MongoDB, MySQL, or TiDB.
// ==================================================

jest.mock(
  "../../../ai/config/geminiKeys",
  () => ({
    loadGeminiCredentials: jest.fn(),
  })
);

jest.mock(
  "../../../ai/services/gemini.adapter",
  () => ({
    createGeminiAdapter: jest.fn(),
  })
);

jest.mock(
  "../../../ai/services/gemini.keyManager",
  () => ({
    createGeminiKeyManager: jest.fn(),
  })
);

const {
  createGeminiRuntime,
  DEFAULT_GEMINI_MODEL,
  GEMINI_PROVIDER_TIMEOUT_MS,
} = require(
  "../../../ai/services/gemini.runtime"
);

// ==================================================
// MOCK FIVE-KEY CONFIGURATION
// ==================================================

const CREDENTIALS = Array.from(
  { length: 5 },
  (_, index) => ({
    slot: index + 1,
    projectId: `mock-project-${index + 1}`,
    apiKey: `mock-key-${index + 1}`,
  })
);

// ==================================================
// TEST HELPERS
// ==================================================

function makeHarness() {
  const env = {
    GEMINI_MODEL: "  gemini-test-model  ",
  };

  const credentialLoader = jest.fn(
    () => CREDENTIALS
  );

  const generateText = jest.fn();

  const adapterFactory = jest.fn(
    () => ({
      generateText,
    })
  );

  const generate = jest.fn();

  const managerFactory = jest.fn(
    () => ({
      generate,
    })
  );

  const config = {
    env,
    credentialLoader,
    adapterFactory,
    managerFactory,
  };

  return {
    config,
    env,
    credentialLoader,
    adapterFactory,
    managerFactory,
    generateText,
    generate,
  };
}

function makeToolSession() {
  return {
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
}

const TOOL_DEFINITIONS = [
  {
    name: "get_my_purchases",

    description:
      "Retrieve the authenticated customer's purchases.",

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
// UNIT TESTS
// ==================================================

describe(
  "Phase 5 - Step 17G - Shared Gemini Runtime Tools",
  () => {

    // ============================================
    // INITIALIZATION
    // ============================================

    test(
      "Loads five Gemini credentials",
      () => {
        const h = makeHarness();

        createGeminiRuntime(
          h.config
        );

        expect(
          h.credentialLoader
        ).toHaveBeenCalledTimes(1);

        expect(
          h.credentialLoader
        ).toHaveBeenCalledWith(
          h.env
        );
      }
    );

    test(
      "Creates the Gemini adapter with the selected model",
      () => {
        const h = makeHarness();

        createGeminiRuntime(
          h.config
        );

        expect(
          h.adapterFactory
        ).toHaveBeenCalledWith({
          modelName:
            "gemini-test-model",

          timeoutMs: 15000,
        });
      }
    );

    test(
      "Creates the five-key manager with the adapter function",
      () => {
        const h = makeHarness();

        createGeminiRuntime(
          h.config
        );

        expect(
          h.managerFactory
        ).toHaveBeenCalledWith({
          credentials:
            CREDENTIALS,

          generateText:
            h.generateText,

          maxAttempts: 5,
        });
      }
    );

    test(
      "Runtime initialization does not generate any AI response",
      () => {
        const h = makeHarness();

        createGeminiRuntime(
          h.config
        );

        expect(h.generate)
          .not.toHaveBeenCalled();

        expect(h.generateText)
          .not.toHaveBeenCalled();
      }
    );

    // ============================================
    // PHASE 4 BACKWARD COMPATIBILITY
    // ============================================

    test(
      "Ordinary text generation works unchanged",
      async () => {
        const h = makeHarness();

        h.generate.mockResolvedValue({
          text: "Hello from Gemini",
          slot: 1,
        });

        const runtime =
          createGeminiRuntime(
            h.config
          );

        const result =
          await runtime.generate(
            "Hello"
          );

        expect(result).toEqual({
          text: "Hello from Gemini",
          slot: 1,
        });

        expect(h.generate)
          .toHaveBeenCalledWith(
            "Hello",
            undefined
          );

        expect(h.generate)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Ordinary chat forwards the abort signal",
      async () => {
        const h = makeHarness();

        const controller =
          new AbortController();

        h.generate.mockResolvedValue({
          text: "Reply",
          slot: 1,
        });

        const runtime =
          createGeminiRuntime(
            h.config
          );

        await runtime.generate(
          "Hello",
          {
            signal:
              controller.signal,
          }
        );

        expect(h.generate)
          .toHaveBeenCalledWith(
            "Hello",
            {
              signal:
                controller.signal,
            }
          );
      }
    );

    // ============================================
    // PHASE 5 TOOL OPTION FORWARDING
    // ============================================

    test(
      "Tool definitions and execution session reach the manager",
      async () => {
        const h = makeHarness();

        const session =
          makeToolSession();

        const options = {
          toolDefinitions:
            TOOL_DEFINITIONS,

          toolSession:
            session,
        };

        h.generate.mockResolvedValue({
          text: "Your purchases are ready",
          slot: 2,
        });

        const runtime =
          createGeminiRuntime(
            h.config
          );

        const result =
          await runtime.generate(
            "Show my purchases",
            options
          );

        expect(result).toEqual({
          text:
            "Your purchases are ready",
          slot: 2,
        });

        expect(h.generate)
          .toHaveBeenCalledWith(
            "Show my purchases",
            options
          );

        // Preserve exact object references.

        const received =
          h.generate.mock.calls[0][1];

        expect(received)
          .toBe(options);

        expect(
          received.toolSession
        ).toBe(session);

        expect(
          received.toolDefinitions
        ).toBe(TOOL_DEFINITIONS);
      }
    );

    test(
      "Tool configuration and cancellation signal stay together",
      async () => {
        const h = makeHarness();

        const controller =
          new AbortController();

        const session =
          makeToolSession();

        h.generate.mockResolvedValue({
          text: "Done",
          slot: 1,
        });

        const runtime =
          createGeminiRuntime(
            h.config
          );

        await runtime.generate(
          "Check my purchases",
          {
            signal:
              controller.signal,

            toolDefinitions:
              TOOL_DEFINITIONS,

            toolSession:
              session,
          }
        );

        expect(h.generate)
          .toHaveBeenCalledWith(
            "Check my purchases",
            {
              signal:
                controller.signal,

              toolDefinitions:
                TOOL_DEFINITIONS,

              toolSession:
                session,
            }
          );
      }
    );

    test(
      "Runtime reuses the same manager for multiple requests",
      async () => {
        const h = makeHarness();

        h.generate.mockResolvedValue({
          text: "Reply",
          slot: 1,
        });

        const runtime =
          createGeminiRuntime(
            h.config
          );

        await runtime.generate(
          "First message"
        );

        await runtime.generate(
          "Second message",
          {
            toolDefinitions:
              TOOL_DEFINITIONS,

            toolSession:
              makeToolSession(),
          }
        );

        expect(h.managerFactory)
          .toHaveBeenCalledTimes(1);

        expect(h.generate)
          .toHaveBeenCalledTimes(2);
      }
    );

    test(
      "Runtime preserves manager errors without leaking or rewriting them",
      async () => {
        const h = makeHarness();

        const error = Object.assign(
          new Error(
            "Tool-assisted generation failed"
          ),
          {
            code:
              "AI_TOOL_CHAIN_INTERRUPTED",

            status: 503,
          }
        );

        h.generate.mockRejectedValue(
          error
        );

        const runtime =
          createGeminiRuntime(
            h.config
          );

        await expect(
          runtime.generate(
            "Show purchases",
            {
              toolDefinitions:
                TOOL_DEFINITIONS,

              toolSession:
                makeToolSession(),
            }
          )
        ).rejects.toBe(error);
      }
    );

    // ============================================
    // MODEL CONFIGURATION
    // ============================================

    test(
      "Uses the default Gemini model when no model is configured",
      () => {
        const h = makeHarness();

        h.env.GEMINI_MODEL =
          undefined;

        createGeminiRuntime(
          h.config
        );

        expect(
          h.adapterFactory
        ).toHaveBeenCalledWith({
          modelName:
            DEFAULT_GEMINI_MODEL,

          timeoutMs:
            GEMINI_PROVIDER_TIMEOUT_MS,
        });
      }
    );

    test(
      "Whitespace-only model configuration falls back to default",
      () => {
        const h = makeHarness();

        h.env.GEMINI_MODEL = "   ";

        createGeminiRuntime(
          h.config
        );

        expect(
          h.adapterFactory
        ).toHaveBeenCalledWith({
          modelName:
            DEFAULT_GEMINI_MODEL,

          timeoutMs:
            GEMINI_PROVIDER_TIMEOUT_MS,
        });
      }
    );

    test(
      "Non-string Gemini model configuration is rejected",
      () => {
        const h = makeHarness();

        h.env.GEMINI_MODEL = 123;

        expect(() =>
          createGeminiRuntime(
            h.config
          )
        ).toThrow(
          "Invalid Gemini model configuration"
        );
      }
    );

    // ============================================
    // INVALID CONFIGURATION
    // ============================================

    test.each([
      null,
      [],
      CREDENTIALS.slice(0, 4),
      [...CREDENTIALS, {
        slot: 6,
        projectId: "extra",
        apiKey: "extra",
      }],
    ])(
      "Incorrect five-key credential configuration %p is rejected",
      (credentials) => {
        const h = makeHarness();

        h.credentialLoader
          .mockReturnValue(
            credentials
          );

        expect(() =>
          createGeminiRuntime(
            h.config
          )
        ).toThrow(
          "Five Gemini credential slots are required"
        );
      }
    );

    test(
      "Invalid adapter is rejected",
      () => {
        const h = makeHarness();

        h.adapterFactory
          .mockReturnValue({
            generateText: null,
          });

        expect(() =>
          createGeminiRuntime(
            h.config
          )
        ).toThrow(
          "Invalid Gemini adapter"
        );
      }
    );

    test(
      "Invalid key manager is rejected",
      () => {
        const h = makeHarness();

        h.managerFactory
          .mockReturnValue({
            generate: null,
          });

        expect(() =>
          createGeminiRuntime(
            h.config
          )
        ).toThrow(
          "Invalid Gemini key manager"
        );
      }
    );

    test(
      "Invalid environment is rejected",
      () => {
        const h = makeHarness();

        expect(() =>
          createGeminiRuntime({
            ...h.config,
            env: null,
          })
        ).toThrow(
          "Invalid Gemini runtime configuration"
        );
      }
    );

    // ============================================
    // RUNTIME PUBLIC INTERFACE
    // ============================================

    test(
      "Runtime exposes only a frozen generation interface",
      () => {
        const h = makeHarness();

        const runtime =
          createGeminiRuntime(
            h.config
          );

        expect(Object.isFrozen(runtime))
          .toBe(true);

        expect(
          Object.keys(runtime)
        ).toEqual(["generate"]);

        expect(runtime)
          .not.toHaveProperty(
            "credentials"
          );

        expect(runtime)
          .not.toHaveProperty(
            "apiKey"
          );
      }
    );

  }
);
