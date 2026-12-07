import useAuth from "../../hooks/useAuth";
import AdminChatPanel from "./AdminChatPanel";
import DailyChatPanel from "./DailyChatPanel";

const DAILY_ROLES = new Set(["Pharmacist", "Customer"]);

/**
 * Shared entry point for the existing three role-specific chatbot panels.
 *
 * Authentication comes only from the existing AuthProvider. Role values here
 * choose the UI; actual access controls and chat ownership remain on Express.
 * App routing and sidebar integration are intentionally deferred to Phase 8.7.
 */
export default function ChatPage() {
  const { isAuthenticated, user, token } = useAuth();

  if (
    !isAuthenticated ||
    typeof token !== "string" ||
    !token.trim() ||
    !user
  ) {
    return (
      <section
        role="alert"
        className="rounded-2xl border border-border bg-surface p-6 text-text-primary"
      >
        Please sign in to use the AI Assistant.
      </section>
    );
  }

  const role = user.role;
  if (role !== "Admin" && !DAILY_ROLES.has(role)) {
    return (
      <section
        role="alert"
        className="rounded-2xl border border-border bg-surface p-6 text-text-primary"
      >
        This account does not have access to the AI Assistant.
      </section>
    );
  }

  // Remount the panel when the authenticated identity or role changes.
  // Do not use the JWT itself as a React key or display it in the DOM.
  const identity = user.user_id ?? user.userId ?? "current";
  const panelKey = `${role}:${identity}`;

  return (
    <main aria-label="AI Assistant" className="min-w-0 w-full space-y-4">
      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">
          Smart Pharmacy
        </p>
        <p className="text-sm text-text-secondary">
          {role === "Admin"
            ? "Analyze your pharmacy with read-only AI insights."
            : role === "Pharmacist"
              ? "Ask questions about medicines and authorized pharmacy inventory."
              : "Ask about medicines, availability, or your own purchases."}
        </p>
      </div>

      {role === "Admin" ? (
        <AdminChatPanel key={panelKey} token={token} />
      ) : (
        <DailyChatPanel key={panelKey} token={token} role={role} />
      )}
    </main>
  );
}
