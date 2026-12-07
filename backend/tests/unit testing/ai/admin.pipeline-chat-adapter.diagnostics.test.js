"use strict";

jest.mock("../../../ai/services/chat.orchestrator", () => ({
  ChatAiError: class ChatAiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
}));

const {
  createAdminPipelineChatAdapter
} = require("../../../ai/services/admin.pipeline-chat-adapter");

const input = {
  user: { userId: 42, role: "Admin" },
  conversationId: "507f191e810c19729de860ea",
  clientRequestId: "4e1fe14b-8e31-45c3-9a4d-660d142d6f62",
  content: "Which medicines are in stock?"
};

const originalSetting = process.env.ADMIN_CHAT_DIAGNOSTICS;

beforeEach(() => {
  delete process.env.ADMIN_CHAT_DIAGNOSTICS;
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  console.error.mockRestore();
  if (originalSetting === undefined) {
    delete process.env.ADMIN_CHAT_DIAGNOSTICS;
  } else {
    process.env.ADMIN_CHAT_DIAGNOSTICS = originalSetting;
  }
});

test("does not log pipeline errors by default and maps an unrecognized provider 403 to 503", async () => {
  const pipeline = {
    send: jest.fn().mockRejectedValue(
      Object.assign(new Error("internal private details"), {
        status: 403,
        code: "TEST_OWNER_REJECTED"
      })
    )
  };

  const adapter = createAdminPipelineChatAdapter({ pipeline });
  await expect(adapter.sendMessage(input)).rejects.toMatchObject({
    status: 503,
    code: "AI_SERVICE_UNAVAILABLE",
    message: "The AI service is temporarily unavailable"
  });
  expect(console.error).not.toHaveBeenCalled();
});

test("logs only a safe status and code when explicitly enabled", async () => {
  process.env.ADMIN_CHAT_DIAGNOSTICS = "1";
  const pipeline = {
    send: jest.fn().mockRejectedValue(
      Object.assign(new Error("sensitive internal message"), {
        status: 409,
        code: "ADMIN_REQUEST_RECOVERY_REQUIRED",
        secret: "must-never-appear"
      })
    )
  };

  const adapter = createAdminPipelineChatAdapter({ pipeline });
  await expect(adapter.sendMessage(input)).rejects.toMatchObject({
    status: 409,
    code: "ADMIN_REQUEST_CONFLICT"
  });
  expect(console.error).toHaveBeenCalledTimes(1);
  expect(console.error).toHaveBeenCalledWith(
    "[admin-chat][pipeline.send]",
    { status: 409, code: "ADMIN_REQUEST_RECOVERY_REQUIRED" }
  );
  expect(JSON.stringify(console.error.mock.calls)).not.toContain("sensitive");
  expect(JSON.stringify(console.error.mock.calls)).not.toContain("must-never-appear");
  expect(JSON.stringify(console.error.mock.calls)).not.toContain(input.content);
  expect(JSON.stringify(console.error.mock.calls)).not.toContain(input.clientRequestId);
});

test("does not print an unexpected or unsafe exception code", async () => {
  process.env.ADMIN_CHAT_DIAGNOSTICS = "1";
  const pipeline = {
    send: jest.fn().mockRejectedValue(
      Object.assign(new Error("unsafe"), {
        status: 503,
        code: "private user content: secret"
      })
    )
  };

  await expect(
    createAdminPipelineChatAdapter({ pipeline }).sendMessage(input)
  ).rejects.toMatchObject({ status: 503, code: "AI_SERVICE_UNAVAILABLE" });
  expect(console.error).toHaveBeenCalledWith(
    "[admin-chat][pipeline.send]",
    { status: 503, code: "UNKNOWN" }
  );
});

test("does not weaken Admin authorization when diagnostics are enabled", async () => {
  process.env.ADMIN_CHAT_DIAGNOSTICS = "1";
  const pipeline = { send: jest.fn() };
  const adapter = createAdminPipelineChatAdapter({ pipeline });
  await expect(adapter.sendMessage({
    ...input,
    user: { userId: 42, role: "Customer" }
  })).rejects.toMatchObject({ status: 403, code: "CHAT_ROLE_FORBIDDEN" });
  expect(pipeline.send).not.toHaveBeenCalled();
  expect(console.error).not.toHaveBeenCalled();
});
