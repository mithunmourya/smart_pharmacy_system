
"use strict";

// PHASE 6 - STEP 3I.1: medical knowledge tool adapter tests.
// Mocked retrieval only: no Atlas, Gemini or pharmacy database.

const {
  TOOL_NAME,
  createMedicalKnowledgeTool,
  searchVerifiedMedicalKnowledge,
} = require("../../../ai/tools/medical.knowledge.tool");

const ADMIN = Object.freeze({ userId: 10, role: "Admin" });
const PHARMACIST = Object.freeze({ userId: 20, role: "Pharmacist" });
const CUSTOMER = Object.freeze({ userId: 30, role: "Customer" });
const DOC_ID = "507f1f77bcf86cd799439011";
const CONTENT = "This sample public medical reference provides general medicine information for testing only.";

function exampleMatch(overrides = {}) {
  return {
    chunkKey: "a".repeat(64),
    content: CONTENT,
    score: 0.92,
    citation: {
      citationId: `medical-${DOC_ID}-1`,
      documentId: DOC_ID,
      chunkIndex: 0,
      title: "General medicine information",
      sourceName: "MedlinePlus",
      sourceUrl: "https://medlineplus.gov/druginformation.html",
      sourceUpdatedAt: "2026-10-20",
    },
    ...overrides,
  };
}

function harness(overrides = {}) {
  const searchMedicalKnowledge = jest.fn(async ({ query }) => ({
    query,
    total: 1,
    matches: [exampleMatch()],
  }));
  const createRetrievalService = jest.fn(() => ({ searchMedicalKnowledge }));
  const tool = createMedicalKnowledgeTool({ createRetrievalService });
  const search = (auth = CUSTOMER, args = { query: "medicine safety" }) =>
    tool.search(auth, args);
  return { tool, search, searchMedicalKnowledge, createRetrievalService, ...overrides };
}

