
"use strict";

// ======================================================
// PHASE 6 - STEP 3H.1
// MEDLINEPLUS INGESTION UNIT TESTS
//
// Uses mocked HTTP responses and document storage.
//
// Does not call:
// - Live MedlinePlus API
// - Gemini API
// - MongoDB Atlas
// - MySQL / TiDB
// ======================================================

const {
  INGESTION_OPTIONS,
  RagIngestionError,
  createRagIngestionService,
} = require(
  "../../../ai/rag/rag.ingestion"
);

const {
  RagDocumentError,
} = require(
  "../../../ai/rag/rag.documents"
);

// ======================================================
// 1. AUTHENTICATION FIXTURES
// ======================================================

const ADMIN = Object.freeze({
  userId: 11,
  role: "Admin",
});

const CUSTOMER = Object.freeze({
  userId: 20,
  role: "Customer",
});

const PHARMACIST = Object.freeze({
  userId: 30,
  role: "Pharmacist",
});

// ======================================================
// 2. SAMPLE OFFICIAL MEDLINEPLUS XML
// ======================================================

const ASTHMA_SUMMARY =
  "Asthma is a chronic condition that affects the " +
  "airways in the lungs. It can cause coughing, " +
  "wheezing, chest tightness, and difficulty breathing. " +
  "Medical professionals can help people understand " +
  "symptoms and manage their condition.";

const DIABETES_SUMMARY =
  "Diabetes is a condition that affects how the " +
  "body uses blood sugar. Managing the condition " +
  "can involve nutrition, activity, medicines, " +
  "and regular healthcare visits. Treatment " +
  "decisions should be made with qualified " +
  "healthcare professionals.";

function xmlResponse({
  includeUntrusted = false,
  includeSnippetOnly = false,
} = {}) {
  const asthmaRecord = `
    <document
      rank="0"
      url="https://medlineplus.gov/asthma.html"
    >
      <content name="title">Asthma Information</content>

      <content name="FullSummary">
        <p>
          Asthma is a chronic condition that affects the
          <span>airways in the lungs</span>.
          It can cause coughing, wheezing, chest tightness,
          and difficulty breathing.
        </p>
        <p>
          Medical professionals can help people understand
          symptoms and manage their condition.
        </p>
      </content>
    </document>
  `;

  const diabetesRecord = `
    <document
      rank="1"
      url="https://medlineplus.gov/diabetes.html"
    >
      <content name="title">Diabetes Information</content>

      <content name="FullSummary">
        <p>
          ${DIABETES_SUMMARY}
        </p>
      </content>
    </document>
  `;

  const untrustedRecord = `
    <document
      rank="2"
      url="https://medlineplus.gov.evil.example/asthma.html"
    >
      <content name="title">Untrusted Document</content>

      <content name="FullSummary">
        This content is not from the approved source.
        It must never enter the medical document store.
      </content>
    </document>
  `;

  const snippetRecord = `
    <document
      rank="3"
      url="https://medlineplus.gov/other.html"
    >
      <content name="title">Licensed Article</content>

      <content name="snippet">
        This is a search preview, not an approved
        public-domain health-topic summary.
      </content>
    </document>
  `;

  return `
    <?xml version="1.0" encoding="UTF-8"?>

    <nlmSearchResult>
      <term>asthma</term>

      <list>
        ${asthmaRecord}

        ${diabetesRecord}

        ${
          includeUntrusted
            ? untrustedRecord
            : ""
        }

        ${
          includeSnippetOnly
            ? snippetRecord
            : ""
        }
      </list>
    </nlmSearchResult>
    `.trimStart();;
}

// ======================================================
// 3. MOCK HTTP RESPONSE
// ======================================================

function providerResponse(
  body = xmlResponse(),
  {
    status = 200,
    contentType =
      "application/xml",
  } = {}
) {
  return new Response(
    body,
    {
      status,

      headers: {
        "content-type":
          contentType,
      },
    }
  );
}

// ======================================================
// 4. CREATE MOCK SERVICE
// ======================================================

