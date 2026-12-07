import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import ChatMessageBubble from "./ChatMessageBubble";

describe("Phase 8.8 — message presentation integration", () => {
  test("renders AI Markdown without showing literal star markers", () => {
    render(<ChatMessageBubble message={{ sender: "assistant", content: "**Active Medicines:** 5" }} />);
    expect(screen.getByText("Active Medicines:").tagName).toBe("STRONG");
    expect(screen.getByRole("article")).toHaveTextContent("Active Medicines: 5");
  });

  test("keeps a user's Markdown-like input literal", () => {
    const { container } = render(<ChatMessageBubble message={{ sender: "user", content: "**Do not format**" }} />);
    expect(screen.getByText("**Do not format**")).toBeInTheDocument();
    expect(container.querySelector("strong")).toBeNull();
  });

  test("does not mount model-provided HTML or external images", () => {
    const { container } = render(
      <ChatMessageBubble message={{ sender: "assistant", content: "![pixel](https://example.org/p.png) <script>alert(1)</script>" }} />,
    );
    expect(container.querySelector("img, script")).toBeNull();
    expect(screen.getByText(/Image omitted: pixel/)).toBeInTheDocument();
  });
});
