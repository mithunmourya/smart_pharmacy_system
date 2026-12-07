
"use strict";

// ==========================================
// PHASE 5 - STEP 17B
// SECURE GEMINI TOOL EXECUTION UNIT TESTS
//
// All registry execution is mocked.
// No real MySQL, MongoDB or Gemini calls.
// ==========================================

// ==========================================
// MOCK THE TOOL REGISTRY
// ==========================================

jest.mock(
  "../../../ai/tools/tool.registry",
  () => ({
    getToolDefinitionsForRole: jest.fn(),
    executeRegisteredTool: jest.fn(),
  })
);

const {
  getToolDefinitionsForRole,
  executeRegisteredTool,
} = require(
  "../../../ai/tools/tool.registry"
);

const {
  createToolCallSession,
  MAX_TOOL_CALLS,
  MAX_TOOL_RESULT_BYTES,
} = require(
  "../../../ai/services/chat.tool-execution"
);

// ==========================================
// TRUSTED USERS
// ==========================================

const customerAuth = {
  role: "Customer",
  userId: 101,
};

const adminAuth = {
  role: "Admin",
  userId: 1,
};

const pharmacistAuth = {
  role: "Pharmacist",
  userId: 2,
};

// ==========================================
// MOCK ROLE TOOL DEFINITIONS
// ==========================================

const ROLE_TO_NAMES = {
  Admin: [
    "search_medicines",
    "get_inventory_summary",
    "check_public_availability",
  ],

  Pharmacist: [
    "search_medicines",
    "get_inventory_summary",
    "check_public_availability",
  ],

  Customer: [
    "search_public_medicines",
    "check_public_availability",
    "get_my_purchases",
    "get_my_purchase_details",
  ],
};

// ==========================================
// TEST HELPERS
// ==========================================

function createSession(
  auth = customerAuth,
  options = {}
) {
  return createToolCallSession({
    trustedAuthContext: auth,
    ...options,
  });
}

function purchaseCall(
  id = "call_1",
  args = { limit: 5 }
) {
  return {
    id,
    name: "get_my_purchases",
    args,
  };
}

function callFor(
  id,
  name,
  args = {}
) {
  return {
    id,
    name,
    args,
  };
}

// ==========================================
// TEST SUITE
// ==========================================

