import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Render untrusted Gemini text as React elements, never as injected HTML.
 *
 * - react-markdown does not execute raw HTML unless a raw-HTML plugin is added.
 * - Only HTTPS links are clickable; links open without access to our tab.
 * - Remote images are deliberately replaced by text (no tracking requests).
 * - GFM supports lists, tables, task lists, and strikethrough.
 */
function safeUrlTransform(url) {
  if (typeof url !== "string") return "";

  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

const markdownComponents = {
  h1: ({ children }) => (
    <h2 className="mb-2 mt-3 text-lg font-bold leading-7">{children}</h2>
  ),
  h2: ({ children }) => (
    <h3 className="mb-2 mt-3 text-base font-bold leading-7">{children}</h3>
  ),
  h3: ({ children }) => (
    <h4 className="mb-2 mt-2 text-sm font-bold">{children}</h4>
  ),
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
  li: ({ children }) => <li className="pl-1">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-primary pl-3 text-text-secondary">
      {children}
    </blockquote>
  ),
  a: ({ href, children }) =>
    typeof href === "string" && href.startsWith("https://") ? (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="font-medium text-[var(--dashboard-accent,var(--color-primary))] underline underline-offset-2 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-primary"
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ alt }) => (
    <span title="Remote images are not loaded in chat messages">
      [Image omitted{alt ? `: ${alt}` : ""}]
    </span>
  ),
  pre: ({ children }) => (
    <pre className="my-2 max-w-full overflow-x-auto rounded-lg border border-border bg-background p-3 text-xs leading-5">
      {children}
    </pre>
  ),
  code: ({ children, className }) => (
    <code className={className ? `${className} break-normal` : "rounded bg-background px-1 py-0.5 text-xs break-words"}>
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="my-3 w-full max-w-full overflow-x-auto" tabIndex={0} aria-label="Scrollable data table">
      <table className="w-full border-collapse text-left text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th scope="col" className="border border-border bg-surface-hover px-3 py-2 font-semibold">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-border px-3 py-2">{children}</td>
  ),
  hr: () => <hr className="my-3 border-border" />,
};

export default function ChatMarkdown({ content = "" }) {
  return (
    <div className="min-w-0 break-words [overflow-wrap:anywhere] text-sm leading-6 sm:text-base">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={safeUrlTransform}
        components={markdownComponents}
      >
        {typeof content === "string" ? content : ""}
      </ReactMarkdown>
    </div>
  );
}
