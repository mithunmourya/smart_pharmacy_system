
"use strict";

// ======================================================
// PHASE 6 - STEP 3E
// GEMINI MEDICAL EMBEDDINGS UNIT TESTS
//
// Uses a mocked Google Gemini SDK.
// Does not contact Gemini or MongoDB Atlas.
// ======================================================

const {
  createHash,
} = require("node:crypto");

const {
  DEFAULT_EMBEDDING_OPTIONS,
  RagEmbeddingError,
  createRagEmbeddingService,
} = require(
  "../../../ai/rag/rag.embeddings"
);

// ======================================================
// TEST FIXTURES
// ======================================================

const MOCK_API_KEY =
  "mock-embedding-api-key";

const CHUNK_TEXT =
  "This reference discusses general medicine safety " +
  "information, adverse effects, warnings, and the " +
  "importance of consulting qualified healthcare professionals.";

function sha256(text) {
  return createHash("sha256")
    .update(text, "utf8")
    .digest("hex");
}

function validChunk(overrides = {}) {
  return {
    chunkKey: "a".repeat(64),

    title:
      "General medicine safety information",

    content: CHUNK_TEXT,

    contentHash:
      sha256(CHUNK_TEXT),

    language: "en",

    approvalStatus: "pending",

    embeddingStatus: "pending",

    ...overrides,
  };
}

function mockVector() {
  const values =
    Array(768).fill(0);

  values[0] = 3;
  values[1] = 4;

  return values;
}

function createHarness({
  timeoutMs = 5000,
  apiKey = MOCK_API_KEY,
} = {}) {
  const embedContent = jest.fn(
    async () => ({
      embeddings: [
        {
          values: mockVector(),
        },
      ],
    })
  );

  const client = {
    models: {
      embedContent,
    },
  };

  const createClient = jest.fn(
    () => client
  );

  const service =
    createRagEmbeddingService({
      apiKey,
      createClient,
      timeoutMs,
    });

  return {
    service,
    embedContent,
    createClient,
    client,
  };
}

// ======================================================
// TESTS
// ======================================================

