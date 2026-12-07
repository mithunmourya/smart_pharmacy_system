import { useLayoutEffect, useMemo, useRef } from "react";
import ChatMessageBubble from "./ChatMessageBubble";

const NEAR_BOTTOM_PX = 80;
const EMPTY_MESSAGES = Object.freeze([]);

function isNearBottom(element) {
  return element.scrollHeight - element.clientHeight - element.scrollTop <= NEAR_BOTTOM_PX;
}

/**
 * Shared message log. The parent still owns history, request state and paging.
 *
 * Optional autoScroll (used by Admin) keeps fresh replies visible only when
 * the reader is already near the bottom. Prepending older history preserves
 * the reader's viewport instead of jumping to the latest message.
 *
 * The daily-chat page keeps its established scroll handling for now, so the
 * default is false to avoid competing scroll effects.
 */
export default function ChatMessageList({
  messages = EMPTY_MESSAGES,
  isLoading = false,
  isThinking = false,
  hasMore = false,
  isLoadingMore = false,
  onLoadMore,
  autoScroll = false,
  emptyTitle = "Start a conversation",
  emptyDescription = "Ask a question using the message box below.",
}) {
  const visibleMessages = useMemo(
    () => (Array.isArray(messages) ? messages : EMPTY_MESSAGES),
    [messages]
  );
  const canLoadMore = hasMore && typeof onLoadMore === "function";
  const logRef = useRef(null);
  const scrollSnapshot = useRef({
    firstId: null,
    lastId: null,
    count: 0,
    height: 0,
    atBottom: true,
    wasThinking: false,
  });

  function recordUserScroll(event) {
    scrollSnapshot.current.atBottom = isNearBottom(event.currentTarget);
  }

  useLayoutEffect(() => {
    if (!autoScroll || !logRef.current) return;

    if (isLoading) {
      scrollSnapshot.current = {
        firstId: null, lastId: null, count: 0,
        height: 0, atBottom: true, wasThinking: false,
      };
      return;
    }

    const element = logRef.current;
    const previous = scrollSnapshot.current;
    const firstId = visibleMessages[0]?.id ?? null;
    const lastId = visibleMessages[visibleMessages.length - 1]?.id ?? null;

    const prepended =
      previous.lastId !== null &&
      lastId === previous.lastId &&
      firstId !== previous.firstId &&
      visibleMessages.length > previous.count;

    if (prepended) {
      const addedHeight = Math.max(0, element.scrollHeight - previous.height);
      element.scrollTop += addedHeight;
    } else if (
      previous.lastId === null ||
      (lastId !== previous.lastId && previous.atBottom) ||
      (isThinking && !previous.wasThinking && previous.atBottom)
    ) {
      element.scrollTop = element.scrollHeight;
    }

    scrollSnapshot.current = {
      firstId,
      lastId,
      count: visibleMessages.length,
      height: element.scrollHeight,
      atBottom: isNearBottom(element),
      wasThinking: isThinking,
    };
  }, [autoScroll, visibleMessages, isLoading, isThinking]);

  return (
    <div
      ref={logRef}
      role="log"
      aria-label="Chat messages"
      aria-live="polite"
      aria-relevant="additions"
      onScroll={autoScroll ? recordUserScroll : undefined}
      className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-3 py-5 sm:px-5"
    >
      {isLoading ? (
        <p role="status" className="py-10 text-center text-sm text-text-secondary">
          Loading conversation…
        </p>
      ) : (
        <>
          {canLoadMore && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={isLoadingMore}
                className="min-h-11 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium text-text-primary transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isLoadingMore ? "Loading older messages…" : "Load older messages"}
              </button>
            </div>
          )}

          {visibleMessages.length === 0 && !isThinking && (
            <div className="mx-auto flex max-w-md flex-col items-center gap-2 py-12 text-center">
              <h2 className="text-lg font-semibold text-text-primary">{emptyTitle}</h2>
              <p className="text-sm leading-6 text-text-secondary">{emptyDescription}</p>
            </div>
          )}

          {visibleMessages.map((message, index) => (
            <ChatMessageBubble
              key={message?.id ?? `${message?.sequence ?? "message"}-${index}`}
              message={message}
            />
          ))}

          {isThinking && (
            <div role="status" className="flex items-center gap-3 text-sm text-text-secondary">
              <span
                aria-hidden="true"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-surface text-xs font-semibold text-text-primary"
              >
                AI
              </span>
              <span>AI is preparing a response…</span>
              <span aria-hidden="true" className="h-2 w-2 motion-safe:animate-pulse rounded-full bg-primary" />
            </div>
          )}
        </>
      )}
    </div>
  );
}
