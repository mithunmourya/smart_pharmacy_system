
"use strict";

// PHASE 6 - STEP 3C
// Medical RAG document storage unit tests.
// Uses mocked MongoDB collections.
// No live Atlas, Gemini or MySQL connections.

const { ObjectId } = require("mongodb");

const {
  createRagDocumentService,
  RagDocumentError,
} = require(
  "../../../ai/rag/rag.documents"
);

const ADMIN = Object.freeze({
  role: "Admin",
  userId: 11,
});

const CUSTOMER = Object.freeze({
  role: "Customer",
  userId: 15,
});

const TEXT =
  "This is a sample medical reference passage for isolated testing. " +
  "It does not contain actual patient advice or private information.";

function sampleDocument(overrides = {}) {
  return {
    title:
      "Example medical reference for testing",

    sourceUrl:
      "https://medlineplus.gov/medicines.html",

    text: TEXT,

    rightsBasis: "public_domain",

    rightsEvidence:
      "Manually verify the reuse rights of this specific page before approval.",

    sourceUpdatedAt: "2026-10-20",

    ...overrides,
  };
}

function createHarness() {
  const records = new Map();
  const callOrder = [];

  const createIndex = jest.fn(
    async () => "created"
  );

  const findOne = jest.fn(
    async (filter) => {
      if (filter._id) {
        return (
          records.get(
            String(filter._id)
          ) ?? null
        );
      }

      return (
        [...records.values()].find(
          (record) =>
            record.sourceUrl ===
              filter.sourceUrl &&
            record.language ===
              filter.language
        ) ?? null
      );
    }
  );

  const updateOne = jest.fn(
    async (filter, update) => {
      const found =
        await findOne(filter);

      if (found) {
        return {
          matchedCount: 1,
          upsertedCount: 0,
        };
      }

      const saved = {
        _id: new ObjectId(),
        ...update.$setOnInsert,
      };

      records.set(
        String(saved._id),
        saved
      );

      return {
        matchedCount: 0,
        upsertedCount: 1,
        upsertedId: saved._id,
      };
    }
  );

  const findOneAndUpdate = jest.fn(
    async (filter, update) => {
      const saved = records.get(
        String(filter._id)
      );

      if (
        !saved ||
        saved.status !== filter.status
      ) {
        return null;
      }

      if (
        filter.contentHash &&
        saved.contentHash !==
          filter.contentHash
      ) {
        return null;
      }

      Object.assign(
        saved,
        update.$set
      );

      callOrder.push(
        "document-review"
      );

      return { ...saved };
    }
  );

  const find = jest.fn(
    (filter) => {
      let rows = [
        ...records.values(),
      ].filter(
        (record) =>
          record.status === filter.status
      );

      const cursor = {
        sort: jest.fn(
          () => cursor
        ),

        limit: jest.fn(
          (limit) => {
            rows = rows.slice(0, limit);
            return cursor;
          }
        ),

        toArray: jest.fn(
          async () => rows
        ),
      };

      return cursor;
    }
  );

  const chunks = {
    updateMany: jest.fn(
      async () => {
        callOrder.push(
          "revoke-chunks"
        );

        return {
          modifiedCount: 0,
        };
      }
    ),
  };

  const documents = {
    createIndex,
    findOne,
    updateOne,
    findOneAndUpdate,
    find,
  };

  const getCollections = jest.fn(
    async () => ({
      documents,
      chunks,
    })
  );

  const service =
    createRagDocumentService({
      getCollections,

      now: () =>
        new Date(
          "2026-11-12T10:00:00.000Z"
        ),
    });

  function draft(overrides) {
    return service.createDraftDocument({
      trustedAuthContext: ADMIN,
      document:
        sampleDocument(overrides),
    });
  }

  return {
    service,
    documents,
    chunks,
    records,
    callOrder,
    getCollections,
    draft,
  };
}

