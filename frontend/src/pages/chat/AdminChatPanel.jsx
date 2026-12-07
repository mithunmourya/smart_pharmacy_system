import { useCallback, useEffect, useRef, useState } from "react";
import ChatComposer from "../../components/chat/ChatComposer";
import ChatMessageList from "../../components/chat/ChatMessageList";
import AdminConversationSidebar from "./AdminConversationSidebar";
import {
  createAdminConversation,
  deleteAdminConversation,
  getAdminChatMessages,
  listAdminConversations,
  newChatRequestId,
  renameAdminConversation,
  sendAdminChatMessage,
} from "../../services/chat.api";

const HISTORY_PAGE_SIZE = 30;

function addCanonicalMessages(previous, incoming) {
  const byId = new Map();
  for (const message of [...previous, ...incoming]) {
    if (message && typeof message.id === "string") {
      byId.set(message.id, message);
    }
  }
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence);
}

function publicError(error, fallback) {
  if (typeof error?.message === "string" && error.message.trim()) {
    return error.message;
  }
  return fallback;
}

/**
 * Standalone Admin chat feature (Phase 8.4).
 *
 * `token` is the JWT supplied by the future role-aware chat page. This
 * component does not introduce a second authentication store, and it is not
 * attached to application routing until Phase 8.7.
 */
