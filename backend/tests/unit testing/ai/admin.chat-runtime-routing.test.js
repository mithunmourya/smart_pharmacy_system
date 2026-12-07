
"use strict";

// Phase 7.29.1B — Admin routing with existing chat runtime.
// No MongoDB/Gemini/Express execution: dependencies are mocked.

jest.mock("../../../ai/services/chat.orchestrator", () => ({
  createChatOrchestrator: jest.fn(),
  ChatAiError: class ChatAiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
      this.name = "ChatAiError";
    }
  }
}));

jest.mock("../../../ai/services/gemini.runtime", () => ({
  getGeminiRuntime: jest.fn()
}));

jest.mock("../../../ai/services/chat.rateLimit", () => ({
  reserveAiMessage: jest.fn()
}));

jest.mock("../../../ai/services/admin.pipeline-chat-adapter", () => ({
  createAdminPipelineChatAdapter: jest.fn()
}));

const ADMIN = { userId: 11, role: "Admin" };
const PHARMACIST = { userId: 12, role: "Pharmacist" };
const CUSTOMER = { userId: 13, role: "Customer" };

const args = (user = ADMIN) => ({
  user,
  conversationId: "507f1f77bcf86cd799439011",
  clientRequestId: "test-request-id",
  content: "Question?"
});

function setup() {
  // Clear module-scope singleton/registration between tests.
  jest.resetModules();

  const { getGeminiRuntime } = require("../../../ai/services/gemini.runtime");
  const { createChatOrchestrator } = require("../../../ai/services/chat.orchestrator");
  const { reserveAiMessage } = require("../../../ai/services/chat.rateLimit");
  const { createAdminPipelineChatAdapter } = require(
    "../../../ai/services/admin.pipeline-chat-adapter"
  );

  const legacy = {
    sendMessage: jest.fn(async () => ({ source: "legacy" }))
  };

  const admin = {
    sendMessage: jest.fn(async () => ({ source: "admin" }))
  };

  const pipeline = { send: jest.fn() };

  getGeminiRuntime.mockReturnValue({ generate: jest.fn() });
  createChatOrchestrator.mockReturnValue(legacy);
  reserveAiMessage.mockResolvedValue({ reserved: true });
  createAdminPipelineChatAdapter.mockReturnValue(admin);

  const runtime = require("../../../ai/services/chat.runtime");

  return {
    runtime,
    legacy,
    admin,
    pipeline,
    getGeminiRuntime,
    createChatOrchestrator,
    reserveAiMessage,
    createAdminPipelineChatAdapter
  };
}

