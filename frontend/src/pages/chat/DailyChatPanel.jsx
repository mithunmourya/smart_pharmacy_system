import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import ChatComposer from "../../components/chat/ChatComposer";
import ChatMessageList from "../../components/chat/ChatMessageList";
import {
  clearDailyChatMessages,
  getDailyChatMessages,
  newChatRequestId,
  openDailyChatSession,
  sendDailyChatMessage,
} from "../../services/chat.api";

const PAGE_SIZE = 30;
const VALID_ROLES = new Set(["Pharmacist", "Customer"]);

function errorText(error, fallback) {
  return typeof error?.message === "string" && error.message.trim()
    ? error.message
    : fallback;
}

function isExpiredSessionError(error) {
  return ["DAILY_CHAT_EXPIRED", "CHAT_STATE_CHANGED"].includes(
    error?.code ?? error?.data?.code,
  );
}

function isExpired(session) {
  return Boolean(session?.expiresAt && Date.parse(session.expiresAt) <= Date.now());
}

function canonicalMessages(previous, incoming) {
  const byId = new Map();
  for (const message of [...previous, ...incoming]) {
    if (
      message &&
      typeof message.id === "string" &&
      ["user", "assistant"].includes(message.sender) &&
      Number.isSafeInteger(message.sequence)
    ) {
      byId.set(message.id, message);
    }
  }
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence);
}

function verifySession(response, role) {
  const conversation = response?.data?.conversation;
  if (
    !conversation ||
    typeof conversation.id !== "string" ||
    !/^[a-f\d]{24}$/i.test(conversation.id) ||
    conversation.kind !== "daily" ||
    conversation.role !== role ||
    typeof conversation.istDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(conversation.istDate) ||
    !conversation.expiresAt ||
    !Number.isFinite(Date.parse(conversation.expiresAt))
  ) {
    throw new Error("The chat server returned an invalid daily session.");
  }
  return conversation;
}

/**
 * Role-restricted daily chat UI for Pharmacist and Customer.
 *
 * The backend owns user identity, one-session-per-IST-day enforcement, expiry,
 * permissions, and message history. Never send a role, user ID, or date in
 * the session request. This panel accepts only a trusted JWT and display role.
 *
 * Phase 8.5: standalone component. The authenticated app route is Phase 8.7.
 */
