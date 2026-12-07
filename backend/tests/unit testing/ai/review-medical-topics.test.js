"use strict";

const { createHash } = require("node:crypto");
const {
  parseArgs,
  validateMedlinePlusDocument,
  run,
} = require("../../../scripts/review-medical-topics");

const ID = "6af740a2d3ad613693dd00d3";
const TEXT = "Diabetes is a condition affecting blood glucose. ".repeat(3);
const HASH = createHash("sha256").update(TEXT, "utf8").digest("hex");
const SOURCE = "https://medlineplus.gov/diabetes.html";
const POLICY = "https://medlineplus.gov/about/using/usingcontent/";

function makeDocument(overrides = {}) {
  return {
    id: ID,
    title: "Diabetes",
    status: "draft",
    text: TEXT,
    contentHash: HASH,
    sourceUrl: SOURCE,
    sourceName: "MedlinePlus",
    language: "en",
    rightsBasis: "public_domain",
    rightsEvidence: `Health topic summary reuse: ${POLICY}`,
    ...overrides,
  };
}

function harness(doc = makeDocument(), overrides = {}) {
  const service = {
    listDocuments: jest.fn().mockResolvedValue([doc]),
    getDocument: jest.fn().mockResolvedValue(doc),
    reviewDocument: jest.fn().mockImplementation(async () => ({
      ...doc, status: "approved",
    })),
  };
  const log = jest.fn();
  const env = {
    RAG_IMPORT_ADMIN_USER_ID: "1",
    RAG_REVIEW_CONFIRM: `APPROVE ${ID}`,
    RAG_REVIEW_NOTE: "Reviewed complete text and MedlinePlus usage rights.",
    ...overrides,
  };
  const exec = (args) => run(args, { env, createService: () => service, log });
  return { service, log, env, exec };
}

describe("Phase 6 - MedlinePlus manual draft review CLI", () => {
  test("lists drafts without any mutations", async () => {
    const h = harness();
    await expect(h.exec(["list"])).resolves.toEqual({ command: "list", count: 1 });
    expect(h.service.listDocuments).toHaveBeenCalledWith({
      trustedAuthContext: { role: "Admin", userId: 1 }, status: "draft", limit: 50,
    });
    expect(h.service.reviewDocument).not.toHaveBeenCalled();
  });

  test("shows full document and verified hash without approval", async () => {
    const h = harness();
    await expect(h.exec(["show", ID])).resolves.toMatchObject({ hash: HASH });
    expect(h.log).toHaveBeenCalledWith(TEXT);
    expect(h.service.reviewDocument).not.toHaveBeenCalled();
  });

  test("approves precisely one manually confirmed reviewed hash", async () => {
    const h = harness();
    await expect(h.exec(["approve", ID, HASH])).resolves.toMatchObject({ command: "approve" });
    expect(h.service.reviewDocument).toHaveBeenCalledWith({
      trustedAuthContext: { role: "Admin", userId: 1 },
      documentId: ID,
      decision: "approve",
      expectedContentHash: HASH,
      rightsConfirmed: true,
      reviewNote: h.env.RAG_REVIEW_NOTE,
    });
  });

  test.each([
    { RAG_REVIEW_CONFIRM: "" },
    { RAG_REVIEW_CONFIRM: "APPROVE SOME OTHER DOC" },
    { RAG_REVIEW_NOTE: "short" },
    { RAG_IMPORT_ADMIN_USER_ID: "" },
  ])("rejects missing approval prerequisites %p", async (override) => {
    const h = harness(makeDocument(), override);
    await expect(h.exec(["approve", ID, HASH])).rejects.toThrow();
    expect(h.service.reviewDocument).not.toHaveBeenCalled();
  });

  test("rejects mismatched hash", async () => {
    const h = harness();
    await expect(h.exec(["approve", ID, "a".repeat(64)])).rejects.toThrow("RAG_REVIEW_HASH_MISMATCH");
    expect(h.service.reviewDocument).not.toHaveBeenCalled();
  });

  test("rejects stale or already approved documents", async () => {
    const h = harness(makeDocument({ status: "approved" }));
    await expect(h.exec(["approve", ID, HASH])).rejects.toThrow("RAG_REVIEW_NOT_DRAFT");
    expect(h.service.reviewDocument).not.toHaveBeenCalled();
  });

  test.each([
    { text: "<script>alert(1)</script>" },
    { contentHash: "a".repeat(64) },
    { sourceUrl: "https://example.com/diabetes.html" },
    { rightsBasis: "unknown" },
    { rightsEvidence: "no clear rights record" },
  ])("rejects unsafe source or integrity %p", (change) => {
    expect(() => validateMedlinePlusDocument(makeDocument(change), ID)).toThrow();
  });

  test("rejects unsafe CLI arguments", () => {
    expect(() => parseArgs(["approve", ID])).toThrow();
    expect(() => parseArgs(["approve", ID, "abc"])).toThrow();
    expect(() => parseArgs(["show", "bad-id"])).toThrow();
    expect(() => parseArgs(["bulk-approve"])).toThrow();
  });
});
