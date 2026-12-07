import { describe, expect, test, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ChatComposer, { MAX_CHAT_MESSAGE_LENGTH } from "./ChatComposer";

function setup(props = {}) {
  const onSend = props.onSend ?? vi.fn().mockResolvedValue(undefined);
  const user = userEvent.setup();
  render(<ChatComposer {...props} onSend={onSend} />);
  return { user, onSend, input: screen.getByRole("textbox", { name: "Message" }) };
}

describe("Phase 8.3 — ChatComposer", () => {
  test("starts empty with sending disabled", () => {
    const { input } = setup();
    expect(input).toHaveValue("");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  test("submits trimmed text and clears a successful draft", async () => {
    const { user, onSend, input } = setup();
    await user.type(input, "  Hello pharmacy  ");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("Hello pharmacy");
    await waitFor(() => expect(input).toHaveValue(""));
  });

  test("Enter sends the draft", async () => {
    const { user, onSend, input } = setup();
    await user.type(input, "Medicine available?{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("Medicine available?"));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  test("Shift+Enter creates a newline rather than submitting", async () => {
    const { user, onSend, input } = setup();
    await user.type(input, "First{Shift>}{Enter}{/Shift}Second");
    expect(onSend).not.toHaveBeenCalled();
    expect(input).toHaveValue("First\nSecond");
  });

  test("a rejected send keeps text available for retry", async () => {
    const onSend = vi.fn().mockRejectedValue(new Error("Server unavailable"));
    const { user, input } = setup({ onSend, error: "Unable to send" });
    await user.type(input, "Do not lose this");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    expect(input).toHaveValue("Do not lose this");
    expect(screen.getByRole("alert")).toHaveTextContent("Unable to send");
  });

  test("prevents duplicate sends while the promise is pending", async () => {
    let release;
    const onSend = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    const { user, input } = setup({ onSend });
    await user.type(input, "Check low stock");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
    expect(input).toBeDisabled();
    expect(onSend).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect(input).toHaveValue(""));
  });

  test("respects an externally controlled sending state", () => {
    const { input } = setup({ isSending: true });
    expect(input).toBeDisabled();
    expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
  });

  test("supports disabling the composer entirely", () => {
    const { input } = setup({ disabled: true });
    expect(input).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  test("shows a bounded character count", async () => {
    const { user, input } = setup();
    await user.type(input, "Hi");
    expect(screen.getByLabelText("Message character count")).toHaveTextContent(`2 / ${MAX_CHAT_MESSAGE_LENGTH}`);
    expect(input).toHaveAttribute("maxLength", "2000");
  });

  test("does not send whitespace-only text", async () => {
    const { user, onSend, input } = setup();
    await user.type(input, "   ");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await user.type(input, "{Enter}");
    expect(onSend).not.toHaveBeenCalled();
  });
});