function createHarness() {
  const fetchImpl =
    jest.fn(async () =>
      providerResponse()
    );

  const createDraftDocument =
    jest.fn(
      async ({ document }) => ({
        created: true,

        document: {
          id:
            "507f1f77bcf86cd799439011",

          title:
            document.title,

          sourceUrl:
            document.sourceUrl,

          status:
            "draft",

          rightsBasis:
            document.rightsBasis,
        },
      })
    );

  const documentService = {
    createDraftDocument,
  };

  const service =
    createRagIngestionService({
      fetchImpl,
      documentService,
    });

  return {
    service,
    fetchImpl,
    createDraftDocument,
    documentService,
  };
}

// ======================================================
// 5. UNIT TESTS
// ======================================================

describe(
  "Phase 6 - Step 3H.1 - MedlinePlus ingestion",
  () => {

    // ==================================================
    // 1. CONSTRUCTION
    // ==================================================

    test(
      "Service is lazy and exposes a frozen interface",
      () => {
        const h = createHarness();

        expect(
          h.fetchImpl
        ).not.toHaveBeenCalled();

        expect(
          h.createDraftDocument
        ).not.toHaveBeenCalled();

        expect(
          Object.isFrozen(
            h.service
          )
        ).toBe(true);

        expect(
          Object.keys(
            h.service
          ).sort()
        ).toEqual([
          "importMedlinePlusSummary",
          "searchMedlinePlusTopics",
        ]);
      }
    );

    // ==================================================
    // 2. SEARCH OFFICIAL MEDICAL TOPICS
    // ==================================================

    test(
      "Admin searches official MedlinePlus topics",
      async () => {
        const h = createHarness();

        const result =
          await h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",
            });

        expect(result.query)
          .toBe("asthma");

        expect(result.total)
          .toBe(2);

        expect(result.topics[0])
          .toMatchObject({
            title:
              "Asthma Information",

            sourceName:
              "MedlinePlus",

            sourceUrl:
              "https://medlineplus.gov/asthma.html",
          });

        expect(
          result.topics[0]
            .summaryLength
        ).toBeGreaterThan(60);

        expect(
          result.topics[0]
            .summaryPreview
        ).toContain(
          "Asthma is a chronic condition"
        );

        expect(
          h.createDraftDocument
        ).not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // 3. OFFICIAL API REQUEST
    // ==================================================

    test(
      "Request is restricted to the official API endpoint",
      async () => {
        const h = createHarness();

        await h.service
          .searchMedlinePlusTopics({
            trustedAuthContext:
              ADMIN,

            query:
              "high blood pressure",

            limit: 3,
          });

        const [
          rawUrl,
          options,
        ] = h.fetchImpl.mock.calls[0];

        const url =
          new URL(rawUrl);

        expect(url.origin)
          .toBe(
            "https://wsearch.nlm.nih.gov"
          );

        expect(url.pathname)
          .toBe(
            "/ws/query"
          );

        expect(
          url.searchParams.get("db")
        ).toBe(
          "healthTopics"
        );

        expect(
          url.searchParams.get("term")
        ).toBe(
          "high blood pressure"
        );

        expect(
          url.searchParams.get("rettype")
        ).toBe("brief");

        expect(
          url.searchParams.get("retmax")
        ).toBe("3");

        expect(options.method)
          .toBe("GET");

        expect(options.redirect)
          .toBe("error");

        expect(options.signal)
          .toBeInstanceOf(
            AbortSignal
          );
      }
    );

    // ==================================================
    // 4. IMPORT AS A DRAFT
    // ==================================================

    test(
      "Admin imports an official summary as a draft",
      async () => {
        const h = createHarness();

        const result =
          await h.service
            .importMedlinePlusSummary({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",

              sourceUrl:
                "https://medlineplus.gov/asthma.html",
            });

        expect(result.created)
          .toBe(true);

        expect(result.sourceType)
          .toBe(
            "medlineplus_health_topic_summary"
          );

        expect(result.document.status)
          .toBe("draft");

        expect(
          h.createDraftDocument
        ).toHaveBeenCalledTimes(1);

        const input =
          h.createDraftDocument
            .mock.calls[0][0];

        expect(
          input.trustedAuthContext
        ).toBe(ADMIN);

        expect(input.document)
          .toMatchObject({
            title:
              "Asthma Information",

            sourceUrl:
              "https://medlineplus.gov/asthma.html",

            language:
              "en",

            rightsBasis:
              "public_domain",

            sourceUpdatedAt:
              null,
          });

        expect(
          input.document.text
        ).toContain(
          "airways in the lungs"
        );

        expect(
          input.document.rightsEvidence
        ).toContain(
          "https://medlineplus.gov/about/using/usingcontent/"
        );
      }
    );

    // ==================================================
    // 5. NO AUTOMATIC APPROVAL OR EMBEDDING
    // ==================================================

    test(
      "Ingestion never automatically approves or embeds documents",
      async () => {
        const h = createHarness();

        await h.service
          .importMedlinePlusSummary({
            trustedAuthContext:
              ADMIN,

            query:
              "diabetes",

            sourceUrl:
              "https://medlineplus.gov/diabetes.html",
          });

        const document =
          h.createDraftDocument
            .mock.calls[0][0]
            .document;

        expect(document)
          .not.toHaveProperty(
            "status"
          );

        expect(document)
          .not.toHaveProperty(
            "embedding"
          );

        expect(document)
          .not.toHaveProperty(
            "approvalStatus"
          );

        expect(document)
          .not.toHaveProperty(
            "publishedChunkSetId"
          );
      }
    );

    // ==================================================
    // 6. SOURCE SELECTION
    // ==================================================

    test(
      "An unlisted topic cannot be imported",
      async () => {
        const h = createHarness();

        await expect(
          h.service
            .importMedlinePlusSummary({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",

              sourceUrl:
                "https://medlineplus.gov/hypertension.html",
            })
        ).rejects.toMatchObject({
          status: 404,

          code:
            "RAG_SOURCE_TOPIC_NOT_FOUND",
        });

        expect(
          h.createDraftDocument
        ).not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // 7. UNTRUSTED SOURCE FILTERING
    // ==================================================

    test(
      "Untrusted result URLs and snippet-only entries are excluded",
      async () => {
        const h = createHarness();

        h.fetchImpl
          .mockResolvedValueOnce(
            providerResponse(
              xmlResponse({
                includeUntrusted: true,
                includeSnippetOnly: true,
              })
            )
          );

        const result =
          await h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",
            });

        expect(result.total)
          .toBe(2);

        expect(
          result.topics.every(
            (topic) =>
              new URL(
                topic.sourceUrl
              ).hostname ===
              "medlineplus.gov"
          )
        ).toBe(true);
      }
    );

    test.each([
      "https://evil.example/asthma.html",

      "http://medlineplus.gov/asthma.html",

      "https://medlineplus.gov.evil.example/asthma.html",

      "https://user:pass@medlineplus.gov/asthma.html",

      "https://medlineplus.gov/",

      "not-a-url",
    ])(
      "Unsafe source URL is rejected: %s",
      async (sourceUrl) => {
        const h = createHarness();

        await expect(
          h.service
            .importMedlinePlusSummary({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",

              sourceUrl,
            })
        ).rejects.toMatchObject({
          status: 400,

          code:
            "RAG_SOURCE_NOT_ALLOWED",
        });

        expect(
          h.fetchImpl
        ).not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // 8. AUTHORIZATION
    // ==================================================

    test.each([
      CUSTOMER,
      PHARMACIST,
    ])(
      "Non-Admin user cannot search or import",
      async (context) => {
        const h = createHarness();

        await expect(
          h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                context,

              query:
                "asthma",
            })
        ).rejects.toMatchObject({
          status: 403,

          code:
            "RAG_FORBIDDEN",
        });

        await expect(
          h.service
            .importMedlinePlusSummary({
              trustedAuthContext:
                context,

              query:
                "asthma",

              sourceUrl:
                "https://medlineplus.gov/asthma.html",
            })
        ).rejects.toMatchObject({
          status: 403,

          code:
            "RAG_FORBIDDEN",
        });

        expect(
          h.fetchImpl
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Missing authentication is rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.service
            .searchMedlinePlusTopics({
              query:
                "asthma",
            })
        ).rejects.toMatchObject({
          status: 401,

          code:
            "RAG_AUTH_REQUIRED",
        });
      }
    );

    // ==================================================
    // 9. QUERY VALIDATION
    // ==================================================

    test.each([
      "",
      "ab",
      "   ",
      null,
      55,
      "x".repeat(101),
      "asthma\u0000invalid",
      "asthma\nother",
    ])(
      "Invalid query is rejected: %p",
      async (query) => {
        const h = createHarness();

        await expect(
          h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query,
            })
        ).rejects.toMatchObject({
          status: 400,

          code:
            "RAG_INGESTION_QUERY_INVALID",
        });

        expect(
          h.fetchImpl
        ).not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // 10. LIMIT VALIDATION
    // ==================================================

    test.each([
      0,
      6,
      -1,
      1.5,
      "5",
      null,
    ])(
      "Invalid search limit is rejected: %p",
      async (limit) => {
        const h = createHarness();

        await expect(
          h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",

              limit,
            })
        ).rejects.toMatchObject({
          status: 400,

          code:
            "RAG_INGESTION_LIMIT_INVALID",
        });
      }
    );

    // ==================================================
    // 11. PROVIDER FAILURES
    // ==================================================

    test(
      "Provider HTTP failures are sanitized",
      async () => {
        const h = createHarness();

        h.fetchImpl
          .mockResolvedValueOnce(
            providerResponse(
              "Unavailable",
              {
                status: 503,
                contentType:
                  "text/plain",
              }
            )
          );

        await expect(
          h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",
            })
        ).rejects.toMatchObject({
          status: 503,

          code:
            "RAG_SOURCE_UNAVAILABLE",
        });
      }
    );

    test(
      "Unexpected non-XML response is rejected",
      async () => {
        const h = createHarness();

        h.fetchImpl
          .mockResolvedValueOnce(
            providerResponse(
              "<html>Unexpected</html>",
              {
                contentType:
                  "text/html",
              }
            )
          );

        await expect(
          h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",
            })
        ).rejects.toMatchObject({
          status: 502,

          code:
            "RAG_SOURCE_RESPONSE_INVALID",
        });
      }
    );

    test(
      "Malformed XML root is rejected",
      async () => {
        const h = createHarness();

        h.fetchImpl
          .mockResolvedValueOnce(
            providerResponse(
              "<unexpected></unexpected>"
            )
          );

        await expect(
          h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",
            })
        ).rejects.toMatchObject({
          status: 502,

          code:
            "RAG_SOURCE_RESPONSE_INVALID",
        });
      }
    );

    test(
      "XML DTD and entity declarations are rejected",
      async () => {
        const h = createHarness();

        h.fetchImpl
          .mockResolvedValueOnce(
            providerResponse(`
              <!DOCTYPE foo [
                <!ENTITY secret SYSTEM "file:///private">
              ]>
              <nlmSearchResult>
                <list></list>
              </nlmSearchResult>
            `)
          );

        await expect(
          h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",
            })
        ).rejects.toMatchObject({
          code:
            "RAG_SOURCE_RESPONSE_INVALID",
        });
      }
    );

    test(
      "Oversized provider response is rejected",
      async () => {
        const h = createHarness();

        h.fetchImpl
          .mockResolvedValueOnce(
            providerResponse(
              "x".repeat(
                INGESTION_OPTIONS
                  .maxResponseBytes + 1
              )
            )
          );

        await expect(
          h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",
            })
        ).rejects.toMatchObject({
          status: 502,

          code:
            "RAG_SOURCE_RESPONSE_TOO_LARGE",
        });
      }
    );

    test(
      "Network errors never expose private provider details",
      async () => {
        const h = createHarness();

        h.fetchImpl
          .mockRejectedValueOnce(
            new Error(
              "PRIVATE_NETWORK_INFORMATION"
            )
          );

        await expect(
          h.service
            .searchMedlinePlusTopics({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",
            })
        ).rejects.toMatchObject({
          status: 503,

          code:
            "RAG_SOURCE_UNAVAILABLE",

          message:
            "Medical reference provider is temporarily unavailable",
        });
      }
    );

    // ==================================================
    // 12. DOCUMENT STORAGE ERRORS
    // ==================================================

    test(
      "A duplicate source with different content preserves the safe conflict",
      async () => {
        const h = createHarness();

        h.createDraftDocument
          .mockRejectedValueOnce(
            new RagDocumentError(
              409,

              "RAG_DOCUMENT_REVISION_CONFLICT",

              "This source already has a different stored version"
            )
          );

        await expect(
          h.service
            .importMedlinePlusSummary({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",

              sourceUrl:
                "https://medlineplus.gov/asthma.html",
            })
        ).rejects.toMatchObject({
          status: 409,

          code:
            "RAG_DOCUMENT_REVISION_CONFLICT",
        });
      }
    );

    test(
      "Unknown storage errors are sanitized",
      async () => {
        const h = createHarness();

        h.createDraftDocument
          .mockRejectedValueOnce(
            new Error(
              "PRIVATE_DATABASE_PASSWORD"
            )
          );

        await expect(
          h.service
            .importMedlinePlusSummary({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",

              sourceUrl:
                "https://medlineplus.gov/asthma.html",
            })
        ).rejects.toMatchObject({
          status: 503,

          code:
            "RAG_INGESTION_STORAGE_UNAVAILABLE",
        });
      }
    );

    // ==================================================
    // 13. IDEMPOTENT DOCUMENT CREATION
    // ==================================================

    test(
      "Existing identical document is reported without creating another",
      async () => {
        const h = createHarness();

        h.createDraftDocument
          .mockResolvedValueOnce({
            created: false,

            document: {
              id:
                "507f1f77bcf86cd799439011",

              status:
                "draft",
            },
          });

        const result =
          await h.service
            .importMedlinePlusSummary({
              trustedAuthContext:
                ADMIN,

              query:
                "asthma",

              sourceUrl:
                "https://medlineplus.gov/asthma.html",
            });

        expect(result.created)
          .toBe(false);

        expect(result.document.status)
          .toBe("draft");
      }
    );

    // ==================================================
    // 14. INVALID SERVICE CONFIGURATION
    // ==================================================

    test(
      "Invalid dependency injection is rejected",
      () => {
        expect(() =>
          createRagIngestionService({
            fetchImpl: null,
          })
        ).toThrow(
          "Invalid medical reference ingestion configuration"
        );

        expect(() =>
          createRagIngestionService({
            documentService: {},
          })
        ).toThrow(
          "Invalid medical reference ingestion configuration"
        );

        expect(() =>
          createRagIngestionService({
            timeoutMs: 0,
          })
        ).toThrow(
          "Invalid medical reference ingestion configuration"
        );
      }
    );

    // ==================================================
    // 15. PUBLIC EXPORTS
    // ==================================================

    test(
      "Expected configuration and exports remain stable",
      () => {
        expect(
          INGESTION_OPTIONS.endpoint
        ).toBe(
          "https://wsearch.nlm.nih.gov/ws/query"
        );

        expect(
          INGESTION_OPTIONS.maxResults
        ).toBe(5);

        expect(
          Object.isFrozen(
            INGESTION_OPTIONS
          )
        ).toBe(true);

        expect(
          RagIngestionError
        ).toBeInstanceOf(
          Function
        );

        expect(
          Object.keys(
            require(
              "../../../ai/rag/rag.ingestion"
            )
          ).sort()
        ).toEqual([
          "INGESTION_OPTIONS",
          "RagIngestionError",
          "createRagIngestionService",
        ]);
      }
    );

  }
);