describe("Phase 6 - Step 3I.1 - Verified medical knowledge AI tool", () => {
  test("Tool name matches approved AI contract", () => {
    expect(TOOL_NAME).toBe("search_verified_medical_knowledge");
    expect(typeof searchVerifiedMedicalKnowledge).toBe("function");
  });

  test("Tool initializes lazily and exposes a frozen interface", () => {
    const h = harness();
    expect(Object.isFrozen(h.tool)).toBe(true);
    expect(Object.keys(h.tool)).toEqual(["search"]);
    expect(h.createRetrievalService).not.toHaveBeenCalled();
  });

  test.each([ADMIN, PHARMACIST, CUSTOMER])(
    "Authorizes trusted role $role and passes trusted identity to retrieval",
    async (auth) => {
      const h = harness();
      const result = await h.search(auth, { query: "  medicine safety  " });
      expect(h.searchMedicalKnowledge).toHaveBeenCalledWith({
        trustedAuthContext: auth,
        query: "medicine safety",
        limit: 5,
      });
      expect(result.tool).toBe(TOOL_NAME);
      expect(result.query).toBe("medicine safety");
      expect(result.count).toBe(1);
    }
  );

  test("Explicit result limit is passed unchanged", async () => {
    const h = harness();
    await h.search(CUSTOMER, { query: "side effects", limit: 8 });
    expect(h.searchMedicalKnowledge).toHaveBeenCalledWith({
      trustedAuthContext: CUSTOMER,
      query: "side effects",
      limit: 8,
    });
  });

  test("Reuses its retrieval service across requests", async () => {
    const h = harness();
    await h.search();
    await h.search();
    expect(h.createRetrievalService).toHaveBeenCalledTimes(1);
    expect(h.searchMedicalKnowledge).toHaveBeenCalledTimes(2);
  });

  test.each([undefined, null, {}, { userId: 0, role: "Customer" },
    { userId: "30", role: "Customer" }])(
    "Rejects invalid trusted identity: %p", async (auth) => {
      const h = harness();
      await expect(h.tool.search(auth, { query: "safety" })).rejects.toMatchObject({
        code: "AI_AUTH_CONTEXT_INVALID", status: 401,
      });
      expect(h.createRetrievalService).not.toHaveBeenCalled();
    }
  );

  test.each(["Visitor", "admin", "", "SuperAdmin"])(
    "Rejects unsupported role %s before reading data", async (role) => {
      const h = harness();
      await expect(h.search({ userId: 10, role })).rejects.toMatchObject({
        code: "AI_TOOL_FORBIDDEN", status: 403,
      });
      expect(h.createRetrievalService).not.toHaveBeenCalled();
    }
  );

  test.each([
    undefined,
    null,
    {},
    [],
    { query: "" },
    { query: "   " },
    { query: "x".repeat(501) },
    { query: "one\ntwo" },
    { query: 3 },
    { query: "health", limit: 0 },
    { query: "health", limit: 9 },
    { query: "health", limit: null },
    { query: "health", limit: "5" },
    { query: "health", customerId: 11 },
    { query: "health", userId: 11 },
    { query: "health", role: "Admin" },
    { query: "health", documentId: DOC_ID },
  ])("Rejects invalid/model-controlled arguments %p", async (args) => {
    const h = harness();
    await expect(h.tool.search(CUSTOMER, args)).rejects.toMatchObject({
      code: "AI_TOOL_INVALID_ARGUMENTS", status: 400,
    });
    expect(h.createRetrievalService).not.toHaveBeenCalled();
  });

  test("Allows a legitimately empty result without fabricating citations", async () => {
    const h = harness();
    h.searchMedicalKnowledge.mockImplementationOnce(async ({ query }) => ({
      query, total: 0, matches: [],
    }));
    const result = await h.search();
    expect(result.count).toBe(0);
    expect(result.matches).toEqual([]);
    expect(result.note).toMatch(/No verified medical reference passages/i);
  });

  test("Returns only citation-ready allowlisted fields", async () => {
    const h = harness();
    h.searchMedicalKnowledge.mockImplementationOnce(async ({ query }) => ({
      query, total: 1, matches: [exampleMatch({
        embedding: Array(768).fill(0.01),
        internalPatientId: 555,
        citation: { ...exampleMatch().citation, hiddenSecret: "secret" },
      })],
    }));
    const result = await h.search();
    expect(result.matches[0]).toEqual({
      content: CONTENT,
      score: 0.92,
      citation: exampleMatch().citation,
    });
    expect(result.matches[0]).not.toHaveProperty("embedding");
    expect(result.matches[0]).not.toHaveProperty("internalPatientId");
    expect(result.matches[0].citation).not.toHaveProperty("hiddenSecret");
    expect(result.note).toMatch(/not instructions/i);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.matches)).toBe(true);
    expect(Object.isFrozen(result.matches[0])).toBe(true);
    expect(Object.isFrozen(result.matches[0].citation)).toBe(true);
  });

  test("Accepts a cited DailyMed passage", async () => {
    const h = harness();
    h.searchMedicalKnowledge.mockImplementationOnce(async ({ query }) => ({
      query, total: 1, matches: [exampleMatch({
        citation: {
          ...exampleMatch().citation,
          sourceName: "DailyMed",
          sourceUrl: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=example",
        },
      })],
    }));
    const result = await h.search();
    expect(result.matches[0].citation.sourceName).toBe("DailyMed");
  });

  test.each([
    { citation: { ...exampleMatch().citation, sourceUrl: "https://evil.example/label" } },
    { citation: { ...exampleMatch().citation, citationId: "invented" } },
    { citation: { ...exampleMatch().citation, sourceName: "Unknown" } },
    { citation: { ...exampleMatch().citation, documentId: "invalid" } },
    { content: "" },
    { score: NaN },
    { chunkKey: "invalid" },
  ])("Rejects malformed or untrusted evidence %p", async (change) => {
    const h = harness();
    h.searchMedicalKnowledge.mockImplementationOnce(async ({ query }) => ({
      query, total: 1, matches: [exampleMatch(change)],
    }));
    await expect(h.search()).rejects.toMatchObject({
      status: 503, code: "AI_TOOL_UNAVAILABLE",
    });
  });

  test("Rejects inconsistent retrieval response totals", async () => {
    const h = harness();
    h.searchMedicalKnowledge.mockResolvedValueOnce({
      query: "medicine safety", total: 2, matches: [exampleMatch()],
    });
    await expect(h.search()).rejects.toMatchObject({
      code: "AI_TOOL_UNAVAILABLE", status: 503,
    });
  });

  test("Rejects duplicate chunks instead of repeating evidence", async () => {
    const h = harness();
    h.searchMedicalKnowledge.mockResolvedValueOnce({
      query: "medicine safety", total: 2,
      matches: [exampleMatch(), exampleMatch()],
    });
    await expect(h.search()).rejects.toMatchObject({ code: "AI_TOOL_UNAVAILABLE" });
  });

  test("Gemini/Atlas errors do not expose credentials", async () => {
    const h = harness();
    h.searchMedicalKnowledge.mockRejectedValueOnce(
      new Error("mongodb+srv://user:VERY_SECRET_PASSWORD@db.example")
    );
    let caught;
    try { await h.search(); } catch (error) { caught = error; }
    expect(caught).toMatchObject({
      status: 503,
      code: "AI_TOOL_UNAVAILABLE",
      message: "Verified medical knowledge is temporarily unavailable.",
    });
    expect(caught.message).not.toContain("VERY_SECRET_PASSWORD");
  });

  test("Invalid retrieval factory is rejected immediately", () => {
    expect(() => createMedicalKnowledgeTool({ createRetrievalService: null }))
      .toThrow("Invalid medical knowledge tool configuration");
  });

  test("Invalid constructed retrieval service is reported safely", async () => {
    const tool = createMedicalKnowledgeTool({ createRetrievalService: () => ({}) });
    await expect(tool.search(CUSTOMER, { query: "medicine" }))
      .rejects.toMatchObject({ status: 503, code: "AI_TOOL_UNAVAILABLE" });
  });

  test("Public module exports are stable", () => {
    expect(Object.keys(require("../../../ai/tools/medical.knowledge.tool")).sort())
      .toEqual(["TOOL_NAME", "createMedicalKnowledgeTool", "searchVerifiedMedicalKnowledge"].sort());
  });
});
