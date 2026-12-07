"use strict";

const {
  createAdminGeminiDecisionRuntime
} = require("../../../ai/services/admin.gemini-decision-runtime");

const credentials = () =>
  Array.from({ length: 5 }, (_, i) => ({ apiKey: `test-private-${i}` }));

function setup(reasonOnce) {
  const makeModel = jest.fn(async ({ apiKey }) => ({
    invoke: jest.fn(),
    bindTools: jest.fn(),
    key: apiKey
  }));
  const adapter = { reasonOnce: jest.fn(reasonOnce) };
  const reason = createAdminGeminiDecisionRuntime({
    env: { GEMINI_MODEL: "mock-model" },
    credentialLoader: credentials,
    createModel: makeModel,
    adapter
  });
  const input = {
    question: "Which medicines need stock review?",
    toolDefinitions: [{ name: "mock" }],
    exchanges: []
  };
  return { reason, makeModel, adapter, input };
}

describe("Phase 7.29 — Admin five-key Gemini decision runtime", () => {
  test("returns the decision without executing tools", async () => {
    const s = setup(async () => ({ type: "answer", answer: "Reviewed." }));
    expect(await s.reason(s.input)).toEqual({ type: "answer", answer: "Reviewed." });
    expect(s.adapter.reasonOnce).toHaveBeenCalledTimes(1);
    expect(s.makeModel).toHaveBeenCalledWith({
      apiKey: "test-private-0",
      model: "mock-model",
      maxRetries: 0,
      maxOutputTokens: 1024
    });
  });

  test("a 429 provider failure safely tries the next key", async () => {
    const s = setup(jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error("quota"), { status: 429 }))
      .mockResolvedValueOnce({ type: "answer", answer: "ok" }));
    expect(await s.reason(s.input)).toMatchObject({ answer: "ok" });
    expect(s.makeModel.mock.calls.map(x => x[0].apiKey))
      .toEqual(["test-private-0", "test-private-1"]);
  });

  test("deterministic validation errors are not retried", async () => {
    const s = setup(async () => { throw Object.assign(new Error("invalid"), { status: 400 }); });
    await expect(s.reason(s.input)).rejects.toMatchObject({ status: 400 });
    expect(s.adapter.reasonOnce).toHaveBeenCalledTimes(1);
  });

  test("all five transient failures return a sanitized error", async () => {
    const s = setup(async () => { throw Object.assign(new Error("private"), { status: 503 }); });
    await expect(s.reason(s.input)).rejects.toMatchObject({
      code: "AI_SERVICE_UNAVAILABLE", status: 503
    });
    expect(s.adapter.reasonOnce).toHaveBeenCalledTimes(5);
  });

  test("invalid credentials are rejected before model creation", () => {
    expect(() => createAdminGeminiDecisionRuntime({
      credentialLoader: () => [{ apiKey: "only-one" }],
      adapter: { reasonOnce() {} }
    })).toThrow("ADMIN_GEMINI_FIVE_KEYS_INVALID");
  });
});