export default function AdminChatPanel({ token }) {
  const [conversations, setConversations] = useState([]);
  const [remainingSlots, setRemainingSlots] = useState(5);
  const [selectedId, setSelectedId] = useState(null);
  const [listLoading, setListLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [messages, setMessages] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [listError, setListError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [sendError, setSendError] = useState("");
  const [refreshGeneration, setRefreshGeneration] = useState(0);
  const [listReload, setListReload] = useState(0);
  // A 202/409 is not permission to replay an Admin LangGraph request.
  const [unresolvedTurn, setUnresolvedTurn] = useState(null);
  const [composerGeneration, setComposerGeneration] = useState(0);

  const selectedIdRef = useRef(null);
  const pendingTurnRef = useRef(null);
  const sendInProgressRef = useRef(false);
  const listRequestIdRef = useRef(0);
  const historyRequestIdRef = useRef(0);
  const olderControllerRef = useRef(null);

  const selected = conversations.find((item) => item.id === selectedId) ?? null;
  const busy = listLoading || historyLoading || isLoadingMore || isSending || isMutating;
  const hasUnfinishedMessage = messages.some((message) =>
    message?.sender === "user" && ["pending", "processing"].includes(message.requestStatus)
  );
  const needsReview = unresolvedTurn?.conversationId === selectedId;
  const sendingBlocked = hasUnfinishedMessage || needsReview;

  const refreshConversations = useCallback(async (signal) => {
    const response = await listAdminConversations({ token, signal });
    if (signal?.aborted) return [];
    const items = response.data.conversations;
    if (!Array.isArray(items)) {
      throw new Error("Invalid conversation list returned by the server.");
    }
    setConversations(items);
    setRemainingSlots(response.data.remainingSlots);
    return items;
  }, [token]);

  useEffect(() => {
    const controller = new AbortController();
    const requestId = ++listRequestIdRef.current;
    setListLoading(true);
    setListError("");
    setSelectedId(null);
    selectedIdRef.current = null;
    setMessages([]);
    pendingTurnRef.current = null;
    setUnresolvedTurn(null);

    refreshConversations(controller.signal)
      .then((items) => {
        if (controller.signal.aborted || requestId !== listRequestIdRef.current) return;
        const firstId = items[0]?.id ?? null;
        selectedIdRef.current = firstId;
        setSelectedId(firstId);
      })
      .catch((error) => {
        if (!controller.signal.aborted && requestId === listRequestIdRef.current) {
          setListError(publicError(error, "Unable to load conversations."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === listRequestIdRef.current) {
          setListLoading(false);
        }
      });

    return () => controller.abort();
  }, [refreshConversations, listReload]);

  // Selecting a different conversation invalidates the previous transcript.
  useEffect(() => {
    const requestId = ++historyRequestIdRef.current;
    const controller = new AbortController();
    olderControllerRef.current?.abort();
    setMessages([]);
    setHasMore(false);
    setNextCursor(null);
    setHistoryError("");
    setHistoryLoading(Boolean(selectedId));

    if (!selectedId) return () => controller.abort();

    getAdminChatMessages({ token, conversationId: selectedId, limit: HISTORY_PAGE_SIZE, signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted || requestId !== historyRequestIdRef.current) return;
        const fetched = Array.isArray(data.messages) ? data.messages : [];
        setMessages(fetched);
        // Confirm a previously uncertain send ONLY from a canonical completed
        // user turn followed by its saved assistant answer. Never replay tools.
        const pending = pendingTurnRef.current;
        if (pending?.conversationId === selectedId) {
          const completedUser = fetched.find((message) =>
            message?.sender === "user" &&
            message.content === pending.content &&
            message.sequence > (pending.baselineSequence ?? 0) &&
            message.requestStatus === "completed"
          );
          const answered = completedUser && fetched.some((message) =>
            message?.sender === "assistant" &&
            Number.isSafeInteger(message.sequence) &&
            message.sequence > completedUser.sequence &&
            !fetched.some((other) =>
              other?.sender === "user" &&
              other.sequence > completedUser.sequence &&
              other.sequence < message.sequence
            )
          );
          if (answered) {
            pendingTurnRef.current = null;
            setUnresolvedTurn(null);
            setSendError("");
            setComposerGeneration((value) => value + 1);
          } else {
            // A failed turn may only be finalized by the backend after its
            // checkpoint is verified. Never infer failure from HTTP 503/202.
            const failedUser = fetched.find((message) =>
              message?.sender === "user" &&
              message.content === pending.content &&
              message.sequence > (pending.baselineSequence ?? 0) &&
              message.requestStatus === "failed"
            );
            if (failedUser) {
              // Preserve the draft for editing, but never reuse the failed
              // request ID: the backend's idempotency guard keeps it terminal.
              pendingTurnRef.current = null;
              setUnresolvedTurn(null);
              setSendError(
                "The previous request failed without a saved answer. You may send a new request; it will receive a new request ID."
              );
            }
          }
        }
        setHasMore(Boolean(data.hasMore));
        setNextCursor(data.nextCursor ?? null);
      })
      .catch((error) => {
        if (!controller.signal.aborted && requestId === historyRequestIdRef.current) {
          setHistoryError(publicError(error, "Unable to load chat history."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === historyRequestIdRef.current) {
          setHistoryLoading(false);
        }
      });

    return () => controller.abort();
  }, [selectedId, token, refreshGeneration]);

  function selectConversation(id) {
    if (busy || id === selectedId) return;
    selectedIdRef.current = id;
    pendingTurnRef.current = null;
    setUnresolvedTurn(null);
    setSendError("");
    setSelectedId(id);
  }

  function refreshMessages() {
    if (!selectedId || isSending || isLoadingMore || isMutating || historyLoading) return;
    setHistoryError("");
    setRefreshGeneration((value) => value + 1);
  }

  async function mutateChat(action) {
    if (busy) return;
    setIsMutating(true);
    setListError("");
    try {
      return await action();
    } catch (error) {
      setListError(publicError(error, "Unable to update the conversation."));
      throw error;
    } finally {
      setIsMutating(false);
    }
  }

  async function createChat() {
    return mutateChat(async () => {
      const response = await createAdminConversation({ token });
      const created = response.data.conversation;
      const items = await refreshConversations();
      selectedIdRef.current = created.id;
      pendingTurnRef.current = null;
      setUnresolvedTurn(null);
      setSendError("");
      setSelectedId(items.some((item) => item.id === created.id) ? created.id : items[0]?.id ?? null);
    });
  }

  async function renameChat(id, title) {
    return mutateChat(async () => {
      await renameAdminConversation({ token, conversationId: id, title });
      await refreshConversations();
    });
  }

  async function deleteChat(id) {
    return mutateChat(async () => {
      await deleteAdminConversation({ token, conversationId: id });
      const items = await refreshConversations();
      if (selectedIdRef.current === id) {
        const newId = items[0]?.id ?? null;
        selectedIdRef.current = newId;
        pendingTurnRef.current = null;
        setUnresolvedTurn(null);
        setSendError("");
        setSelectedId(newId);
        // If we deleted the last chat, reset the transcript directly.
        if (!newId) {
          setMessages([]);
          setHasMore(false);
          setNextCursor(null);
        }
      }
    });
  }

  async function loadOlder() {
    if (!selectedId || !hasMore || !Number.isSafeInteger(nextCursor) || isLoadingMore || busy) return;
    const id = selectedId;
    const cursor = nextCursor;
    const controller = new AbortController();
    olderControllerRef.current = controller;
    setIsLoadingMore(true);
    setHistoryError("");
    try {
      const response = await getAdminChatMessages({
        token,
        conversationId: id,
        beforeSequence: cursor,
        limit: HISTORY_PAGE_SIZE,
        signal: controller.signal,
      });
      if (controller.signal.aborted || selectedIdRef.current !== id) return;
      setMessages((previous) => addCanonicalMessages(response.data.messages || [], previous));
      setHasMore(Boolean(response.data.hasMore));
      setNextCursor(response.data.nextCursor ?? null);
    } catch (error) {
      if (!controller.signal.aborted && selectedIdRef.current === id) {
        setHistoryError(publicError(error, "Unable to load older messages."));
      }
    } finally {
      if (olderControllerRef.current === controller) olderControllerRef.current = null;
      setIsLoadingMore(false);
    }
  }

  async function send(content) {
    if (!selectedId || busy || sendingBlocked || sendInProgressRef.current) {
      throw new Error("Chat is not ready to send a message.");
    }

    const existing = pendingTurnRef.current;
    const turn = existing?.conversationId === selectedId && existing?.content === content
      ? existing
      : {
          conversationId: selectedId,
          content,
          clientRequestId: newChatRequestId(),
          baselineSequence: messages.reduce((max, message) => Math.max(max, message.sequence || 0), 0),
        };

    pendingTurnRef.current = turn;
    sendInProgressRef.current = true;
    setIsSending(true);
    setSendError("");

    try {
      const result = await sendAdminChatMessage({ token, ...turn });
      if (result.status === 202 || result.data?.state === "processing") {
        setUnresolvedTurn({ conversationId: turn.conversationId, kind: "processing" });
        throw new Error(
          "The AI is still processing this request. Refresh messages to check its status; do not resend it while unfinished."
        );
      }
      if (
        ![200, 201].includes(result.status) ||
        result.data?.state !== "completed" ||
        !result.data?.userMessage ||
        !result.data?.assistantMessage
      ) {
        throw new Error("The AI response is not complete. Check conversation history before retrying.");
      }
      if (selectedIdRef.current === turn.conversationId) {
        setMessages((previous) => addCanonicalMessages(previous, [result.data.userMessage, result.data.assistantMessage]));
      }
      pendingTurnRef.current = null;
      setUnresolvedTurn(null);
    } catch (error) {
      if (
        error?.status === 409 &&
        ["ADMIN_REQUEST_CONFLICT", "ADMIN_REQUEST_RECOVERY_REQUIRED"].includes(error.code)
      ) {
        setUnresolvedTurn({ conversationId: turn.conversationId, kind: "recovery" });
        setSendError(
          "This Admin request needs backend recovery or is still busy. Refresh messages first; do not repeatedly send the same request."
        );
      } else {
        setSendError(publicError(error, "Unable to send the message."));
      }
      // Preserve the same request identifier for a retry of identical text.
      // A timeout does not prove server execution has stopped.
      throw error;
    } finally {
      sendInProgressRef.current = false;
      setIsSending(false);
    }
  }

  return (
    <section aria-label="Admin AI chatbot" className="flex min-h-[32rem] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-lg md:h-[min(78vh,840px)] md:flex-row">
      <AdminConversationSidebar
        conversations={conversations}
        selectedId={selectedId}
        remainingSlots={remainingSlots}
        busy={busy}
        onSelect={selectConversation}
        onCreate={createChat}
        onRename={renameChat}
        onDelete={deleteChat}
      />
      <div className="flex min-h-[28rem] min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold text-text-primary">{selected?.title || "Admin AI Assistant"}</h1>
            <p className="text-xs text-text-secondary">Read-only pharmacy analysis</p>
          </div>
          <button
            type="button"
            disabled={!selectedId || busy}
            onClick={refreshMessages}
            className="min-h-11 shrink-0 rounded-lg border border-border px-3 text-sm text-text-primary hover:bg-surface-hover disabled:opacity-50"
          >
            Refresh messages
          </button>
        </header>

        {listError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 text-sm text-danger">
            <span>{listError}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => setListReload((value) => value + 1)}
              className="min-h-10 rounded-lg border border-border px-3 text-xs font-semibold text-text-primary disabled:opacity-50"
            >
              Reload conversations
            </button>
          </div>
        )}
        {historyError && (
          <div role="alert" className="border-b border-border px-4 py-3 text-sm text-danger">
            {historyError}
          </div>
        )}
        {listLoading ? (
          <p role="status" className="p-5 text-center text-sm text-text-secondary">Loading conversations…</p>
        ) : !selectedId ? (
          <div className="flex flex-1 items-center justify-center px-4 text-center text-sm text-text-secondary">
            Create an Admin conversation to ask about inventory or sales.
          </div>
        ) : (
          <ChatMessageList
            autoScroll
            messages={messages}
            isLoading={historyLoading}
            isThinking={isSending}
            hasMore={hasMore}
            isLoadingMore={isLoadingMore}
            onLoadMore={loadOlder}
            emptyTitle="Ask about your pharmacy"
            emptyDescription="Review stock, sales and inventory using authorized read-only tools."
          />
        )}
        {(hasUnfinishedMessage || needsReview) && !historyLoading && (
          <p role="status" className="border-t border-border px-4 py-3 text-sm text-text-secondary">
            {unresolvedTurn?.kind === "recovery"
              ? "This conversation has a request that may require backend recovery. Refresh messages to inspect its status. Do not repeatedly resend it."
              : "This conversation contains an unfinished AI request. Refresh messages to see if an answer was saved. If it remains processing, backend recovery is required."}
          </p>
        )}
        <ChatComposer
          key={`${selectedId || "no-chat"}-${composerGeneration}`}
          onSend={send}
          disabled={!selectedId || busy || sendingBlocked}
          isSending={isSending}
          error={sendError}
          placeholder="Ask about sales, stock or inventory…"
        />
      </div>
    </section>
  );
}
