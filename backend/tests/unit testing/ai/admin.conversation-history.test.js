"use strict";

const { ObjectId } = require("mongodb");
const {
  loadAdminConversationHistory,
  MAX_HISTORY_TURNS
} = require("../../../ai/memory/admin.conversation-history");
const {
  createAdminGeminiReasoner
} = require("../../../ai/agents/admin.gemini-reasoning");
const {
  createAdminMultiStepGraph
} = require("../../../ai/agents/admin.multi-step.agent");

const ADMIN = Object.freeze({ role: "Admin", userId: 1 });
const conversationId = "6b1660fc4f220c2f5587d6b3";
const clientRequestId = "ef14c758-ef86-42d3-a40c-39f49baf241a";
const leaseId = "f195de7a-21c9-450f-a2c1-a5d60bd181fa";
const graphThreadId = "e4b97621-6dca-4c7a-84bf-e81f4048c726";

function memoryHarness() {
  const user = {
    _id: new ObjectId(),
    assistantMessageId: new ObjectId(),
    sequence: 3,
    content: "Analyze sales history for this period.",
    requestStatus: "completed"
  };
  const assistant = {
    _id: user.assistantMessageId,
    sequence: 4,
    userMessageId: user._id,
    content: "Which date should I check?"
  };
  const previous = [user];
  const cursor = {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    toArray: jest.fn().mockResolvedValue(previous)
  };
  const conversationsCollection = {
    findOne: jest.fn().mockResolvedValue({ _id: new ObjectId(conversationId) })
  };
  const messagesCollection = {
    findOne: jest.fn()
      .mockResolvedValueOnce({ _id: new ObjectId(), sequence: 5 })
      .mockResolvedValueOnce(assistant),
    find: jest.fn(() => cursor)
  };
  const args = {
    conversationsCollection,
    messagesCollection,
    trustedAuthContext: ADMIN,
    conversationId,
    clientRequestId,
    leaseId,
    graphThreadId,
    memoryVersion: 0,
    now: () => new Date("2026-12-07T08:00:00.000Z")
  };
  return { user, assistant, cursor, conversationsCollection, messagesCollection, args };
}

describe("Admin bounded conversation history", () => {
  test("loads linked completed turns in conversation order before the current message", async () => {
    const h = memoryHarness();
    const history = await loadAdminConversationHistory(h.args);
    expect(history).toEqual([
      { role: "user", content: h.user.content },
      { role: "assistant", content: h.assistant.content }
    ]);
    expect(h.cursor.limit).toHaveBeenCalledWith(MAX_HISTORY_TURNS);
    expect(h.conversationsCollection.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 1,
        role: "Admin",
        kind: "admin",
        status: "active",
        graphThreadId,
        memoryVersion: 0,
        "activeRequest.leaseId": leaseId,
        "activeRequest.clientRequestId": clientRequestId
      })
    );
    expect(h.messagesCollection.find).toHaveBeenCalledWith(
      expect.objectContaining({
        sender: "user",
        requestStatus: "completed",
        memoryVersion: 0,
        sequence: { $lt: 5 }
      })
    );
    expect(h.messagesCollection.findOne).toHaveBeenLastCalledWith(
      expect.objectContaining({
        _id: h.user.assistantMessageId,
        sender: "assistant",
        userMessageId: h.user._id,
        memoryVersion: 0
      })
    );
  });

  test("fails closed if Admin conversation or exact lease is not confirmed", async () => {
    const h = memoryHarness();
    h.conversationsCollection.findOne.mockResolvedValue(null);
    await expect(loadAdminConversationHistory(h.args)).rejects.toMatchObject({
      code: "ADMIN_REQUEST_LEASE_STALE",
      status: 409
    });
    expect(h.messagesCollection.find).not.toHaveBeenCalled();
  });

  test("does not include incomplete or invalidly linked assistant turns", async () => {
    const h = memoryHarness();
    h.messagesCollection.findOne.mockReset()
      .mockResolvedValueOnce({ sequence: 5 })
      .mockResolvedValueOnce(null);
    expect(await loadAdminConversationHistory(h.args)).toEqual([]);
  });
});

describe("Admin Gemini follow-up context", () => {
  test("supplies prior completed user/assistant pair before a date-only follow-up", async () => {
    const reasonOnce = jest.fn().mockResolvedValue({ type: "answer", answer: "done" });
    const model = { invoke: jest.fn(), bindTools: jest.fn() };
    const reasoner = createAdminGeminiReasoner({ model, adapter: { reasonOnce } });

    await reasoner({
      question: "26 Oct 2026",
      toolDefinitions: [{ name: "example" }],
      exchanges: [],
      conversationHistory: [
        { role: "user", content: "Analyze sales history" },
        { role: "assistant", content: "Which date?" }
      ]
    });

    const input = reasonOnce.mock.calls[0][0].input;
    expect(input.map(m => m.role)).toEqual([
      "system", "user", "assistant", "user"
    ]);
    expect(input.at(-1).content).toBe("26 Oct 2026");
    expect(input[1].content).toBe("Analyze sales history");
    expect(input[2].content).toBe("Which date?");
  });

  test("passes conversation history into each LangGraph reasoning round", async () => {
    const reasonAboutQuestion = jest.fn().mockResolvedValue({
      type: "answer", answer: "Three sales on that date."
    });
    const graph = createAdminMultiStepGraph({
      trustedAuthContext: ADMIN,
      reasonAboutQuestion,
      makeToolSession: () => ({ runToolCalls: jest.fn() })
    });
    const conversationHistory = [
      { role: "user", content: "Analyze sales history" },
      { role: "assistant", content: "Please specify the date." }
    ];

    const result = await graph.invoke({
      question: "26 Oct 2026",
      conversationHistory
    });
    expect(result.status).toBe("completed");
    expect(reasonAboutQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        question: "26 Oct 2026",
        conversationHistory
      })
    );
  });
});
