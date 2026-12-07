import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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
const TOKEN = "test-admin-jwt";
const REQUEST_ID = "550e8400-e29b-41d4-a716-446655440001";
const inventory = { id: ID_A, title: "Inventory", role: "Admin", kind: "admin" };
const userMessage = { id: "user-1", sequence: 1, sender: "user", content: "Check inventory" };
const assistantMessage = { id: "ai-2", sequence: 2, sender: "assistant", content: "137 units in stock" };
const list = () => ({ status: 200, success: true, data: { conversations: [inventory], remainingSlots: 4 } });
const history = (messages) => ({ status: 200, success: true, data: { messages, hasMore: false, nextCursor: null } });
function show() {
  render(<AdminChatPanel token={TOKEN} />);
  return userEvent.setup();
}
async function ready() {
  expect(await screen.findByText("137 units in stock")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh messages" })).toBeEnabled());
}

describe("Admin interrupted-request status", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    chatApi.listAdminConversations.mockResolvedValue(list());
    chatApi.getAdminChatMessages.mockResolvedValue(history([userMessage, assistantMessage]));
    chatApi.newChatRequestId.mockReturnValue(REQUEST_ID);
  });

  test("a persisted processing user turn prevents duplicate sends", async () => {
    chatApi.getAdminChatMessages.mockResolvedValue(history([
      ...[userMessage, assistantMessage],
      { id: "pending-3", sequence: 3, sender: "user", content: "Sales?", requestStatus: "processing" },
    ]));
    show();
    expect(await screen.findByText("Sales?")).toBeInTheDocument();
    expect(screen.getByText(/contains an unfinished AI request/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(chatApi.sendAdminChatMessage).not.toHaveBeenCalled();
  });

  test("HTTP 202 locks resending but a confirmed saved answer can be loaded on refresh", async () => {
    chatApi.sendAdminChatMessage.mockResolvedValueOnce({ status: 202, data: { state: "processing" } });
    chatApi.getAdminChatMessages
      .mockResolvedValueOnce(history([userMessage, assistantMessage]))
      .mockResolvedValueOnce(history([
        userMessage, assistantMessage,
        { id: "user-3", sequence: 3, sender: "user", content: "Latest sale?", requestStatus: "completed" },
        { id: "ai-4", sequence: 4, sender: "assistant", content: "Sale details saved" },
      ]));
    const user = show();
    await ready();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Latest sale?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/AI is still processing this request/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(chatApi.sendAdminChatMessage).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Refresh messages" }));
    expect(await screen.findByText("Sale details saved")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    expect(screen.queryByText(/contains an unfinished AI request/i)).not.toBeInTheDocument();
    expect(chatApi.sendAdminChatMessage).toHaveBeenCalledTimes(1);
  });

  test("HTTP 409 recovery conflict is not automatically retried", async () => {
    chatApi.sendAdminChatMessage.mockRejectedValueOnce(Object.assign(new Error("Admin chat request is busy or requires recovery"), {
      status: 409, code: "ADMIN_REQUEST_CONFLICT",
    }));
    const user = show();
    await ready();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Last sale?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/This Admin request needs backend recovery/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(chatApi.sendAdminChatMessage).toHaveBeenCalledTimes(1);
  });
});
