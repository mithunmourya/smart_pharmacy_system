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

const request = {
  user: { userId: 1, role: "Admin" },
  conversationId: "507f1f77bcf86cd799439011",
  clientRequestId: "550e8400-e29b-41d4-a716-446655440001",
  content: "What is the last sale?"
};

describe("Admin pipeline provider versus authorization errors", () => {
  test("does not call a provider 403 an Admin authorization failure", async () => {
    const pipeline = {
      send: jest.fn().mockRejectedValue(
        Object.assign(new Error("provider rejected"), { status: 403, code: "AI_PROVIDER_ERROR" })
      )
    };
    await expect(createAdminPipelineChatAdapter({ pipeline }).sendMessage(request))
      .rejects.toMatchObject({
        status: 503,
        code: "AI_SERVICE_UNAVAILABLE",
        message: "The AI service is temporarily unavailable"
      });
    expect(pipeline.send).toHaveBeenCalledTimes(1);
  });

  test("does preserve explicit backend role-forbidden status", async () => {
    const pipeline = {
      send: jest.fn().mockRejectedValue(
        Object.assign(new Error("denied"), { status: 403, code: "CHAT_ROLE_FORBIDDEN" })
      )
    };
    await expect(createAdminPipelineChatAdapter({ pipeline }).sendMessage(request))
      .rejects.toMatchObject({ status: 403, code: "CHAT_ROLE_FORBIDDEN" });
  });

  test("prevents a non-Admin from reaching the pipeline", async () => {
    const pipeline = { send: jest.fn() };
    await expect(createAdminPipelineChatAdapter({ pipeline }).sendMessage({
      ...request, user: { userId: 1, role: "Customer" }
    })).rejects.toMatchObject({ status: 403, code: "CHAT_ROLE_FORBIDDEN" });
    expect(pipeline.send).not.toHaveBeenCalled();
  });
});