describe("Phase 7.29.1B — role-aware chat runtime", () => {
  test("legacy Admin behavior remains until pipeline is registered", async () => {
    const s = setup();
    expect(await s.runtime.getChatOrchestrator().sendMessage(args()))
      .toEqual({ source: "legacy" });
    expect(s.legacy.sendMessage).toHaveBeenCalledTimes(1);
    expect(s.admin.sendMessage).not.toHaveBeenCalled();
  });

  test("registers Admin pipeline and routes only Admin requests to it", async () => {
    const s = setup();
    s.runtime.registerAdminChatPipeline({ pipeline: s.pipeline });
    const orchestrator = s.runtime.getChatOrchestrator();
    expect(await orchestrator.sendMessage(args(ADMIN))).toEqual({ source: "admin" });
    expect(await orchestrator.sendMessage(args(PHARMACIST))).toEqual({ source: "legacy" });
    expect(await orchestrator.sendMessage(args(CUSTOMER))).toEqual({ source: "legacy" });
    expect(s.admin.sendMessage).toHaveBeenCalledTimes(1);
    expect(s.legacy.sendMessage).toHaveBeenCalledTimes(2);
    expect(s.createAdminPipelineChatAdapter).toHaveBeenCalledWith({ pipeline: s.pipeline });
  });

  test("registration after first getChatOrchestrator call switches the same singleton", async () => {
    const s = setup();
    const orchestrator = s.runtime.getChatOrchestrator();
    await orchestrator.sendMessage(args(ADMIN));
    s.runtime.registerAdminChatPipeline({ pipeline: s.pipeline });
    expect(s.runtime.getChatOrchestrator()).toBe(orchestrator);
    expect(await orchestrator.sendMessage(args(ADMIN))).toEqual({ source: "admin" });
    expect(s.legacy.sendMessage).toHaveBeenCalledTimes(1);
    expect(s.admin.sendMessage).toHaveBeenCalledTimes(1);
  });

  test("the shared rate limiter runs exactly once per routed request", async () => {
    const s = setup();
    s.runtime.registerAdminChatPipeline({ pipeline: s.pipeline });
    const orchestrator = s.runtime.getChatOrchestrator();
    await orchestrator.sendMessage(args(ADMIN));
    await orchestrator.sendMessage(args(CUSTOMER));
    expect(s.reserveAiMessage).toHaveBeenCalledTimes(2);
    expect(s.reserveAiMessage).toHaveBeenNthCalledWith(1, {
      user: ADMIN,
      conversationId: args().conversationId,
      clientRequestId: args().clientRequestId
    });
  });

  test("a rate limiter failure prevents both Admin and daily execution", async () => {
    const s = setup();
    s.runtime.registerAdminChatPipeline({ pipeline: s.pipeline });
    s.reserveAiMessage.mockRejectedValue(new Error("limit reached"));
    const orchestrator = s.runtime.getChatOrchestrator();
    await expect(orchestrator.sendMessage(args(ADMIN))).rejects.toThrow("limit reached");
    await expect(orchestrator.sendMessage(args(CUSTOMER))).rejects.toThrow("limit reached");
    expect(s.admin.sendMessage).not.toHaveBeenCalled();
    expect(s.legacy.sendMessage).not.toHaveBeenCalled();
  });

  test("Admin adapter failures never fall back to the legacy Admin workflow", async () => {
    const s = setup();
    s.admin.sendMessage.mockRejectedValue(new Error("Admin pipeline failed"));
    s.runtime.registerAdminChatPipeline({ pipeline: s.pipeline });
    await expect(s.runtime.getChatOrchestrator().sendMessage(args(ADMIN)))
      .rejects.toThrow("Admin pipeline failed");
    expect(s.legacy.sendMessage).not.toHaveBeenCalled();
  });

  test("registering a second Admin pipeline is forbidden", () => {
    const s = setup();
    s.runtime.registerAdminChatPipeline({ pipeline: s.pipeline });
    expect(() => s.runtime.registerAdminChatPipeline({ pipeline: { send() {} } }))
      .toThrow("ADMIN_CHAT_PIPELINE_ALREADY_REGISTERED");
    expect(s.createAdminPipelineChatAdapter).toHaveBeenCalledTimes(1);
  });

  test("failed registration leaves the original workflow available", async () => {
    const s = setup();
    s.createAdminPipelineChatAdapter.mockImplementationOnce(() => {
      throw new TypeError("ADMIN_PIPELINE_CHAT_ADAPTER_CONFIG_INVALID");
    });
    expect(() => s.runtime.registerAdminChatPipeline({})).toThrow(
      "ADMIN_PIPELINE_CHAT_ADAPTER_CONFIG_INVALID"
    );
    expect(await s.runtime.getChatOrchestrator().sendMessage(args(ADMIN)))
      .toEqual({ source: "legacy" });
    s.runtime.registerAdminChatPipeline({ pipeline: s.pipeline });
    expect(await s.runtime.getChatOrchestrator().sendMessage(args(ADMIN)))
      .toEqual({ source: "admin" });
  });

  test("invalid Admin adapter fails before registration", () => {
    const s = setup();
    s.createAdminPipelineChatAdapter.mockReturnValue({});
    expect(() => s.runtime.registerAdminChatPipeline({ pipeline: s.pipeline }))
      .toThrow("ADMIN_CHAT_ADAPTER_INVALID");
  });

  test("Gemini core initializes once and keeps pharmacy tools enabled", () => {
    const s = setup();
    const a = s.runtime.getChatOrchestrator();
    const b = s.runtime.getChatOrchestrator();
    expect(a).toBe(b);
    expect(s.getGeminiRuntime).toHaveBeenCalledTimes(1);
    expect(s.createChatOrchestrator).toHaveBeenCalledTimes(1);
    expect(s.createChatOrchestrator).toHaveBeenCalledWith({
      keyManager: expect.any(Object),
      enablePharmacyTools: true
    });
  });

  test("Gemini initialization errors are sanitized", () => {
    const s = setup();
    s.getGeminiRuntime.mockImplementation(() => { throw new Error("private key"); });
    expect(() => s.runtime.getChatOrchestrator()).toThrow(
      "The AI service is temporarily unavailable"
    );
  });

  test("existing injectable rate-limit wrapper is unchanged", async () => {
    const s = setup();
    const core = { sendMessage: jest.fn().mockResolvedValue({ ok: true }) };
    const reserve = jest.fn().mockResolvedValue(null);
    const wrapped = s.runtime.createRateLimitedOrchestrator({
      orchestrator: core,
      reserve
    });
    expect(await wrapped.sendMessage(args(PHARMACIST))).toEqual({ ok: true });
    expect(core.sendMessage).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(Object.isFrozen(wrapped)).toBe(true);
  });

  test("rejects invalid rate-limit wrapper configuration", () => {
    const s = setup();
    expect(() => s.runtime.createRateLimitedOrchestrator({})).toThrow(
      "Invalid rate-limited chat runtime configuration"
    );
  });
});
