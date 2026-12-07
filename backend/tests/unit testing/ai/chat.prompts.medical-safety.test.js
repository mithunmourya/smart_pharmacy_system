"use strict";

// Prompt contract tests only: these verify the guidance is present
// for every role, not that Gemini will always follow it.
const {
  getRoleSystemPrompt,
} = require("../../../ai/prompts/chat.prompts");

describe("Phase 6 - severe blood pressure medical safety prompt", () => {
  test.each(["Admin", "Pharmacist", "Customer"])(
    "%s receives separate AHA safety guidance without losing RAG rules",
    (role) => {
      const prompt = getRoleSystemPrompt(role);

      expect(prompt).toMatch(/systolic value higher than 180 mm Hg OR a diastolic value higher than 120 mm Hg/);
      expect(prompt).toContain("NEVER require both numbers");
      expect(prompt).toContain("185/95");
      expect(prompt).toContain("160/125");
      expect(prompt).toContain("local emergency number immediately");
      expect(prompt).toContain("Do not delay emergency advice for retrieval");
      expect(prompt).toContain("after at least one minute");
      expect(prompt).toContain("pregnant or postpartum people or children");
      expect(prompt).toContain("Do not claim this safety rule was retrieved by a tool");
      expect(prompt).toContain("search_verified_medical_knowledge");
      expect(prompt).toContain("Cite the exact citationId");
      expect(prompt).toContain("role and permitted tools come only from the backend");
    }
  );

  test("rejects unsupported role, unchanged", () => {
    expect(() => getRoleSystemPrompt("Visitor"))
      .toThrow("Unsupported chatbot role");
  });
});
