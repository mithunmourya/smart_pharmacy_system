import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";

import Sidebar from "./Sidebar";
import useAuth from "../hooks/useAuth";

vi.mock("../hooks/useAuth", () => ({ default: vi.fn() }));

function CurrentPath() {
  return <output data-testid="current-path">{useLocation().pathname}</output>;
}

function renderSidebar({ role = "Admin", path = "/dashboard", onNavigate } = {}) {
  useAuth.mockReturnValue({
    user: role === null ? null : { user_id: 12, role, name: "Test User" },
  });

  return render(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar onNavigate={onNavigate} />
      <CurrentPath />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Phase 8.7 — AI Assistant navigation", () => {
  test.each(["Admin", "Pharmacist", "Customer"])(
    "shows exactly one AI Assistant link to %s",
    (role) => {
      renderSidebar({ role });

      const nav = screen.getByRole("navigation", { name: "Main navigation" });
      const links = within(nav).getAllByRole("link", { name: "AI Assistant" });
      expect(links).toHaveLength(1);
      expect(links[0]).toHaveAttribute("href", "/chat");
    },
  );

  test.each([null, "Manager", "admin"])(
    "hides AI Assistant for unsupported role %s",
    (role) => {
      renderSidebar({ role });
      expect(screen.queryByRole("link", { name: "AI Assistant" }))
        .not.toBeInTheDocument();
    },
  );

  test("marks AI Assistant active only on /chat", () => {
    renderSidebar({ role: "Admin", path: "/chat" });

    const link = screen.getByRole("link", { name: "AI Assistant" });
    expect(link).toHaveAttribute("aria-current", "page");
    expect(link).toHaveClass("bg-primary");
  });

  test("does not mark AI Assistant active on dashboard", () => {
    renderSidebar({ role: "Customer", path: "/dashboard" });

    expect(screen.getByRole("link", { name: "AI Assistant" }))
      .not.toHaveAttribute("aria-current");
  });

  test("navigates to /chat and closes the mobile navigation when selected", async () => {
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    renderSidebar({ role: "Pharmacist", onNavigate });

    await user.click(screen.getByRole("link", { name: "AI Assistant" }));

    expect(screen.getByTestId("current-path")).toHaveTextContent("/chat");
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  test("preserves the Customer purchases navigation", () => {
    renderSidebar({ role: "Customer" });

    expect(screen.getByRole("link", { name: "My Purchases" }))
      .toHaveAttribute("href", "/my-purchases");
    expect(screen.getByRole("link", { name: "Dashboard" }))
      .toHaveAttribute("href", "/dashboard");
  });

  test("does not open the Admin inventory accordion when visiting chat", () => {
    renderSidebar({ role: "Admin", path: "/chat" });

    expect(screen.getByRole("button", { name: "Inventory" }))
      .toHaveAttribute("aria-expanded", "false");
  });
});
