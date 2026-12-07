import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import ChatMessageBubble from "./ChatMessageBubble";

describe("Phase 8.3 — ChatMessageBubble", () => {
  test("renders a user message with an accessible sender label", () => {
    render(<ChatMessageBubble message={{ id: "u1", sender: "user", content: "Hello" }} />);
    expect(screen.getByRole("article", { name: "Message from You" })).toHaveTextContent("Hello");
    expect(screen.getByText("You")).toBeInTheDocument();
  });

  test("renders an assistant message", () => {
    render(<ChatMessageBubble message={{ id: "a1", sender: "assistant", content: "Welcome back." }} />);
    expect(screen.getByRole("article", { name: "Message from AI Assistant" })).toHaveTextContent("Welcome back.");
  });

  test("shows a valid timestamp with a machine-readable value", () => {
    render(<ChatMessageBubble message={{ sender: "assistant", content: "Ready", createdAt: "2026-12-05T05:55:47.950Z" }} />);
    expect(screen.getByText(/05 Dec/).closest("time")).toHaveAttribute("dateTime", "2026-12-05T05:55:47.950Z");
  });

  test("ignores an invalid timestamp", () => {
    const { container } = render(<ChatMessageBubble message={{ sender: "user", content: "Hello", createdAt: "invalid" }} />);
    expect(container.querySelector("time")).toBeNull();
  });

  test("displays multiline text as a single safe text node", () => {
    render(<ChatMessageBubble message={{ sender: "assistant", content: "First line\nSecond line" }} />);
    expect(screen.getByRole("article")).toHaveTextContent("First line Second line");
  });

  test("does not interpret unsafe AI HTML", () => {
    const content = '<img src=x onerror="alert(1)">';
    const { container } = render(<ChatMessageBubble message={{ sender: "assistant", content }} />);
    expect(screen.getByText(content)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  test("does not render unsupported senders", () => {
    const { container } = render(<ChatMessageBubble message={{ sender: "system", content: "private" }} />);
    expect(container).toBeEmptyDOMElement();
  });
});