describe(
  "Phase 5 - Step 17B - Secure Gemini Tool Execution",
  () => {

    beforeEach(() => {
      jest.resetAllMocks();

      getToolDefinitionsForRole
        .mockImplementation((role) => {
          return (
            ROLE_TO_NAMES[role] || []
          ).map((name) => ({
            name,
          }));
        });

      executeRegisteredTool
        .mockImplementation(
          async ({ toolName }) => ({
            tool: toolName,
            count: 0,
            purchases: [],
          })
        );
    });

    // ======================================
    // CONFIGURATION
    // ======================================

    test(
      "Default security limits are correct",
      () => {
        expect(MAX_TOOL_CALLS).toBe(6);

        expect(
          MAX_TOOL_RESULT_BYTES
        ).toBe(24000);
      }
    );

    test(
      "Customer session starts with 6 available calls",
      () => {
        const session = createSession();

        expect(
          session.getUsedCount()
        ).toBe(0);

        expect(
          session.getRemainingCount()
        ).toBe(6);
      }
    );

    test(
      "Session obtains tools for the authenticated role",
      () => {
        createSession(customerAuth);

        expect(
          getToolDefinitionsForRole
        ).toHaveBeenCalledWith(
          "Customer"
        );

        expect(
          getToolDefinitionsForRole
        ).toHaveBeenCalledTimes(1);
      }
    );

    test.each([
      { role: "Unknown", userId: 1 },
      { role: "customer", userId: 1 },
      { role: "", userId: 1 },
      { role: "Customer", userId: 0 },
      { role: "Customer", userId: -1 },
      { role: "Customer", userId: "101" },
      { role: "Customer", userId: 1.5 },
      null,
      undefined,
    ])(
      "Invalid authentication context %p is rejected",
      (auth) => {
        expect(() =>
  createToolCallSession({
    trustedAuthContext: auth,
  })
).toThrow(
  "Authenticated AI context is invalid."
);
        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    test.each([
      0,
      -1,
      7,
      1.5,
      "6",
    ])(
      "Invalid maximum call limit %p is rejected",
      (maxToolCalls) => {
        expect(() =>
          createSession(customerAuth, {
            maxToolCalls,
          })
        ).toThrow(
          "Invalid AI tool execution configuration."
        );
      }
    );

    test.each([
      0,
      100,
      100001,
      "24000",
    ])(
      "Invalid result byte limit %p is rejected",
      (maxResultBytes) => {
        expect(() =>
          createSession(customerAuth, {
            maxResultBytes,
          })
        ).toThrow(
          "Invalid AI tool execution configuration."
        );
      }
    );

    // ======================================
    // SUCCESSFUL TOOL EXECUTION
    // ======================================

    test(
      "Customer purchase tool executes successfully",
      async () => {
        const session = createSession();

        const result =
          await session.runToolCalls([
            purchaseCall(),
          ]);

        expect(result).toHaveLength(1);

        expect(result[0]).toEqual({
          tool_call_id: "call_1",

          name: "get_my_purchases",

          content: JSON.stringify({
            tool: "get_my_purchases",
            count: 0,
            purchases: [],
          }),
        });

        expect(
          executeRegisteredTool
        ).toHaveBeenCalledTimes(1);

        expect(
          session.getUsedCount()
        ).toBe(1);

        expect(
          session.getRemainingCount()
        ).toBe(5);
      }
    );

    test(
      "Trusted authentication is forwarded to registry",
      async () => {
        const session =
          createSession(customerAuth);

        await session.runToolCalls([
          purchaseCall(),
        ]);

        expect(
          executeRegisteredTool
        ).toHaveBeenCalledWith({
          trustedAuthContext: {
            role: "Customer",
            userId: 101,
          },

          toolName:
            "get_my_purchases",

          toolArguments: {
            limit: 5,
          },
        });
      }
    );

    test(
      "Session snapshots the authenticated identity",
      async () => {
        const mutableAuth = {
          role: "Customer",
          userId: 101,
        };

        const session =
          createSession(mutableAuth);

        mutableAuth.role = "Admin";
        mutableAuth.userId = 999;

        await session.runToolCalls([
          purchaseCall(),
        ]);

        expect(
          executeRegisteredTool
        ).toHaveBeenCalledWith({
          trustedAuthContext: {
            role: "Customer",
            userId: 101,
          },

          toolName:
            "get_my_purchases",

          toolArguments: {
            limit: 5,
          },
        });
      }
    );

    test(
      "Missing optional args become an empty object",
      async () => {
        const session = createSession();

        await session.runToolCalls([
          {
            id: "call_1",
            name: "get_my_purchases",
          },
        ]);

        expect(
          executeRegisteredTool
        ).toHaveBeenCalledWith({
          trustedAuthContext: {
            role: "Customer",
            userId: 101,
          },

          toolName:
            "get_my_purchases",

          toolArguments: {},
        });
      }
    );

    test(
      "Admin executes an authorized staff tool",
      async () => {
        const session =
          createSession(adminAuth);

        await session.runToolCalls([
          callFor(
            "admin_1",
            "get_inventory_summary"
          ),
        ]);

        expect(
          executeRegisteredTool
        ).toHaveBeenCalledWith({
          trustedAuthContext: {
            role: "Admin",
            userId: 1,
          },

          toolName:
            "get_inventory_summary",

          toolArguments: {},
        });
      }
    );

    test(
      "Pharmacist executes an authorized tool",
      async () => {
        const session =
          createSession(pharmacistAuth);

        await session.runToolCalls([
          callFor(
            "pharmacist_1",
            "search_medicines",
            {
              searchTerm: "Paracetamol",
              limit: 5,
            }
          ),
        ]);

        expect(
          executeRegisteredTool
        ).toHaveBeenCalledWith({
          trustedAuthContext: {
            role: "Pharmacist",
            userId: 2,
          },

          toolName:
            "search_medicines",

          toolArguments: {
            searchTerm: "Paracetamol",
            limit: 5,
          },
        });
      }
    );

    test(
      "Multiple tool calls execute sequentially",
      async () => {
        const session = createSession();

        const results =
          await session.runToolCalls([
            purchaseCall("first"),
            purchaseCall("second"),
          ]);

        expect(results).toHaveLength(2);

        expect(
          results.map(
            (result) =>
              result.tool_call_id
          )
        ).toEqual([
          "first",
          "second",
        ]);

        expect(
          executeRegisteredTool
        ).toHaveBeenCalledTimes(2);

        expect(
          session.getUsedCount()
        ).toBe(2);
      }
    );

    test(
      "Empty tool-call array uses no calls",
      async () => {
        const session = createSession();

        const result =
          await session.runToolCalls([]);

        expect(result).toEqual([]);

        expect(
          session.getRemainingCount()
        ).toBe(6);

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    // ======================================
    // ROLE-BASED SECURITY
    // ======================================

    test(
      "Customer cannot execute staff inventory tools",
      async () => {
        const session = createSession();

        await expect(
          session.runToolCalls([
            callFor(
              "call_1",
              "get_inventory_summary"
            ),
          ])
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Admin cannot execute Customer purchase tools",
      async () => {
        const session =
          createSession(adminAuth);

        await expect(
          session.runToolCalls([
            purchaseCall(),
          ])
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Unknown or write-operation tools are rejected",
      async () => {
        const session = createSession();

        await expect(
          session.runToolCalls([
            callFor(
              "call_1",
              "create_sale"
            ),
          ])
        ).rejects.toMatchObject({
          status: 403,
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    // ======================================
    // SIX-CALL SECURITY LIMIT
    // ======================================

    test(
      "Session allows at most six tool calls",
      async () => {
        const session = createSession();

        for (let index = 1; index <= 6; index++) {
          await session.runToolCalls([
            purchaseCall(`call_${index}`),
          ]);
        }

        expect(
          session.getUsedCount()
        ).toBe(6);

        expect(
          session.getRemainingCount()
        ).toBe(0);

        await expect(
          session.runToolCalls([
            purchaseCall("call_7"),
          ])
        ).rejects.toMatchObject({
          status: 503,
          code: "AI_TOOL_LIMIT_REACHED",
        });

        expect(
          executeRegisteredTool
        ).toHaveBeenCalledTimes(6);
      }
    );

    test(
      "Oversized batch is rejected before executing",
      async () => {
        const session = createSession(
          customerAuth,
          { maxToolCalls: 2 }
        );

        await expect(
          session.runToolCalls([
            purchaseCall("a"),
            purchaseCall("b"),
            purchaseCall("c"),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_LIMIT_REACHED",
        });

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();

        expect(
          session.getUsedCount()
        ).toBe(0);
      }
    );

    // ======================================
    // DUPLICATE CALL PROTECTION
    // ======================================

    test(
      "Duplicate IDs within the same batch are rejected",
      async () => {
        const session = createSession();

        await expect(
          session.runToolCalls([
            purchaseCall("same_id"),
            purchaseCall("same_id"),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_CALL_DUPLICATE",
        });

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Previously executed call ID cannot be reused",
      async () => {
        const session = createSession();

        await session.runToolCalls([
          purchaseCall("used_id"),
        ]);

        await expect(
          session.runToolCalls([
            purchaseCall("used_id"),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_CALL_DUPLICATE",
        });

        expect(
          executeRegisteredTool
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ======================================
    // INVALID GEMINI TOOL CALLS
    // ======================================

    test.each([
      null,
      undefined,
      "invalid",
      123,
      [],
    ])(
      "Malformed tool call %p is rejected",
      async (invalidCall) => {
        const session = createSession();

        await expect(
          session.runToolCalls([
            invalidCall,
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_CALL_INVALID",
        });

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    test.each([
      "",
      " ",
      123,
      null,
      undefined,
      "x".repeat(201),
    ])(
      "Invalid tool-call ID %p is rejected",
      async (id) => {
        const session = createSession();

        await expect(
  session.runToolCalls([
    callFor(
      id,
      "get_my_purchases",
      { limit: 5 }
    ),
  ])
).rejects.toMatchObject({
  code: "AI_TOOL_CALL_INVALID",
});

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    test.each([
      null,
      [],
      "wrong",
      123,
    ])(
      "Invalid model arguments %p are rejected",
      async (args) => {
        const session = createSession();

        await expect(
          session.runToolCalls([
            purchaseCall("call_1", args),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_CALL_INVALID",
        });

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Entire batch is validated before execution",
      async () => {
        const session = createSession();

        await expect(
          session.runToolCalls([
            purchaseCall("valid_1"),

            callFor(
              "invalid_2",
              "delete_medicine"
            ),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_FORBIDDEN",
        });

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();

        expect(
          session.getUsedCount()
        ).toBe(0);
      }
    );

    test(
      "Non-array tool-call input is rejected",
      async () => {
        const session = createSession();

        await expect(
          session.runToolCalls({
            id: "call_1",
          })
        ).rejects.toMatchObject({
          code: "AI_TOOL_CALL_INVALID",
        });
      }
    );

    // ======================================
    // SAFE ERROR HANDLING
    // ======================================

    test(
      "Invalid tool arguments become a safe result",
      async () => {
        executeRegisteredTool
          .mockRejectedValueOnce(
            Object.assign(
              new Error(
                "Internal validation details"
              ),
              {
                status: 400,
                code:
                  "AI_TOOL_INVALID_ARGUMENTS",
              }
            )
          );

        const session = createSession();

        const results =
          await session.runToolCalls([
            purchaseCall(),
          ]);

        expect(
          JSON.parse(results[0].content)
        ).toEqual({
          error: {
            code:
              "AI_TOOL_INVALID_ARGUMENTS",

            message:
              "The requested tool arguments are invalid.",
          },
        });

        expect(results[0].content)
          .not.toContain(
            "Internal validation details"
          );
      }
    );

    test(
      "Missing purchase becomes a safe result",
      async () => {
        executeRegisteredTool
          .mockRejectedValueOnce(
            Object.assign(
              new Error(
                "Private database details"
              ),
              {
                status: 404,
                code:
                  "AI_PURCHASE_NOT_FOUND",
              }
            )
          );

        const session = createSession();

        const results =
          await session.runToolCalls([
            callFor(
              "details_1",
              "get_my_purchase_details",
              { saleId: 999 }
            ),
          ]);

        expect(
          JSON.parse(results[0].content)
        ).toEqual({
          error: {
            code:
              "AI_PURCHASE_NOT_FOUND",

            message:
              "The requested purchase was not found.",
          },
        });

        expect(results[0].content)
          .not.toContain(
            "Private database details"
          );
      }
    );

    test(
      "Unexpected database errors propagate",
      async () => {
        const error = new Error(
          "Database unavailable"
        );

        executeRegisteredTool
          .mockRejectedValueOnce(error);

        const session = createSession();

        await expect(
          session.runToolCalls([
            purchaseCall(),
          ])
        ).rejects.toBe(error);

        expect(
          session.getUsedCount()
        ).toBe(1);
      }
    );

    // ======================================
    // RESULT VALIDATION
    // ======================================

    test(
      "Null tool result is rejected",
      async () => {
        executeRegisteredTool
          .mockResolvedValueOnce(null);

        const session = createSession();

        await expect(
          session.runToolCalls([
            purchaseCall(),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_INVALID_RESULT",
        });
      }
    );

    test(
      "Array tool result is rejected",
      async () => {
        executeRegisteredTool
          .mockResolvedValueOnce([]);

        const session = createSession();

        await expect(
          session.runToolCalls([
            purchaseCall(),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_INVALID_RESULT",
        });
      }
    );

    test(
      "Oversized tool response is rejected",
      async () => {
        executeRegisteredTool
          .mockResolvedValueOnce({
            data: "x".repeat(2000),
          });

        const session = createSession(
          customerAuth,
          { maxResultBytes: 1024 }
        );

        await expect(
          session.runToolCalls([
            purchaseCall(),
          ])
        ).rejects.toMatchObject({
          code:
            "AI_TOOL_RESULT_TOO_LARGE",
        });
      }
    );

    test(
      "Circular tool result is rejected",
      async () => {
        const result = {};

        result.self = result;

        executeRegisteredTool
          .mockResolvedValueOnce(result);

        const session = createSession();

        await expect(
          session.runToolCalls([
            purchaseCall(),
          ])
        ).rejects.toMatchObject({
          code: "AI_TOOL_INVALID_RESULT",
        });
      }
    );

    // ======================================
    // CANCELLATION SAFETY
    // ======================================

    test(
      "Already-cancelled request executes no tools",
      async () => {
        const controller =
          new AbortController();

        controller.abort();

        const session = createSession();

        await expect(
          session.runToolCalls(
            [purchaseCall()],
            {
              signal: controller.signal,
            }
          )
        ).rejects.toMatchObject({
          code: "AI_REQUEST_CANCELLED",
        });

        expect(
          executeRegisteredTool
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Cancellation during database execution discards result",
      async () => {
        const controller =
          new AbortController();

        executeRegisteredTool
          .mockImplementationOnce(
            async () => {
              controller.abort();

              return {
                tool:
                  "get_my_purchases",
              };
            }
          );

        const session = createSession();

        await expect(
          session.runToolCalls(
            [purchaseCall()],
            {
              signal: controller.signal,
            }
          )
        ).rejects.toMatchObject({
          code: "AI_REQUEST_CANCELLED",
        });

        expect(
          session.getUsedCount()
        ).toBe(1);
      }
    );

  }
);
