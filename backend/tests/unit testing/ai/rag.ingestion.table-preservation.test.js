"use strict";

// Regression: live MedlinePlus FullSummary may contain actual XML
// element nodes, not just HTML escaped into an XML text node.
// Both formats must preserve health-data table cell boundaries.

const { createRagIngestionService } = require(
  "../../../ai/rag/rag.ingestion"
);

const sourceUrl = "https://medlineplus.gov/highbloodpressure.html";
const admin = Object.freeze({ role: "Admin", userId: 1 });

const tableHtml = [
  "<table><tbody>",
  "<tr><th>Category</th><th>Systolic</th><th>Diastolic</th></tr>",
  "<tr><td>Normal</td><td>Less than 120</td><td>Less than 80</td></tr>",
  "<tr><td>Elevated</td><td>120 - 129</td><td>Less than 80</td></tr>",
  "<tr><td>High Blood Pressure Stage 1</td><td>130 - 139</td><td>80 - 89</td></tr>",
  "<tr><td>High Blood Pressure Stage 2</td><td>140 or higher</td><td>90 or higher</td></tr>",
  "<tr><td>Hypertensive Crisis</td><td>Higher than 180</td><td>Higher than 120</td></tr>",
  "</tbody></table>",
].join("");

const header = `<p>Blood pressure is the force of blood pushing ` +
  `against the walls of arteries. Readings use systolic and diastolic numbers.</p>`;

function escapeXml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function xmlFixture(summary) {
  return '<nlmSearchResult><document url="' + sourceUrl + '">' +
    '<content name="title">High Blood Pressure</content>' +
    '<content name="FullSummary">' + summary + '</content>' +
    '</document></nlmSearchResult>';
}

function buildIngestion(xml) {
  const createDraftDocument = jest.fn(async ({ document }) => ({
    created: true,
    document: { id: "6af740a4d3ad613693dd00d4", status: "draft", ...document },
  }));
  const fetchImpl = jest.fn(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "text/xml; charset=UTF-8" },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(xml));
        controller.close();
      },
    }),
  }));
  return {
    service: createRagIngestionService({
      fetchImpl,
      documentService: { createDraftDocument },
    }),
    createDraftDocument,
  };
}

describe("MedlinePlus ingest - preserve medical tables", () => {
  test.each([
    ["nested XML elements", xmlFixture(header + tableHtml)],
    ["escaped HTML inside XML", xmlFixture(escapeXml(header + tableHtml))],
  ])("preserves table rows and cells from %s", async (_label, xml) => {
    const { service, createDraftDocument } = buildIngestion(xml);
    await service.importMedlinePlusSummary({
      trustedAuthContext: admin,
      query: "high blood pressure",
      sourceUrl,
    });

    const saved = createDraftDocument.mock.calls[0][0].document;
    const tableRows = saved.text.split("\n").filter((line) => line.includes(" | "));

    expect(saved.title).toBe("High Blood Pressure");
    expect(tableRows).toHaveLength(6);
    expect(tableRows).toContain("Normal | Less than 120 | Less than 80");
    expect(tableRows).toContain("High Blood Pressure Stage 1 | 130 - 139 | 80 - 89");
    expect(saved.text).not.toContain("CategorySystolicDiastolic");
    expect(saved.text).not.toMatch(/<table|<tr|<td/i);
  });

  test("draft creation uses sanitized text only", async () => {
    const xml = xmlFixture(
      escapeXml(header + "<p>MedlinePlus has safety information for health education.</p>")
    );
    const { service, createDraftDocument } = buildIngestion(xml);
    await service.importMedlinePlusSummary({
      trustedAuthContext: admin,
      query: "high blood pressure",
      sourceUrl,
    });
    expect(createDraftDocument.mock.calls[0][0].document.text)
      .not.toMatch(/<p>|<\/p>/);
  });
});
