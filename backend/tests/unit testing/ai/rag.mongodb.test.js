
"use strict";

// ======================================================
// PHASE 6 - STEP 3B.1
// MEDICAL RAG MONGODB CONNECTION UNIT TESTS
//
// Tests:
// - Lazy Atlas connection
// - Connection reuse
// - Concurrent connection handling
// - RAG collection access
// - Vector Search index verification
// - Index configuration mismatch detection
// - Safe database errors
// - Connection cleanup and recovery
//
// No live MongoDB or Gemini connections.
// ======================================================

const {
  RagMongoError,
  createRagMongoConnection,
} = require(
  "../../../ai/rag/rag.mongodb"
);

const {
  loadRagConfig,
} = require(
  "../../../ai/rag/rag.config"
);

// ======================================================
// 1. CONFIGURATION FIXTURE
// ======================================================

function makeConfig() {
  return loadRagConfig({
    RAG_MONGODB_URI:
      "mongodb+srv://test_user:test_password@" +
      "example.mongodb.net/smart_pharmacy_ai",

    RAG_MONGODB_DB:
      "smart_pharmacy_ai",
  });
}

// ======================================================
// 2. VECTOR INDEX FIXTURE
// ======================================================

function makeIndex() {
  return {
    name: "medical_rag_vector_index",

    type: "vectorSearch",

    status: "READY",

    queryable: true,

    latestDefinition: {
      fields: [
        {
          type: "vector",
          path: "embedding",
          numDimensions: 768,
          similarity: "cosine",
        },
        {
          type: "filter",
          path: "approvalStatus",
        },
        {
          type: "filter",
          path: "language",
        },
      ],
    },
  };
}

// ======================================================
// 3. MOCK MONGODB HARNESS
// ======================================================

function createHarness() {
  const config = makeConfig();

  const clients = [];

  const connectImpl =
    jest.fn(async () => undefined);

  const closeImpl =
    jest.fn(async () => undefined);

  const command =
    jest.fn(async () => ({ ok: 1 }));

  const indexToArray =
    jest.fn(async () => [makeIndex()]);

  const listSearchIndexes = jest.fn(
    () => ({
      toArray: indexToArray,
    })
  );

  const documents = {
    collectionName: "rag_documents",
  };

  const chunks = {
    collectionName: "rag_chunks",
    listSearchIndexes,
  };

  const collection = jest.fn(
    (name) => {
      if (name === "rag_documents") {
        return documents;
      }

      if (name === "rag_chunks") {
        return chunks;
      }

      throw new Error(
        "Unexpected collection"
      );
    }
  );

  const database = {
    command,
    collection,
  };

  class MockMongoClient {
    constructor(uri, options) {
      this.uri = uri;
      this.options = options;

      this.connect = jest.fn(
        (...args) => connectImpl(...args)
      );

      this.db = jest.fn(
        () => database
      );

      this.close = jest.fn(
        (...args) => closeImpl(...args)
      );

      clients.push(this);
    }
  }

  const connection =
    createRagMongoConnection({
      config,
      MongoClientClass:
        MockMongoClient,
    });

  return {
    config,
    clients,
    connection,

    connectImpl,
    closeImpl,

    command,
    collection,
    database,

    documents,
    chunks,

    listSearchIndexes,
    indexToArray,
  };
}

// ======================================================
// 4. UNIT TESTS
// ======================================================

