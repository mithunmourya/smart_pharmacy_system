
"use strict";

// ======================================================
// PHASE 6 - STEP 3D
// MEDICAL RAG CHUNKING UNIT TESTS
//
// In-memory tests.
// No MongoDB Atlas connections.
// No Gemini API requests.
// No pharmacy database access.
// ======================================================

const {
  createHash,
} = require("node:crypto");

const {
  ObjectId,
} = require("mongodb");

const {
  DEFAULT_CHUNKING_OPTIONS,
  RagChunkingError,
  createRagChunker,
} = require(
  "../../../ai/rag/rag.chunking"
);

// ======================================================
// 1. TEST DATA
// ======================================================

const DOCUMENT_ID =
  "507f1f77bcf86cd799439011";

const SECOND_ID =
  "507f1f77bcf86cd799439012";

const SHORT_TEXT =
  "This example medical reference describes general medicine safety information " +
  "for tests only. It contains no private patient information.";

const LONG_TEXT =
  Array.from(
    { length: 115 },

    (_, index) =>
      `Section ${index + 1}. This example reference explains medicine labeling, ` +
      "general side effects, warning signs, and when to consult a qualified professional."
  ).join("\n\n");

function sha256(text) {
  return createHash("sha256")
    .update(text, "utf8")
    .digest("hex");
}

// ======================================================
// 2. APPROVED DOCUMENT FIXTURE
// ======================================================

function approvedDocument(
  overrides = {}
) {
  const text =
    overrides.text ?? SHORT_TEXT;

  const normalized = text
    .normalize("NFC")
    .trim()
    .replace(/\r\n?/g, "\n");

  return {
    id: DOCUMENT_ID,

    status: "approved",

    reviewedAt:
      new Date(
        "2026-11-12T00:00:00.000Z"
      ),

    title:
      "Example safety information",

    sourceName:
      "MedlinePlus",

    sourceUrl:
      "https://medlineplus.gov/druginformation.html",

    sourceUpdatedAt:
      "2026-10-20",

    language: "en",

    contentHash:
      sha256(normalized),

    text: normalized,

    ...overrides,
  };
}

// ======================================================
// 3. TEST SUITE
// ======================================================

