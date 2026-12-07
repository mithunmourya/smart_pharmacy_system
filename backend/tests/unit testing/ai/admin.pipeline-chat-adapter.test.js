
"use strict";

// Phase 7.29.1A — Admin pipeline adapter contract tests.
// No HTTP server, MongoDB, Gemini or pharmacy tool execution.

const { randomUUID } = require("node:crypto");

const {
  createAdminPipelineChatAdapter
} = require("../../../ai/services/admin.pipeline-chat-adapter");

const CONVERSATION_ID = "507f1f77bcf86cd799439011";
const REQUEST_ID = randomUUID();
const QUESTION = "Summarize stock risks.";

const ADMIN = {
  userId: 101,
  role: "Admin",
  email: "admin@example.test"
};

function saved(reused = false) {
  return {
    status: "completed",
    reused,

    userMessage: {
      id: "507f191e810c19729de860ea",
      sequence: 1,
      content: QUESTION
    },

    assistantMessage: {
      id: "507f1f77bcf86cd799439012",
      sequence: 2,
      content: "Three medicines need review."
    }
  };
}

function setup(outcome = saved()) {
  const pipeline = {
    send: jest.fn().mockResolvedValue(outcome)
  };

  return {
    pipeline,
    adapter: createAdminPipelineChatAdapter({ pipeline })
  };
}

function input() {
  return {
    user: ADMIN,
    conversationId: CONVERSATION_ID,
    clientRequestId: REQUEST_ID,
    content: QUESTION
  };
}

