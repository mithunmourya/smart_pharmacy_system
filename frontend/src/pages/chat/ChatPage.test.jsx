import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import ChatPage from "./ChatPage";
import useAuth from "../../hooks/useAuth";
import AdminChatPanel from "./AdminChatPanel";
import DailyChatPanel from "./DailyChatPanel";

vi.mock("../../hooks/useAuth", () => ({ default: vi.fn() }));
vi.mock("./AdminChatPanel", () => ({
  default: vi.fn(() => <div data-testid="admin-chat-panel">Admin chat mounted</div>),
}));
vi.mock("./DailyChatPanel", () => ({
  default: vi.fn(() => <div data-testid="daily-chat-panel">Daily chat mounted</div>),
}));

const ADMIN_TOKEN = "admin-jwt-for-testing";
const PHARMACIST_TOKEN = "pharmacist-jwt-for-testing";
const CUSTOMER_TOKEN = "customer-jwt-for-testing";

function authenticated(role = "Admin", token = ADMIN_TOKEN, userId = 7) {
  return {
    isAuthenticated: true,
    token,
    user: { user_id: userId, name: "Test User", role },
  };
}

function lastProps(mock) {
  return mock.mock.calls.at(-1)[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  useAuth.mockReturnValue(authenticated());
});

describe("Phase 8.6 — role-aware chatbot entry page", () => {
  test("routes an authenticated Admin to their persistent chat panel", () => {
    render(<ChatPage />);
    expect(screen.getByRole("main", { name: "AI Assistant" })).toBeInTheDocument();
    expect(screen.getByTestId("admin-chat-panel")).toBeInTheDocument();
    expect(screen.getByText(/read-only AI insights/i)).toBeInTheDocument();
    expect(lastProps(AdminChatPanel).token).toBe(ADMIN_TOKEN);
    expect(DailyChatPanel).not.toHaveBeenCalled();
  });

  test("routes Pharmacist to daily chat with role and current JWT", () => {
    useAuth.mockReturnValue(authenticated("Pharmacist", PHARMACIST_TOKEN));
    render(<ChatPage />);
    expect(screen.getByTestId("daily-chat-panel")).toBeInTheDocument();
    expect(lastProps(DailyChatPanel)).toEqual(
      expect.objectContaining({ token: PHARMACIST_TOKEN, role: "Pharmacist" }),
    );
    expect(screen.getByText(/authorized pharmacy inventory/i)).toBeInTheDocument();
    expect(AdminChatPanel).not.toHaveBeenCalled();
  });

  test("routes Customer to daily chat without showing internal inventory guidance", () => {
    useAuth.mockReturnValue(authenticated("Customer", CUSTOMER_TOKEN));
    render(<ChatPage />);
    expect(screen.getByTestId("daily-chat-panel")).toBeInTheDocument();
    expect(lastProps(DailyChatPanel)).toEqual(
      expect.objectContaining({ token: CUSTOMER_TOKEN, role: "Customer" }),
    );
    expect(screen.getByText(/your own purchases/i)).toBeInTheDocument();
    expect(screen.queryByText(/authorized pharmacy inventory/i)).not.toBeInTheDocument();
  });

  test("does not mount either chatbot when signed out", () => {
    useAuth.mockReturnValue({ isAuthenticated: false, user: null, token: null });
    render(<ChatPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/please sign in/i);
    expect(AdminChatPanel).not.toHaveBeenCalled();
    expect(DailyChatPanel).not.toHaveBeenCalled();
  });

  test("does not mount panels when a signed-in account has no JWT", () => {
    useAuth.mockReturnValue(authenticated("Admin", null));
    render(<ChatPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/please sign in/i);
    expect(AdminChatPanel).not.toHaveBeenCalled();
    expect(DailyChatPanel).not.toHaveBeenCalled();
  });

  test("does not mount panels with a whitespace-only JWT", () => {
    useAuth.mockReturnValue(authenticated("Customer", "   "));
    render(<ChatPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/please sign in/i);
    expect(DailyChatPanel).not.toHaveBeenCalled();
  });

  test("denies unknown roles without making a chat component request", () => {
    useAuth.mockReturnValue(authenticated("Auditor", "some-token"));
    render(<ChatPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/does not have access/i);
    expect(AdminChatPanel).not.toHaveBeenCalled();
    expect(DailyChatPanel).not.toHaveBeenCalled();
  });

  test("uses exact, case-sensitive role names", () => {
    useAuth.mockReturnValue(authenticated("admin", ADMIN_TOKEN));
    render(<ChatPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/does not have access/i);
    expect(AdminChatPanel).not.toHaveBeenCalled();
  });

  test("changes the visible panel when the authenticated role changes", () => {
    const view = render(<ChatPage />);
    expect(screen.getByTestId("admin-chat-panel")).toBeInTheDocument();
    useAuth.mockReturnValue(authenticated("Customer", CUSTOMER_TOKEN));
    view.rerender(<ChatPage />);
    expect(screen.queryByTestId("admin-chat-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("daily-chat-panel")).toBeInTheDocument();
    expect(lastProps(DailyChatPanel).token).toBe(CUSTOMER_TOKEN);
  });

  test("passes the new account's token after changing users", () => {
    const view = render(<ChatPage />);
    expect(lastProps(AdminChatPanel).token).toBe(ADMIN_TOKEN);
    useAuth.mockReturnValue(authenticated("Admin", "second-admin-token", 8));
    view.rerender(<ChatPage />);
    expect(lastProps(AdminChatPanel).token).toBe("second-admin-token");
    expect(screen.getAllByTestId("admin-chat-panel")).toHaveLength(1);
  });

  test("never writes JWT contents into the rendered UI", () => {
    render(<ChatPage />);
    expect(document.body.textContent).not.toContain(ADMIN_TOKEN);
  });
});
