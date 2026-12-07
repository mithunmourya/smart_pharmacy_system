
import { ApiError } from "./api";

// ============================================================
// SMART PHARMACY - AI CHAT HTTP CLIENT
//
// Separate from the existing pharmacy CRUD client.
//
// A timeout does not mean the server stopped processing.
// Always reuse clientRequestId for retries.
// ============================================================

export const CHAT_SEND_TIMEOUT_MS = 125_000;
export const CHAT_READ_TIMEOUT_MS = 15_000;

export class ChatApiError extends ApiError {
  constructor(
    message,
    status = 0,
    data = null,
    options = {}
  ) {
    super(message, status, data);

    this.name = "ChatApiError";
    this.code = data?.code ?? options.code ?? null;

    this.retryAfterSeconds =
      options.retryAfterSeconds ?? null;

    this.clientRequestId =
      options.clientRequestId ?? null;
  }
}

// ============================================================
// BASE URL
// ============================================================

function chatBaseUrl() {
  const base = import.meta.env.VITE_API_BASE_URL
    ?.trim()
    .replace(/\/+$/, "");

  if (!base || !/^https?:\/\//i.test(base)) {
    throw new ChatApiError(
      "Chat API URL is not configured.",
      0,
      { code: "AI_CLIENT_CONFIG_ERROR" }
    );
  }

  return base;
}

// ============================================================
// VALIDATION
// ============================================================

function conversationIdOf(id) {
  if (
    typeof id !== "string" ||
    !/^[0-9a-f]{24}$/i.test(id)
  ) {
    throw new ChatApiError(
      "Invalid conversation ID.",
      400,
      { code: "INVALID_CONVERSATION_ID" }
    );
  }

  return id;
}

function validateSendBody(content, clientRequestId) {
  if (
    typeof content !== "string" ||
    !content.trim() ||
    content.trim().length > 2000
  ) {
    throw new ChatApiError(
      "Message must contain 1 to 2000 characters.",
      400,
      { code: "INVALID_MESSAGE" }
    );
  }

  if (
    typeof clientRequestId !== "string" ||
    !clientRequestId.trim() ||
    clientRequestId.trim().length > 128
  ) {
    throw new ChatApiError(
      "A clientRequestId is required.",
      400,
      { code: "INVALID_REQUEST_ID" }
    );
  }

  return {
    content: content.trim(),
    clientRequestId: clientRequestId.trim()
  };
}

// ============================================================
// RETRY-AFTER HEADER
// ============================================================

function retryAfterSeconds(response) {
  const raw = response.headers?.get?.(
    "Retry-After"
  );

  if (
    typeof raw !== "string" ||
    !/^\d+$/.test(raw)
  ) {
    return null;
  }

  const seconds = Number(raw);

  return (
    Number.isSafeInteger(seconds) &&
    seconds >= 1 &&
    seconds <= 60
  )
    ? seconds
    : null;
}

// ============================================================
// CHAT REQUEST
//
// Supports:
// - JWT authentication
// - Configurable timeout
// - External cancellation
// - HTTP 202
// - HTTP 429
// - Standard API error responses
// - Safe timeout recovery metadata
// ============================================================

