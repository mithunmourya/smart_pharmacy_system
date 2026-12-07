import { describe, expect, test } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import ChatMessageList from "./ChatMessageList";

const old = [{ id: "m2", sender: "assistant", sequence: 2, content: "Earlier" }];
const appended = [...old, { id: "m3", sender: "assistant", sequence: 3, content: "Later" }];
const prepended = [{ id: "m1", sender: "user", sequence: 1, content: "Oldest" }, ...old];

function simulateLog(log, size) {
  Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => size.height });
  Object.defineProperty(log, "clientHeight", { configurable: true, get: () => size.clientHeight });
}

describe("Phase 8.8 — optional chat autoscroll", () => {
  test("scrolls to the bottom after initial history loads", () => {
    const { rerender } = render(<ChatMessageList isLoading autoScroll />);
    const log = screen.getByRole("log");
    const size = { height: 420, clientHeight: 120 };
    simulateLog(log, size);
    rerender(<ChatMessageList autoScroll messages={old} />);
    expect(log.scrollTop).toBe(420);
  });

  test("does not pull a reader away from older messages when a new reply arrives", () => {
    const { rerender } = render(<ChatMessageList isLoading autoScroll />);
    const log = screen.getByRole("log");
    const size = { height: 400, clientHeight: 100 };
    simulateLog(log, size);
    rerender(<ChatMessageList autoScroll messages={old} />);
    log.scrollTop = 40;
    fireEvent.scroll(log);
    size.height = 650;
    rerender(<ChatMessageList autoScroll messages={appended} />);
    expect(log.scrollTop).toBe(40);
  });

  test("keeps the visible content stable when older messages are prepended", () => {
    const { rerender } = render(<ChatMessageList isLoading autoScroll />);
    const log = screen.getByRole("log");
    const size = { height: 300, clientHeight: 100 };
    simulateLog(log, size);
    rerender(<ChatMessageList autoScroll messages={old} />);
    log.scrollTop = 20;
    fireEvent.scroll(log);
    size.height = 510;
    rerender(<ChatMessageList autoScroll messages={prepended} />);
    expect(log.scrollTop).toBe(230);
  });

  test("keeps previous behavior by default when autoscroll is disabled", () => {
    const { rerender } = render(<ChatMessageList isLoading />);
    const log = screen.getByRole("log");
    const size = { height: 300, clientHeight: 100 };
    simulateLog(log, size);
    rerender(<ChatMessageList messages={old} />);
    expect(log.scrollTop).toBe(0);
  });
});
