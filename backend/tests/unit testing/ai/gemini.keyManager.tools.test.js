
"use strict";

// ==================================================
// PHASE 5 - STEP 17F
// GEMINI FIVE-KEY MANAGER TOOL INTEGRATION TESTS
//
// No real Gemini requests.
// No database connections.
// No real API keys.
// ==================================================

const {
  createGeminiKeyManager,
  GeminiKeyManagerError,
} = require(
  "../../../ai/services/gemini.keyManager"
);

// ==================================================
// TEST CREDENTIALS
// ==================================================

const CREDENTIALS = [
  {
    slot: 1,
    projectId: "test-project-1",
    apiKey: "test-key-1",
  },
  {
    slot: 2,
    projectId: "test-project-2",
    apiKey: "test-key-2",
  },
  {
    slot: 3,
    projectId: "test-project-3",
    apiKey: "test-key-3",
  },
];

const TOOL_DEFINITIONS = [
  {
    name: "get_my_purchases",
    description:
      "Retrieve authenticated customer purchases.",
    parameters: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
        },
      },
    },
  },
];

// ==================================================
// TEST HELPERS
// ==================================================

function providerError(
  status,
  code,
  additional = {}
) {
  return Object.assign(
    new Error("Simulated provider failure"),
    {
      status,
      code,
      ...additional,
    }
  );
}

function createToolSession(initialUsed = 0) {
  let usedCount = initialUsed;

  return {
    runToolCalls: jest.fn(
      async () => []
    ),

    getUsedCount: jest.fn(
      () => usedCount
    ),

    getRemainingCount: jest.fn(
      () => 6 - usedCount
    ),

    setUsedCount(value) {
      usedCount = value;
    },
  };
}

function createHarness({
  credentials = CREDENTIALS,
  maxAttempts = 3,
} = {}) {
  const clock = {
    value: 1000,
  };

  const generateText = jest.fn();

  const manager = createGeminiKeyManager({
    credentials,
    generateText,

    now: () => clock.value,

    rateLimitCooldownMs: 1000,
    dailyCooldownMs: 10000,
    outageCooldownMs: 500,

    maxAttempts,
  });

  return {
    manager,
    generateText,
    clock,
  };
}

function toolOptions(session) {
  return {
    toolDefinitions:
      TOOL_DEFINITIONS,

    toolSession: session,
  };
}

function slotsCalled(mock) {
  return mock.mock.calls.map(
    ([args]) => args.slot
  );
}

// ==================================================
// TEST SUITE
// ==================================================

