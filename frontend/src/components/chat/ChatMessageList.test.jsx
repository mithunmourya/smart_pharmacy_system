import { describe, expect, test, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ChatMessageList from "./ChatMessageList";

const messages = [
  { id: "1", sequence: 1, sender: "user", content: "Check inventory" },
  { id: "2", sequence: 2, sender: "assistant", content: "Inventory is available" },
];

describe("Phase 8.3 — ChatMessageList", () => {
  test("shows the shared empty state", () => {
    render(<ChatMessageList />);
    expect(screen.getByRole("heading", { name: "Start a conversation" })).toBeInTheDocument();
  });

  test("supports a role-specific empty state", () => {
    render(<ChatMessageList emptyTitle="Ask about stock" emptyDescription="Today's chat" />);
    expect(screen.getByText("Ask about stock")).toBeInTheDocument();
    expect(screen.getByText("Today's chat")).toBeInTheDocument();
  });

  test("renders the server-provided order without modifying it", () => {
    render(<ChatMessageList messages={messages} />);
    const log = screen.getByRole("log", { name: "Chat messages" });
    const articles = within(log).getAllByRole("article");
    expect(articles).toHaveLength(2);
    expect(articles[0]).toHaveTextContent("Check inventory");
    expect(articles[1]).toHaveTextContent("Inventory is available");
  });

  test("shows a loading state instead of the empty state", () => {
    render(<ChatMessageList isLoading />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading conversation");
    expect(screen.queryByText("Start a conversation")).not.toBeInTheDocument();
  });

  test("shows a non-fabricated thinking indicator", () => {
    render(<ChatMessageList messages={messages} isThinking />);
    expect(screen.getByRole("status")).toHaveTextContent("AI is preparing a response");
    expect(screen.getAllByRole("article")).toHaveLength(2);
  });

  test("shows an older-message button only when provided a callback", async () => {
    const onLoadMore = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<ChatMessageList messages={messages} hasMore />);
    expect(screen.queryByRole("button", { name: "Load older messages" })).not.toBeInTheDocument();

    rerender(<ChatMessageList messages={messages} hasMore onLoadMore={onLoadMore} />);
    await user.click(screen.getByRole("button", { name: "Load older messages" }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  test("disables pagination while an older page is loading", () => {
    render(<ChatMessageList hasMore isLoadingMore onLoadMore={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Loading older messages…" })).toBeDisabled();
  });
});
