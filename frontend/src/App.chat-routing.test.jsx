import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, useLocation } from "react-router";

import App from "./App";
import useAuth from "./hooks/useAuth";
import ChatPage from "./pages/chat/ChatPage";

// Test the real App and ProtectedRoute. Mock the rendered chat panel so
// these routing tests never make Gemini/MongoDB requests.
vi.mock("./hooks/useAuth", () => ({ default: vi.fn() }));
vi.mock("./pages/chat/ChatPage", () => ({
  default: vi.fn(() => <h1>AI Assistant test page</h1>),
}));
vi.mock("./layouts/DashboardLayout", () => ({
  default: () => (
    <div data-testid="protected-dashboard-layout">
      <Outlet />
    </div>
  ),
}));
vi.mock("./layouts/AuthLayout", () => ({
  default: ({ children }) => <div>{children}</div>,
}));
vi.mock("./pages/auth/Login", () => ({
  default: () => <h1>Login test page</h1>,
}));

function CurrentPath() {
  return <output data-testid="current-path">{useLocation().pathname}</output>;
}

function renderChatRoute(role = null) {
  useAuth.mockReturnValue({
    isAuthenticated: role !== null,
    token: role !== null ? "test-only-token" : null,
    user: role !== null ? { user_id: 1, role } : null,
  });

  return render(
    <MemoryRouter initialEntries={["/chat"]}>
      <CurrentPath />
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Phase 8.7 — protected AI Assistant route", () => {
  test.each(["Admin", "Pharmacist", "Customer"])(
    "renders the chatbot inside the dashboard for %s",
    (role) => {
      renderChatRoute(role);

      expect(screen.getByRole("heading", { name: "AI Assistant test page" }))
        .toBeInTheDocument();
      expect(screen.getByTestId("protected-dashboard-layout"))
        .toBeInTheDocument();
      expect(screen.getByTestId("current-path")).toHaveTextContent("/chat");
      expect(ChatPage).toHaveBeenCalledTimes(1);
    },
  );

  test("redirects a signed-out visitor to login without mounting the chatbot", async () => {
    renderChatRoute();

    expect(await screen.findByRole("heading", { name: "Login test page" }))
      .toBeInTheDocument();
    expect(screen.getByTestId("current-path")).toHaveTextContent("/login");
    expect(ChatPage).not.toHaveBeenCalled();
  });

  test.each(["Manager", "admin", "customer"])(
    "denies unrecognized or incorrectly cased role %s",
    async (role) => {
      renderChatRoute(role);

      expect(await screen.findByRole("heading", { name: "Access denied" }))
        .toBeInTheDocument();
      expect(screen.getByTestId("current-path")).toHaveTextContent("/forbidden");
      expect(ChatPage).not.toHaveBeenCalled();
    },
  );
});