describe(
  "Phase 6 - Step 3D - Medical reference chunking",
  () => {

    // ==================================================
    // 1. PURE INITIALIZATION
    // ==================================================

    test(
      "Creating the chunker is pure and exposes a frozen API",
      () => {
        const chunker =
          createRagChunker();

        expect(
          Object.keys(chunker)
        ).toEqual([
          "chunkDocument",
        ]);

        expect(
          Object.isFrozen(chunker)
        ).toBe(true);
      }
    );

    // ==================================================
    // 2. SHORT DOCUMENT
    // ==================================================

    test(
      "A short approved reference becomes one staged chunk",
      () => {
        const result =
          createRagChunker()
            .chunkDocument(
              approvedDocument()
            );

        expect(result.chunkCount)
          .toBe(1);

        expect(result.documentId)
          .toBe(DOCUMENT_ID);

        expect(result.documentHash)
          .toBe(
            sha256(SHORT_TEXT)
          );

        expect(result.chunks)
          .toHaveLength(1);

        expect(result.chunks[0])
          .toMatchObject({
            chunkIndex: 0,

            chunkCount: 1,

            content: SHORT_TEXT,

            approvalStatus:
              "pending",

            embeddingStatus:
              "pending",

            language: "en",

            sourceName:
              "MedlinePlus",

            sourceUrl:
              "https://medlineplus.gov/druginformation.html",

            sourceUpdatedAt:
              "2026-10-20",

            charStart: 0,

            charEnd:
              SHORT_TEXT.length,
          });

        expect(
          result.chunks[0].documentId
        ).toBeInstanceOf(ObjectId);

        expect(
          result.chunks[0]
            .documentId
            .toHexString()
        ).toBe(DOCUMENT_ID);

        expect(
          result.chunks[0].contentHash
        ).toBe(
          sha256(SHORT_TEXT)
        );

        expect(
          result.chunks[0].chunkKey
        ).toMatch(
          /^[0-9a-f]{64}$/
        );

        expect(result.chunks[0])
          .not.toHaveProperty(
            "embedding"
          );
      }
    );

    // ==================================================
    // 3. LONG DOCUMENT
    // ==================================================

    test(
      "Long references create bounded, ordered, citation-ready chunks",
      () => {
        expect(LONG_TEXT.length)
          .toBeGreaterThan(7000);

        const result =
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                text: LONG_TEXT,
              })
            );

        expect(result.chunkCount)
          .toBeGreaterThan(2);

        expect(result.chunkCount)
          .toBe(
            result.chunks.length
          );

        for (
          const [index, chunk]
          of result.chunks.entries()
        ) {
          expect(chunk.chunkIndex)
            .toBe(index);

          expect(chunk.chunkCount)
            .toBe(
              result.chunkCount
            );

          expect(
            chunk.content.length
          ).toBeLessThanOrEqual(
            2800
          );

          expect(chunk.content)
            .toBe(
              LONG_TEXT.slice(
                chunk.charStart,
                chunk.charEnd
              )
            );

          expect(chunk.content)
            .toBe(
              chunk.content.trim()
            );

          expect(chunk.contentHash)
            .toBe(
              sha256(
                chunk.content
              )
            );

          expect(chunk.title)
            .toBe(
              "Example safety information"
            );

          expect(chunk.approvalStatus)
            .toBe("pending");

          expect(chunk.embeddingStatus)
            .toBe("pending");

          expect(chunk)
            .not.toHaveProperty(
              "embedding"
            );

          if (index > 0) {
            expect(
              chunk.charStart
            ).toBeGreaterThan(
              result.chunks[
                index - 1
              ].charStart
            );
          }
        }

        expect(
          result.chunks[0].charStart
        ).toBe(0);

        expect(
          result.chunks.at(-1).charEnd
        ).toBe(
          LONG_TEXT.length
        );

        expect(
          result.chunks.some(
            (chunk, index) =>
              index > 0 &&
              chunk.charStart <
                result.chunks[
                  index - 1
                ].charEnd
          )
        ).toBe(true);
      }
    );

    // ==================================================
    // 4. COMPLETE CONTENT COVERAGE
    // ==================================================

    test(
      "Every non-whitespace character is represented in the output",
      () => {
        const result =
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                text: LONG_TEXT,
              })
            );

        const covered =
          new Uint8Array(
            LONG_TEXT.length
          );

        for (
          const chunk of result.chunks
        ) {
          covered.fill(
            1,
            chunk.charStart,
            chunk.charEnd
          );
        }

        for (
          let index = 0;
          index < LONG_TEXT.length;
          index += 1
        ) {
          if (
            !/\s/.test(
              LONG_TEXT[index]
            )
          ) {
            expect(
              covered[index]
            ).toBe(1);
          }
        }
      }
    );

    // ==================================================
    // 5. DETERMINISTIC CHUNK KEYS
    // ==================================================

    test(
      "Chunking is deterministic and produces stable keys",
      () => {
        const chunker =
          createRagChunker();

        const document =
          approvedDocument({
            text: LONG_TEXT,
          });

        const first =
          chunker.chunkDocument(
            document
          );

        const second =
          chunker.chunkDocument(
            document
          );

        expect(
          first.chunks.map(
            (chunk) =>
              chunk.chunkKey
          )
        ).toEqual(
          second.chunks.map(
            (chunk) =>
              chunk.chunkKey
          )
        );

        expect(
          first.chunks.map(
            (chunk) =>
              chunk.content
          )
        ).toEqual(
          second.chunks.map(
            (chunk) =>
              chunk.content
          )
        );
      }
    );

    test(
      "Different source documents receive different chunk keys",
      () => {
        const chunker =
          createRagChunker();

        const first =
          chunker.chunkDocument(
            approvedDocument()
          );

        const second =
          chunker.chunkDocument(
            approvedDocument({
              id: SECOND_ID,
            })
          );

        expect(
          first.chunks[0].chunkKey
        ).not.toBe(
          second.chunks[0].chunkKey
        );
      }
    );

    // ==================================================
    // 6. BSON OBJECT ID COMPATIBILITY
    // ==================================================

    test(
      "BSON ObjectId input is accepted for the source document",
      () => {
        const result =
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                id: undefined,

                _id:
                  new ObjectId(
                    DOCUMENT_ID
                  ),
              })
            );

        expect(result.documentId)
          .toBe(DOCUMENT_ID);
      }
    );

    // ==================================================
    // 7. DAILYMED SOURCE
    // ==================================================

    test(
      "DailyMed approved references retain their provenance",
      () => {
        const result =
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                sourceName:
                  "DailyMed",

                sourceUrl:
                  "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=example",
              })
            );

        expect(
          result.chunks[0]
            .sourceName
        ).toBe("DailyMed");

        expect(
          result.chunks[0]
            .sourceUrl
        ).toContain(
          "dailymed.nlm.nih.gov"
        );
      }
    );

    // ==================================================
    // 8. APPROVAL ENFORCEMENT
    // ==================================================

    test.each([
      "draft",
      "rejected",
      "revoked",
    ])(
      "A %s medical reference cannot be chunked",
      (status) => {
        expect(() =>
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                status,
              })
            )
        ).toThrow(
          RagChunkingError
        );

        try {
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                status,
              })
            );
        } catch (error) {
          expect(error)
            .toMatchObject({
              status: 409,

              code:
                "RAG_DOCUMENT_NOT_APPROVED",
            });
        }
      }
    );

    test(
      "Approval must include a valid review timestamp",
      () => {
        expect(() =>
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                reviewedAt: null,
              })
            )
        ).toThrow(
          RagChunkingError
        );

        expect(() =>
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                reviewedAt:
                  new Date(
                    "invalid"
                  ),
              })
            )
        ).toThrow(
          RagChunkingError
        );
      }
    );

    // ==================================================
    // 9. CONTENT INTEGRITY
    // ==================================================

    test(
      "Changed content cannot be chunked using an old approval hash",
      () => {
        const original =
          approvedDocument();

        expect(() =>
          createRagChunker()
            .chunkDocument({
              ...original,

              text:
                original.text +
                " Changed without review.",
            })
        ).toThrow(
          RagChunkingError
        );

        try {
          createRagChunker()
            .chunkDocument({
              ...original,

              text:
                original.text +
                " Changed.",
            });
        } catch (error) {
          expect(error.code)
            .toBe(
              "RAG_DOCUMENT_CONTENT_MISMATCH"
            );
        }
      }
    );

    // ==================================================
    // 10. INVALID DOCUMENTS
    // ==================================================

    test.each([
      {
        id: "invalid",
      },
      {
        language: "fr",
      },
      {
        title: "bad",
      },
      {
        sourceName:
          "Untrusted",
      },
      {
        sourceUrl:
          "http://medlineplus.gov/druginformation.html",
      },
      {
        sourceUrl:
          "https://medlineplus.gov.evil.example/drug.html",
      },
      {
        sourceUrl:
          "https://evil.example/document",
      },
      {
        text: "short",

        contentHash:
          sha256("short"),
      },
      {
        text:
          "X".repeat(120001),

        contentHash:
          sha256(
            "X".repeat(120001)
          ),
      },
      {
        text: null,
      },
    ])(
      "Invalid document metadata or content is rejected: %p",
      (overrides) => {
        expect(() =>
          createRagChunker()
            .chunkDocument(
              approvedDocument(
                overrides
              )
            )
        ).toThrow(
          RagChunkingError
        );
      }
    );

    // ==================================================
    // 11. INVALID OPTIONS
    // ==================================================

    test.each([
      null,
      [],
      {
        minChars: 100,
      },
      {
        minChars: 2600,
        targetChars: 2200,
      },
      {
        targetChars: 3200,
        maxChars: 2800,
      },
      {
        maxChars: 5000,
      },
      {
        overlapChars: 1400,
      },
      {
        overlapChars: -1,
      },
      {
        maxChunks: 0,
      },
      {
        maxChunks: 201,
      },
    ])(
      "Invalid chunker options are rejected: %p",
      (options) => {
        expect(() =>
          createRagChunker(
            options
          )
        ).toThrow(
          "Invalid medical RAG chunking configuration"
        );
      }
    );

    // ==================================================
    // 12. MAXIMUM CHUNK LIMIT
    // ==================================================

    test(
      "Custom options are honored and enforce the maximum chunk count",
      () => {
        const chunker =
          createRagChunker({
            minChars: 800,
            targetChars: 1000,
            maxChars: 1400,
            overlapChars: 140,
            maxChunks: 1,
          });

        expect(() =>
          chunker.chunkDocument(
            approvedDocument({
              text: LONG_TEXT,
            })
          )
        ).toThrow(
          RagChunkingError
        );

        try {
          chunker.chunkDocument(
            approvedDocument({
              text: LONG_TEXT,
            })
          );
        } catch (error) {
          expect(error.code)
            .toBe(
              "RAG_CHUNK_LIMIT_EXCEEDED"
            );
        }
      }
    );

    // ==================================================
    // 13. VERY LONG WORDS
    // ==================================================

    test(
      "A long uninterrupted string does not exceed the maximum chunk size",
      () => {
        const text =
          "X".repeat(6200);

        const result =
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                text,
              })
            );

        expect(result.chunkCount)
          .toBeGreaterThan(1);

        expect(
          result.chunks.every(
            (chunk) =>
              chunk.content.length <=
              2800
          )
        ).toBe(true);

        expect(
          result.chunks[0].charStart
        ).toBe(0);

        expect(
          result.chunks.at(-1)
            .charEnd
        ).toBe(
          text.length
        );
      }
    );

    // ==================================================
    // 14. UNICODE SAFETY
    // ==================================================

    test(
      "Emoji surrogate pairs are not broken at chunk boundaries",
      () => {
        const text =
          "a".repeat(2799) +
          "💊" +
          "b".repeat(900);

        const result =
          createRagChunker()
            .chunkDocument(
              approvedDocument({
                text,
              })
            );

        for (
          const chunk of result.chunks
        ) {
          expect(
            chunk.content
          ).not.toContain(
            "\ufffd"
          );

          expect(chunk.content)
            .toBe(
              text.slice(
                chunk.charStart,
                chunk.charEnd
              )
            );

          expect(
            chunk.content.length
          ).toBeLessThanOrEqual(
            2800
          );
        }

        expect(
          result.chunks[0].charEnd
        ).toBe(2799);
      }
    );

    // ==================================================
    // 15. IMMUTABILITY
    // ==================================================

    test(
      "Returned results and default settings are immutable",
      () => {
        const result =
          createRagChunker()
            .chunkDocument(
              approvedDocument()
            );

        expect(
          Object.isFrozen(
            DEFAULT_CHUNKING_OPTIONS
          )
        ).toBe(true);

        expect(
          Object.isFrozen(result)
        ).toBe(true);

        expect(
          Object.isFrozen(
            result.chunks
          )
        ).toBe(true);

        expect(
          Object.isFrozen(
            result.chunks[0]
          )
        ).toBe(true);
      }
    );

    // ==================================================
    // 16. PUBLIC EXPORTS
    // ==================================================

    test(
      "Public exports remain explicit",
      () => {
        const exported = require(
          "../../../ai/rag/rag.chunking"
        );

        expect(
          Object.keys(exported).sort()
        ).toEqual([
          "DEFAULT_CHUNKING_OPTIONS",
          "RagChunkingError",
          "createRagChunker",
        ].sort());
      }
    );

  }
);
