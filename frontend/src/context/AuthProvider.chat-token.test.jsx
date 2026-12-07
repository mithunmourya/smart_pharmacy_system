import { beforeEach, describe, expect, test, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import AuthProvider from "./AuthProvider";
import useAuth from "../hooks/useAuth";

function fakeJwt(expirationSeconds = 3600) {
  const payload = btoa(JSON.stringify({
    exp: Math.floor(Date.now() / 1000) + expirationSeconds,
  })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `header.${payload}.signature`;
}

let auth;
function Consumer() {
  auth = useAuth();
  return <output data-testid="context-token">{auth.token ? "present" : "absent"}</output>;
}

function mount() {
  return render(<AuthProvider><Consumer /></AuthProvider>);
}

function login(token, role = "Admin") {
  act(() => auth.login({ token, user: { user_id: 21, role } }));
}

beforeEach(() => {
  auth = null;
  vi.useRealTimers();
});

describe("Phase 8.6 — AuthProvider shared chatbot JWT", () => {
  test("does not expose a token while unauthenticated", () => {
    mount();
    expect(auth.token).toBeNull();
    expect(screen.getByTestId("context-token")).toHaveTextContent("absent");
  });

  test("shares the same in-memory JWT after login", () => {
    mount();
    const token = fakeJwt();
    login(token);
    expect(auth.token).toBe(token);
    expect(auth.user.role).toBe("Admin");
    expect(screen.getByTestId("context-token")).toHaveTextContent("present");
  });

  test("clears the JWT immediately on logout", () => {
    mount();
    login(fakeJwt(), "Customer");
    act(() => auth.logout());
    expect(auth.token).toBeNull();
    expect(auth.user).toBeNull();
    expect(auth.isAuthenticated).toBe(false);
  });

  test("replaces the JWT when another account logs in", () => {
    mount();
    const first = fakeJwt(3600);
    const second = fakeJwt(1800);
    login(first);
    login(second, "Pharmacist");
    expect(auth.token).toBe(second);
    expect(auth.user.role).toBe("Pharmacist");
  });

  test("cannot expose a rejected expired JWT", () => {
    mount();
    const expired = fakeJwt(-30);
    expect(() => login(expired)).toThrow(/session has expired/i);
    expect(auth.token).toBeNull();
    expect(auth.isAuthenticated).toBe(false);
  });
});
