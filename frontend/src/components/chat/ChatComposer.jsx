import { useId, useRef, useState } from "react";

export const MAX_CHAT_MESSAGE_LENGTH = 2000;

/**
 * A controlled, reusable chat composer.
 *
 * onSend receives trimmed text and may return a Promise. The draft is cleared
 * only after onSend succeeds; a rejection leaves it available for retry.
 * The future chat page is responsible for retaining clientRequestId across
 * network retries, not this UI component.
 */
export default function ChatComposer({
  onSend,
  isSending = false,
  disabled = false,
  placeholder = "Ask your AI assistant…",
  error = "",
}) {
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const requestInFlight = useRef(false);
  const errorId = useId();

  const busy = isSending || submitting;
  const inputDisabled = disabled || busy;
  const trimmed = draft.trim();
  const canSend =
    !inputDisabled &&
    typeof onSend === "function" &&
    trimmed.length > 0 &&
    trimmed.length <= MAX_CHAT_MESSAGE_LENGTH;

  async function submitDraft(event) {
    event?.preventDefault();

    if (!canSend || requestInFlight.current) return;

    // A ref closes the short interval before React renders a busy state.
    requestInFlight.current = true;
    setSubmitting(true);

    try {
      await onSend(trimmed);
      setDraft("");
    } catch {
      // The calling page shows the error. Preserve the draft for retry.
    } finally {
      requestInFlight.current = false;
      setSubmitting(false);
    }
  }

  function handleKeyDown(event) {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent?.isComposing ||
      event.keyCode === 229
    ) {
      return;
    }

    event.preventDefault();
    void submitDraft();
  }

  return (
    <form
      onSubmit={(event) => void submitDraft(event)}
      aria-label="Send a chat message"
      className="border-t border-border bg-surface p-3 sm:p-4"
    >
      <label htmlFor={errorId} className="mb-2 block text-sm font-medium text-text-primary">
        Message
      </label>

      <div className="flex items-end gap-2">
        <textarea
          id={errorId}
          name="message"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          disabled={inputDisabled}
          maxLength={MAX_CHAT_MESSAGE_LENGTH}
          rows={2}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${errorId}-error` : `${errorId}-help`}
          placeholder={placeholder}
          className="min-h-12 min-w-0 flex-1 resize-y rounded-xl border border-border bg-background px-3 py-3 text-base text-text-primary outline-none placeholder:text-text-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={!canSend}
          className="min-h-12 shrink-0 rounded-xl bg-primary px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? "Sending…" : "Send"}
        </button>
      </div>

      <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-text-secondary">
        <p id={`${errorId}-help`}>Enter to send · Shift+Enter for a new line</p>
        <span aria-label="Message character count">{draft.length} / {MAX_CHAT_MESSAGE_LENGTH}</span>
      </div>

      {error && (
        <p id={`${errorId}-error`} role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
