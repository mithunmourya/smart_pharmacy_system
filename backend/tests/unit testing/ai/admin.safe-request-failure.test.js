"use strict";

const { createAdminSafeRequestFailure } = require("../../../ai/memory/admin.safe-request-failure");
const { BINDING_KEY } = require("../../../ai/memory/admin.request-bound-checkpointer");

const CONVERSATION = "507f1f77bcf86cd799439011";
const USER = "507f1f77bcf86cd799439012";
const REQUEST = "550e8400-e29b-41d4-a716-446655440001";
const LEASE = "550e8400-e29b-41d4-a716-446655440002";
const THREAD = "550e8400-e29b-41d4-a716-446655440003";
const QUESTION = "What is the latest sale?";

function setup(overrides = {}) {
  const now = new Date("2026-12-07T08:00:00Z");
  const state = {
    status: "ready",
    validatedQuestion: QUESTION,
    pendingDecision: null,
    toolCallCount: 0,
    exchanges: [],
    toolResults: [],
    ...(overrides.state || {})
  };
  const checkpoint = {
    metadata: {
      [BINDING_KEY]: {
        clientRequestId: REQUEST,
        leaseId: LEASE,
        graphThreadId: THREAD,
        memoryVersion: 0,
        ...(overrides.binding || {})
      }
    },
    checkpoint: { channel_values: state },
    pendingWrites: overrides.pendingWrites ?? []
  };
  const conversationsCollection = {
    findOne: jest.fn().mockResolvedValue(overrides.conversation === undefined ? {} : overrides.conversation)
  };
  const messagesCollection = {
    findOne: jest.fn()
      .mockResolvedValueOnce(overrides.user === undefined ? {} : overrides.user)
      .mockResolvedValueOnce(overrides.assistant === undefined ? null : overrides.assistant),
    updateOne: jest.fn().mockResolvedValue(overrides.update === undefined ? { modifiedCount: 1 } : overrides.update)
  };
  const checkpointer = { getTuple: jest.fn().mockResolvedValue(overrides.checkpoint === undefined ? checkpoint : overrides.checkpoint) };
  const leaseRelease = { release: jest.fn().mockResolvedValue({ status: "released" }) };
  const service = createAdminSafeRequestFailure({
    conversationsCollection,
    messagesCollection,
    checkpointer,
    leaseRelease,
    now: () => now
  });
  const input = {
    trustedAuthContext: { userId: 17, role: "Admin" },
    conversationId: CONVERSATION,
    clientRequestId: REQUEST,
    leaseId: LEASE,
    graphThreadId: THREAD,
    memoryVersion: 0,
    userMessageId: USER,
    content: QUESTION
  };
  return { service, input, conversationsCollection, messagesCollection, checkpointer, leaseRelease };
}

it("finalizes only a bound initial ready checkpoint and releases the exact lease", async () => {
  const t = setup();
  await expect(t.service.finalizeBeforeTools(t.input)).resolves.toEqual({ status: "safely_failed" });
  expect(t.messagesCollection.updateOne).toHaveBeenCalledWith(
    expect.objectContaining({
      sender: "user", content: QUESTION, leaseId: LEASE, requestStatus: "processing"
    }),
    expect.objectContaining({ $set: expect.objectContaining({ requestStatus: "failed", failureStage: "before_tools" }) })
  );
  expect(t.leaseRelease.release).toHaveBeenCalledWith(expect.objectContaining({
    clientRequestId: REQUEST, leaseId: LEASE, graphThreadId: THREAD, memoryVersion: 0
  }));
});

it.each([
  [{ status: "tool_calls_planned" }, "a planned tool"],
  [{ status: "tool_results_ready", toolCallCount: 1 }, "completed tool results"],
  [{ status: "completed" }, "completed checkpoint"],
  [{ pendingDecision: { type: "tool_calls" } }, "a pending decision"],
  [{ toolCallCount: 1 }, "a nonzero tool count"],
  [{ exchanges: [{}] }, "prior tool exchanges"],
  [{ validatedQuestion: "Another question" }, "a mismatched question"]
])("does not finalize state %s (%s)", async (state) => {
  const t = setup({ state });
  await expect(t.service.finalizeBeforeTools(t.input)).resolves.toEqual({ status: "unsafe" });
  expect(t.messagesCollection.updateOne).not.toHaveBeenCalled();
  expect(t.leaseRelease.release).not.toHaveBeenCalled();
});

it("does not finalize a checkpoint bound to another request", async () => {
  const t = setup({ binding: { clientRequestId: "550e8400-e29b-41d4-a716-446655440005" } });
  await expect(t.service.finalizeBeforeTools(t.input)).resolves.toEqual({ status: "unsafe" });
  expect(t.messagesCollection.updateOne).not.toHaveBeenCalled();
});

it("does not finalize when checkpoint has pending writes", async () => {
  const t = setup({ pendingWrites: [["task", "error", "failure"]] });
  await expect(t.service.finalizeBeforeTools(t.input)).resolves.toEqual({ status: "unsafe" });
  expect(t.leaseRelease.release).not.toHaveBeenCalled();
});

it("does not finalize if an assistant message was saved", async () => {
  const t = setup({ assistant: { content: "Already saved" } });
  await expect(t.service.finalizeBeforeTools(t.input)).resolves.toEqual({ status: "unsafe" });
  expect(t.messagesCollection.updateOne).not.toHaveBeenCalled();
});

it("does not finalize if the request has been cancelled", async () => {
  const t = setup();
  await expect(t.service.finalizeBeforeTools({ ...t.input, signal: { aborted: true } })).resolves.toEqual({ status: "unsafe" });
  expect(t.conversationsCollection.findOne).not.toHaveBeenCalled();
});

it("does not release a lease when the user status compare-and-set loses", async () => {
  const t = setup({ update: { modifiedCount: 0 } });
  await expect(t.service.finalizeBeforeTools(t.input)).resolves.toEqual({ status: "unsafe" });
  expect(t.leaseRelease.release).not.toHaveBeenCalled();
});
