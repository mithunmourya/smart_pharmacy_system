"use strict";

jest.mock("../../../models/chat.model", () => ({
  getChatConversationsCollection: jest.fn(),
  markAdminConversationDeleting: jest.fn()
}));

const chatModel = require("../../../models/chat.model");
const {
  registerAdminCheckpointCleanup,
  ensureAdminCheckpointsDeleted
} = require("../../../ai/services/admin.checkpoint-delete.middleware");

const CONVERSATION = "507f1f77bcf86cd799439011";

function fixture(status = "active") {
  const req = {
    params: { id: CONVERSATION },
    user: { userId: 101, role: "Admin" }
  };
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis()
  };
  const next = jest.fn();
  const conversation = { status };
  const collection = { findOne: jest.fn().mockResolvedValue(conversation) };
  chatModel.getChatConversationsCollection.mockReturnValue(collection);
  chatModel.markAdminConversationDeleting.mockResolvedValue({ status: "deleting" });
  return { req, res, next, collection, conversation };
}

describe("Phase 7.29 — checkpoint-safe Admin deletion guard", () => {
  let cleanup;
  beforeAll(() => {
    cleanup = { cleanup: jest.fn().mockResolvedValue({ checkpointDeleted: true }) };
    registerAdminCheckpointCleanup({ cleanup });
  });
  beforeEach(() => {
    jest.clearAllMocks();
    cleanup.cleanup.mockResolvedValue({ checkpointDeleted: true });
  });

  test("deletion marks the owned chat, clears checkpoint, then continues", async () => {
    const s = fixture();
    await ensureAdminCheckpointsDeleted(s.req, s.res, s.next);
    expect(chatModel.markAdminConversationDeleting).toHaveBeenCalledWith({
      conversationId: CONVERSATION, userId: 101
    });
    expect(cleanup.cleanup).toHaveBeenCalledWith({
      trustedAuthContext: { userId: 101, role: "Admin" },
      conversationId: CONVERSATION
    });
    expect(s.next).toHaveBeenCalledTimes(1);
  });

  test("foreign or missing chat returns 404 without cleanup", async () => {
    const s = fixture();
    s.collection.findOne.mockResolvedValue(null);
    await ensureAdminCheckpointsDeleted(s.req, s.res, s.next);
    expect(s.res.status).toHaveBeenCalledWith(404);
    expect(cleanup.cleanup).not.toHaveBeenCalled();
    expect(s.next).not.toHaveBeenCalled();
  });

  test("retry of a deleting chat does not mark again", async () => {
    const s = fixture("deleting");
    await ensureAdminCheckpointsDeleted(s.req, s.res, s.next);
    expect(chatModel.markAdminConversationDeleting).not.toHaveBeenCalled();
    expect(cleanup.cleanup).toHaveBeenCalledTimes(1);
    expect(s.next).toHaveBeenCalledTimes(1);
  });

  test("checkpoint failure blocks metadata deletion", async () => {
    const s = fixture();
    cleanup.cleanup.mockRejectedValue(new Error("private DB error"));
    await ensureAdminCheckpointsDeleted(s.req, s.res, s.next);
    expect(s.res.status).toHaveBeenCalledWith(503);
    expect(s.next).not.toHaveBeenCalled();
    expect(JSON.stringify(s.res.json.mock.calls)).not.toContain("private DB error");
  });

  test("invalid conversation ID blocks all MongoDB operations", async () => {
    const s = fixture();
    s.req.params.id = "invalid";
    await ensureAdminCheckpointsDeleted(s.req, s.res, s.next);
    expect(s.res.status).toHaveBeenCalledWith(400);
    expect(chatModel.getChatConversationsCollection).not.toHaveBeenCalled();
  });
});