export default function DailyChatPanel({ token, role }) {
  const allowed = VALID_ROLES.has(role);
  const [session, setSession] = useState(null);
  const [sessionLoading, setSessionLoading] = useState(allowed);
  const [sessionError, setSessionError] = useState("");
  const [sessionReload, setSessionReload] = useState(0);
  const [messages, setMessages] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyReload, setHistoryReload] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [isClearing, setIsClearing] = useState(false);
  const [clearError, setClearError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [composerVersion, setComposerVersion] = useState(0);

  const sessionRef = useRef(null);
  const pendingTurnRef = useRef(null);
  const sendingRef = useRef(false);
  const operationRef = useRef(false);
  const historyRequestRef = useRef(0);
  const olderControllerRef = useRef(null);
  const logContainerRef = useRef(null);
  const preserveScrollRef = useRef(null);

  const busy = sessionLoading || historyLoading || isLoadingMore || isSending || isClearing;

  const reopenSession = useCallback(() => {
    setSessionReload((value) => value + 1);
  }, []);

  // Open or restore today's *backend-derived* session; never supply the date.
  useEffect(() => {
    const controller = new AbortController();
    sessionRef.current = null;
    pendingTurnRef.current = null;
    olderControllerRef.current?.abort();
    setSession(null);
    setMessages([]);
    setHasMore(false);
    setNextCursor(null);
    setSessionError("");
    setHistoryError("");
    setSendError("");
    setClearError("");
    setConfirmClear(false);
    setComposerVersion((value) => value + 1);

    if (!allowed || typeof token !== "string" || !token.trim()) {
      setSessionLoading(false);
      return () => controller.abort();
    }

    setSessionLoading(true);
    openDailyChatSession({ token, signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        const conversation = verifySession(response, role);
        if (isExpired(conversation)) {
          throw new Error("Today's chat session has expired. Please try again.");
        }
        sessionRef.current = conversation.id;
        setSession(conversation);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setSessionError(errorText(error, "Unable to open today's chat."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSessionLoading(false);
      });

    return () => controller.abort();
  }, [allowed, role, token, sessionReload]);

  // At midnight IST, backend expires the session. Its expiresAt is the
  // authoritative boundary, not the browser's locale or calendar date.
  useEffect(() => {
    if (!session?.expiresAt) return undefined;
    const remaining = Date.parse(session.expiresAt) - Date.now();
    if (remaining <= 0) {
      reopenSession();
      return undefined;
    }
    const timeout = setTimeout(reopenSession, Math.min(remaining + 1, 2_147_483_647));
    return () => clearTimeout(timeout);
  }, [session?.expiresAt, reopenSession]);

  // Load only the current memory generation, as returned by the backend.
  useEffect(() => {
    const request = ++historyRequestRef.current;
    const controller = new AbortController();
    olderControllerRef.current?.abort();
    preserveScrollRef.current = null;
    setMessages([]);
    setHasMore(false);
    setNextCursor(null);
    setHistoryError("");

    if (!session?.id || sessionLoading) {
      setHistoryLoading(false);
      return () => controller.abort();
    }

    setHistoryLoading(true);
    getDailyChatMessages({
      token,
      conversationId: session.id,
      limit: PAGE_SIZE,
      signal: controller.signal,
    })
      .then(({ data }) => {
        if (controller.signal.aborted || request !== historyRequestRef.current) return;
        if (!Array.isArray(data?.messages)) {
          throw new Error("The server returned invalid chat history.");
        }
        setMessages(canonicalMessages([], data.messages));
        setHasMore(Boolean(data.hasMore));
        setNextCursor(data.nextCursor ?? null);
      })
      .catch((error) => {
        if (controller.signal.aborted || request !== historyRequestRef.current) return;
        if (isExpiredSessionError(error)) {
          reopenSession();
        } else {
          setHistoryError(errorText(error, "Unable to load today's messages."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && request === historyRequestRef.current) {
          setHistoryLoading(false);
        }
      });

    return () => controller.abort();
  }, [session?.id, token, sessionLoading, historyReload, reopenSession]);

  // Keep recent messages visible; preserve position when older history is prepended.
  useLayoutEffect(() => {
    const log = logContainerRef.current?.querySelector('[role="log"]');
    if (!log || historyLoading) return;
    const before = preserveScrollRef.current;
    if (before) {
      log.scrollTop = log.scrollHeight - before.height + before.top;
      preserveScrollRef.current = null;
    } else {
      log.scrollTop = log.scrollHeight;
    }
  }, [messages, historyLoading, isSending]);

  async function loadOlder() {
    if (!session?.id || busy || !hasMore || !Number.isSafeInteger(nextCursor)) return;
    const id = session.id;
    const controller = new AbortController();
    olderControllerRef.current = controller;
    const log = logContainerRef.current?.querySelector('[role="log"]');
    preserveScrollRef.current = log
      ? { height: log.scrollHeight, top: log.scrollTop }
      : null;
    setHistoryError("");
    setIsLoadingMore(true);
    try {
      const response = await getDailyChatMessages({
        token,
        conversationId: id,
        limit: PAGE_SIZE,
        beforeSequence: nextCursor,
        signal: controller.signal,
      });
      if (controller.signal.aborted || sessionRef.current !== id) return;
      if (!Array.isArray(response.data?.messages)) {
        throw new Error("The server returned invalid chat history.");
      }
      setMessages((previous) => canonicalMessages(response.data.messages, previous));
      setHasMore(Boolean(response.data.hasMore));
      setNextCursor(response.data.nextCursor ?? null);
    } catch (error) {
      preserveScrollRef.current = null;
      if (!controller.signal.aborted && sessionRef.current === id) {
        if (isExpiredSessionError(error)) reopenSession();
        else setHistoryError(errorText(error, "Unable to load older messages."));
      }
    } finally {
      if (olderControllerRef.current === controller) olderControllerRef.current = null;
      setIsLoadingMore(false);
    }
  }

  function refreshMessages() {
    if (!session?.id || busy) return;
    setHistoryReload((value) => value + 1);
  }

  async function send(content) {
    if (!session?.id || busy || sendingRef.current || operationRef.current) {
      throw new Error("Chat is not ready to send a message.");
    }
    if (isExpired(session)) {
      reopenSession();
      throw new Error("Today's session has expired. Opening a new chat.");
    }

    const existing = pendingTurnRef.current;
    const turn = existing?.conversationId === session.id && existing.content === content
      ? existing
      : { conversationId: session.id, content, clientRequestId: newChatRequestId() };

    pendingTurnRef.current = turn;
    sendingRef.current = true;
    setIsSending(true);
    setSendError("");

    try {
      const response = await sendDailyChatMessage({ token, ...turn });
      if (response.status === 202 || response.data?.state === "processing") {
        throw new Error("AI is still processing. Refresh messages or retry this question.");
      }
      if (
        ![200, 201].includes(response.status) ||
        response.data?.state !== "completed" ||
        !response.data?.userMessage ||
        !response.data?.assistantMessage
      ) {
        throw new Error("AI response is incomplete. Refresh messages before retrying.");
      }
      if (sessionRef.current === turn.conversationId) {
        setMessages((previous) => canonicalMessages(previous, [
          response.data.userMessage,
          response.data.assistantMessage,
        ]));
      }
      pendingTurnRef.current = null;
    } catch (error) {
      if (sessionRef.current === turn.conversationId) {
        if (isExpiredSessionError(error)) reopenSession();
        else setSendError(errorText(error, "Unable to send your message."));
      }
      // Rethrow: ChatComposer retains the draft. A retry reuses the same ID.
      throw error;
    } finally {
      sendingRef.current = false;
      setIsSending(false);
    }
  }

  async function clearChat() {
    if (!session?.id || busy || operationRef.current) return;
    operationRef.current = true;
    setIsClearing(true);
    setClearError("");
    const id = session.id;
    try {
      const response = await clearDailyChatMessages({ token, conversationId: id });
      if (sessionRef.current !== id) return;
      if (!response.data?.conversation || response.data.conversation.id !== id) {
        throw new Error("The chat server returned an invalid clear response.");
      }
      setMessages([]);
      setHasMore(false);
      setNextCursor(null);
      setHistoryError("");
      setSendError("");
      setConfirmClear(false);
      pendingTurnRef.current = null;
      preserveScrollRef.current = null;
      setComposerVersion((value) => value + 1);
      setSession(response.data.conversation);
    } catch (error) {
      if (sessionRef.current === id) {
        if (isExpiredSessionError(error)) reopenSession();
        else setClearError(errorText(error, "Unable to clear the chat."));
      }
    } finally {
      operationRef.current = false;
      setIsClearing(false);
    }
  }

  if (!allowed) {
    return (
      <section aria-label="Daily AI chatbot" role="alert" className="rounded-xl border border-border p-5 text-danger">
        Daily chat is available only to Pharmacist and Customer accounts.
      </section>
    );
  }

  const isCustomer = role === "Customer";
  return (
    <section
      aria-label={`${role} AI chatbot`}
      className="flex min-h-[32rem] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-lg md:h-[min(78vh,840px)]"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-text-primary">{role} AI Assistant</h1>
          <p className="text-xs text-text-secondary">
            {isCustomer
              ? "Medicine information, public availability and your own purchases"
              : "Medicine information, inventory, stock and batch guidance"}
          </p>
          {session && (
            <p className="mt-1 text-xs text-text-muted">
              Today's chat: {session.istDate} · Resets at midnight IST
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={refreshMessages}
            disabled={!session || busy}
            className="min-h-11 rounded-lg border border-border px-3 text-sm text-text-primary hover:bg-surface-hover disabled:opacity-50"
          >
            Refresh messages
          </button>
          <button
            type="button"
            onClick={() => { setConfirmClear(true); setClearError(""); }}
            disabled={!session || busy}
            className="min-h-11 rounded-lg border border-border px-3 text-sm text-text-primary hover:bg-surface-hover disabled:opacity-50"
          >
            Clear chat
          </button>
        </div>
      </header>

      {confirmClear && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3" role="group" aria-label="Confirm clear chat">
          <p className="text-sm text-text-primary">Clear all messages from today's chat? This cannot be undone.</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              disabled={isClearing}
              className="min-h-11 rounded-lg border border-border px-3 text-sm text-text-primary"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void clearChat()}
              disabled={busy}
              className="min-h-11 rounded-lg bg-danger px-3 text-sm font-semibold text-white disabled:opacity-50"
            >
              Confirm clear
            </button>
          </div>
        </div>
      )}

      {sessionError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 text-sm text-danger">
          <span>{sessionError}</span>
          <button
            type="button"
            onClick={reopenSession}
            disabled={sessionLoading}
            className="min-h-10 rounded-lg border border-border px-3 text-xs text-text-primary disabled:opacity-50"
          >
            Retry opening chat
          </button>
        </div>
      )}
      {historyError && <p role="alert" className="border-b border-border px-4 py-3 text-sm text-danger">{historyError}</p>}
      {clearError && <p role="alert" className="border-b border-border px-4 py-3 text-sm text-danger">{clearError}</p>}

      {sessionLoading ? (
        <p role="status" className="flex flex-1 items-center justify-center p-5 text-sm text-text-secondary">
          Opening today's chat…
        </p>
      ) : !session ? (
        <p className="flex flex-1 items-center justify-center p-5 text-center text-sm text-text-secondary">
          {sessionError ? "Try opening today's chat again." : "Sign in to open today's chat."}
        </p>
      ) : (
        <div ref={logContainerRef} className="flex min-h-0 flex-1 flex-col">
          <ChatMessageList
            messages={messages}
            isLoading={historyLoading}
            isThinking={isSending}
            hasMore={hasMore}
            isLoadingMore={isLoadingMore}
            onLoadMore={loadOlder}
            emptyTitle="Ask your pharmacy assistant"
            emptyDescription={isCustomer
              ? "Ask about a medicine, its public availability, or your own purchases."
              : "Ask about medicines, available stock, or upcoming expiries."}
          />
        </div>
      )}

      <ChatComposer
        key={`${role}-${session?.id ?? "loading"}-${composerVersion}`}
        onSend={send}
        disabled={!session || busy || !token}
        isSending={isSending}
        error={sendError}
        placeholder={isCustomer ? "Ask about medicines or your purchases…" : "Ask about medicines or stock…"}
      />
      {isCustomer && (
        <p className="border-t border-border bg-surface px-4 py-2 text-xs text-text-secondary">
          General information only. This assistant cannot diagnose conditions or prescribe medication.
        </p>
      )}
    </section>
  );
}
