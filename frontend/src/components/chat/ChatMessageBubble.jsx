import ChatMarkdown from "./ChatMarkdown";

function readableTimestamp(value) {
  if (!value) return null;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  return {
    iso: date.toISOString(),
    display: new Intl.DateTimeFormat("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date),
  };
}

/** User messages stay literal; assistant messages use safe Markdown rendering. */
export default function ChatMessageBubble({ message }) {
  if (!message || !["user", "assistant"].includes(message.sender)) {
    return null;
  }

  const isUser = message.sender === "user";
  const author = isUser ? "You" : "AI Assistant";
  const time = readableTimestamp(message.createdAt);
  const content = typeof message.content === "string" ? message.content : "";

  return (
    <article
      aria-label={`Message from ${author}`}
      className={`flex w-full ${isUser ? "justify-end" : "justify-start"}`}
    >
      <div
        className={`min-w-0 max-w-[92%] rounded-2xl px-4 py-3 shadow-sm sm:max-w-[82%] ${
          isUser
            ? "rounded-br-md bg-primary text-white"
            : "rounded-bl-md border border-border bg-surface text-text-primary"
        }`}
      >
        <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-xs font-semibold">{author}</span>
          {time && (
            <time
              dateTime={time.iso}
              className={isUser ? "text-xs text-white/80" : "text-xs text-text-secondary"}
            >
              {time.display}
            </time>
          )}
        </div>

        {isUser ? (
          <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm leading-6 sm:text-base">
            {content}
          </div>
        ) : (
          <ChatMarkdown content={content} />
        )}
      </div>
    </article>
  );
}
