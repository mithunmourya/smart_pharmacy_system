"use strict";

const { cleanMedlinePlusText } = require(
  "../../../ai/rag/rag.medlineplus-text"
);
const { createRagIngestionService } = require(
  "../../../ai/rag/rag.ingestion"
);

describe("MedlinePlus HTML normalization", () => {
  test("removes highlighted search tags from titles", () => {
    expect(cleanMedlinePlusText('<span class="qt0">Asthma</span>'))
      .toBe("Asthma");
  });

  test("turns formatted summaries into plain text", () => {
    const input =
      'What is <span class="qt0">asthma</span>?<p>' +
      '<span class="qt0">Asthma</span> is chronic.</p>' +
      '<ul><li>Wheezing</li><li>Coughing</li></ul>';
    const result = cleanMedlinePlusText(input);
    expect(result).toContain("What is asthma?");
    expect(result).toContain("Asthma is chronic.");
    expect(result).toContain("Wheezing\nCoughing");
    expect(result).not.toContain("<");
  });

  test("decodes entities and ignores active markup", () => {
    expect(cleanMedlinePlusText(
      "Safe &amp; effective&nbsp;information<script>bad()</script>"
    )).toBe("Safe & effective information");
  });

  test("rejects DTD content", () => {
    expect(() => cleanMedlinePlusText(
      '<!DOCTYPE html><p>Asthma</p>'
    )).toThrow();
  });

  test("official XML search results are normalized before draft import", async () => {
    const summaryHtml =
      '<p><span class="qt0">Asthma</span> is a chronic ' +
      'lung disease that affects airways, causes wheezing, ' +
      'and may require medical care.</p>';
    const escapeXml = (s) => s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

    const xml =
      '<nlmSearchResult><document url="https://medlineplus.gov/asthma.html">' +
      '<content name="title">' +
      escapeXml('<span class="qt0">Asthma</span>') +
      '</content><content name="FullSummary">' +
      escapeXml(summaryHtml) +
      '</content></document></nlmSearchResult>';

    const createDraftDocument = jest.fn(async ({ document }) => ({
      created: true,
      document: {
        id: "6af72b61d3ad613693dcf2b4",
        title: document.title,
        text: document.text,
        status: "draft",
      },
    }));

    const fetchImpl = jest.fn(async () => ({
      status: 200,
      ok: true,
      headers: { get: () => "application/xml" },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from(xml));
          controller.close();
        },
      }),
    }));

    const ingestion = createRagIngestionService({
      fetchImpl,
      documentService: { createDraftDocument },
    });

    const imported = await ingestion.importMedlinePlusSummary({
      trustedAuthContext: { role: "Admin", userId: 1 },
      query: "asthma",
      sourceUrl: "https://medlineplus.gov/asthma.html",
    });

    expect(imported.created).toBe(true);
    const saved = createDraftDocument.mock.calls[0][0].document;
    expect(saved.title).toBe("Asthma");
    expect(saved.text).toContain("Asthma is a chronic lung disease");
    expect(saved.text).not.toMatch(/<[^>]*>/);
  });
});