describe("Phase 7.29.1A — Admin pipeline chat adapter", () => {

  test("new completion maps to existing 201 response format", async () => {
    const { adapter, pipeline } = setup();

    const result = await adapter.sendMessage(input());

    expect(result).toEqual({
      status: 201,
      data: {
        conversationId: CONVERSATION_ID,
        state: "completed",
        reused: false,

        userMessage: {
          id: "507f191e810c19729de860ea",
          conversationId: CONVERSATION_ID,
          sender: "user",
          sequence: 1,
          content: QUESTION
        },

        assistantMessage: {
          id: "507f1f77bcf86cd799439012",
          conversationId: CONVERSATION_ID,
          sender: "assistant",
          sequence: 2,
          content: "Three medicines need review."
        }
      }
    });

    expect(pipeline.send).toHaveBeenCalledWith({
      trustedAuthContext: {
        userId: 101,
        role: "Admin"
      },
      conversationId: CONVERSATION_ID,
      clientRequestId: REQUEST_ID,
      content: QUESTION
    });
  });

  test("completed retry maps to 200", async () => {
    const { adapter, pipeline } = setup(saved(true));

    const result = await adapter.sendMessage(input());

    expect(result.status).toBe(200);
    expect(result.data.reused).toBe(true);
    expect(pipeline.send).toHaveBeenCalledTimes(1);
  });

  test("processing maps to 202 without an answer", async () => {
    const { adapter } = setup({
      status: "processing"
    });

    expect(await adapter.sendMessage(input())).toEqual({
      status: 202,
      data: {
        conversationId: CONVERSATION_ID,
        state: "processing"
      }
    });
  });

  test("failed request requires recovery", async () => {
    const { adapter, pipeline } = setup({
      status: "failed"
    });

    await expect(
      adapter.sendMessage(input())
    ).rejects.toMatchObject({
      status: 409,
      code: "ADMIN_REQUEST_RECOVERY_REQUIRED"
    });

    expect(pipeline.send).toHaveBeenCalledTimes(1);
  });

  test("missing user is rejected", async () => {
    const { adapter, pipeline } = setup();

    await expect(
      adapter.sendMessage({
        ...input(),
        user: null
      })
    ).rejects.toMatchObject({
      status: 401,
      code: "AUTH_REQUIRED"
    });

    expect(pipeline.send).not.toHaveBeenCalled();
  });

  test.each(["Customer", "Pharmacist"])(
    "%s cannot use the Admin adapter",
    async role => {
      const { adapter, pipeline } = setup();

      await expect(
        adapter.sendMessage({
          ...input(),
          user: {
            userId: 101,
            role
          }
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "CHAT_ROLE_FORBIDDEN"
      });

      expect(pipeline.send).not.toHaveBeenCalled();
    }
  );

  test("invalid conversation ID is rejected", async () => {
    const { adapter, pipeline } = setup();

    await expect(
      adapter.sendMessage({
        ...input(),
        conversationId: "bad"
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "INVALID_CONVERSATION_ID"
    });

    expect(pipeline.send).not.toHaveBeenCalled();
  });

  test("Admin request IDs must be UUID v4", async () => {
    const { adapter, pipeline } = setup();

    await expect(
      adapter.sendMessage({
        ...input(),
        clientRequestId: "old-id"
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "INVALID_REQUEST_ID"
    });

    expect(pipeline.send).not.toHaveBeenCalled();
  });

  test.each([
    "",
    "   ",
    "x".repeat(2001),
    123,
    null
  ])(
    "invalid message content %p is rejected",
    async content => {
      const { adapter, pipeline } = setup();

      await expect(
        adapter.sendMessage({
          ...input(),
          content
        })
      ).rejects.toMatchObject({
        status: 400,
        code: "INVALID_MESSAGE"
      });

      expect(pipeline.send).not.toHaveBeenCalled();
    }
  );

  test("forged fields cannot reach the Admin pipeline", async () => {
    const { adapter, pipeline } = setup();

    await adapter.sendMessage({
      ...input(),

      graphThreadId: randomUUID(),
      leaseId: randomUUID(),
      memoryVersion: 999,

      trustedAuthContext: {
        userId: 999,
        role: "Admin"
      }
    });

    expect(pipeline.send).toHaveBeenCalledWith({
      trustedAuthContext: {
        userId: 101,
        role: "Admin"
      },
      conversationId: CONVERSATION_ID,
      clientRequestId: REQUEST_ID,
      content: QUESTION
    });
  });

  test("forwards an optional cancellation signal", async () => {
    const { adapter, pipeline } = setup();

    const signal = new AbortController().signal;

    await adapter.sendMessage({
      ...input(),
      signal
    });

    expect(pipeline.send).toHaveBeenCalledWith(
      expect.objectContaining({
        signal
      })
    );
  });

  test.each([
    [404, "CHAT_NOT_FOUND"],
    [409, "ADMIN_REQUEST_CONFLICT"],
    [503, "AI_SERVICE_UNAVAILABLE"]
  ])(
    "pipeline error %s maps to %s",
    async (status, code) => {
      const { adapter, pipeline } = setup();

      pipeline.send.mockRejectedValue(
        Object.assign(
          new Error("Private database details"),
          { status }
        )
      );

      await expect(
        adapter.sendMessage(input())
      ).rejects.toMatchObject({
        status,
        code
      });
    }
  );

  test("unknown provider error is sanitized", async () => {
    const { adapter, pipeline } = setup();

    pipeline.send.mockRejectedValue(
      new Error("mongodb+srv://private-credentials")
    );

    await expect(
      adapter.sendMessage(input())
    ).rejects.toMatchObject({
      status: 503,
      code: "AI_SERVICE_UNAVAILABLE"
    });
  });

  test("incomplete success is rejected", async () => {
    const { adapter } = setup({
      status: "completed",
      reused: false
    });

    await expect(
      adapter.sendMessage(input())
    ).rejects.toMatchObject({
      status: 503,
      code: "AI_RESPONSE_INVALID"
    });
  });

  test("assistant must follow the user message", async () => {
    const result = saved();
    result.assistantMessage.sequence = 1;

    const { adapter } = setup(result);

    await expect(
      adapter.sendMessage(input())
    ).rejects.toMatchObject({
      status: 503
    });
  });

  test("a mismatched saved question is rejected", async () => {
    const result = saved();
    result.userMessage.content = "Another question";

    const { adapter } = setup(result);

    await expect(
      adapter.sendMessage(input())
    ).rejects.toMatchObject({
      status: 503
    });
  });

  test("unknown pipeline status is rejected", async () => {
    const { adapter } = setup({
      status: "unknown"
    });

    await expect(
      adapter.sendMessage(input())
    ).rejects.toMatchObject({
      status: 503
    });
  });

  test("invalid dependencies fail at construction", () => {
    expect(
      () => createAdminPipelineChatAdapter({})
    ).toThrow(
      "ADMIN_PIPELINE_CHAT_ADAPTER_CONFIG_INVALID"
    );
  });
});
