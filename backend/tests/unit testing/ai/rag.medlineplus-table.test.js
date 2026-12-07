"use strict";

const { cleanMedlinePlusText } = require("../../../ai/rag/rag.medlineplus-text");
const { validateTableRepair, DOCUMENT_ID, PREVIOUS_HASH, TOPIC_URL } =
  require("../../../scripts/repair-medlineplus-table-draft");
const replacementTable = [
  "Blood Pressure Category | Systolic Blood Pressure | Diastolic Blood Pressure",
  "Normal | Less than 120 | and | Less than 80",
  "Elevated | 120 - 129 | and | Less than 80",
  "High Blood Pressure Stage 1 | 130 - 139 | or | 80 - 89",
  "High Blood Pressure Stage 2 | 140 or higher | or | 90 or higher",
  "Hypertensive Crisis | Higher than 180 | and | Higher than 120",
].join("\n");

function sourceFixture(text, oldHash = PREVIOUS_HASH) {
  return {
    id: DOCUMENT_ID,
    status: "draft",
    reviewedAt: null,
    title: "High Blood Pressure",
    sourceUrl: TOPIC_URL,
    sourceName: "MedlinePlus",
    language: "en",
    rightsBasis: "public_domain",
    contentHash: oldHash,
    text,
  };
}

const oldText = "z".repeat(2974);
// Negative validation tests do not touch a live database.

describe("MedlinePlus medical table normalization", () => {
  test("preserves row and cell boundaries", () => {
    const html = `<table><tr><th>Category</th><th>Systolic</th></tr>` +
      `<tr><td>Normal</td><td>&lt;120</td></tr></table>`;
    expect(cleanMedlinePlusText(html))
      .toBe("Category | Systolic\nNormal | <120");
  });

  test("preserves medical headings outside a table", () => {
    const html = `<p>How diagnosed?</p><table><tr><td>Normal</td><td>Under 120</td></tr></table>` +
      `<p>Treatments include lifestyle changes.</p>`;
    expect(cleanMedlinePlusText(html))
      .toContain("How diagnosed?\nNormal | Under 120\nTreatments include");
  });

  test("existing ordinary medical lists still normalize", () => {
    expect(cleanMedlinePlusText("<ul><li>Wheezing</li><li>Coughing</li></ul>"))
      .toBe("Wheezing\nCoughing");
  });

  test("table repair rejects an approved document", () => {
    const doc = sourceFixture(oldText);
    doc.status = "approved";
    expect(() => validateTableRepair(doc, {text: replacementTable}, 0))
      .toThrow(/DRAFT_STATE_OR_HASH_MISMATCH/);
  });

  test("table repair rejects documents with stored chunks", () => {
    const doc = sourceFixture(oldText);
    expect(() => validateTableRepair(doc, {text: replacementTable}, 1))
      .toThrow(/DRAFT_STATE_OR_HASH_MISMATCH/);
  });
});

// Regression tests for the intermittent MedlinePlus provider failure.
// The real network/Atlas must never be called by these Jest tests.
describe("High Blood Pressure repair - bounded provider retries", () => {
  const { importOfficialSummaryWithRetries } =
    require("../../../scripts/repair-medlineplus-table-draft");

  function unavailable() {
    return Object.assign(new Error("Temporary source failure"), {
      code: "RAG_SOURCE_UNAVAILABLE",
    });
  }

  test("retries transient source failures and then succeeds", async () => {
    const importMedlinePlusSummary = jest.fn()
      .mockRejectedValueOnce(unavailable())
      .mockRejectedValueOnce(unavailable())
      .mockResolvedValueOnce({ created: false });
    const wait = jest.fn(async () => {});
    const log = jest.fn();
    const result = await importOfficialSummaryWithRetries(
      { importMedlinePlusSummary },
      { query: "high blood pressure" },
      { wait, log }
    );
    expect(result).toEqual({ created: false });
    expect(importMedlinePlusSummary).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenNthCalledWith(1, 1000);
    expect(wait).toHaveBeenNthCalledWith(2, 2000);
  });

  test("stops after three transient failures", async () => {
    const importMedlinePlusSummary = jest.fn()
      .mockRejectedValue(unavailable());
    await expect(importOfficialSummaryWithRetries(
      { importMedlinePlusSummary }, {},
      { wait: async () => {}, log: jest.fn() }
    )).rejects.toMatchObject({ code: "RAG_SOURCE_UNAVAILABLE" });
    expect(importMedlinePlusSummary).toHaveBeenCalledTimes(3);
  });

  test("does not retry invalid provider content or untrusted source", async () => {
    const error = Object.assign(new Error("Invalid source"), {
      code: "RAG_SOURCE_RESPONSE_INVALID",
    });
    const importMedlinePlusSummary = jest.fn().mockRejectedValue(error);
    await expect(importOfficialSummaryWithRetries(
      { importMedlinePlusSummary }, {},
      { wait: jest.fn(), log: jest.fn() }
    )).rejects.toBe(error);
    expect(importMedlinePlusSummary).toHaveBeenCalledTimes(1);
  });
});
