import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminChatPanel from "./AdminChatPanel";
import * as chatApi from "../../services/chat.api";

vi.mock("../../services/chat.api", () => ({
  createAdminConversation: vi.fn(),
  deleteAdminConversation: vi.fn(),
  getAdminChatMessages: vi.fn(),
  listAdminConversations: vi.fn(),
  newChatRequestId: vi.fn(),
  renameAdminConversation: vi.fn(),
  sendAdminChatMessage: vi.fn(),
}));

const ID_A = "507f1f77bcf86cd799439011";
const ID_B = "507f1f77bcf86cd799439012";
const ID_C = "507f1f77bcf86cd799439013";
const TOKEN = "test-admin-jwt";
const REQUEST_ID = "550e8400-e29b-41d4-a716-446655440001";

const inventory = { id: ID_A, title: "Inventory", role: "Admin", kind: "admin" };
const sales = { id: ID_B, title: "Sales", role: "Admin", kind: "admin" };
const overview = { id: ID_C, title: "Overview", role: "Admin", kind: "admin" };
const userMessage = { id: "user-1", sequence: 1, sender: "user", content: "Check inventory" };
const assistantMessage = { id: "ai-2", sequence: 2, sender: "assistant", content: "137 units in stock" };

const list = (items = [inventory, sales], remainingSlots = 3) => ({
  status: 200, success: true, data: { conversations: items, remainingSlots },
});
const history = (messages = [], hasMore = false, nextCursor = null) => ({
  status: 200, success: true, data: { messages, hasMore, nextCursor },
});

function show() {
  render(<AdminChatPanel token={TOKEN} />);
  return userEvent.setup();
}

async function ready() {
  expect(await screen.findByText("137 units in stock")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Inventory" })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh messages" })).toBeEnabled());
}