async function chatRequest(
  path,
  {
    method = "GET",
    token,
    body,
    timeoutMs,
    signal,
    clientRequestId
  } = {}
) {
  if (
    typeof token !== "string" ||
    !token.trim()
  ) {
    throw new ChatApiError(
      "Authentication is required.",
      401,
      { code: "AUTH_REQUIRED" }
    );
  }

  const url = `${chatBaseUrl()}${path}`;

  const controller = new AbortController();

  let timedOut = false;
  let callerCancelled = false;

  const onCallerAbort = () => {
    callerCancelled = true;
    controller.abort();
  };

  if (signal?.aborted) {
    onCallerAbort();
  } else {
    signal?.addEventListener(
      "abort",
      onCallerAbort,
      { once: true }
    );
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    if (callerCancelled) {
      throw new ChatApiError(
        "Chat request cancelled.",
        0,
        { code: "AI_CLIENT_CANCELLED" },
        { clientRequestId }
      );
    }

    const response = await fetch(url, {
      method,

      headers: {
        Accept: "application/json",

        Authorization: `Bearer ${token}`,

        ...(body === undefined
          ? {}
          : {
              "Content-Type":
                "application/json"
            })
      },

      body:
        body === undefined
          ? undefined
          : JSON.stringify(body),

      signal: controller.signal
    });

    const payload = await response
      .json()
      .catch(() => null);

    if (
      !response.ok ||
      payload?.success === false
    ) {
      throw new ChatApiError(
        payload?.message ||
          "The chat request failed.",

        response.status,

        payload?.data ?? null,

        {
          retryAfterSeconds:
            retryAfterSeconds(response),

          clientRequestId
        }
      );
    }

    if (
      !payload ||
      payload.success !== true ||
      payload.status !== response.status ||
      !payload.data ||
      typeof payload.data !== "object"
    ) {
      throw new ChatApiError(
        "The chat server returned an invalid response.",
        502,
        {
          code: "AI_CLIENT_INVALID_RESPONSE"
        },
        { clientRequestId }
      );
    }

    return payload;

  } catch (error) {

    // An HTTP client timeout is NOT proof that
    // Gemini stopped processing on the server.

    if (timedOut) {
      throw new ChatApiError(
        "The chat request timed out. Check chat history before retrying.",
        0,
        { code: "AI_CLIENT_TIMEOUT" },
        { clientRequestId }
      );
    }

    if (
      callerCancelled ||
      error?.name === "AbortError"
    ) {
      throw new ChatApiError(
        "Chat request cancelled.",
        0,
        { code: "AI_CLIENT_CANCELLED" },
        { clientRequestId }
      );
    }

    if (error instanceof ChatApiError) {
      throw error;
    }

    // Never expose raw network exceptions,
    // tokens or internal connection details.

    throw new ChatApiError(
      "Cannot reach the chat server.",
      0,
      { code: "AI_CLIENT_NETWORK_ERROR" },
      { clientRequestId }
    );

  } finally {
    clearTimeout(timer);

    signal?.removeEventListener(
      "abort",
      onCallerAbort
    );
  }
}

// ============================================================
// ROLE-SPECIFIC CHAT ENDPOINTS
// ============================================================

function messagePath(kind, conversationId) {
  const id = conversationIdOf(conversationId);

  return kind === "admin"
    ? `/chat/admin/conversations/${id}/messages`
    : `/chat/daily/session/${id}/messages`;
}

// ============================================================
// REQUEST ID GENERATION
//
// Create one ID per NEW user turn.
// Reuse the SAME ID when retrying that turn.
// ============================================================

export function newChatRequestId() {
  if (typeof crypto?.randomUUID !== "function") {
    throw new ChatApiError(
      "Secure request ID generation is unavailable.",
      0,
      { code: "AI_CLIENT_CONFIG_ERROR" }
    );
  }

  return crypto.randomUUID();
}

// ============================================================
// ADMIN - SEND MESSAGE
// ============================================================

export async function sendAdminChatMessage({
  token,
  conversationId,
  content,
  clientRequestId,
  signal
}) {
  return chatRequest(
    messagePath("admin", conversationId),
    {
      method: "POST",
      token,
      signal,
      clientRequestId,

      body: validateSendBody(
        content,
        clientRequestId
      ),

      timeoutMs: CHAT_SEND_TIMEOUT_MS
    }
  );
}

// ============================================================
// PHARMACIST / CUSTOMER - SEND MESSAGE
// ============================================================

export async function sendDailyChatMessage({
  token,
  conversationId,
  content,
  clientRequestId,
  signal
}) {
  return chatRequest(
    messagePath("daily", conversationId),
    {
      method: "POST",
      token,
      signal,
      clientRequestId,

      body: validateSendBody(
        content,
        clientRequestId
      ),

      timeoutMs: CHAT_SEND_TIMEOUT_MS
    }
  );
}

// ============================================================
// CHAT HISTORY PAGINATION
// ============================================================

function historyQuery({
  limit = 30,
  beforeSequence
} = {}) {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50 ||

    (
      beforeSequence !== undefined &&
      (
        !Number.isSafeInteger(beforeSequence) ||
        beforeSequence < 1
      )
    )
  ) {
    throw new ChatApiError(
      "Invalid chat pagination.",
      400,
      { code: "INVALID_PAGINATION" }
    );
  }

  const query = new URLSearchParams({
    limit: String(limit)
  });

  if (beforeSequence !== undefined) {
    query.set(
      "beforeSequence",
      String(beforeSequence)
    );
  }

  return `?${query.toString()}`;
}

