
"use strict";

// ======================================================
// PHASE 6 - MEDLINEPLUS FULL-TOPIC INGESTION TESTS
//
// All provider responses are mocked.
// No real API requests or database writes.
//
// Tests:
// - Full-topic table preservation
// - Backward compatibility with brief records
// - Rejection of invalid source URLs
// - Rejection of mismatched topic URLs
// - Rejection of non-English content
// - Admin authorization
// ======================================================

const {
  createRagIngestionService,
} = require("../../../ai/rag/rag.ingestion");

// IMPORTANT:
// Do not name this constant "URL" because that
// would shadow JavaScript's URL constructor.

const TOPIC_URL =
  "https://medlineplus.gov/highbloodpressure.html";

const ADMIN = Object.freeze({
  role: "Admin",
  userId: 1,
});

// ======================================================
// 1. SYNTHETIC MEDICAL TABLE FIXTURE
// ======================================================

const table = [
  "<table><thead><tr>",
  "<th>Blood Pressure Category</th>",
  "<th>Systolic Blood Pressure</th>",
  "<th></th>",
  "<th>Diastolic Blood Pressure</th>",
  "</tr></thead><tbody>",

  "<tr><td>Normal</td><td>Less than 120</td>" +
    "<td><strong>and</strong></td><td>Less than 80</td></tr>",

  "<tr><td>Elevated</td><td>120 - 129</td>" +
    "<td><strong>and</strong></td><td>Less than 80</td></tr>",

  "<tr><td>High Blood Pressure Stage 1</td>" +
    "<td>130 - 139</td><td><strong>or</strong></td>" +
    "<td>80 - 89</td></tr>",

  "<tr><td>High Blood Pressure Stage 2</td>" +
    "<td>140 or higher</td><td><strong>or</strong></td>" +
    "<td>90 or higher</td></tr>",

  "<tr><td>Hypertensive Crisis</td>" +
    "<td>Higher than 180</td>" +
    "<td><strong>and</strong></td>" +
    "<td>Higher than 120</td></tr>",

  "</tbody></table>",
].join("");

const narrative =
  "<p>Blood pressure measures the force of circulating " +
  "blood on artery walls. This topic provides general " +
  "education on pressure readings and blood pressure checks.</p>";

// ======================================================
// 2. XML FIXTURE BUILDERS
// ======================================================

