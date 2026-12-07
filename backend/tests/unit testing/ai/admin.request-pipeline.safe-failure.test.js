"use strict";

const { createAdminRequestPipeline } = require("../../../ai/memory/admin.request-pipeline");

const REQUEST = "550e8400-e29b-41d4-a716-446655440001";
const LEASE = "550e8400-e29b-41d4-a716-446655440002";
const THREAD = "550e8400-e29b-41d4-a716-446655440003";
const USER = "507f1f77bcf86cd799439012";
const CONVERSATION = "507f1f77bcf86cd799439011";
const QUESTION = "Latest sale?";

function setup({ aborted = false, safeFailureThrows = false } = {}) {
  const graphError = Object.assign(new Error("provider error"), { status: 503, code: "AI_PROVIDER_ERROR" });
  const graph = { invoke: jest.fn().mockRejectedValue(graphError) };
  const safeFailure = {
    finalizeBeforeTools: safeFailureThrows
      ? jest.fn().mockRejectedValue(new Error("safe cleanup failed"))
      : jest.fn().mockResolvedValue({ status: "safely_failed" })
  };
  const deps = {
    preflight: { prepare: jest.fn().mockResolvedValue({
      status: "ready", leaseId: LEASE, graphThreadId: THREAD,
      clientRequestId: REQUEST, memoryVersion: 0,
      expiresAt: new Date(Date.now() + 120000)
    }) },
    messagePersistence: {
      saveUser: jest.fn().mockResolvedValue({ status: "saved", messageId: USER, sequence: 1, alreadySaved: false }),
      saveAssistant: jest.fn()
    },
    idempotency: { confirmCompleted: jest.fn(), lookup: jest.fn() },
    leaseRelease: { release: jest.fn() },
    createBoundGraph: jest.fn().mockResolvedValue(graph),
    safeFailure
  };
  const pipeline = createAdminRequestPipeline(deps);
  const input = {
    trustedAuthContext: { userId: 17, role: "Admin" },
    conversationId: CONVERSATION,
    clientRequestId: REQUEST,
    content: QUESTION,
    ...(aborted ? { signal: { aborted: true } } : {})
  };
  return { pipeline, input, deps, graphError };
}

it("attempts proof-based failure finalization and still exposes the original error", async () => {
  const t = setup();
  await expect(t.pipeline.send(t.input)).rejects.toBe(t.graphError);
  expect(t.deps.safeFailure.finalizeBeforeTools).toHaveBeenCalledWith(expect.objectContaining({
    conversationId: CONVERSATION, clientRequestId: REQUEST,
    leaseId: LEASE, userMessageId: USER, content: QUESTION
  }));
  expect(t.deps.messagePersistence.saveAssistant).not.toHaveBeenCalled();
});

it("never masks the original provider exception when failure finalization fails", async () => {
  const t = setup({ safeFailureThrows: true });
  await expect(t.pipeline.send(t.input)).rejects.toBe(t.graphError);
  expect(t.deps.messagePersistence.saveAssistant).not.toHaveBeenCalled();
});

it("does not attempt to finalize a cancelled request", async () => {
  const t = setup({ aborted: true });
  await expect(t.pipeline.send(t.input)).rejects.toBe(t.graphError);
  expect(t.deps.safeFailure.finalizeBeforeTools).not.toHaveBeenCalled();
});
