
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";

import {
  CHAT_READ_TIMEOUT_MS,
  CHAT_SEND_TIMEOUT_MS,
  clearDailyChatMessages,
  createAdminConversation,
  deleteAdminConversation,
  getAdminConversation,
  ChatApiError,
  getAdminChatMessages,
  getDailyChatMessages,
  listAdminConversations,
  openDailyChatSession,
  renameAdminConversation,
  newChatRequestId,
  sendAdminChatMessage,
  sendDailyChatMessage
} from "../services/chat.api";

const ID = "507f1f77bcf86cd799439011";
const TOKEN = "test-token-not-real";

// ============================================================
// FAKE HTTP RESPONSES
// ============================================================

function success(
  status = 201,
  data = { state: "completed" }
) {
  return {
    ok: true,
    status,

    headers: {
      get: vi.fn(() => null)
    },

    json: vi.fn().mockResolvedValue({
      status,
      success: true,
      message: "OK",
      data
    })
  };
}

function failure(
  status,
  code,
  retryAfter = null
) {
  return {
    ok: false,
    status,

    headers: {
      get: vi.fn(name =>
        name === "Retry-After"
          ? retryAfter
          : null
      )
    },

    json: vi.fn().mockResolvedValue({
      status,
      success: false,
      message: "Safe server failure",
      data: { code }
    })
  };
}

const adminArgs = () => ({
  token: TOKEN,
  conversationId: ID,
  content: "Hello",
  clientRequestId: "fixed-id-for-retry"
});

// ============================================================
// SETUP / CLEANUP
// ============================================================

