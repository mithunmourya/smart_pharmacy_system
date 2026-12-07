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

const CONVERSATION = "507f1f77bcf86cd799439011";
const OLD_ID = "550e8400-e29b-41d4-a716-446655440001";
const NEW_ID = "550e8400-e29b-41d4-a716-446655440002";
const USER_CONTENT = "What is the latest sale?";
const list = () => ({
  status: 200,
  data: { conversations: [{ id: CONVERSATION, title: "Sales", role: "Admin", kind: "admin" }], remainingSlots: 4 }
});
const history = (messages) => ({
  status: 200,
  data: { messages, hasMore: false, nextCursor: null }
});

describe("Admin pre-tool failed turn", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    chatApi.listAdminConversations.mockResolvedValue(list());
    chatApi.getAdminChatMessages.mockResolvedValueOnce(history([]));
    chatApi.newChatRequestId.mockReturnValueOnce(OLD_ID).mockReturnValueOnce(NEW_ID);
    chatApi.sendAdminChatMessage.mockRejectedValueOnce(Object.assign(new Error("AI unavailable"), {
      status: 503,
      code: "AI_SERVICE_UNAVAILABLE"
    })).mockResolvedValueOnce({
      status: 201,
      data: {
        state: "completed",
        userMessage: { id: "user2", sequence: 2, sender: "user", content: USER_CONTENT },
        assistantMessage: { id: "assistant3", sequence: 3, sender: "assistant", content: "Latest sale details" }
      }
    });
  });

  test("refresh verifies a saved failed turn before using a new request ID", async () => {
    chatApi.getAdminChatMessages.mockResolvedValueOnce(history([{
      id: "user1", sequence: 1, sender: "user", content: USER_CONTENT, requestStatus: "failed"
    }]));

    const user = userEvent.setup();
    render(<AdminChatPanel token="test-jwt" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh messages" })).toBeEnabled());
    await user.type(screen.getByRole("textbox", { name: "Message" }), USER_CONTENT);
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("AI unavailable")).toBeInTheDocument();
    expect(chatApi.sendAdminChatMessage).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Refresh messages" }));
    expect(await screen.findByText(/previous request failed without a saved answer/i)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(USER_CONTENT);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(chatApi.sendAdminChatMessage).toHaveBeenCalledTimes(2));
    expect(chatApi.sendAdminChatMessage.mock.calls[0][0].clientRequestId).toBe(OLD_ID);
    expect(chatApi.sendAdminChatMessage.mock.calls[1][0].clientRequestId).toBe(NEW_ID);
  });
});