// ============================================================
// ADMIN - READ CHAT HISTORY
// ============================================================

export async function getAdminChatMessages({
  token,
  conversationId,
  limit,
  beforeSequence,
  signal
}) {
  return chatRequest(
    messagePath("admin", conversationId) +
      historyQuery({
        limit,
        beforeSequence
      }),

    {
      token,
      signal,
      timeoutMs: CHAT_READ_TIMEOUT_MS
    }
  );
}

// ============================================================
// PHARMACIST / CUSTOMER - READ CHAT HISTORY
// ============================================================

export async function getDailyChatMessages({
  token,
  conversationId,
  limit,
  beforeSequence,
  signal
}) {
  return chatRequest(
    messagePath("daily", conversationId) +
      historyQuery({
        limit,
        beforeSequence
      }),

    {
      token,
      signal,
      timeoutMs: CHAT_READ_TIMEOUT_MS
    }
  );
}

// ============================================================
// PHASE 8.2 — ADMIN CONVERSATION MANAGEMENT
//
// Backend contract:
// GET    /chat/admin/conversations
// POST   /chat/admin/conversations
// GET    /chat/admin/conversations/:id
// PATCH  /chat/admin/conversations/:id
// DELETE /chat/admin/conversations/:id
//
// These helpers only send authenticated HTTP requests.
// Ownership and role permissions remain enforced by Express.
// ============================================================

function adminConversationPath(conversationId) {
  return `/chat/admin/conversations/${conversationIdOf(conversationId)}`;
}

function validatedTitle(title, { required = false } = {}) {
  if (title === undefined && !required) {
    return "New Chat";
  }

  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.trim().length > 120
  ) {
    throw new ChatApiError(
      "Chat title must contain 1 to 120 characters.",
      400,
      { code: "INVALID_CHAT_TITLE" }
    );
  }

  return title.trim();
}

export async function listAdminConversations({ token, signal } = {}) {
  return chatRequest("/chat/admin/conversations", {
    token,
    signal,
    timeoutMs: CHAT_READ_TIMEOUT_MS
  });
}

export async function createAdminConversation({
  token,
  title,
  signal
} = {}) {
  return chatRequest("/chat/admin/conversations", {
    method: "POST",
    token,
    signal,
    body: { title: validatedTitle(title) },
    timeoutMs: CHAT_READ_TIMEOUT_MS
  });
}

export async function getAdminConversation({
  token,
  conversationId,
  signal
} = {}) {
  return chatRequest(adminConversationPath(conversationId), {
    token,
    signal,
    timeoutMs: CHAT_READ_TIMEOUT_MS
  });
}

export async function renameAdminConversation({
  token,
  conversationId,
  title,
  signal
} = {}) {
  return chatRequest(adminConversationPath(conversationId), {
    method: "PATCH",
    token,
    signal,
    body: { title: validatedTitle(title, { required: true }) },
    timeoutMs: CHAT_READ_TIMEOUT_MS
  });
}

export async function deleteAdminConversation({
  token,
  conversationId,
  signal
} = {}) {
  return chatRequest(adminConversationPath(conversationId), {
    method: "DELETE",
    token,
    signal,
    timeoutMs: CHAT_READ_TIMEOUT_MS
  });
}

// ============================================================
// PHASE 8.2 — PHARMACIST / CUSTOMER DAILY SESSION
//
// Backend contract:
// POST   /chat/daily/session
// DELETE /chat/daily/session/:id/messages
//
// The session endpoint accepts no userId, role or date.
// All three are derived and validated by the backend.
// ============================================================

export async function openDailyChatSession({ token, signal } = {}) {
  return chatRequest("/chat/daily/session", {
    method: "POST",
    token,
    signal,
    timeoutMs: CHAT_READ_TIMEOUT_MS
  });
}

export async function clearDailyChatMessages({
  token,
  conversationId,
  signal
} = {}) {
  return chatRequest(messagePath("daily", conversationId), {
    method: "DELETE",
    token,
    signal,
    timeoutMs: CHAT_READ_TIMEOUT_MS
  });
}
