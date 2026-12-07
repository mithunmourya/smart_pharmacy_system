"use strict";

const {
  verifiedAnswerEvidence,
} = require("../../../scripts/verify-medical-rag");

const ID1 = "medical-6af72b61d3ad613693dcf2b4-1";
const ID2 = "medical-6af72b61d3ad613693dcf2b4-2";
const SOURCE = "https://medlineplus.gov/asthma.html";

const matches = [
  {
    content: "What is asthma?\nAsthma is a chronic (long-term) lung disease. It affects your airways, the tubes that carry air in and out of your lungs.",
    citation: { citationId: ID1, sourceUrl: SOURCE },
  },
  {
    content: "mother. Race or ethnicity. Black and African Americans and Puerto Ricans are at higher risk of asthma than other groups.",
    citation: { citationId: ID2, sourceUrl: SOURCE },
  },
];

describe("Phase 6 - RAG citation and source overlap", () => {
  test("accepts real Asthma answer: six exact consecutive words from middle of chunk with correct citation", () => {
    const answer = `Asthma is a chronic (long-term) lung disease that affects the airways [${ID1}].`;
    expect(verifiedAnswerEvidence(answer, matches)).toEqual({
      citationId: ID1,
      sourceUrl: SOURCE,
      quote: "Asthma is a chronic (long-term) lung",
    });
  });

  test("accepts correctly cited chunk even in a combined citation", () => {
    const answer = `Asthma is a chronic (long-term) lung disease [${ID1}, ${ID2}].`;
    expect(verifiedAnswerEvidence(answer, matches)?.citationId).toBe(ID1);
  });

  test("rejects plausible answer when no chunk was cited", () => {
    expect(
      verifiedAnswerEvidence("Asthma is a chronic (long-term) lung disease.", matches)
    ).toBeNull();
  });

  test("rejects fabricated citation even with matching source quotation", () => {
    const fake = "medical-000000000000000000000000-1";
    expect(
      verifiedAnswerEvidence(`Asthma is a chronic (long-term) lung disease [${fake}].`, matches)
    ).toBeNull();
  });

  test("rejects valid citation when answer has no six consecutive source words", () => {
    expect(verifiedAnswerEvidence(`Asthma makes breathing difficult [${ID1}].`, matches)).toBeNull();
  });

  test("does not let a citation from one retrieved chunk prove a quote from another", () => {
    const answer = `Black and African Americans and Puerto Ricans [${ID1}].`;
    expect(verifiedAnswerEvidence(answer, matches)).toBeNull();
  });

  test("rejects malformed or empty evidence", () => {
    expect(verifiedAnswerEvidence("hello", [])).toBeNull();
    expect(verifiedAnswerEvidence(undefined, matches)).toBeNull();
    expect(verifiedAnswerEvidence("hello", undefined)).toBeNull();
  });
});