function xmlEscape(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function topicXml({
  topicUrl = TOPIC_URL,
  language = "English",
} = {}) {
  return (
    `<nlmSearchResult><list>` +
    `<document url="${TOPIC_URL}">` +
    `<content name="healthTopic">` +
    `<health-topic title="High Blood Pressure" ` +
    `url="${topicUrl}" language="${language}">` +
    `<full-summary>` +
    xmlEscape(narrative + table) +
    `</full-summary>` +
    `</health-topic>` +
    `</content>` +
    `</document>` +
    `</list></nlmSearchResult>`
  );
}

function briefXml() {
  return (
    `<nlmSearchResult><list>` +
    `<document url="${TOPIC_URL}">` +
    `<content name="title">High Blood Pressure</content>` +
    `<content name="FullSummary">` +
    xmlEscape(narrative) +
    `</content>` +
    `</document>` +
    `</list></nlmSearchResult>`
  );
}

// ======================================================
// 3. MOCK RESPONSE STREAM
//
// Implements the same getReader interface used by
// rag.ingestion.js without requiring a global
// ReadableStream in the Jest environment.
// ======================================================

function makeMockBody(xml) {
  const bytes = Buffer.from(xml, "utf8");

  return {
    getReader() {
      let emitted = false;

      return {
        async read() {
          if (emitted) {
            return {
              done: true,
              value: undefined,
            };
          }

          emitted = true;

          return {
            done: false,
            value: bytes,
          };
        },

        releaseLock() {},
      };
    },
  };
}

// ======================================================
// 4. SERVICE TEST HARNESS
// ======================================================

function makeService(xml, retrievalType) {
  const requests = [];

  const createDraftDocument = jest.fn(
    async ({ document }) => ({
      created: true,

      document: {
        id: "test",
        status: "draft",
        ...document,
      },
    })
  );

  const fetchImpl = jest.fn(
    async (requestUrl, options) => {

      // Explicit built-in URL constructor.
      // Never shadow it with a string constant.

      requests.push(
        new globalThis.URL(requestUrl)
      );

      expect(options.redirect).toBe("error");
      expect(options.method).toBe("GET");

      return {
        status: 200,
        ok: true,

        headers: {
          get: () => "text/xml; charset=UTF-8",
        },

        body: makeMockBody(xml),
      };
    }
  );

  const service = createRagIngestionService({
    retrievalType,
    fetchImpl,

    documentService: {
      createDraftDocument,
    },
  });

  return {
    requests,
    fetchImpl,
    createDraftDocument,
    service,
  };
}

// ======================================================
// 5. TEST CASES
// ======================================================

describe(
  "MedlinePlus full-topic XML (read-only test fixtures)",
  () => {

    test(
      "full topic mode preserves escaped blood-pressure table rows",
      async () => {
        const h = makeService(
          topicXml(),
          "topic"
        );

        const result =
          await h.service.importMedlinePlusSummary({
            trustedAuthContext: ADMIN,
            query: "high blood pressure",
            sourceUrl: TOPIC_URL,
          });

        expect(result.created).toBe(true);

        expect(h.requests).toHaveLength(1);

        expect(
          h.requests[0].searchParams.get("rettype")
        ).toBe("topic");

        expect(
          h.requests[0].hostname
        ).toBe("wsearch.nlm.nih.gov");

        expect(
          h.createDraftDocument
        ).toHaveBeenCalledTimes(1);

        const saved =
          h.createDraftDocument.mock.calls[0][0]
            .document;

        expect(saved.title).toBe(
          "High Blood Pressure"
        );

        expect(saved.sourceUrl).toBe(TOPIC_URL);

        expect(saved.text).toContain(
          "Normal | Less than 120 | and | Less than 80"
        );

        expect(saved.text).toContain(
          "High Blood Pressure Stage 1 | 130 - 139 | or | 80 - 89"
        );

        expect(saved.text).toContain(
          "Hypertensive Crisis | Higher than 180 | and | Higher than 120"
        );

        expect(saved.text).not.toMatch(
          /<table|<tr|<td|&lt;table/i
        );
      }
    );

    test(
      "default ingestion mode still uses brief records",
      async () => {
        const h = makeService(briefXml());

        await h.service.importMedlinePlusSummary({
          trustedAuthContext: ADMIN,
          query: "high blood pressure",
          sourceUrl: TOPIC_URL,
        });

        expect(
          h.requests[0].searchParams.get("rettype")
        ).toBe("brief");

        expect(
          h.createDraftDocument
        ).toHaveBeenCalledTimes(1);
      }
    );

    test.each([
      {
        topicUrl:
          "https://example.com/highbloodpressure.html",
      },

      {
        topicUrl:
          "https://medlineplus.gov/other.html",
      },

      {
        language: "Spanish",
      },
    ])(
      "rejects a mismatched full-topic record: %p",
      async (overrides) => {
        const h = makeService(
          topicXml(overrides),
          "topic"
        );

        await expect(
          h.service.importMedlinePlusSummary({
            trustedAuthContext: ADMIN,
            query: "high blood pressure",
            sourceUrl: TOPIC_URL,
          })
        ).rejects.toMatchObject({
          code: "RAG_SOURCE_TOPIC_NOT_FOUND",
        });

        expect(
          h.createDraftDocument
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "non-Admin identity cannot trigger provider request",
      async () => {
        const h = makeService(
          topicXml(),
          "topic"
        );

        await expect(
          h.service.importMedlinePlusSummary({
            trustedAuthContext: {
              role: "Customer",
              userId: 2,
            },

            query: "high blood pressure",
            sourceUrl: TOPIC_URL,
          })
        ).rejects.toMatchObject({
          code: "RAG_FORBIDDEN",
        });

        expect(h.requests).toHaveLength(0);

        expect(
          h.createDraftDocument
        ).not.toHaveBeenCalled();
      }
    );

  }
);