describe(
  "Phase 6 - Medical RAG MongoDB Connection",
  () => {

    // ==================================================
    // LAZY INITIALIZATION
    // ==================================================

    test(
      "Creating the connection does not connect immediately",
      () => {
        const h = createHarness();

        expect(h.clients)
          .toHaveLength(0);

        expect(h.connectImpl)
          .not.toHaveBeenCalled();

        expect(h.command)
          .not.toHaveBeenCalled();
      }
    );

    // ==================================================
    // ATLAS CONNECTION
    // ==================================================

    test(
      "Connects and verifies Atlas using ping",
      async () => {
        const h = createHarness();

        const database =
          await h.connection.connect();

        expect(database)
          .toBe(h.database);

        expect(h.clients)
          .toHaveLength(1);

        expect(
          h.clients[0].connect
        ).toHaveBeenCalledTimes(1);

        expect(
          h.clients[0].db
        ).toHaveBeenCalledWith(
          "smart_pharmacy_ai"
        );

        expect(h.command)
          .toHaveBeenCalledWith({
            ping: 1,
          });
      }
    );

    test(
      "Uses separate RAG URI and IPv4 configuration",
      async () => {
        const h = createHarness();

        await h.connection.connect();

        expect(h.clients[0].uri)
          .toBe(h.config.mongo.uri);

        expect(h.clients[0].options)
          .toEqual({
            family: 4,

            autoSelectFamily: false,

            serverSelectionTimeoutMS:
              15000,
          });
      }
    );

    test(
      "Repeated connections reuse the same database",
      async () => {
        const h = createHarness();

        const first =
          await h.connection.connect();

        const second =
          await h.connection.connect();

        expect(first).toBe(second);

        expect(h.clients)
          .toHaveLength(1);

        expect(h.connectImpl)
          .toHaveBeenCalledTimes(1);

        expect(h.command)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Concurrent requests share one connection attempt",
      async () => {
        const h = createHarness();

        let finishConnect;

        h.connectImpl
          .mockImplementationOnce(
            () =>
              new Promise(
                (resolve) => {
                  finishConnect =
                    resolve;
                }
              )
          );

        const first =
          h.connection.connect();

        const second =
          h.connection.connect();

        expect(h.clients)
          .toHaveLength(1);

        finishConnect();

        const results =
          await Promise.all([
            first,
            second,
          ]);

        expect(results[0])
          .toBe(h.database);

        expect(results[1])
          .toBe(h.database);

        expect(h.connectImpl)
          .toHaveBeenCalledTimes(1);
      }
    );

    // ==================================================
    // RAG COLLECTIONS
    // ==================================================

    test(
      "Returns the approved document and chunk collections",
      async () => {
        const h = createHarness();

        const collections =
          await h.connection
            .getCollections();

        expect(collections.documents)
          .toBe(h.documents);

        expect(collections.chunks)
          .toBe(h.chunks);

        expect(h.collection)
          .toHaveBeenCalledWith(
            "rag_documents"
          );

        expect(h.collection)
          .toHaveBeenCalledWith(
            "rag_chunks"
          );
      }
    );

    test(
      "Returned collection object is frozen",
      async () => {
        const h = createHarness();

        const collections =
          await h.connection
            .getCollections();

        expect(
          Object.isFrozen(collections)
        ).toBe(true);
      }
    );

    test(
      "Collection handles use the existing connection",
      async () => {
        const h = createHarness();

        await h.connection
          .getCollections();

        await h.connection
          .getCollections();

        expect(h.connectImpl)
          .toHaveBeenCalledTimes(1);

        expect(h.clients)
          .toHaveLength(1);
      }
    );

    // ==================================================
    // VECTOR SEARCH INDEX
    // ==================================================

    test(
      "Verifies the READY Vector Search index",
      async () => {
        const h = createHarness();

        const result =
          await h.connection
            .verifyVectorIndex();

        expect(result).toEqual({
          connected: true,

          database:
            "smart_pharmacy_ai",

          collection:
            "rag_chunks",

          indexName:
            "medical_rag_vector_index",

          status: "READY",

          queryable: true,

          dimensions: 768,
        });
      }
    );

    test(
      "Queries only the configured Vector Search index",
      async () => {
        const h = createHarness();

        await h.connection
          .verifyVectorIndex();

        expect(
          h.listSearchIndexes
        ).toHaveBeenCalledWith(
          "medical_rag_vector_index"
        );

        expect(h.indexToArray)
          .toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Index verification result is immutable",
      async () => {
        const h = createHarness();

        const result =
          await h.connection
            .verifyVectorIndex();

        expect(
          Object.isFrozen(result)
        ).toBe(true);
      }
    );

    // ==================================================
    // INDEX AVAILABILITY
    // ==================================================

    test(
      "Missing Vector Search index is rejected",
      async () => {
        const h = createHarness();

        h.indexToArray
          .mockResolvedValueOnce([]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_NOT_READY",
        });
      }
    );

    test(
      "Unexpected index name is rejected",
      async () => {
        const h = createHarness();

        const index = makeIndex();

        index.name =
          "another_index";

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_NOT_READY",
        });
      }
    );

    test.each([
      "PENDING",
      "BUILDING",
      "FAILED",
    ])(
      "Index status %s is rejected",
      async (status) => {
        const h = createHarness();

        const index = makeIndex();

        index.status = status;

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_NOT_READY",
        });
      }
    );

    test(
      "Non-queryable index is rejected",
      async () => {
        const h = createHarness();

        const index = makeIndex();

        index.queryable = false;

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_NOT_READY",
        });
      }
    );

    test(
      "An ordinary search index cannot replace Vector Search",
      async () => {
        const h = createHarness();

        const index = makeIndex();

        index.type = "search";

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_NOT_READY",
        });
      }
    );

    // ==================================================
    // INDEX CONFIGURATION
    // ==================================================

    test(
      "Incorrect embedding dimensions are rejected",
      async () => {
        const h = createHarness();

        const index = makeIndex();

        index.latestDefinition
          .fields[0]
          .numDimensions = 1536;

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_MISMATCH",
        });
      }
    );

    test(
      "Incorrect vector similarity is rejected",
      async () => {
        const h = createHarness();

        const index = makeIndex();

        index.latestDefinition
          .fields[0]
          .similarity = "euclidean";

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_MISMATCH",
        });
      }
    );

    test(
      "Missing embedding vector field is rejected",
      async () => {
        const h = createHarness();

        const index = makeIndex();

        index.latestDefinition
          .fields[0]
          .path = "wrong_field";

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_MISMATCH",
        });
      }
    );

    test(
      "Missing approvalStatus filter is rejected",
      async () => {
        const h = createHarness();

        const index = makeIndex();

        index.latestDefinition.fields =
          index.latestDefinition
            .fields.filter(
              (field) =>
                field.path !==
                "approvalStatus"
            );

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_MISMATCH",
        });
      }
    );

    test(
      "Missing language filter is rejected",
      async () => {
        const h = createHarness();

        const index = makeIndex();

        index.latestDefinition.fields =
          index.latestDefinition
            .fields.filter(
              (field) =>
                field.path !==
                "language"
            );

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        await expect(
          h.connection
            .verifyVectorIndex()
        ).rejects.toMatchObject({
          code:
            "RAG_VECTOR_INDEX_MISMATCH",
        });
      }
    );

    test(
      "Supports index definition as a fallback metadata field",
      async () => {
        const h = createHarness();

        const index = makeIndex();

        index.definition =
          index.latestDefinition;

        delete index.latestDefinition;

        h.indexToArray
          .mockResolvedValueOnce([
            index,
          ]);

        const result =
          await h.connection
            .verifyVectorIndex();

        expect(result.status)
          .toBe("READY");
      }
    );

    // ==================================================
    // SAFE DATABASE FAILURES
    // ==================================================

    test(
      "Atlas connection errors are sanitized",
      async () => {
        const h = createHarness();

        h.connectImpl
          .mockRejectedValueOnce(
            new Error(
              "PRIVATE_DATABASE_PASSWORD"
            )
          );

        let error;

        try {
          await h.connection.connect();
        } catch (received) {
          error = received;
        }

        expect(error)
          .toBeInstanceOf(
            RagMongoError
          );

        expect(error.code)
          .toBe(
            "RAG_DATABASE_UNAVAILABLE"
          );

        expect(error.status)
          .toBe(503);

        expect(error.message)
          .not.toContain(
            "PRIVATE_DATABASE_PASSWORD"
          );

        expect(
          h.clients[0].close
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Failed ping closes the connection",
      async () => {
        const h = createHarness();

        h.command
          .mockRejectedValueOnce(
            new Error(
              "Mock ping failure"
            )
          );

        await expect(
          h.connection.connect()
        ).rejects.toMatchObject({
          code:
            "RAG_DATABASE_UNAVAILABLE",
        });

        expect(
          h.clients[0].close
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "Failed connection can be retried",
      async () => {
        const h = createHarness();

        h.connectImpl
          .mockRejectedValueOnce(
            new Error(
              "Temporary network failure"
            )
          );

        await expect(
          h.connection.connect()
        ).rejects.toMatchObject({
          code:
            "RAG_DATABASE_UNAVAILABLE",
        });

        const recovered =
          await h.connection.connect();

        expect(recovered)
          .toBe(h.database);

        expect(h.clients)
          .toHaveLength(2);

        expect(h.connectImpl)
          .toHaveBeenCalledTimes(2);
      }
    );

    test(
      "Index inspection failures are sanitized",
      async () => {
        const h = createHarness();

        h.indexToArray
          .mockRejectedValueOnce(
            new Error(
              "PRIVATE_INDEX_INFORMATION"
            )
          );

        let error;

        try {
          await h.connection
            .verifyVectorIndex();
        } catch (received) {
          error = received;
        }

        expect(error)
          .toBeInstanceOf(
            RagMongoError
          );

        expect(error.code)
          .toBe(
            "RAG_VECTOR_INDEX_CHECK_FAILED"
          );

        expect(error.message)
          .not.toContain(
            "PRIVATE_INDEX_INFORMATION"
          );
      }
    );

    // ==================================================
    // CONNECTION CLOSING
    // ==================================================

    test(
      "Close releases the current MongoDB client",
      async () => {
        const h = createHarness();

        await h.connection.connect();

        await h.connection.close();

        expect(
          h.clients[0].close
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "A closed connection can be reopened",
      async () => {
        const h = createHarness();

        await h.connection.connect();

        await h.connection.close();

        await h.connection.connect();

        expect(h.clients)
          .toHaveLength(2);

        expect(h.connectImpl)
          .toHaveBeenCalledTimes(2);
      }
    );

    test(
      "Closing an unused connection is safe",
      async () => {
        const h = createHarness();

        await expect(
          h.connection.close()
        ).resolves.toBeUndefined();

        expect(h.clients)
          .toHaveLength(0);
      }
    );

    test(
      "Closing waits for an in-progress connection",
      async () => {
        const h = createHarness();

        let finishConnect;

        h.connectImpl
          .mockImplementationOnce(
            () =>
              new Promise(
                (resolve) => {
                  finishConnect =
                    resolve;
                }
              )
          );

        const connecting =
          h.connection.connect();

        const closing =
          h.connection.close();

        finishConnect();

        await Promise.all([
          connecting,
          closing,
        ]);

        expect(
          h.clients[0].close
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ==================================================
    // INVALID CONFIGURATION
    // ==================================================

    test(
      "Invalid connection configuration is rejected",
      () => {
        expect(() =>
          createRagMongoConnection({
            config: {},
            MongoClientClass:
              class MockClient {},
          })
        ).toThrow(
          "Invalid Medical RAG database configuration"
        );
      }
    );

    test(
      "Invalid MongoClient implementation is rejected",
      () => {
        expect(() =>
          createRagMongoConnection({
            config: makeConfig(),
            MongoClientClass: null,
          })
        ).toThrow(
          "Invalid Medical RAG database configuration"
        );
      }
    );

    // ==================================================
    // PUBLIC INTERFACE
    // ==================================================

    test(
      "Connection interface is frozen",
      () => {
        const h = createHarness();

        expect(
          Object.isFrozen(
            h.connection
          )
        ).toBe(true);

        expect(
          Object.keys(
            h.connection
          ).sort()
        ).toEqual([
          "close",
          "connect",
          "getCollections",
          "verifyVectorIndex",
        ]);
      }
    );

    test(
      "Module preserves expected exports",
      () => {
        const exported = require(
          "../../../ai/rag/rag.mongodb"
        );

        expect(
          Object.keys(exported).sort()
        ).toEqual([
          "RagMongoError",
          "closeRagMongoConnection",
          "createRagMongoConnection",
          "getRagMongoConnection",
        ].sort());
      }
    );

  }
);