describe(
  "Phase 6 - Step 3C - Medical reference document storage",
  () => {
    test(
      "Construction does not access a database",
      () => {
        const h = createHarness();

        expect(h.getCollections)
          .not.toHaveBeenCalled();

        expect(
          Object.isFrozen(h.service)
        ).toBe(true);
      }
    );

    test(
      "Admin creates a draft with verified source metadata and content hash",
      async () => {
        const h = createHarness();

        const result =
          await h.draft();

        expect(result.created)
          .toBe(true);

        expect(result.document)
          .toMatchObject({
            sourceName:
              "MedlinePlus",

            status: "draft",
            language: "en",

            publisher:
              "U.S. National Library of Medicine",

            rightsBasis:
              "public_domain",
          });

        expect(
          result.document.contentHash
        ).toMatch(/^[a-f0-9]{64}$/);

        expect(result.document)
          .not.toHaveProperty("text");

        expect(h.records.size)
          .toBe(1);

        expect(
          [...h.records.values()][0].text
        ).toBe(TEXT);

        expect(h.chunks.updateMany)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Creates the unique source and language index only once",
      async () => {
        const h = createHarness();

        await h.draft();
        await h.draft();

        expect(
          h.documents.createIndex
        ).toHaveBeenCalledTimes(2);

        expect(
          h.documents.createIndex
        ).toHaveBeenCalledWith(
          {
            sourceUrl: 1,
            language: 1,
          },
          {
            unique: true,

            name:
              "rag_source_language_unique",
          }
        );
      }
    );

    test(
      "The same source and content is idempotent",
      async () => {
        const h = createHarness();

        const first =
          await h.draft();

        const second =
          await h.draft();

        expect(first.created)
          .toBe(true);

        expect(second.created)
          .toBe(false);

        expect(second.document.id)
          .toBe(first.document.id);

        expect(h.records.size)
          .toBe(1);
      }
    );

    test(
      "Different content at an existing URL requires explicit revision handling",
      async () => {
        const h = createHarness();

        await h.draft();

        await expect(
          h.draft({
            text:
              TEXT + " Another update.",
          })
        ).rejects.toMatchObject({
          status: 409,

          code:
            "RAG_DOCUMENT_REVISION_CONFLICT",
        });
      }
    );

    test.each([
      "http://medlineplus.gov/medicines.html",
      "https://evil.example/medicine",
      "https://medlineplus.gov.evil.example/medicine",
      "https://user:password@medlineplus.gov/medicine",
      "https://medlineplus.gov/",
      "https://constructor/medicine",
      "not-a-url",
    ])(
      "Untrusted reference URL is rejected: %s",
      async (sourceUrl) => {
        const h = createHarness();

        await expect(
          h.draft({ sourceUrl })
        ).rejects.toBeInstanceOf(
          RagDocumentError
        );

        expect(h.getCollections)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "DailyMed is an approved reference host",
      async () => {
        const h = createHarness();

        const result = await h.draft({
          sourceUrl:
            "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=test",

          rightsBasis:
            "permission_granted",

          rightsEvidence:
            "Permission is recorded in the approved internal source registry.",
        });

        expect(
          result.document.sourceName
        ).toBe("DailyMed");
      }
    );

    test.each([
      {
        rightsBasis:
          "copyright_unknown",
      },
      {
        rightsEvidence: "short",
      },
      {
        text: "too short",
      },
      {
        language: "fr",
      },
      {
        sourceUpdatedAt:
          "2026-02-30",
      },
      {
        sourceUpdatedAt:
          "20/10/2026",
      },
    ])(
      "Invalid document metadata is rejected: %p",
      async (overrides) => {
        const h = createHarness();

        await expect(
          h.draft(overrides)
        ).rejects.toMatchObject({
          status: 400,

          code:
            "RAG_DOCUMENT_INVALID",
        });

        expect(h.getCollections)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Pharmacist and Customer cannot create drafts",
      async () => {
        const h = createHarness();

        for (
          const trustedAuthContext of [
            CUSTOMER,
            {
              role: "Pharmacist",
              userId: 4,
            },
          ]
        ) {
          await expect(
            h.service.createDraftDocument({
              trustedAuthContext,

              document:
                sampleDocument(),
            })
          ).rejects.toMatchObject({
            status: 403,
            code: "RAG_FORBIDDEN",
          });
        }

        expect(h.getCollections)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Missing trusted authentication is rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.service.createDraftDocument({
            document:
              sampleDocument(),
          })
        ).rejects.toMatchObject({
          status: 401,

          code:
            "RAG_AUTH_REQUIRED",
        });
      }
    );

    test(
      "Admin may read the draft text; Customer cannot",
      async () => {
        const h = createHarness();

        const { document } =
          await h.draft();

        const record =
          await h.service.getDocument({
            trustedAuthContext: ADMIN,

            documentId: document.id,
          });

        expect(record.text)
          .toBe(TEXT);

        await expect(
          h.service.getDocument({
            trustedAuthContext: CUSTOMER,

            documentId: document.id,
          })
        ).rejects.toMatchObject({
          status: 403,
        });
      }
    );

    test(
      "Listing drafts omits source text",
      async () => {
        const h = createHarness();

        await h.draft();

        const rows =
          await h.service.listDocuments({
            trustedAuthContext: ADMIN,
          });

        expect(rows)
          .toHaveLength(1);

        expect(rows[0])
          .not.toHaveProperty("text");

        expect(h.documents.find)
          .toHaveBeenCalledWith(
            { status: "draft" },

            {
              projection: {
                text: 0,
              },
            }
          );
      }
    );

    test(
      "Invalid list filter and document ID are rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.service.listDocuments({
            trustedAuthContext: ADMIN,
            limit: 51,
          })
        ).rejects.toMatchObject({
          status: 400,
        });

        await expect(
          h.service.getDocument({
            trustedAuthContext: ADMIN,

            documentId: "invalid",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_DOCUMENT_ID_INVALID",
        });
      }
    );

    test(
      "Approval requires explicit rights confirmation",
      async () => {
        const h = createHarness();

        const { document } =
          await h.draft();

        await expect(
          h.service.reviewDocument({
            trustedAuthContext: ADMIN,

            documentId: document.id,

            decision: "approve",

            expectedContentHash:
              document.contentHash,

            reviewNote:
              "The reference content has been carefully reviewed.",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_REVIEW_RIGHTS_REQUIRED",
        });
      }
    );

    test(
      "Admin can approve only the exact reviewed draft",
      async () => {
        const h = createHarness();

        const { document } =
          await h.draft();

        const args = {
          trustedAuthContext: ADMIN,

          documentId: document.id,

          decision: "approve",

          expectedContentHash:
            document.contentHash,

          rightsConfirmed: true,

          reviewNote:
            "Reviewed the medical content, provenance, and reuse rights.",
        };

        const approved =
          await h.service.reviewDocument(
            args
          );

        expect(approved.status)
          .toBe("approved");

        await expect(
          h.service.reviewDocument(args)
        ).rejects.toMatchObject({
          code:
            "RAG_REVIEW_CONFLICT",
        });
      }
    );

    test(
      "A changed content hash cannot be approved",
      async () => {
        const h = createHarness();

        const { document } =
          await h.draft();

        await expect(
          h.service.reviewDocument({
            trustedAuthContext: ADMIN,

            documentId: document.id,

            decision: "approve",

            expectedContentHash:
              "f".repeat(64),

            rightsConfirmed: true,

            reviewNote:
              "This is a sufficiently detailed review note.",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_REVIEW_CONFLICT",
        });
      }
    );

    test(
      "A draft can be rejected and excluded from draft listings",
      async () => {
        const h = createHarness();

        const { document } =
          await h.draft();

        const rejected =
          await h.service.reviewDocument({
            trustedAuthContext: ADMIN,

            documentId: document.id,

            decision: "reject",

            expectedContentHash:
              document.contentHash,

            reviewNote:
              "The reuse permissions are not sufficiently documented.",
          });

        expect(rejected.status)
          .toBe("rejected");

        const drafts =
          await h.service.listDocuments({
            trustedAuthContext: ADMIN,
          });

        expect(drafts)
          .toHaveLength(0);
      }
    );

    test(
      "Revocation marks chunks revoked before the document",
      async () => {
        const h = createHarness();

        const { document } =
          await h.draft();

        await h.service.reviewDocument({
          trustedAuthContext: ADMIN,

          documentId: document.id,

          decision: "approve",

          expectedContentHash:
            document.contentHash,

          rightsConfirmed: true,

          reviewNote:
            "Reviewed references, provenance, and usage permissions.",
        });

        h.callOrder.length = 0;

        const revoked =
          await h.service.revokeDocument({
            trustedAuthContext: ADMIN,

            documentId: document.id,

            reason:
              "The reference was withdrawn or its reuse rights changed.",
          });

        expect(revoked.status)
          .toBe("revoked");

        expect(h.callOrder)
          .toEqual([
            "revoke-chunks",
            "document-review",
          ]);

        expect(h.chunks.updateMany)
          .toHaveBeenCalledWith(
            {
              documentId:
                expect.any(ObjectId),

              approvalStatus:
                "approved",
            },
            {
              $set: {
                approvalStatus:
                  "revoked",

                updatedAt:
                  expect.any(Date),
              },
            }
          );
      }
    );

    test(
      "Revoking a draft or rejected document fails safely",
      async () => {
        const h = createHarness();

        const { document } =
          await h.draft();

        await expect(
          h.service.revokeDocument({
            trustedAuthContext: ADMIN,

            documentId: document.id,

            reason:
              "The document has not been approved for retrieval.",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_REVIEW_CONFLICT",
        });

        expect(h.chunks.updateMany)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Database failures are sanitized",
      async () => {
        const h = createHarness();

        h.documents.createIndex
          .mockRejectedValueOnce(
            new Error(
              "PRIVATE_CONNECTION_PASSWORD"
            )
          );

        await expect(
          h.draft()
        ).rejects.toMatchObject({
          status: 503,

          code:
            "RAG_DOCUMENT_STORAGE_UNAVAILABLE",

          message:
            "Medical reference storage is temporarily unavailable",
        });

        const retry =
          await h.draft();

        expect(retry.created)
          .toBe(true);
      }
    );

    test(
      "Public module exports are stable",
      () => {
        expect(
          Object.keys(
            require(
              "../../../ai/rag/rag.documents"
            )
          ).sort()
        ).toEqual([
          "RagDocumentError",
          "createRagDocumentService",
        ]);
      }
    );
  }
);