describe("Phase 8.4 — Admin chatbot", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    chatApi.listAdminConversations.mockResolvedValue(list());
    chatApi.getAdminChatMessages.mockResolvedValue(history([userMessage, assistantMessage]));
    chatApi.newChatRequestId.mockReturnValue(REQUEST_ID);
    chatApi.sendAdminChatMessage.mockResolvedValue({
      status: 201,
      data: {
        state: "completed",
        userMessage: { id: "u-3", sequence: 3, sender: "user", content: "New question" },
        assistantMessage: { id: "a-4", sequence: 4, sender: "assistant", content: "New response" },
      },
    });
  });

  test("loads the owned conversations and the first saved transcript", async () => {
    show();
    await ready();
    expect(chatApi.listAdminConversations).toHaveBeenCalledWith({ token: TOKEN, signal: expect.any(AbortSignal) });
    expect(chatApi.getAdminChatMessages).toHaveBeenCalledWith({
      token: TOKEN, conversationId: ID_A, limit: 30, signal: expect.any(AbortSignal),
    });
    const log = screen.getByRole("log", { name: "Chat messages" });
    expect(within(log).getAllByRole("article")).toHaveLength(2);
  });

  test("shows a helpful empty state and disables sending before a chat exists", async () => {
    chatApi.listAdminConversations.mockResolvedValue(list([], 5));
    show();
    expect(await screen.findByText("No saved conversations yet.")).toBeInTheDocument();
    expect(screen.getByText(/Create an Admin conversation/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeDisabled();
    expect(chatApi.getAdminChatMessages).not.toHaveBeenCalled();
  });

  test("switching between saved conversations replaces the visible transcript", async () => {
    chatApi.getAdminChatMessages
      .mockResolvedValueOnce(history([userMessage, assistantMessage]))
      .mockResolvedValueOnce(history([{ id: "sales-u", sequence: 1, sender: "user", content: "Sales for today" }]));
    const user = show();
    await ready();
    await user.click(screen.getByRole("button", { name: "Sales" }));
    expect(await screen.findByText("Sales for today")).toBeInTheDocument();
    expect(screen.queryByText("137 units in stock")).not.toBeInTheDocument();
    expect(chatApi.getAdminChatMessages).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: ID_B }));
  });

  test("creates a new chat and automatically selects it", async () => {
    chatApi.listAdminConversations
      .mockResolvedValueOnce(list())
      .mockResolvedValueOnce(list([overview, inventory, sales], 2));
    chatApi.createAdminConversation.mockResolvedValue({ status: 201, data: { conversation: overview, remainingSlots: 2 } });
    const user = show();
    await ready();
    await user.click(screen.getByRole("button", { name: "New Chat" }));
    await waitFor(() => expect(chatApi.createAdminConversation).toHaveBeenCalledWith({ token: TOKEN }));
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    await waitFor(() => expect(chatApi.getAdminChatMessages).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: ID_C })));
    expect(screen.getByText("3 / 5")).toBeInTheDocument();
  });

  test("renames a chat using the backend and refreshes the displayed title", async () => {
    chatApi.listAdminConversations
      .mockResolvedValueOnce(list())
      .mockResolvedValueOnce(list([{ ...inventory, title: "Stock Review" }, sales]));
    chatApi.renameAdminConversation.mockResolvedValue({ status: 200, data: { ...inventory, title: "Stock Review" } });
    const user = show();
    await ready();
    await user.click(screen.getByRole("button", { name: "Rename Inventory" }));
    const input = screen.getByRole("textbox", { name: "Conversation title" });
    await user.clear(input);
    await user.type(input, " Stock Review ");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(chatApi.renameAdminConversation).toHaveBeenCalledWith({ token: TOKEN, conversationId: ID_A, title: "Stock Review" }));
    expect(await screen.findByRole("heading", { name: "Stock Review" })).toBeInTheDocument();
  });

  test("asks for confirmation before deleting and then selects another chat", async () => {
    chatApi.listAdminConversations
      .mockResolvedValueOnce(list())
      .mockResolvedValueOnce(list([sales], 4));
    chatApi.deleteAdminConversation.mockResolvedValue({ status: 200, data: { deleted: true } });
    const user = show();
    await ready();
    await user.click(screen.getByRole("button", { name: "Delete Inventory" }));
    expect(chatApi.deleteAdminConversation).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(chatApi.deleteAdminConversation).toHaveBeenCalledWith({ token: TOKEN, conversationId: ID_A }));
    expect(await screen.findByRole("heading", { name: "Sales" })).toBeInTheDocument();
    expect(screen.getByText("1 / 5")).toBeInTheDocument();
  });

  test("respects the five-conversation limit returned by the backend", async () => {
    const five = [inventory, sales, overview,
      { id: "507f1f77bcf86cd799439014", title: "Expiry" },
      { id: "507f1f77bcf86cd799439015", title: "Revenue" }];
    chatApi.listAdminConversations.mockResolvedValue(list(five, 0));
    show();
    await ready();
    expect(screen.getByRole("button", { name: "New Chat" })).toBeDisabled();
    expect(screen.getByText("5 / 5")).toBeInTheDocument();
    expect(chatApi.createAdminConversation).not.toHaveBeenCalled();
  });

  test("loads older history in sequence order without showing duplicate message IDs", async () => {
    chatApi.getAdminChatMessages
      .mockResolvedValueOnce(history([
        { id: "u-31", sequence: 31, sender: "user", content: "Recent question" },
        { id: "a-32", sequence: 32, sender: "assistant", content: "Recent answer" },
      ], true, 31))
      .mockResolvedValueOnce(history([
        { id: "old-u", sequence: 1, sender: "user", content: "Old question" },
        { id: "old-a", sequence: 2, sender: "assistant", content: "Old answer" },
        { id: "u-31", sequence: 31, sender: "user", content: "Recent question" },
      ]));
    const user = show();
    expect(await screen.findByText("Recent answer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Load older messages" }));
    expect(await screen.findByText("Old question")).toBeInTheDocument();
    const articles = within(screen.getByRole("log", { name: "Chat messages" })).getAllByRole("article");
    expect(articles).toHaveLength(4);
    expect(articles[0]).toHaveTextContent("Old question");
    expect(articles[3]).toHaveTextContent("Recent answer");
    expect(chatApi.getAdminChatMessages).toHaveBeenLastCalledWith(expect.objectContaining({ beforeSequence: 31, conversationId: ID_A }));
  });

  test("saves a successful turn with only the two canonical persisted messages", async () => {
    const user = show();
    await ready();
    const input = screen.getByRole("textbox", { name: "Message" });
    await user.type(input, "New question");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(chatApi.sendAdminChatMessage).toHaveBeenCalledWith({
      token: TOKEN, conversationId: ID_A, content: "New question", clientRequestId: REQUEST_ID, baselineSequence: 2,
    }));
    expect(await screen.findByText("New response")).toBeInTheDocument();
    await waitFor(() => expect(input).toHaveValue(""));
    expect(within(screen.getByRole("log", { name: "Chat messages" })).getAllByRole("article")).toHaveLength(4);
    expect(chatApi.newChatRequestId).toHaveBeenCalledOnce();
  });

  test("preserves the draft and request ID when a failed send is retried", async () => {
    chatApi.sendAdminChatMessage.mockRejectedValueOnce(new Error("Network connection lost"));
    const user = show();
    await ready();
    const input = screen.getByRole("textbox", { name: "Message" });
    await user.type(input, "New question");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Network connection lost")).toBeInTheDocument();
    expect(input).toHaveValue("New question");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("New response")).toBeInTheDocument();
    expect(chatApi.newChatRequestId).toHaveBeenCalledOnce();
    const calls = chatApi.sendAdminChatMessage.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].clientRequestId).toBe(calls[1][0].clientRequestId);
  });

  test("HTTP 202 preserves the draft without inventing an AI answer", async () => {
    chatApi.sendAdminChatMessage.mockResolvedValueOnce({ status: 202, data: { state: "processing" } });
    const user = show();
    await ready();
    const input = screen.getByRole("textbox", { name: "Message" });
    await user.type(input, "What is low stock?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/AI is still processing/)).toBeInTheDocument();
    expect(input).toHaveValue("What is low stock?");
    expect(within(screen.getByRole("log", { name: "Chat messages" })).getAllByRole("article")).toHaveLength(2);
    expect(chatApi.sendAdminChatMessage).toHaveBeenCalledOnce();
  });

  test("a history error is visible and manual refresh loads saved messages", async () => {
    chatApi.getAdminChatMessages
      .mockRejectedValueOnce(new Error("History unavailable"))
      .mockResolvedValueOnce(history([userMessage, assistantMessage]));
    const user = show();
    expect(await screen.findByText("History unavailable")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh messages" }));
    expect(await screen.findByText("137 units in stock")).toBeInTheDocument();
    expect(chatApi.getAdminChatMessages).toHaveBeenCalledTimes(2);
  });

  test("recovers when initially listing conversations fails", async () => {
    chatApi.listAdminConversations
      .mockRejectedValueOnce(new Error("Unable to list conversations"))
      .mockResolvedValueOnce(list());
    const user = show();
    expect(await screen.findByText("Unable to list conversations")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reload conversations" }));
    await ready();
    expect(chatApi.listAdminConversations).toHaveBeenCalledTimes(2);
  });

  test("an unsuccessful create is displayed without adding a phantom chat", async () => {
    chatApi.createAdminConversation.mockRejectedValue(new Error("Chat limit reached"));
    const user = show();
    await ready();
    await user.click(screen.getByRole("button", { name: "New Chat" }));
    expect(await screen.findByText("Chat limit reached")).toBeInTheDocument();
    expect(screen.getByText("2 / 5")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Inventory" })).toBeInTheDocument();
  });
});
