
"use strict";

// Phase 6 - Step 3H.2: DailyMed ingestion unit tests.
// Mocked HTTP/document storage.
// No live API, Atlas or Gemini usage.

const {
  DAILYMED_OPTIONS,
  ALLOWED_SECTION_CODES,
  RagDailyMedError,
  createRagDailyMedIngestionService,
} = require(
  "../../../ai/rag/rag.dailymed"
);

const {
  RagDocumentError,
} = require(
  "../../../ai/rag/rag.documents"
);

const ADMIN = Object.freeze({
  userId: 11,
  role: "Admin",
});

const CUSTOMER = Object.freeze({
  userId: 21,
  role: "Customer",
});

const SET_ID =
  "1efe378e-fee1-4ae9-8ea5-0fe2265fe2d8";

const SOURCE_URL =
  "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm" +
  `?setid=${SET_ID}`;

const RIGHTS =
  "Written reuse permission from the label's rights holder, " +
  "approval record REF-123, covering ingestion and vector search.";

const WARNINGS =
  "Clinical warnings and precautions for this fictional test label. " +
  "Patients should consult qualified professionals before using any medicine.";

const REACTIONS =
  "Reported reactions for fictional test purposes include examples " +
  "that must never be treated as medical advice without reviewing the source label.";

function labelXml({
  setId = SET_ID,
  labelCode = "34391-3",
  includeSections = true,
  documentDate = "20261020",
  namespace = "urn:hl7-org:v3",
} = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<document xmlns="${namespace}">
  <id root="857e8790-8dd5-47a6-bc89-f1c9d39a2dc2"/>
  <code code="${labelCode}" displayName="HUMAN PRESCRIPTION DRUG LABEL" />
  <title>Fictional Sample Drug Label</title>
  <effectiveTime value="${documentDate}"/>
  <setId root="${setId}"/>
  <component><structuredBody>
    ${
      includeSections
        ? `
    <component><section>
      <code code="43685-7" />
      <title>Warnings</title>
      <text><paragraph>${WARNINGS}</paragraph></text>
    </section></component>
    <component><section>
      <code code="34084-4" />
      <title>Adverse Reactions</title>
      <text><paragraph>${REACTIONS}</paragraph></text>
    </section></component>
    <component><section>
      <code code="99999-1" />
      <text>
        <paragraph>Unapproved marketing content must not be imported.</paragraph>
      </text>
    </section></component>`
        : ""
    }
  </structuredBody></component>
</document>`;
}

function xmlResponse(
  body = labelXml(),
  options = {}
) {
  return new Response(body, {
    status:
      options.status ?? 200,

    headers: {
      "content-type":
        options.contentType ??
        "application/xml",
    },
  });
}

function harness() {
  const fetchImpl =
    jest.fn(
      async () =>
        xmlResponse()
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

          rightsBasis:
            document.rightsBasis,

          status:
            "draft",
        },
      })
    );

  const service =
    createRagDailyMedIngestionService({
      fetchImpl,

      documentService: {
        createDraftDocument,
      },
    });

  const preview = (
    overrides = {}
  ) =>
    service.previewDailyMedLabel({
      trustedAuthContext:
        ADMIN,

      setId:
        SET_ID,

      ...overrides,
    });

  const ingest = (
    overrides = {}
  ) =>
    service.importDailyMedLabel({
      trustedAuthContext:
        ADMIN,

      setId:
        SET_ID,

      rightsConfirmed:
        true,

      rightsEvidence:
        RIGHTS,

      ...overrides,
    });

  return {
    fetchImpl,
    createDraftDocument,
    service,
    preview,
    ingest,
  };
}

describe(
  "Phase 6 - Step 3H.2 - DailyMed controlled ingestion",
  () => {

    test(
      "Construction is lazy and interface is immutable",
      () => {
        const h = harness();

        expect(
          h.fetchImpl
        ).not.toHaveBeenCalled();

        expect(
          h.createDraftDocument
        ).not.toHaveBeenCalled();

        expect(
          Object.isFrozen(h.service)
        ).toBe(true);
      }
    );

    test(
      "Admin previews a human prescription label and its clinical sections",
      async () => {
        const h = harness();

        const result =
          await h.preview();

        expect(result)
          .toMatchObject({
            setId:
              SET_ID,

            labelType:
              "human_prescription",

            title:
              "Fictional Sample Drug Label",

            sourceName:
              "DailyMed",

            sourceUrl:
              SOURCE_URL,

            sourceUpdatedAt:
              "2026-10-20",

            rightsStatus:
              "manual_permission_review_required",
          });

        expect(
          result.sections.map(
            (section) =>
              section.heading
          )
        ).toEqual([
          "Warnings and Precautions",
          "Adverse Reactions",
        ]);

        expect(
          result.sections[0].preview
        ).toContain(
          "Clinical warnings"
        );

        expect(
          result.documentLength
        ).toBeGreaterThan(120);

        expect(result)
          .not.toHaveProperty("text");

        expect(
          h.createDraftDocument
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Requests are fixed to the official DailyMed v2 XML endpoint",
      async () => {
        const h = harness();

        await h.preview();

        const [
          url,
          opts,
        ] = h.fetchImpl.mock.calls[0];

        expect(url)
          .toBe(
            `${DAILYMED_OPTIONS.apiBase}/${SET_ID}.xml`
          );

        expect(opts)
          .toMatchObject({
            method: "GET",
            redirect: "error",
          });

        expect(opts.signal)
          .toBeInstanceOf(
            AbortSignal
          );

        expect(opts.headers.Accept)
          .toBe(
            "application/xml"
          );
      }
    );

    test(
      "Admin imports label as draft with explicit permission evidence",
      async () => {
        const h = harness();

        const result =
          await h.ingest();

        expect(result)
          .toMatchObject({
            created: true,

            setId:
              SET_ID,

            sourceType:
              "dailymed_human_drug_spl",

            labelType:
              "human_prescription",

            document: {
              status: "draft",
            },
          });

        expect(
          h.createDraftDocument
        ).toHaveBeenCalledTimes(1);

        const arg =
          h.createDraftDocument
            .mock.calls[0][0];

        expect(
          arg.trustedAuthContext
        ).toBe(ADMIN);

        expect(
          arg.document
        ).toMatchObject({
          title:
            "Fictional Sample Drug Label",

          sourceUrl:
            SOURCE_URL,

          sourceUpdatedAt:
            "2026-10-20",

          language:
            "en",

          rightsBasis:
            "permission_granted",

          rightsEvidence:
            RIGHTS,
        });

        expect(arg.document.text)
          .toContain(
            WARNINGS
          );

        expect(arg.document.text)
          .toContain(
            REACTIONS
          );

        expect(arg.document.text)
          .not.toContain(
            "Unapproved marketing content"
          );

        expect(arg.document)
          .not.toHaveProperty(
            "status"
          );

        expect(arg.document)
          .not.toHaveProperty(
            "embedding"
          );

        expect(arg.document)
          .not.toHaveProperty(
            "publishedChunkSetId"
          );
      }
    );

    test(
      "Human OTC label is accepted",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              labelXml({
                labelCode:
                  "34390-5",
              })
            )
          );

        expect(
          (
            await h.preview()
          ).labelType
        ).toBe("human_otc");
      }
    );

    test.each([
      "123",
      "../other",
      "http://evil.example",
      "",
      null,
      SET_ID + ".xml",
    ])(
      "Invalid Set ID %p is rejected before network access",
      async (setId) => {
        const h = harness();

        await expect(
          h.preview({ setId })
        ).rejects.toMatchObject({
          status: 400,

          code:
            "RAG_DAILYMED_SETID_INVALID",
        });

        expect(
          h.fetchImpl
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Set ID comparison is case-insensitive and requests are normalized",
      async () => {
        const h = harness();

        await h.preview({
          setId:
            SET_ID.toUpperCase(),
        });

        expect(
          h.fetchImpl.mock.calls[0][0]
        ).toContain(
          `${SET_ID}.xml`
        );
      }
    );

    test.each([
      undefined,
      CUSTOMER,
      {
        userId: 4,
        role: "Pharmacist",
      },
    ])(
      "Unauthorized user %p is blocked before network access",
      async (trustedAuthContext) => {
        const h = harness();

        await expect(
          h.preview({
            trustedAuthContext,
          })
        ).rejects.toBeInstanceOf(
          RagDailyMedError
        );

        await expect(
          h.ingest({
            trustedAuthContext,
          })
        ).rejects.toBeInstanceOf(
          RagDailyMedError
        );

        expect(
          h.fetchImpl
        ).not.toHaveBeenCalled();
      }
    );

    test.each([
      {
        rightsConfirmed:
          false,
      },
      {
        rightsEvidence:
          "not documented",
      },
      {
        rightsEvidence:
          null,
      },
    ])(
      "Missing or unsupported rights evidence prevents ingestion: %p",
      async (values) => {
        const h = harness();

        await expect(
          h.ingest(values)
        ).rejects.toMatchObject({
          status: 400,

          code:
            "RAG_DAILYMED_RIGHTS_REQUIRED",
        });

        expect(
          h.fetchImpl
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "Label Set ID must match the requested identifier",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              labelXml({
                setId:
                  "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
              })
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          status: 502,

          code:
            "RAG_DAILYMED_SETID_MISMATCH",
        });
      }
    );

    test.each([
      "77647-6",
      "75031-1",
      "99999-1",
    ])(
      "Non-human or unknown label type %s is rejected",
      async (labelCode) => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              labelXml({
                labelCode,
              })
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          status: 422,

          code:
            "RAG_DAILYMED_LABEL_UNSUPPORTED",
        });
      }
    );

    test(
      "Document without supported clinical sections is rejected",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              labelXml({
                includeSections:
                  false,
              })
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          status: 422,

          code:
            "RAG_DAILYMED_NO_SECTIONS",
        });
      }
    );

    test.each([
      "20260230",
      "20261301",
      "bad-date",
    ])(
      "Invalid effective date %s is rejected",
      async (documentDate) => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              labelXml({
                documentDate,
              })
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          status: 502,

          code:
            "RAG_DAILYMED_XML_INVALID",
        });
      }
    );

    test(
      "Unexpected XML namespace is rejected",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              labelXml({
                namespace:
                  "urn:unknown",
              })
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          code:
            "RAG_DAILYMED_XML_INVALID",
        });
      }
    );

    test(
      "DTD and external entity declarations are rejected",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              '<!DOCTYPE document [<!ENTITY foo SYSTEM "file:///private">]>' +
              labelXml()
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          code:
            "RAG_DAILYMED_XML_INVALID",
        });
      }
    );

    test(
      "Non-XML content type is rejected",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              "<html></html>",
              {
                contentType:
                  "text/html",
              }
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          code:
            "RAG_DAILYMED_XML_INVALID",
        });
      }
    );

    test(
      "HTTP 404 is a safe not-found response",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              "Not found",
              {
                status: 404,
              }
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          status: 404,

          code:
            "RAG_DAILYMED_NOT_FOUND",
        });
      }
    );

    test(
      "HTTP provider failure is sanitized",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              "Down",
              {
                status: 503,
              }
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          status: 503,

          code:
            "RAG_DAILYMED_UNAVAILABLE",
        });
      }
    );

    test(
      "Oversized XML response is rejected",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockResolvedValueOnce(
            xmlResponse(
              "x".repeat(
                DAILYMED_OPTIONS.maxResponseBytes + 1
              )
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          status: 502,

          code:
            "RAG_DAILYMED_RESPONSE_TOO_LARGE",
        });
      }
    );

    test(
      "Network errors do not expose private messages",
      async () => {
        const h = harness();

        h.fetchImpl
          .mockRejectedValueOnce(
            new Error(
              "SECRET_ATLAS_PASSWORD"
            )
          );

        await expect(
          h.preview()
        ).rejects.toMatchObject({
          status: 503,

          code:
            "RAG_DAILYMED_UNAVAILABLE",

          message:
            "DailyMed label service is temporarily unavailable",
        });
      }
    );

    test(
      "Document source revision conflict remains a 409",
      async () => {
        const h = harness();

        h.createDraftDocument
          .mockRejectedValueOnce(
            new RagDocumentError(
              409,

              "RAG_DOCUMENT_REVISION_CONFLICT",

              "Source revision conflict"
            )
          );

        await expect(
          h.ingest()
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
        const h = harness();

        h.createDraftDocument
          .mockRejectedValueOnce(
            new Error(
              "DATABASE_SECRET"
            )
          );

        await expect(
          h.ingest()
        ).rejects.toMatchObject({
          status: 503,

          code:
            "RAG_DAILYMED_STORAGE_UNAVAILABLE",
        });
      }
    );

    test(
      "Duplicate import reports created false without auto-approval",
      async () => {
        const h = harness();

        h.createDraftDocument
          .mockResolvedValueOnce({
            created:
              false,

            document: {
              id:
                "507f1f77bcf86cd799439011",

              status:
                "draft",
            },
          });

        const result =
          await h.ingest();

        expect(result.created)
          .toBe(false);

        expect(
          result.document.status
        ).toBe("draft");
      }
    );

    test(
      "Invalid service dependencies are rejected",
      () => {
        expect(() =>
          createRagDailyMedIngestionService({
            fetchImpl: null,
          })
        ).toThrow(
          "Invalid DailyMed ingestion service configuration"
        );

        expect(() =>
          createRagDailyMedIngestionService({
            documentService: {},
          })
        ).toThrow(
          "Invalid DailyMed ingestion service configuration"
        );

        expect(() =>
          createRagDailyMedIngestionService({
            timeoutMs: 0,
          })
        ).toThrow(
          "Invalid DailyMed ingestion service configuration"
        );
      }
    );

    test(
      "Public exports match the approved design",
      () => {
        expect(
          DAILYMED_OPTIONS.apiBase
        ).toBe(
          "https://dailymed.nlm.nih.gov/dailymed/services/v2/spls"
        );

        expect(
          ALLOWED_SECTION_CODES[
            "43685-7"
          ]
        ).toBe(
          "Warnings and Precautions"
        );

        expect(
          Object.isFrozen(
            DAILYMED_OPTIONS
          )
        ).toBe(true);

        expect(
          Object.isFrozen(
            ALLOWED_SECTION_CODES
          )
        ).toBe(true);

        expect(
          Object.keys(
            require(
              "../../../ai/rag/rag.dailymed"
            )
          ).sort()
        ).toEqual([
          "DAILYMED_OPTIONS",
          "ALLOWED_SECTION_CODES",
          "RagDailyMedError",
          "createRagDailyMedIngestionService",
        ].sort());
      }
    );

  }
);