beforeEach(() => {
  vi.stubEnv(
    "VITE_API_BASE_URL",
    "http://localhost:5000/"
  );

  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ============================================================
// TESTS
// ============================================================

describe("Chat-only HTTP client", () => {

  it("uses Admin endpoint and preserves clientRequestId", async () => {
    fetch.mockResolvedValue(success());

    const result = await sendAdminChatMessage(
      adminArgs()
    );

    expect(result.status).toBe(201);
    expect(fetch).toHaveBeenCalledTimes(1);

    const [url, options] = fetch.mock.calls[0];

    expect(url).toBe(
      `http://localhost:5000/chat/admin/conversations/${ID}/messages`
    );

    expect(options.method).toBe("POST");

    expect(options.headers.Authorization)
      .toBe(`Bearer ${TOKEN}`);

    expect(JSON.parse(options.body)).toEqual({
      content: "Hello",
      clientRequestId: "fixed-id-for-retry"
    });
  });

  it("uses the daily endpoint", async () => {
    fetch.mockResolvedValue(success());

    await sendDailyChatMessage(adminArgs());

    expect(fetch.mock.calls[0][0]).toBe(
      `http://localhost:5000/chat/daily/session/${ID}/messages`
    );
  });

  it("supports HTTP 202 without repeating the request", async () => {
    fetch.mockResolvedValue(
      success(202, {
        state: "processing"
      })
    );

    const response = await sendAdminChatMessage(
      adminArgs()
    );

    expect(response.status).toBe(202);

    expect(response.data.state)
      .toBe("processing");

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves HTTP 429 and Retry-After", async () => {
    fetch.mockResolvedValue(
      failure(
        429,
        "AI_RATE_LIMIT_EXCEEDED",
        "28"
      )
    );

    await expect(
      sendAdminChatMessage(adminArgs())
    ).rejects.toMatchObject({
      status: 429,
      code: "AI_RATE_LIMIT_EXCEEDED",
      retryAfterSeconds: 28,
      clientRequestId: "fixed-id-for-retry"
    });
  });

  it("rejects invalid Retry-After values", async () => {
    fetch.mockResolvedValue(
      failure(
        429,
        "AI_RATE_LIMIT_EXCEEDED",
        "28\r\nInjected: true"
      )
    );

    await expect(
      sendAdminChatMessage(adminArgs())
    ).rejects.toMatchObject({
      retryAfterSeconds: null
    });
  });

  it("reports a timeout without losing clientRequestId", async () => {
    vi.useFakeTimers();

    fetch.mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {

          options.signal.addEventListener(
            "abort",
            () => {
              const error = new Error(
                "Internal fetch details"
              );

              error.name = "AbortError";

              reject(error);
            },
            { once: true }
          );
        })
    );

    const pending = sendAdminChatMessage(
      adminArgs()
    );

    const assertion = expect(
      pending
    ).rejects.toMatchObject({
      status: 0,
      code: "AI_CLIENT_TIMEOUT",
      clientRequestId: "fixed-id-for-retry"
    });

    await vi.advanceTimersByTimeAsync(
      CHAT_SEND_TIMEOUT_MS
    );

    await assertion;

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not fetch when already cancelled", async () => {
    const controller = new AbortController();

    controller.abort();

    await expect(
      sendAdminChatMessage({
        ...adminArgs(),
        signal: controller.signal
      })
    ).rejects.toMatchObject({
      code: "AI_CLIENT_CANCELLED"
    });

    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not expose network exception details", async () => {
    fetch.mockRejectedValue(
      new Error("SECRET internal network metadata")
    );

    const error = await sendAdminChatMessage(
      adminArgs()
    ).catch(error => error);

    expect(error).toBeInstanceOf(ChatApiError);

    expect(error.code)
      .toBe("AI_CLIENT_NETWORK_ERROR");

    expect(error.message)
      .not.toContain("SECRET");
  });

  it("rejects malformed conversation IDs", async () => {
    await expect(
      sendAdminChatMessage({
        ...adminArgs(),
        conversationId: "bad"
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "INVALID_CONVERSATION_ID"
    });

    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects invalid message inputs", async () => {
    await expect(
      sendAdminChatMessage({
        ...adminArgs(),
        content: " "
      })
    ).rejects.toMatchObject({
      code: "INVALID_MESSAGE"
    });

    await expect(
      sendAdminChatMessage({
        ...adminArgs(),
        clientRequestId: ""
      })
    ).rejects.toMatchObject({
      code: "INVALID_REQUEST_ID"
    });

    expect(fetch).not.toHaveBeenCalled();
  });

  it("loads Admin history using bounded pagination", async () => {
    fetch.mockResolvedValue(
      success(200, { messages: [] })
    );

    await getAdminChatMessages({
      token: TOKEN,
      conversationId: ID,
      limit: 10,
      beforeSequence: 33
    });

    expect(fetch.mock.calls[0][0]).toBe(
      `http://localhost:5000/chat/admin/conversations/${ID}/messages?limit=10&beforeSequence=33`
    );

    expect(CHAT_READ_TIMEOUT_MS)
      .toBe(15_000);
  });

  it("loads daily history and enforces page limits", async () => {
    fetch.mockResolvedValue(
      success(200, { messages: [] })
    );

    await getDailyChatMessages({
      token: TOKEN,
      conversationId: ID
    });

    expect(fetch.mock.calls[0][0])
      .toContain("/chat/daily/session/");

    await expect(
      getDailyChatMessages({
        token: TOKEN,
        conversationId: ID,
        limit: 100
      })
    ).rejects.toMatchObject({
      code: "INVALID_PAGINATION"
    });

    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("generates a UUID for new chat requests", () => {
    if (
      typeof crypto?.randomUUID === "function"
    ) {
      expect(
        newChatRequestId()
      ).toMatch(/^[0-9a-f-]{36}$/i);
    }
  });
});

// ============================================================
// PHASE 8.2 — CONVERSATION & DAILY SESSION API TESTS
// ============================================================

describe("Phase 8.2 — chat conversation management", () => {
  it("lists Admin conversations using GET with JWT", async () => {
    const data = { conversations: [], remainingSlots: 5 };
    fetch.mockResolvedValue(success(200, data));

    const response = await listAdminConversations({ token: TOKEN });

    expect(response.data).toEqual(data);
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:5000/chat/admin/conversations",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Authorization: `Bearer ${TOKEN}`
        }),
        body: undefined
      })
    );
  });

  it("creates Admin conversations with a trimmed title", async () => {
    fetch.mockResolvedValue(success(201, {
      conversation: { id: ID, title: "Inventory review" },
      remainingSlots: 4
    }));

    const response = await createAdminConversation({
      token: TOKEN,
      title: "  Inventory review  "
    });

    expect(response.status).toBe(201);
    expect(fetch.mock.calls[0][0]).toBe(
      "http://localhost:5000/chat/admin/conversations"
    );
    expect(fetch.mock.calls[0][1].method).toBe("POST");
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      title: "Inventory review"
    });
  });

  it("uses the backend default Admin title when omitted", async () => {
    fetch.mockResolvedValue(success(201));

    await createAdminConversation({ token: TOKEN });

    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      title: "New Chat"
    });
  });

  it("loads metadata for the selected Admin conversation", async () => {
    fetch.mockResolvedValue(success(200, {
      conversation: { id: ID, title: "Inventory review" }
    }));

    await getAdminConversation({
      token: TOKEN,
      conversationId: ID
    });

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(
      `http://localhost:5000/chat/admin/conversations/${ID}`
    );
    expect(options.method).toBe("GET");
  });

  it("renames an Admin conversation using PATCH", async () => {
    fetch.mockResolvedValue(success(200));

    await renameAdminConversation({
      token: TOKEN,
      conversationId: ID,
      title: "  Monthly sales  "
    });

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(
      `http://localhost:5000/chat/admin/conversations/${ID}`
    );
    expect(options.method).toBe("PATCH");
    expect(JSON.parse(options.body)).toEqual({
      title: "Monthly sales"
    });
  });

  it("deletes an owned Admin conversation using DELETE", async () => {
    fetch.mockResolvedValue(success(200, { deleted: true }));

    const response = await deleteAdminConversation({
      token: TOKEN,
      conversationId: ID
    });

    expect(response.data.deleted).toBe(true);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(
      `http://localhost:5000/chat/admin/conversations/${ID}`
    );
    expect(options.method).toBe("DELETE");
    expect(options.body).toBeUndefined();
  });

  it("opens a daily session without sending identity or a date", async () => {
    fetch.mockResolvedValue(success(201, {
      conversation: { id: ID },
      restored: false
    }));

    const response = await openDailyChatSession({ token: TOKEN });

    expect(response.status).toBe(201);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("http://localhost:5000/chat/daily/session");
    expect(options.method).toBe("POST");
    expect(options.body).toBeUndefined();
    expect(options.headers).not.toHaveProperty("Content-Type");
    expect(options.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("accepts a restored daily session with HTTP 200", async () => {
    fetch.mockResolvedValue(success(200, {
      conversation: { id: ID },
      restored: true
    }));

    const response = await openDailyChatSession({ token: TOKEN });

    expect(response.data.restored).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("clears only the selected daily session transcript", async () => {
    fetch.mockResolvedValue(success(200, { cleared: true }));

    await clearDailyChatMessages({
      token: TOKEN,
      conversationId: ID
    });

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(
      `http://localhost:5000/chat/daily/session/${ID}/messages`
    );
    expect(options.method).toBe("DELETE");
    expect(options.body).toBeUndefined();
  });

  it("rejects blank and overlong titles without a network request", async () => {
    await expect(createAdminConversation({
      token: TOKEN,
      title: "   "
    })).rejects.toMatchObject({
      code: "INVALID_CHAT_TITLE",
      status: 400
    });

    await expect(renameAdminConversation({
      token: TOKEN,
      conversationId: ID,
      title: "x".repeat(121)
    })).rejects.toMatchObject({
      code: "INVALID_CHAT_TITLE",
      status: 400
    });

    await expect(renameAdminConversation({
      token: TOKEN,
      conversationId: ID
    })).rejects.toMatchObject({
      code: "INVALID_CHAT_TITLE"
    });

    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects malformed IDs before Admin or daily operations", async () => {
    await expect(deleteAdminConversation({
      token: TOKEN,
      conversationId: "invalid"
    })).rejects.toMatchObject({
      code: "INVALID_CONVERSATION_ID"
    });

    await expect(clearDailyChatMessages({
      token: TOKEN,
      conversationId: "invalid"
    })).rejects.toMatchObject({
      code: "INVALID_CONVERSATION_ID"
    });

    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated session operations before fetch", async () => {
    await expect(openDailyChatSession({ token: "" }))
      .rejects.toMatchObject({
        status: 401,
        code: "AUTH_REQUIRED"
      });

    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves server-side role and ownership errors", async () => {
    fetch.mockResolvedValue(failure(403, "CHAT_ROLE_FORBIDDEN"));

    await expect(listAdminConversations({ token: TOKEN }))
      .rejects.toMatchObject({
        status: 403,
        code: "CHAT_ROLE_FORBIDDEN"
      });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("forwards an AbortSignal to a new chat operation", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(listAdminConversations({
      token: TOKEN,
      signal: controller.signal
    })).rejects.toMatchObject({
      code: "AI_CLIENT_CANCELLED"
    });

    expect(fetch).not.toHaveBeenCalled();
  });
});
