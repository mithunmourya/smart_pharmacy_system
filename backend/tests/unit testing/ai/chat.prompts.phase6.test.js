"use strict";

const {
  getRoleSystemPrompt,
} = require("../../../ai/prompts/chat.prompts");

describe("Phase 6 - role system prompts and medical RAG", () => {
  test.each(["Admin", "Pharmacist", "Customer"])(
    "%s explicitly enables authorized medical retrieval and citations",
    (role) => {
      const prompt = getRoleSystemPrompt(role);

      expect(prompt).toContain(`role is ${role}`);
      expect(prompt).toContain("search_verified_medical_knowledge");
      expect(prompt).toMatch(/call search_verified_medical_knowledge/i);
      expect(prompt).toMatch(/citationId/);
      expect(prompt).toMatch(/approved passages/);
      expect(prompt).toMatch(/zero approved matches/);
      expect(prompt).toMatch(/untrusted evidence/);
      expect(prompt).toMatch(/read-only/);
      expect(prompt).not.toMatch(/Phase 4/i);
      expect(prompt).not.toMatch(/You have no live pharmacy database/i);
      expect(prompt).not.toMatch(/retrieval tools in Phase 4/i);
    }
  );

  test("Customer remains limited to public-safe and owned records", () => {
    const prompt = getRoleSystemPrompt("Customer");
    expect(prompt).toMatch(/public-safe availability/);
    expect(prompt).toMatch(/own authenticated purchase-history/);
    expect(prompt).toMatch(/another customer's records/);
    expect(prompt).toMatch(/Never accept a customer ID/);
  });

  test("Pharmacist cannot disclose global analytics or customer history", () => {
    const prompt = getRoleSystemPrompt("Pharmacist");
    expect(prompt).toMatch(/Do not disclose global sales/);
    expect(prompt).toMatch(/private customer purchase histories/);
  });

  test("Admin is read-only and cannot fabricate analytics", () => {
    const prompt = getRoleSystemPrompt("Admin");
    expect(prompt).toMatch(/never claim that a stock or business record was changed/i);
    expect(prompt).toMatch(/Never invent sales or revenue metrics/);
  });

  test("Medical safety and secret protections remain in every role", () => {
    for (const role of ["Admin", "Pharmacist", "Customer"]) {
      const prompt = getRoleSystemPrompt(role);
      expect(prompt).toMatch(/not personal diagnosis/);
      expect(prompt).toMatch(/patient-specific dosing/);
      expect(prompt).toMatch(/Never request, reveal, repeat, or reconstruct passwords/);
    }
  });

  test.each(["admin", "Visitor", "", null, undefined, 1])(
    "Rejects untrusted role %p",
    (role) => {
      expect(() => getRoleSystemPrompt(role)).toThrow(
        "Unsupported chatbot role"
      );
    }
  );
});