describe(
  "Phase 6 - Step 3E - Gemini RAG Embeddings",
  () => {

    test(
      "Service initialization does not call Gemini",
      () => {
        const h = createHarness();

        expect(h.createClient)
          .not.toHaveBeenCalled();

        expect(h.embedContent)
          .not.toHaveBeenCalled();

        expect(
          Object.isFrozen(h.service)
        ).toBe(true);
      }
    );

    test(
      "Configuration matches the approved RAG design",
      () => {
        expect(
          DEFAULT_EMBEDDING_OPTIONS
        ).toMatchObject({
          model:
            "gemini-embedding-001",

          dimensions: 768,

          documentTaskType:
            "RETRIEVAL_DOCUMENT",

          queryTaskType:
            "RETRIEVAL_QUERY",

          maxDocumentChars: 2800,

          maxQueryChars: 500,
        });

        expect(
          Object.isFrozen(
            DEFAULT_EMBEDDING_OPTIONS
          )
        ).toBe(true);
      }
    );

    test(
      "Document embedding uses correct Gemini settings",
      async () => {
        const h = createHarness();

        await h.service.embedDocumentChunk({
          chunk: validChunk(),
        });

        expect(h.createClient)
          .toHaveBeenCalledWith({
            apiKey: MOCK_API_KEY,
          });

        expect(h.embedContent)
          .toHaveBeenCalledTimes(1);

        expect(h.embedContent)
          .toHaveBeenCalledWith({
            model:
              "gemini-embedding-001",

            contents: CHUNK_TEXT,

            config: {
              taskType:
                "RETRIEVAL_DOCUMENT",

              outputDimensionality: 768,

              title:
                "General medicine safety information",

              abortSignal:
                expect.any(AbortSignal),
            },
          });
      }
    );

    test(
      "Document embedding is normalized to unit length",
      async () => {
        const h = createHarness();

        const result =
          await h.service.embedDocumentChunk({
            chunk: validChunk(),
          });

        expect(result)
          .toMatchObject({
            chunkKey:
              "a".repeat(64),

            model:
              "gemini-embedding-001",

            dimensions: 768,

            taskType:
              "RETRIEVAL_DOCUMENT",

            embeddingStatus: "ready",
          });

        expect(result.embedding)
          .toHaveLength(768);

        expect(result.embedding[0])
          .toBeCloseTo(0.6);

        expect(result.embedding[1])
          .toBeCloseTo(0.8);

        expect(
          Math.hypot(
            ...result.embedding
          )
        ).toBeCloseTo(1);
      }
    );

    test(
      "Embedding result is immutable",
      async () => {
        const h = createHarness();

        const result =
          await h.service.embedDocumentChunk({
            chunk: validChunk(),
          });

        expect(Object.isFrozen(result))
          .toBe(true);

        expect(
          Object.isFrozen(
            result.embedding
          )
        ).toBe(true);
      }
    );

    test(
      "Embedding does not modify the original chunk",
      async () => {
        const h = createHarness();

        const chunk =
          validChunk();

        const original = {
          ...chunk,
        };

        await h.service.embedDocumentChunk({
          chunk,
        });

        expect(chunk)
          .toEqual(original);

        expect(chunk)
          .not.toHaveProperty(
            "embedding"
          );

        expect(chunk.approvalStatus)
          .toBe("pending");
      }
    );

    test(
      "Medical query uses RETRIEVAL_QUERY",
      async () => {
        const h = createHarness();

        const result =
          await h.service.embedQuery({
            query:
              "What are common medicine side effects?",
          });

        expect(result)
          .toMatchObject({
            model:
              "gemini-embedding-001",

            dimensions: 768,

            taskType:
              "RETRIEVAL_QUERY",
          });

        const request =
          h.embedContent.mock.calls[0][0];

        expect(request.contents)
          .toBe(
            "What are common medicine side effects?"
          );

        expect(request.config.taskType)
          .toBe(
            "RETRIEVAL_QUERY"
          );

        expect(request.config)
          .not.toHaveProperty("title");

        expect(result.embedding)
          .toHaveLength(768);
      }
    );

    test(
      "Query text is trimmed",
      async () => {
        const h = createHarness();

        await h.service.embedQuery({
          query:
            "  What is paracetamol?  ",
        });

        expect(
          h.embedContent.mock
            .calls[0][0].contents
        ).toBe(
          "What is paracetamol?"
        );
      }
    );

    test(
      "Document and query requests share one SDK client",
      async () => {
        const h = createHarness();

        await h.service.embedDocumentChunk({
          chunk: validChunk(),
        });

        await h.service.embedQuery({
          query:
            "General medicine safety",
        });

        expect(h.createClient)
          .toHaveBeenCalledTimes(1);

        expect(h.embedContent)
          .toHaveBeenCalledTimes(2);
      }
    );

    test.each([
      undefined,
      null,
      "",
      "   ",
      123,
      "a".repeat(501),
      "question\u0000invalid",
    ])(
      "Invalid query %p is rejected",
      async (query) => {
        const h = createHarness();

        await expect(
          h.service.embedQuery({
            query,
          })
        ).rejects.toMatchObject({
          status: 400,

          code:
            "RAG_EMBEDDING_QUERY_INVALID",
        });

        expect(h.embedContent)
          .not.toHaveBeenCalled();
      }
    );

    test.each([
      "approved",
      "revoked",
      "rejected",
      "draft",
    ])(
      "Chunk approval status %s is rejected",
      async (approvalStatus) => {
        const h = createHarness();

        await expect(
          h.service.embedDocumentChunk({
            chunk: validChunk({
              approvalStatus,
            }),
          })
        ).rejects.toMatchObject({
          status: 409,

          code:
            "RAG_EMBEDDING_CHUNK_NOT_PENDING",
        });

        expect(h.embedContent)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "An already embedded chunk cannot be processed again",
      async () => {
        const h = createHarness();

        await expect(
          h.service.embedDocumentChunk({
            chunk: validChunk({
              embeddingStatus: "ready",
            }),
          })
        ).rejects.toMatchObject({
          code:
            "RAG_EMBEDDING_CHUNK_NOT_PENDING",
        });
      }
    );

    test.each([
      {
        chunkKey: "invalid",
      },
      {
        title: "bad",
      },
      {
        content: "",
      },
      {
        content:
          "a".repeat(2801),
      },
      {
        language: "fr",
      },
      {
        contentHash: "invalid",
      },
    ])(
      "Invalid chunk properties are rejected: %p",
      async (overrides) => {
        const h = createHarness();

        await expect(
          h.service.embedDocumentChunk({
            chunk:
              validChunk(overrides),
          })
        ).rejects.toMatchObject({
          code:
            "RAG_EMBEDDING_CHUNK_INVALID",
        });

        expect(h.embedContent)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Modified chunk content is rejected",
      async () => {
        const h = createHarness();

        await expect(
          h.service.embedDocumentChunk({
            chunk: validChunk({
              content:
                CHUNK_TEXT +
                " Changed without review.",
            }),
          })
        ).rejects.toMatchObject({
          status: 409,

          code:
            "RAG_EMBEDDING_CONTENT_MISMATCH",
        });

        expect(h.embedContent)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Gemini response without embeddings is rejected",
      async () => {
        const h = createHarness();

        h.embedContent
          .mockResolvedValueOnce({});

        await expect(
          h.service.embedQuery({
            query: "Medicine warnings",
          })
        ).rejects.toMatchObject({
          status: 502,

          code:
            "RAG_EMBEDDING_RESPONSE_INVALID",
        });
      }
    );

    test(
      "Gemini response with multiple vectors is rejected",
      async () => {
        const h = createHarness();

        h.embedContent
          .mockResolvedValueOnce({
            embeddings: [
              {
                values: mockVector(),
              },
              {
                values: mockVector(),
              },
            ],
          });

        await expect(
          h.service.embedQuery({
            query: "Medicine warnings",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_EMBEDDING_RESPONSE_INVALID",
        });
      }
    );

    test(
      "Wrong vector dimensions are rejected",
      async () => {
        const h = createHarness();

        h.embedContent
          .mockResolvedValueOnce({
            embeddings: [
              {
                values:
                  Array(1536).fill(0.1),
              },
            ],
          });

        await expect(
          h.service.embedQuery({
            query: "Medicine warnings",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_EMBEDDING_RESPONSE_INVALID",
        });
      }
    );

    test.each([
      NaN,
      Infinity,
      -Infinity,
      "0.5",
    ])(
      "Invalid vector value %p is rejected",
      async (badValue) => {
        const h = createHarness();

        const values =
          mockVector();

        values[10] = badValue;

        h.embedContent
          .mockResolvedValueOnce({
            embeddings: [
              { values },
            ],
          });

        await expect(
          h.service.embedQuery({
            query: "Medicine warnings",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_EMBEDDING_RESPONSE_INVALID",
        });
      }
    );

    test(
      "A zero-magnitude embedding is rejected",
      async () => {
        const h = createHarness();

        h.embedContent
          .mockResolvedValueOnce({
            embeddings: [
              {
                values:
                  Array(768).fill(0),
              },
            ],
          });

        await expect(
          h.service.embedQuery({
            query: "Medicine warnings",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_EMBEDDING_RESPONSE_INVALID",
        });
      }
    );

    test(
      "Provider errors are sanitized",
      async () => {
        const h = createHarness();

        h.embedContent
          .mockRejectedValueOnce(
            new Error(
              "PRIVATE_GEMINI_API_KEY_DETAILS"
            )
          );

        await expect(
          h.service.embedQuery({
            query: "Medicine warnings",
          })
        ).rejects.toMatchObject({
          status: 503,

          code:
            "RAG_EMBEDDING_UNAVAILABLE",

          message:
            "Medical embedding service is temporarily unavailable",
        });
      }
    );

    test(
      "Missing API key is rejected before SDK initialization",
      () => {
        expect(() =>
          createRagEmbeddingService({
            apiKey: "",
          })
        ).toThrow(
          RagEmbeddingError
        );

        expect(() =>
          createRagEmbeddingService({
            apiKey: null,
          })
        ).toThrow(
          RagEmbeddingError
        );
      }
    );

    test(
      "Invalid client factory is rejected",
      () => {
        expect(() =>
          createRagEmbeddingService({
            apiKey: MOCK_API_KEY,
            createClient: null,
          })
        ).toThrow(
          "Invalid medical RAG embedding configuration"
        );
      }
    );

    test(
      "Invalid SDK client is reported safely",
      async () => {
        const service =
          createRagEmbeddingService({
            apiKey: MOCK_API_KEY,

            createClient: () => ({
              models: {},
            }),
          });

        await expect(
          service.embedQuery({
            query: "Medicine safety",
          })
        ).rejects.toMatchObject({
          code:
            "RAG_EMBEDDING_UNAVAILABLE",
        });
      }
    );

    test(
      "Already-aborted requests do not call Gemini",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        controller.abort();

        await expect(
          h.service.embedQuery({
            query: "Medicine safety",

            signal:
              controller.signal,
          })
        ).rejects.toMatchObject({
          status: 499,

          code:
            "RAG_EMBEDDING_CANCELLED",
        });

        expect(h.embedContent)
          .not.toHaveBeenCalled();
      }
    );

    test(
      "Cancellation during generation interrupts the request",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        h.embedContent
          .mockImplementationOnce(
            () =>
              new Promise(() => {})
          );

        const pending =
          h.service.embedQuery({
            query: "Medicine safety",

            signal:
              controller.signal,
          });

        controller.abort();

        await expect(
          pending
        ).rejects.toMatchObject({
          code:
            "RAG_EMBEDDING_CANCELLED",
        });
      }
    );

    test(
      "AbortSignal reaches the Google SDK",
      async () => {
        const h = createHarness();

        const controller =
          new AbortController();

        await h.service.embedQuery({
          query: "Medicine safety",

          signal:
            controller.signal,
        });

        const request =
          h.embedContent.mock.calls[0][0];

        expect(
          request.config.abortSignal
        ).toBeInstanceOf(
          AbortSignal
        );

        expect(
          request.config.abortSignal.aborted
        ).toBe(false);
      }
    );

    test(
      "Embedding deadline rejects a stalled provider",
      async () => {
        jest.useFakeTimers();

        try {
          const h = createHarness({
            timeoutMs: 50,
          });

          h.embedContent
            .mockImplementation(
              () =>
                new Promise(() => {})
            );

          const pending =
            h.service.embedQuery({
              query: "Medicine safety",
            });

          const assertion =
            expect(pending)
              .rejects.toMatchObject({
                status: 504,

                code:
                  "RAG_EMBEDDING_TIMEOUT",
              });

          await jest.advanceTimersByTimeAsync(
            60
          );

          await assertion;

        } finally {
          jest.useRealTimers();
        }
      }
    );

    test(
      "Invalid timeout configuration is rejected",
      () => {
        expect(() =>
          createRagEmbeddingService({
            apiKey: MOCK_API_KEY,

            timeoutMs: 0,
          })
        ).toThrow(
          "Invalid medical RAG embedding configuration"
        );
      }
    );

    test(
      "Public exports are stable",
      () => {
        const exported = require(
          "../../../ai/rag/rag.embeddings"
        );

        expect(
          Object.keys(exported).sort()
        ).toEqual([
          "DEFAULT_EMBEDDING_OPTIONS",
          "RagEmbeddingError",
          "createRagEmbeddingService",
        ].sort());
      }
    );

  }
);
