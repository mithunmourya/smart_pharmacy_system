import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DailyChatPanel from "./DailyChatPanel";
import * as chatApi from "../../services/chat.api";

vi.mock("../../services/chat.api", () => ({
  clearDailyChatMessages: vi.fn(),
  getDailyChatMessages: vi.fn(),
  newChatRequestId: vi.fn(),
  openDailyChatSession: vi.fn(),
  sendDailyChatMessage: vi.fn(),
}));

const TOKEN = "fake-jwt-for-tests";
const ID = "507f1f77bcf86cd799439011";
const NEXT_ID = "507f1f77bcf86cd799439012";
const REQUEST_ID = "550e8400-e29b-41d4-a716-446655440001";
const NEXT_REQUEST_ID = "550e8400-e29b-41d4-a716-446655440002";
const conversation = {
  id: ID,
  role: "Pharmacist",
  kind: "daily",
  istDate: "2026-12-05",
  expiresAt: "2099-12-06T18:30:00.000Z",
};
const userMessage = {
  id: "saved-user", sequence: 1, sender: "user", content: "Earlier question",
};
const aiMessage = {
  id: "saved-assistant", sequence: 2, sender: "assistant", content: "Previous assistant reply",
};
const newUserMessage = {
  id: "new-user", sequence: 3, sender: "user", content: "Check stock",
};
const newAiMessage = {
  id: "new-assistant", sequence: 4, sender: "assistant", content: "Stock checked",
};

