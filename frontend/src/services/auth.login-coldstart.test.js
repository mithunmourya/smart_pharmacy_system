import { beforeEach, describe, expect, test, vi } from "vitest";
import { apiRequest } from "./api";
import { loginUser } from "./auth.service";

vi.mock("./api", () => ({
  apiRequest: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

const sampleSession = {
  token: "test-token",
  user: { user_id: 1, role: "Admin" },
};

describe("loginUser request timeout", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  test("allows a 90-second login request without changing global API timeout", async () => {
    apiRequest.mockResolvedValue({ data: sampleSession });

    const session = await loginUser({
      email: "  admin@example.com  ",
      password: "test-password",
    });

    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(apiRequest).toHaveBeenCalledWith("/users/login", {
      method: "POST",
      timeoutMs: 90000,
      body: {
        email: "admin@example.com",
        password: "test-password",
      },
    });
    expect(session).toBe(sampleSession);
  });

  test("rejects incomplete login details", async () => {
    apiRequest.mockResolvedValue({ data: { token: "bad" } });

    await expect(
      loginUser({ email: "a@example.com", password: "pass" })
    ).rejects.toThrow("The server returned incomplete login details.");
  });

  test("preserves login API errors", async () => {
    apiRequest.mockRejectedValue(new Error("Incorrect password."));

    await expect(
      loginUser({ email: "a@example.com", password: "wrong" })
    ).rejects.toThrow("Incorrect password.");
  });
});