describe(
  "Phase 5 - Step 17F - Gemini Key Manager Tools",
  () => {

    // ==============================================
    // 1. PHASE 4 COMPATIBILITY
    // ==============================================

    test(
      "Ordinary chat returns text and selected key slot",
      async () => {
        const h = createHarness();

        h.generateText.mockResolvedValue(
          "Hello from Gemini"
        );

        const result =
          await h.manager.generate(
            "Hello"
          );

        expect(result).toEqual({
          text: "Hello from Gemini",
          slot: 1,
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);

        expect(h.generateText)
          .toHaveBeenCalledWith({
            apiKey: "test-key-1",
            projectId: "test-project-1",
            slot: 1,
            input: "Hello",
            signal: undefined,
          });
      }
    );

    test(
      "Ordinary chat does not forward tool properties",
      async () => {
        const h = createHarness();

        h.generateText.mockResolvedValue(
          "Normal response"
        );

        await h.manager.generate(
          "Hello"
        );

        const args =
          h.generateText.mock.calls[0][0];

        expect(args)
          .not.toHaveProperty(
            "toolDefinitions"
          );

        expect(args)
          .not.toHaveProperty(
            "toolSession"
          );
      }
    );

    test(
      "Generated answer is trimmed",
      async () => {
        const h = createHarness();

        h.generateText.mockResolvedValue(
          "  Pharmacy assistant reply  "
        );

        const result =
          await h.manager.generate(
            "Hello"
          );

        expect(result).toEqual({
          text:
            "Pharmacy assistant reply",
          slot: 1,
        });
      }
    );

    test(
      "Credentials are attempted in slot order",
      async () => {
        const h = createHarness({
          credentials: [
            CREDENTIALS[2],
            CREDENTIALS[0],
            CREDENTIALS[1],
          ],
        });

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              503,
              "UNAVAILABLE"
            )
          )
          .mockResolvedValue(
            "Fallback succeeded"
          );

        const result =
          await h.manager.generate(
            "Hello"
          );

        expect(result.slot).toBe(2);

        expect(
          slotsCalled(h.generateText)
        ).toEqual([1, 2]);
      }
    );

    // ==============================================
    // 2. TOOL ARGUMENT FORWARDING
    // ==============================================

    test(
      "Tool definitions and session reach the adapter",
      async () => {
        const h = createHarness();

        const session =
          createToolSession();

        h.generateText.mockResolvedValue(
          "Purchase information ready"
        );

        const result =
          await h.manager.generate(
            "Show my purchases",
            toolOptions(session)
          );

        expect(result).toEqual({
          text:
            "Purchase information ready",
          slot: 1,
        });

        expect(h.generateText)
          .toHaveBeenCalledWith(
            expect.objectContaining({
              input:
                "Show my purchases",

              toolDefinitions:
                TOOL_DEFINITIONS,

              toolSession:
                session,
            })
          );

        const received =
          h.generateText.mock.calls[0][0];

        expect(
          received.toolSession
        ).toBe(session);

        expect(
          received.toolDefinitions
        ).toBe(TOOL_DEFINITIONS);
      }
    );

    test(
      "The same unused session is forwarded during fallback",
      async () => {
        const h = createHarness();

        const session =
          createToolSession();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              429,
              "RESOURCE_EXHAUSTED"
            )
          )
          .mockResolvedValue(
            "Second key succeeded"
          );

        const result =
          await h.manager.generate(
            "Show my purchases",
            toolOptions(session)
          );

        expect(result.slot).toBe(2);

        expect(h.generateText)
          .toHaveBeenCalledTimes(2);

        for (
          const [args] of
          h.generateText.mock.calls
        ) {
          expect(args.toolSession)
            .toBe(session);

          expect(args.toolDefinitions)
            .toBe(TOOL_DEFINITIONS);
        }

        expect(session.getUsedCount())
          .toBe(0);
      }
    );

    test(
      "Abort signal is forwarded to adapter",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        h.generateText.mockResolvedValue(
          "Success"
        );

        await h.manager.generate(
          "Hello",
          {
            signal:
              controller.signal,
          }
        );

        expect(h.generateText)
          .toHaveBeenCalledWith(
            expect.objectContaining({
              signal:
                controller.signal,
            })
          );
      }
    );

    // ==============================================
    // 3. INVALID TOOL CONFIGURATION
    // ==============================================

    test(
      "Definitions without a session are rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.manager.generate(
            "Hello",
            {
              toolDefinitions:
                TOOL_DEFINITIONS,
            }
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CONFIGURATION_INVALID",
          status: 503,
        });

        expect(h.generateText)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Session without definitions is rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.manager.generate(
            "Hello",
            {
              toolSession:
                createToolSession(),
            }
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CONFIGURATION_INVALID",
        });

        expect(h.generateText)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Empty tool definitions are rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.manager.generate(
            "Hello",
            {
              toolDefinitions: [],
              toolSession:
                createToolSession(),
            }
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CONFIGURATION_INVALID",
        });

        expect(h.generateText)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Invalid execution session is rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.manager.generate(
            "Hello",
            {
              toolDefinitions:
                TOOL_DEFINITIONS,

              toolSession: {
                runToolCalls:
                  async () => [],
              },
            }
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CONFIGURATION_INVALID",
        });

        expect(h.generateText)
          .not.toHaveBeenCalled();
      }
    );

    // ==============================================
    // 4. SESSION REUSE PROTECTION
    // ==============================================

    test(
      "Previously used tool session cannot start generation",
      async () => {
        const h = createHarness();

        const session =
          createToolSession(1);

        await expect(
          h.manager.generate(
            "Show purchases",
            toolOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CHAIN_INTERRUPTED",
          status: 503,
        });

        expect(h.generateText)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Provider failure after tool execution never rotates keys",
      async () => {
        const h = createHarness();

        const session =
          createToolSession();

        h.generateText
          .mockImplementationOnce(
            async () => {
              session.setUsedCount(1);

              throw providerError(
                503,
                "UNAVAILABLE"
              );
            }
          );

        await expect(
          h.manager.generate(
            "Show my purchases",
            toolOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CHAIN_INTERRUPTED",
          status: 503,
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);

        expect(
          slotsCalled(h.generateText)
        ).toEqual([1]);
      }
    );

    test(
      "Quota failure after a tool executes does not rotate",
      async () => {
        const h = createHarness();

        const session =
          createToolSession();

        h.generateText
          .mockImplementationOnce(
            async () => {
              session.setUsedCount(1);

              throw providerError(
                429,
                "RESOURCE_EXHAUSTED"
              );
            }
          );

        await expect(
          h.manager.generate(
            "Show purchases",
            toolOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CHAIN_INTERRUPTED",
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Tool execution on second key prevents a third attempt",
      async () => {
        const h = createHarness();

        const session =
          createToolSession();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              429,
              "RESOURCE_EXHAUSTED"
            )
          )
          .mockImplementationOnce(
            async () => {
              session.setUsedCount(1);

              throw providerError(
                503,
                "UNAVAILABLE"
              );
            }
          );

        await expect(
          h.manager.generate(
            "Show purchases",
            toolOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CHAIN_INTERRUPTED",
        });

        expect(
          slotsCalled(h.generateText)
        ).toEqual([1, 2]);
      }
    );

    test(
      "A completed session cannot be reused for another request",
      async () => {
        const h = createHarness();

        const session =
          createToolSession();

        h.generateText
          .mockImplementationOnce(
            async () => {
              session.setUsedCount(1);
              return "Purchase found";
            }
          );

        const first =
          await h.manager.generate(
            "Show purchases",
            toolOptions(session)
          );

        expect(first.text)
          .toBe("Purchase found");

        await expect(
          h.manager.generate(
            "Show purchases again",
            toolOptions(session)
          )
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_CHAIN_INTERRUPTED",
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ==============================================
    // 5. PROVIDER FALLBACK
    // ==============================================

    test(
      "Quota error rotates to the next key",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              429,
              "RESOURCE_EXHAUSTED"
            )
          )
          .mockResolvedValue(
            "Fallback response"
          );

        const result =
          await h.manager.generate(
            "Hello"
          );

        expect(result.slot).toBe(2);

        expect(
          slotsCalled(h.generateText)
        ).toEqual([1, 2]);
      }
    );

    test(
      "Quota cooldown prevents immediate reuse of the same project",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              429,
              "RESOURCE_EXHAUSTED"
            )
          )
          .mockResolvedValue(
            "Success"
          );

        await h.manager.generate(
          "First question"
        );

        const firstStatus =
          h.manager.getStatus()
            .find(
              (item) =>
                item.slot === 1
            );

        expect(firstStatus.state)
          .toBe("cooldown");

        expect(firstStatus.retryAt)
          .toBe(2000);

        h.generateText.mockClear();

        await h.manager.generate(
          "Second question"
        );

        expect(
          slotsCalled(h.generateText)
        ).toEqual([2]);
      }
    );

    test(
      "Quota retryAfterMs overrides default cooldown",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              429,
              "RESOURCE_EXHAUSTED",
              {
                retryAfterMs: 3500,
              }
            )
          )
          .mockResolvedValue(
            "Success"
          );

        await h.manager.generate(
          "Hello"
        );

        const status =
          h.manager.getStatus()
            .find(
              (item) =>
                item.slot === 1
            );

        expect(status.retryAt)
          .toBe(4500);
      }
    );

    test(
      "Daily quota receives the configured longer cooldown",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              429,
              "RESOURCE_EXHAUSTED",
              {
                quotaScope: "daily",
                reason: "quota_exceeded",
              }
            )
          )
          .mockResolvedValue(
            "Success"
          );

        await h.manager.generate(
          "Hello"
        );

        const status =
          h.manager.getStatus()
            .find(
              (item) =>
                item.slot === 1
            );

        expect(status.retryAt)
          .toBe(11000);
      }
    );

    test(
      "Expired cooldown makes a key available again",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              429,
              "RESOURCE_EXHAUSTED"
            )
          )
          .mockResolvedValue(
            "Success"
          );

        await h.manager.generate(
          "First request"
        );

        h.clock.value = 2001;

        expect(
          h.manager.getStatus()[0].state
        ).toBe("available");

        h.generateText.mockClear();

        const result =
          await h.manager.generate(
            "Second request"
          );

        expect(result.slot).toBe(1);

        expect(
          slotsCalled(h.generateText)
        ).toEqual([1]);
      }
    );

    test(
      "Invalid credentials disable the affected key",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              401,
              "UNAUTHENTICATED"
            )
          )
          .mockResolvedValue(
            "Second key succeeded"
          );

        const result =
          await h.manager.generate(
            "Hello"
          );

        expect(result.slot).toBe(2);

        expect(
          h.manager.getStatus()[0].state
        ).toBe("disabled");
      }
    );

    test(
      "Billing failure blocks the affected project",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              402,
              "PAYMENT_REQUIRED"
            )
          )
          .mockResolvedValue(
            "Second project succeeded"
          );

        const result =
          await h.manager.generate(
            "Hello"
          );

        expect(result.slot).toBe(2);

        expect(
          h.manager.getStatus()[0].state
        ).toBe("blocked");
      }
    );

    test(
      "Temporary provider failure applies outage cooldown",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              503,
              "UNAVAILABLE"
            )
          )
          .mockResolvedValue(
            "Fallback succeeded"
          );

        await h.manager.generate(
          "Hello"
        );

        const firstStatus =
          h.manager.getStatus()[0];

        expect(firstStatus.state)
          .toBe("cooldown");

        expect(firstStatus.retryAt)
          .toBe(1500);
      }
    );

    test(
      "Keys sharing a project share quota cooldown",
      async () => {
        const sharedCredentials = [
          {
            slot: 1,
            projectId:
              "shared-project",
            apiKey: "key-a",
          },
          {
            slot: 2,
            projectId:
              "shared-project",
            apiKey: "key-b",
          },
          {
            slot: 3,
            projectId:
              "independent-project",
            apiKey: "key-c",
          },
        ];

        const h = createHarness({
          credentials:
            sharedCredentials,
        });

        h.generateText
          .mockRejectedValueOnce(
            providerError(
              429,
              "RESOURCE_EXHAUSTED"
            )
          )
          .mockResolvedValue(
            "Independent project succeeded"
          );

        const result =
          await h.manager.generate(
            "Hello"
          );

        expect(result.slot).toBe(3);

        expect(
          slotsCalled(h.generateText)
        ).toEqual([1, 3]);

        const status =
          h.manager.getStatus();

        expect(status[0].state)
          .toBe("cooldown");

        expect(status[1].state)
          .toBe("cooldown");
      }
    );

    // ==============================================
    // 6. STOP CONDITIONS
    // ==============================================

    test(
      "Safety failure stops without rotating keys",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValue(
            providerError(
              422,
              "SAFETY_BLOCKED",
              {
                kind: "safety",
              }
            )
          );

        await expect(
          h.manager.generate(
            "Unsafe request"
          )
        ).rejects.toMatchObject({
          code:
            "AI_RESPONSE_BLOCKED",
          status: 422,
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Invalid provider requests stop without rotation",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValue(
            providerError(
              400,
              "INVALID_REQUEST"
            )
          );

        await expect(
          h.manager.generate(
            "Hello"
          )
        ).rejects.toMatchObject({
          code:
            "AI_PROVIDER_REJECTED",
          status: 502,
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "All-quota failures return quota unavailable",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValue(
            providerError(
              429,
              "RESOURCE_EXHAUSTED"
            )
          );

        await expect(
          h.manager.generate(
            "Hello"
          )
        ).rejects.toMatchObject({
          code:
            "AI_QUOTA_UNAVAILABLE",
          status: 429,
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(3);
      }
    );

    test(
      "All temporary failures return providers unavailable",
      async () => {
        const h = createHarness();

        h.generateText
          .mockRejectedValue(
            providerError(
              503,
              "UNAVAILABLE"
            )
          );

        await expect(
          h.manager.generate(
            "Hello"
          )
        ).rejects.toMatchObject({
          code:
            "AI_PROVIDERS_UNAVAILABLE",
          status: 503,
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(3);
      }
    );

    test(
      "Configured maximum attempts is enforced",
      async () => {
        const h = createHarness({
          maxAttempts: 1,
        });

        h.generateText
          .mockRejectedValue(
            providerError(
              503,
              "UNAVAILABLE"
            )
          );

        await expect(
          h.manager.generate(
            "Hello"
          )
        ).rejects.toMatchObject({
          code:
            "AI_PROVIDERS_UNAVAILABLE",
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Empty Gemini responses are rejected",
      async () => {
        const h = createHarness();

        h.generateText
          .mockResolvedValue("  ");

        await expect(
          h.manager.generate(
            "Hello"
          )
        ).rejects.toMatchObject({
          code:
            "AI_EMPTY_RESPONSE",
          status: 502,
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Existing manager errors propagate without rotation",
      async () => {
        const h = createHarness();

        const error =
          new GeminiKeyManagerError(
            "TEST_MANAGER_FAILURE",
            "Mock manager failure",
            503
          );

        h.generateText
          .mockRejectedValue(error);

        await expect(
          h.manager.generate(
            "Hello"
          )
        ).rejects.toBe(error);

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ==============================================
    // 7. CANCELLATION
    // ==============================================

    test(
      "Already-aborted request never calls the adapter",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        controller.abort();

        await expect(
          h.manager.generate(
            "Hello",
            {
              signal:
                controller.signal,
            }
          )
        ).rejects.toMatchObject({
          code:
            "AI_REQUEST_CANCELLED",
          status: 499,
        });

        expect(h.generateText)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Cancellation during a failed request prevents fallback",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        h.generateText
          .mockImplementationOnce(
            async () => {
              controller.abort();

              throw providerError(
                503,
                "UNAVAILABLE"
              );
            }
          );

        await expect(
          h.manager.generate(
            "Hello",
            {
              signal:
                controller.signal,
            }
          )
        ).rejects.toMatchObject({
          code:
            "AI_REQUEST_CANCELLED",
        });

        expect(h.generateText)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ==============================================
    // 8. SAFE STATUS AND CONFIGURATION
    // ==============================================

    test(
      "Key status does not expose API keys",
      () => {
        const h = createHarness();

        const status =
          h.manager.getStatus();

        expect(status).toHaveLength(3);

        expect(status[0])
          .toMatchObject({
            slot: 1,
            projectId:
              "test-project-1",
            state: "available",
            retryAt: null,
          });

        for (const item of status) {
          expect(item)
            .not.toHaveProperty("apiKey");

          expect(item)
            .not.toHaveProperty("credentials");
        }
      }
    );

    test(
      "Invalid manager configuration is rejected",
      () => {
        expect(() =>
          createGeminiKeyManager({
            credentials: [],
            generateText:
              async () => "Hello",
          })
        ).toThrow(
          "Invalid Gemini key manager configuration"
        );

        expect(() =>
          createGeminiKeyManager({
            credentials:
              CREDENTIALS,
            generateText: null,
          })
        ).toThrow(
          "Invalid Gemini key manager configuration"
        );

        expect(() =>
          createGeminiKeyManager({
            credentials:
              CREDENTIALS,
            generateText:
              async () => "Hello",
            maxAttempts: 6,
          })
        ).toThrow(
          "Invalid Gemini key manager configuration"
        );
      }
    );

    test(
      "Manager keeps its original public exports",
      () => {
        const moduleExports =
          require(
            "../../../ai/services/gemini.keyManager"
          );

        expect(
          Object.keys(moduleExports).sort()
        ).toEqual([
          "GeminiKeyManagerError",
          "createGeminiKeyManager",
        ].sort());
      }
    );

  }
);

// ==================================================
// OPTIONAL DIAGNOSTICS REGRESSION TESTS
// ==================================================

describe("Gemini key-manager opt-in chain diagnostics", () => {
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

  test("records why fallback was blocked, without rotating or leaking secrets", async () => {
    process.env.AI_GEMINI_CHAIN_DIAGNOSTICS = "1";
    const h = createHarness();
    const session = createToolSession();
    h.generateText.mockImplementationOnce(async () => {
      session.setUsedCount(1);
      throw Object.assign(new Error("SECRET_PROVIDER_MESSAGE"), {
        code: "RESOURCE_EXHAUSTED",
        status: 429,
      });
    });

    await expect(
      h.manager.generate("Show purchases", toolOptions(session))
    ).rejects.toMatchObject({
      code: "AI_TOOL_CHAIN_INTERRUPTED",
      status: 503,
    });

    const logs = warning.mock.calls.map((parts) => parts.join(" ")).join("\n");
    expect(logs).toContain('"event":"fallback_blocked_after_tool"');
    expect(logs).toContain('"slot":1');
    expect(logs).toContain('"errorCode":"RESOURCE_EXHAUSTED"');
    expect(logs).toContain('"errorStatus":429');
    expect(logs).not.toContain("SECRET_PROVIDER_MESSAGE");
    expect(logs).not.toContain("test-key-1");
    expect(logs).not.toContain("test-project-1");
    expect(h.generateText).toHaveBeenCalledTimes(1);
  });

  test("does not print diagnostic details without opt-in", async () => {
    delete process.env.AI_GEMINI_CHAIN_DIAGNOSTICS;
    const h = createHarness();
    const session = createToolSession();
    h.generateText.mockImplementationOnce(async () => {
      session.setUsedCount(1);
      throw Object.assign(new Error("SECRET_PROVIDER_MESSAGE"), {
        code: "UNAVAILABLE", status: 503,
      });
    });

    await expect(
      h.manager.generate("Show purchases", toolOptions(session))
    ).rejects.toHaveProperty("code", "AI_TOOL_CHAIN_INTERRUPTED");

    expect(warning).not.toHaveBeenCalled();
    expect(h.generateText).toHaveBeenCalledTimes(1);
  });
});