function dailySession(role = "Pharmacist", overrides = {}, status = 201) {
  return {
    status,
    success: true,
    data: { conversation: { ...conversation, role, ...overrides }, restored: status === 200 },
  };
}
function history(messages = [userMessage, aiMessage], hasMore = false, nextCursor = null) {
  return { status: 200, success: true, data: { messages, hasMore, nextCursor } };
}
function completed(status = 201) {
  return {
    status,
    success: true,
    data: { state: "completed", userMessage: newUserMessage, assistantMessage: newAiMessage },
  };
}
function show(role = "Pharmacist", token = TOKEN) {
  const user = userEvent.setup();
  const view = render(<DailyChatPanel token={token} role={role} />);
  return { user, ...view };
}
async function ready() {
  expect(await screen.findByText("Previous assistant reply")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh messages" })).toBeEnabled());
}

beforeEach(() => {
  vi.resetAllMocks();
  chatApi.openDailyChatSession.mockResolvedValue(dailySession());
  chatApi.getDailyChatMessages.mockResolvedValue(history());
  chatApi.newChatRequestId.mockReturnValue(REQUEST_ID);
  chatApi.sendDailyChatMessage.mockResolvedValue(completed());
  chatApi.clearDailyChatMessages.mockResolvedValue({
    status: 200, success: true, data: { conversation, deletedMessages: 2 },
  });
});

describe("Phase 8.5 — Pharmacist / Customer daily chatbot", () => {
  test("opens the Pharmacist daily session and restores saved messages", async () => {
    show();
    await ready();
    expect(screen.getByRole("heading", { name: "Pharmacist AI Assistant" })).toBeInTheDocument();
    expect(screen.getByText(/Resets at midnight IST/)).toBeInTheDocument();
    expect(chatApi.openDailyChatSession).toHaveBeenCalledWith({
      token: TOKEN, signal: expect.any(AbortSignal),
    });
    expect(chatApi.getDailyChatMessages).toHaveBeenCalledWith({
      token: TOKEN, conversationId: ID, limit: 30, signal: expect.any(AbortSignal),
    });
    expect(within(screen.getByRole("log", { name: "Chat messages" })).getAllByRole("article")).toHaveLength(2);
  });

  test("renders Customer-specific information without exposing inventory details", async () => {
    chatApi.openDailyChatSession.mockResolvedValue(dailySession("Customer"));
    show("Customer");
    await ready();
    expect(screen.getByRole("heading", { name: "Customer AI Assistant" })).toBeInTheDocument();
    expect(screen.getByText(/public availability and your own purchases/i)).toBeInTheDocument();
    expect(screen.getByText(/cannot diagnose conditions or prescribe/i)).toBeInTheDocument();
    expect(screen.queryByText(/stock and batch guidance/i)).not.toBeInTheDocument();
    expect(chatApi.openDailyChatSession).toHaveBeenCalledWith({
      token: TOKEN, signal: expect.any(AbortSignal),
    });
  });

  test("restores an existing session with HTTP 200 instead of opening another", async () => {
    chatApi.openDailyChatSession.mockResolvedValue(dailySession("Pharmacist", {}, 200));
    show();
    await ready();
    expect(chatApi.openDailyChatSession).toHaveBeenCalledTimes(1);
    expect(chatApi.getDailyChatMessages).toHaveBeenCalledTimes(1);
  });

  test("does not make network requests for Admin or unknown roles", () => {
    show("Admin");
    expect(screen.getByRole("alert")).toHaveTextContent(/only to Pharmacist and Customer/i);
    expect(chatApi.openDailyChatSession).not.toHaveBeenCalled();
    expect(chatApi.getDailyChatMessages).not.toHaveBeenCalled();
  });

  test("does not open a daily chat without a JWT", () => {
    show("Customer", "");
    expect(screen.getByText(/Sign in to open today's chat/i)).toBeInTheDocument();
    expect(chatApi.openDailyChatSession).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeDisabled();
  });

  test("rejects an invalid server session instead of calling message endpoints", async () => {
    chatApi.openDailyChatSession.mockResolvedValue(dailySession("Admin"));
    show();
    expect(await screen.findByText(/invalid daily session/i)).toBeInTheDocument();
    expect(chatApi.getDailyChatMessages).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeDisabled();
  });

  test("retries opening the daily session after an error", async () => {
    chatApi.openDailyChatSession.mockRejectedValueOnce(new Error("Session unavailable"));
    const { user } = show();
    expect(await screen.findByText("Session unavailable")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Retry opening chat" }));
    await ready();
    expect(chatApi.openDailyChatSession).toHaveBeenCalledTimes(2);
  });

  test("shows a helpful empty state for a new daily session", async () => {
    chatApi.getDailyChatMessages.mockResolvedValue(history([]));
    show();
    expect(await screen.findByRole("heading", { name: "Ask your pharmacy assistant" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  });

  test("saves exactly the persisted messages after a successful turn", async () => {
    const { user } = show();
    await ready();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Check stock");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(chatApi.sendDailyChatMessage).toHaveBeenCalledWith({
      token: TOKEN, conversationId: ID, content: "Check stock", clientRequestId: REQUEST_ID,
    }));
    expect(await screen.findByText("Stock checked")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    expect(within(screen.getByRole("log", { name: "Chat messages" })).getAllByRole("article")).toHaveLength(4);
    expect(chatApi.newChatRequestId).toHaveBeenCalledOnce();
  });

  test("keeps draft and the same request ID for a failed send retry", async () => {
    chatApi.sendDailyChatMessage.mockRejectedValueOnce(new Error("Connection interrupted"));
    const { user } = show();
    await ready();
    const input = screen.getByRole("textbox", { name: "Message" });
    await user.type(input, "Check stock");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Connection interrupted")).toBeInTheDocument();
    expect(input).toHaveValue("Check stock");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Stock checked")).toBeInTheDocument();
    expect(chatApi.newChatRequestId).toHaveBeenCalledOnce();
    expect(chatApi.sendDailyChatMessage).toHaveBeenCalledTimes(2);
    expect(chatApi.sendDailyChatMessage.mock.calls[0][0].clientRequestId).toBe(REQUEST_ID);
    expect(chatApi.sendDailyChatMessage.mock.calls[1][0].clientRequestId).toBe(REQUEST_ID);
  });

  test("creates a new request ID when text changes after a failed send", async () => {
    chatApi.sendDailyChatMessage.mockRejectedValueOnce(new Error("Network error"));
    chatApi.newChatRequestId.mockReturnValueOnce(REQUEST_ID).mockReturnValueOnce(NEXT_REQUEST_ID);
    const { user } = show();
    await ready();
    const input = screen.getByRole("textbox", { name: "Message" });
    await user.type(input, "Check stock");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Network error")).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "Check inventory");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(chatApi.sendDailyChatMessage).toHaveBeenCalledTimes(2));
    expect(chatApi.sendDailyChatMessage.mock.calls[1][0].clientRequestId).toBe(NEXT_REQUEST_ID);
  });

  test("HTTP 202 does not invent an answer or erase the draft", async () => {
    chatApi.sendDailyChatMessage.mockResolvedValueOnce({ status: 202, data: { state: "processing" } });
    const { user } = show();
    await ready();
    const input = screen.getByRole("textbox", { name: "Message" });
    await user.type(input, "Check stock");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/AI is still processing/i)).toBeInTheDocument();
    expect(input).toHaveValue("Check stock");
    expect(screen.queryByText("Stock checked")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh messages" }));
    await waitFor(() => expect(chatApi.getDailyChatMessages).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Stock checked")).toBeInTheDocument();
    expect(chatApi.newChatRequestId).toHaveBeenCalledOnce();
  });

  test("loads older messages without duplicating IDs and maintains sequence order", async () => {
    chatApi.getDailyChatMessages
      .mockResolvedValueOnce(history([
        { id: "late-user", sequence: 31, sender: "user", content: "Recent question" },
        { id: "late-ai", sequence: 32, sender: "assistant", content: "Recent answer" },
      ], true, 31))
      .mockResolvedValueOnce(history([
        { id: "early-user", sequence: 1, sender: "user", content: "Old question" },
        { id: "early-ai", sequence: 2, sender: "assistant", content: "Old answer" },
        { id: "late-user", sequence: 31, sender: "user", content: "Recent question" },
      ]));
    const { user } = show();
    expect(await screen.findByText("Recent answer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Load older messages" }));
    expect(await screen.findByText("Old question")).toBeInTheDocument();
    const articles = within(screen.getByRole("log", { name: "Chat messages" })).getAllByRole("article");
    expect(articles).toHaveLength(4);
    expect(articles[0]).toHaveTextContent("Old question");
    expect(articles[3]).toHaveTextContent("Recent answer");
    expect(chatApi.getDailyChatMessages).toHaveBeenLastCalledWith(expect.objectContaining({
      token: TOKEN, conversationId: ID, limit: 30, beforeSequence: 31,
    }));
  });

  test("requires confirmation; Cancel never clears messages", async () => {
    const { user } = show();
    await ready();
    await user.click(screen.getByRole("button", { name: "Clear chat" }));
    expect(screen.getByText(/This cannot be undone/i)).toBeInTheDocument();
    expect(chatApi.clearDailyChatMessages).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/This cannot be undone/i)).not.toBeInTheDocument();
    expect(screen.getByText("Previous assistant reply")).toBeInTheDocument();
    expect(chatApi.clearDailyChatMessages).not.toHaveBeenCalled();
  });

  test("clears the current transcript without creating a second daily session", async () => {
    const { user } = show();
    await ready();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Draft before clearing");
    await user.click(screen.getByRole("button", { name: "Clear chat" }));
    await user.click(screen.getByRole("button", { name: "Confirm clear" }));
    await waitFor(() => expect(chatApi.clearDailyChatMessages).toHaveBeenCalledWith({
      token: TOKEN, conversationId: ID,
    }));
    expect(await screen.findByRole("heading", { name: "Ask your pharmacy assistant" })).toBeInTheDocument();
    expect(screen.queryByText("Previous assistant reply")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    expect(chatApi.openDailyChatSession).toHaveBeenCalledTimes(1);
  });

  test("a failed clear keeps the saved messages and shows an error", async () => {
    chatApi.clearDailyChatMessages.mockRejectedValueOnce(new Error("Clear rejected"));
    const { user } = show();
    await ready();
    await user.click(screen.getByRole("button", { name: "Clear chat" }));
    await user.click(screen.getByRole("button", { name: "Confirm clear" }));
    expect(await screen.findByText("Clear rejected")).toBeInTheDocument();
    expect(screen.getByText("Previous assistant reply")).toBeInTheDocument();
  });

  test("reopens the session when the backend reports it expired during sending", async () => {
    const expired = Object.assign(new Error("Daily session expired"), { code: "DAILY_CHAT_EXPIRED" });
    chatApi.sendDailyChatMessage.mockRejectedValueOnce(expired);
    chatApi.openDailyChatSession
      .mockResolvedValueOnce(dailySession())
      .mockResolvedValueOnce(dailySession("Pharmacist", { id: NEXT_ID, istDate: "2026-12-06" }));
    const { user } = show();
    await ready();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Check stock");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(chatApi.openDailyChatSession).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Today's chat: 2026-12-06/)).toBeInTheDocument();
    expect(chatApi.getDailyChatMessages).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: NEXT_ID }));
    expect(screen.queryByText("Stock checked")).not.toBeInTheDocument();
  });

  test("reopens daily chat on expired history instead of showing stale messages", async () => {
    const expired = Object.assign(new Error("Daily chat expired"), { code: "DAILY_CHAT_EXPIRED" });
    chatApi.getDailyChatMessages.mockRejectedValueOnce(expired);
    chatApi.openDailyChatSession
      .mockResolvedValueOnce(dailySession())
      .mockResolvedValueOnce(dailySession("Pharmacist", { id: NEXT_ID, istDate: "2026-12-06" }));
    show();
    await waitFor(() => expect(chatApi.openDailyChatSession).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Previous assistant reply")).toBeInTheDocument();
    expect(chatApi.getDailyChatMessages).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: NEXT_ID }));
  });

  test("manual refresh reads the same daily session, not a new one", async () => {
    const { user } = show();
    await ready();
    await user.click(screen.getByRole("button", { name: "Refresh messages" }));
    await waitFor(() => expect(chatApi.getDailyChatMessages).toHaveBeenCalledTimes(2));
    expect(chatApi.openDailyChatSession).toHaveBeenCalledTimes(1);
  });
});
