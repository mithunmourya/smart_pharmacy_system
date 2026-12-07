import { describe, expect, test, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminConversationSidebar from "./AdminConversationSidebar";

const first = { id: "507f1f77bcf86cd799439011", title: "Inventory" };
const second = { id: "507f1f77bcf86cd799439012", title: "Sales" };

function show(overrides = {}) {
  const props = {
    conversations: [first, second],
    selectedId: first.id,
    remainingSlots: 3,
    onSelect: vi.fn(),
    onCreate: vi.fn().mockResolvedValue(undefined),
    onRename: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  render(<AdminConversationSidebar {...props} />);
  return { ...props, user: userEvent.setup() };
}

describe("Phase 8.4 — Admin conversation sidebar", () => {
  test("renders titles, active selection, and remaining capacity", () => {
    show();
    expect(screen.getByText("2 / 5")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Inventory" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Sales" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("button", { name: "New Chat" })).toBeEnabled();
  });

  test("selects an existing conversation", async () => {
    const h = show();
    await h.user.click(screen.getByRole("button", { name: "Sales" }));
    expect(h.onSelect).toHaveBeenCalledWith(second.id);
  });

  test("disables creating a sixth conversation", () => {
    show({ remainingSlots: 0, conversations: [first, second] });
    expect(screen.getByRole("button", { name: "New Chat" })).toBeDisabled();
    expect(screen.getByText(/Five-chat limit reached/)).toBeInTheDocument();
  });

  test("starts a new conversation via the parent callback", async () => {
    const h = show();
    await h.user.click(screen.getByRole("button", { name: "New Chat" }));
    expect(h.onCreate).toHaveBeenCalledOnce();
  });

  test("renames using a trimmed title", async () => {
    const h = show();
    await h.user.click(screen.getByRole("button", { name: "Rename Inventory" }));
    const form = screen.getByRole("form", { name: "Rename Inventory" });
    const input = within(form).getByRole("textbox", { name: "Conversation title" });
    await h.user.clear(input);
    await h.user.type(input, "  Updated stock  ");
    await h.user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(h.onRename).toHaveBeenCalledWith(first.id, "Updated stock"));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Rename Inventory" })).not.toBeInTheDocument());
  });

  test("does not accept blank rename and can cancel editing", async () => {
    const h = show();
    await h.user.click(screen.getByRole("button", { name: "Rename Inventory" }));
    const input = screen.getByRole("textbox", { name: "Conversation title" });
    await h.user.clear(input);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await h.user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Inventory" })).toBeInTheDocument();
    expect(h.onRename).not.toHaveBeenCalled();
  });

  test("requires explicit confirmation before deletion", async () => {
    const h = show();
    await h.user.click(screen.getByRole("button", { name: "Delete Sales" }));
    expect(h.onDelete).not.toHaveBeenCalled();
    expect(screen.getByText(/Delete “Sales” and its history/)).toBeInTheDocument();
    await h.user.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(h.onDelete).toHaveBeenCalledWith(second.id));
  });

  test("cancels deletion without calling the backend", async () => {
    const h = show();
    await h.user.click(screen.getByRole("button", { name: "Delete Inventory" }));
    await h.user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(h.onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Inventory" })).toBeInTheDocument();
  });

  test("keeps rename form open if the backend rejects", async () => {
    const h = show({ onRename: vi.fn().mockRejectedValue(new Error("Denied")) });
    await h.user.click(screen.getByRole("button", { name: "Rename Inventory" }));
    await h.user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(h.onRename).toHaveBeenCalledOnce());
    expect(screen.getByRole("textbox", { name: "Conversation title" })).toBeInTheDocument();
  });

  test("disables all conversation actions during a mutation", () => {
    show({ busy: true });
    expect(screen.getByRole("button", { name: "New Chat" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Inventory" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Rename Sales" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete Sales" })).toBeDisabled();
  });
});
