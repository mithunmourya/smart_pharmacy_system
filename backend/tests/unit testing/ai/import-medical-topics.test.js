"use strict";

const {
  TOPICS,
  REQUIRED_CONFIRMATION,
  selectTopics,
  chooseExactTopic,
  run,
} = require("../../../scripts/import-medical-topics");

const example = {
  title: "Diabetes",
  sourceUrl: "https://medlineplus.gov/diabetes.html",
  summaryLength: 1200,
  summaryPreview: "Diabetes is a condition involving high blood glucose.",
};

function harness() {
  const lines = [];
  const service = {
    searchMedlinePlusTopics: jest.fn(async () => ({ topics: [example] })),
    importMedlinePlusSummary: jest.fn(async () => ({
      created: true,
      document: {
        id: "6af72b61d3ad613693dcf2b4",
        title: "Diabetes",
        status: "draft",
        contentHash: "a".repeat(64),
      },
    })),
  };
  const opts = {
    only: "diabetes",
    env: { RAG_IMPORT_ADMIN_USER_ID: "1", RAG_BATCH_IMPORT_CONFIRM: REQUIRED_CONFIRMATION },
    createService: () => service,
    sleep: jest.fn(async () => {}),
    log: (line) => lines.push(line),
  };
  return { service, opts, lines };
}

describe("Phase 6 - reusable medical topic draft importer", () => {
  test("provides a curated topic list excluding already published Asthma", () => {
    expect(TOPICS.length).toBeGreaterThanOrEqual(10);
    expect(TOPICS.some((t) => t.id === "asthma")).toBe(false);
  });

  test("plan finds exact official topic without database writes", async () => {
    const h = harness();
    const result = await run("plan", h.opts);
    expect(result).toMatchObject({ matched: 1, created: 0, skipped: 0 });
    expect(h.service.importMedlinePlusSummary).not.toHaveBeenCalled();
    expect(h.lines.join("\n")).toContain("NO DATABASE WRITES PERFORMED");
  });

  test("import creates draft only and passes trusted local Admin context", async () => {
    const h = harness();
    const result = await run("import", h.opts);
    expect(result).toMatchObject({ created: 1, failed: 0 });
    expect(h.service.importMedlinePlusSummary).toHaveBeenCalledWith({
      trustedAuthContext: { userId: 1, role: "Admin" },
      query: "diabetes",
      sourceUrl: example.sourceUrl,
    });
  });

  test("import requires explicit confirmation before any provider call", async () => {
    const h = harness();
    h.opts.env.RAG_BATCH_IMPORT_CONFIRM = "";
    await expect(run("import", h.opts)).rejects.toMatchObject({ code: "RAG_BATCH_IMPORT_CONFIRMATION_REQUIRED" });
    expect(h.service.searchMedlinePlusTopics).not.toHaveBeenCalled();
  });

  test("rejects absent local Admin ID", async () => {
    const h = harness();
    h.opts.env.RAG_IMPORT_ADMIN_USER_ID = "";
    await expect(run("plan", h.opts)).rejects.toMatchObject({ code: "RAG_LOCAL_ADMIN_ID_REQUIRED" });
  });

  test("rejects title highlighting and HTML summaries", () => {
    expect(chooseExactTopic(TOPICS[0], { topics: [{ ...example, title: '<span class="qt0">Diabetes</span>' }] })).toBeNull();
    expect(chooseExactTopic(TOPICS[0], { topics: [{ ...example, summaryPreview: "<p>diabetes</p>" }] })).toBeNull();
  });

  test("rejects off-domain links and fuzzy topic matches", () => {
    expect(chooseExactTopic(TOPICS[0], { topics: [{ ...example, sourceUrl: "https://bad.example/diabetes.html" }] })).toBeNull();
    expect(chooseExactTopic(TOPICS[0], { topics: [{ ...example, title: "Diabetes in Children" }] })).toBeNull();
  });

  test("ambiguous exact matches are skipped", () => {
    const matches = [example, { ...example, sourceUrl: "https://medlineplus.gov/diabetes2.html" }];
    expect(chooseExactTopic(TOPICS[0], { topics: matches })).toBeNull();
  });

  test("unknown topic selection fails closed", () => {
    expect(() => selectTopics("not-real")).toThrow("RAG_UNKNOWN_TOPIC");
    expect(() => selectTopics("")).toThrow("RAG_TOPIC_SELECTION_INVALID");
  });

  test("reports existing draft without creating duplicate", async () => {
    const h = harness();
    h.service.importMedlinePlusSummary.mockResolvedValueOnce({
      created: false,
      document: { id: "6af72b61d3ad613693dcf2b4", status: "draft", contentHash: "a".repeat(64) },
    });
    const result = await run("import", h.opts);
    expect(result).toMatchObject({ existing: 1, created: 0 });
  });

  test("search failure is reported and no import occurs", async () => {
    const h = harness();
    h.service.searchMedlinePlusTopics.mockRejectedValueOnce({ code: "RAG_SOURCE_UNAVAILABLE" });
    const result = await run("import", h.opts);
    expect(result).toMatchObject({ failed: 1, created: 0 });
    expect(h.service.importMedlinePlusSummary).not.toHaveBeenCalled();
  });
});
