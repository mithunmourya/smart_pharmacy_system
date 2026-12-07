import { useState } from "react";

/**
 * Admin-only conversation controls.
 *
 * All mutations are delegated to AdminChatPanel. The backend is authoritative
 * about chat ownership and the five-conversation limit.
 */
export default function AdminConversationSidebar({
  conversations = [],
  selectedId = null,
  remainingSlots = 0,
  busy = false,
  onSelect,
  onCreate,
  onRename,
  onDelete,
}) {
  const [editingId, setEditingId] = useState(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [deletingId, setDeletingId] = useState(null);

  function beginRename(conversation) {
    setDeletingId(null);
    setEditingId(conversation.id);
    setTitleDraft(conversation.title || "New Chat");
  }

  async function submitRename(event, id) {
    event.preventDefault();
    const title = titleDraft.trim();
    if (!title || title.length > 120 || typeof onRename !== "function") return;
    try {
      await onRename(id, title);
      setEditingId(null);
    } catch {
      // Parent shows the API error. Leave the editor available for retry.
    }
  }

  async function confirmDelete(id) {
    if (typeof onDelete !== "function") return;
    try {
      await onDelete(id);
      setDeletingId(null);
    } catch {
      // Parent shows the error and preserves the confirmation controls.
    }
  }

  const safeConversations = Array.isArray(conversations) ? conversations : [];
  const slots = Number.isInteger(remainingSlots) ? Math.max(0, remainingSlots) : 0;

  return (
    <aside
      aria-label="Admin chat conversations"
      className="flex min-h-0 w-full flex-col border-b border-border bg-surface md:w-72 md:shrink-0 md:border-r md:border-b-0"
    >
      <div className="border-b border-border p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-text-primary">Conversations</h2>
          <span className="text-xs text-text-secondary">{safeConversations.length} / 5</span>
        </div>
        <button
          type="button"
          onClick={() => { Promise.resolve(onCreate?.()).catch(() => {}); }}
          disabled={busy || slots === 0 || typeof onCreate !== "function"}
          className="mt-3 min-h-11 w-full rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-white hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          New Chat
        </button>
        {slots === 0 && (
          <p className="mt-2 text-xs text-text-secondary">
            Five-chat limit reached. Delete an existing chat to create another.
          </p>
        )}
      </div>

      <div className="min-h-0 space-y-2 overflow-y-auto p-3">
        {safeConversations.length === 0 && (
          <p className="px-2 py-4 text-sm text-text-secondary">No saved conversations yet.</p>
        )}

        {safeConversations.map((conversation) => (
          <div
            key={conversation.id}
            className={`rounded-xl border p-2 ${
              selectedId === conversation.id
                ? "border-primary bg-surface-hover"
                : "border-border bg-background"
            }`}
          >
            {editingId === conversation.id ? (
              <form
                onSubmit={(event) => void submitRename(event, conversation.id)}
                aria-label={`Rename ${conversation.title || "New Chat"}`}
                className="space-y-2"
              >
                <label htmlFor={`rename-${conversation.id}`} className="text-xs text-text-secondary">
                  Conversation title
                </label>
                <input
                  id={`rename-${conversation.id}`}
                  value={titleDraft}
                  maxLength={120}
                  disabled={busy}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-text-primary focus-visible:outline-2 focus-visible:outline-primary"
                />
                <div className="flex gap-2">
                  <button type="submit" disabled={busy || !titleDraft.trim()} className="min-h-10 rounded-lg bg-primary px-3 text-xs font-semibold text-white disabled:opacity-50">
                    Save
                  </button>
                  <button type="button" disabled={busy} onClick={() => setEditingId(null)} className="min-h-10 rounded-lg border border-border px-3 text-xs text-text-primary disabled:opacity-50">
                    Cancel
                  </button>
                </div>
              </form>
            ) : deletingId === conversation.id ? (
              <div className="space-y-2">
                <p className="text-sm text-text-primary">Delete “{conversation.title || "New Chat"}” and its history?</p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void confirmDelete(conversation.id)}
                    disabled={busy}
                    className="min-h-10 rounded-lg bg-danger px-3 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    Confirm delete
                  </button>
                  <button type="button" onClick={() => setDeletingId(null)} disabled={busy} className="min-h-10 rounded-lg border border-border px-3 text-xs text-text-primary disabled:opacity-50">
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSelect?.(conversation.id)}
                  aria-current={selectedId === conversation.id ? "page" : undefined}
                  className="min-h-11 w-full rounded-lg px-2 py-2 text-left text-sm font-medium text-text-primary hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
                >
                  <span className="block truncate">{conversation.title || "New Chat"}</span>
                </button>
                <div className="flex gap-2 px-1 pb-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => beginRename(conversation)}
                    aria-label={`Rename ${conversation.title || "New Chat"}`}
                    className="min-h-9 rounded-lg px-2 text-xs text-text-secondary hover:bg-surface-hover disabled:opacity-50"
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => { setEditingId(null); setDeletingId(conversation.id); }}
                    aria-label={`Delete ${conversation.title || "New Chat"}`}
                    className="min-h-9 rounded-lg px-2 text-xs text-danger hover:bg-surface-hover disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}
