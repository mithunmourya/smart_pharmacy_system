
"use strict";

// ======================================================
// PHASE 6 - STEP 3A.1
// MEDICAL RAG CONFIGURATION UNIT TESTS
//
// Tests the actual rag.config.js implementation.
//
// No real MongoDB connection.
// No Gemini API calls.
// No database modifications.
// ======================================================

const {
  DEFAULT_RAG_SETTINGS,
  RagConfigurationError,
  loadRagConfig,
} = require(
  "../../../ai/rag/rag.config"
);

// ======================================================
// TEST CONFIGURATION
// ======================================================

const VALID_ATLAS_URI =
  "mongodb+srv://test_user:test_password@" +
  "example.mongodb.net/smart_pharmacy_ai";

function validEnv(overrides = {}) {
  return {
    RAG_MONGODB_URI: VALID_ATLAS_URI,
    RAG_MONGODB_DB: "smart_pharmacy_ai",
    ...overrides,
  };
}

// ======================================================
// TEST SUITE
// ======================================================

describe(
  "Phase 6 - Medical RAG Configuration",
  () => {

    // ==================================================
    // 1. CONFIGURATION LOADING
    // ==================================================

    test(
      "Loads valid MongoDB Atlas configuration",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.mongo.uri)
          .toBe(VALID_ATLAS_URI);

        expect(config.mongo.databaseName)
          .toBe("smart_pharmacy_ai");
      }
    );

    test(
      "Uses the default database name",
      () => {
        const config = loadRagConfig({
          RAG_MONGODB_URI: VALID_ATLAS_URI,
        });

        expect(config.mongo.databaseName)
          .toBe("smart_pharmacy_ai");
      }
    );

    test(
      "Allows a valid custom RAG database name",
      () => {
        const config = loadRagConfig(
          validEnv({
            RAG_MONGODB_DB:
              "smart_pharmacy_rag_dev",
          })
        );

        expect(config.mongo.databaseName)
          .toBe(
            "smart_pharmacy_rag_dev"
          );
      }
    );

    // ==================================================
    // 2. COLLECTIONS
    // ==================================================

    test(
      "Uses the approved document collection",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.collections.documents)
          .toBe("rag_documents");
      }
    );

    test(
      "Uses the approved chunk collection",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.collections.chunks)
          .toBe("rag_chunks");
      }
    );

    // ==================================================
    // 3. VECTOR SEARCH
    // ==================================================

    test(
      "Uses the existing MongoDB Atlas vector index",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.vector)
          .toEqual({
            indexName:
              "medical_rag_vector_index",

            field: "embedding",

            similarity: "cosine",
          });
      }
    );

    // ==================================================
    // 4. GEMINI EMBEDDINGS
    // ==================================================

    test(
      "Uses gemini-embedding-001",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.embedding.model)
          .toBe(
            "gemini-embedding-001"
          );
      }
    );

    test(
      "Uses exactly 768 embedding dimensions",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.embedding.dimensions)
          .toBe(768);

        expect(config.embedding.dimensions)
          .toBe(
            DEFAULT_RAG_SETTINGS
              .embeddingDimensions
          );
      }
    );

    test(
      "Embedding normalization is enabled",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.embedding.normalize)
          .toBe(true);
      }
    );

    test(
      "Uses separate document and query embedding tasks",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.embedding.taskTypes)
          .toEqual({
            document:
              "RETRIEVAL_DOCUMENT",

            query:
              "RETRIEVAL_QUERY",
          });
      }
    );

    // ==================================================
    // 5. SECURE RETRIEVAL SETTINGS
    // ==================================================

    test(
      "Only approved documents are eligible",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.retrieval.approvalStatus)
          .toBe("approved");
      }
    );

    test(
      "Initial retrieval language is English",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.retrieval.language)
          .toBe("en");
      }
    );

    test(
      "Retrieval limits are configured correctly",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.retrieval.defaultLimit)
          .toBe(5);

        expect(config.retrieval.maximumLimit)
          .toBe(8);

        expect(config.retrieval.maximumQueryLength)
          .toBe(500);
      }
    );

    // ==================================================
    // 6. IPV4 CONNECTION
    // ==================================================

    test(
      "Uses IPv4 connection settings for Atlas",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(config.mongo.clientOptions)
          .toEqual({
            family: 4,

            autoSelectFamily: false,

            serverSelectionTimeoutMS: 15000,
          });
      }
    );

    // ==================================================
    // 7. ATLAS URI VALIDATION
    // ==================================================

    test(
      "Missing RAG URI is rejected",
      () => {
        expect(() =>
          loadRagConfig({})
        ).toThrow(
          RagConfigurationError
        );

        expect(() =>
          loadRagConfig({})
        ).toThrow(
          "Medical RAG MongoDB connection is not configured"
        );
      }
    );

    test(
      "Whitespace-only RAG URI is rejected",
      () => {
        expect(() =>
          loadRagConfig(
            validEnv({
              RAG_MONGODB_URI: "   ",
            })
          )
        ).toThrow(
          RagConfigurationError
        );
      }
    );

    test(
      "Invalid connection URI is rejected",
      () => {
        expect(() =>
          loadRagConfig(
            validEnv({
              RAG_MONGODB_URI:
                "not-a-mongodb-uri",
            })
          )
        ).toThrow(
          RagConfigurationError
        );
      }
    );

    test.each([
      "https://example.com",
      "postgresql://user:pass@example.com/db",
      "mysql://user:pass@example.com/db",
    ])(
      "Unsupported connection protocol is rejected: %s",
      (uri) => {
        expect(() =>
          loadRagConfig(
            validEnv({
              RAG_MONGODB_URI: uri,
            })
          )
        ).toThrow(
          RagConfigurationError
        );
      }
    );

    test(
      "Atlas URI without credentials is rejected",
      () => {
        expect(() =>
          loadRagConfig(
            validEnv({
              RAG_MONGODB_URI:
                "mongodb+srv://example.mongodb.net/",
            })
          )
        ).toThrow(
          RagConfigurationError
        );
      }
    );

    test(
      "Atlas URI without password is rejected",
      () => {
        expect(() =>
          loadRagConfig(
            validEnv({
              RAG_MONGODB_URI:
                "mongodb+srv://test_user@example.mongodb.net/",
            })
          )
        ).toThrow(
          RagConfigurationError
        );
      }
    );

    test(
      "Connection URI is trimmed",
      () => {
        const config = loadRagConfig(
          validEnv({
            RAG_MONGODB_URI:
              `  ${VALID_ATLAS_URI}  `,
          })
        );

        expect(config.mongo.uri)
          .toBe(VALID_ATLAS_URI);
      }
    );

    // ==================================================
    // 8. LOCAL MONGODB PROTECTION
    // ==================================================

    test.each([
      "mongodb://user:pass@localhost:27017/chat",
      "mongodb://user:pass@127.0.0.1:27017/chat",
      "mongodb://user:pass@[::1]:27017/chat",
    ])(
      "Local MongoDB URI is rejected: %s",
      (uri) => {
        expect(() =>
          loadRagConfig(
            validEnv({
              RAG_MONGODB_URI: uri,
            })
          )
        ).toThrow(
          RagConfigurationError
        );
      }
    );

    test(
      "Existing chat URI is never used as a fallback",
      () => {
        const env = {
          MONGODB_URI:
            "mongodb://localhost:27017/chat",

          MONGO_URI:
            "mongodb://localhost:27017/chat",
        };

        expect(() =>
          loadRagConfig(env)
        ).toThrow(
          RagConfigurationError
        );
      }
    );

    test(
      "RAG URI is independent of existing chat URI",
      () => {
        const config = loadRagConfig({
          MONGODB_URI:
            "mongodb://localhost:27017/chat",

          MONGO_URI:
            "mongodb://localhost:27017/chat",

          RAG_MONGODB_URI:
            VALID_ATLAS_URI,
        });

        expect(config.mongo.uri)
          .toBe(VALID_ATLAS_URI);

        expect(config.mongo.uri)
          .not.toContain("localhost");
      }
    );

    // ==================================================
    // 9. DATABASE NAME VALIDATION
    // ==================================================

    test.each([
      "",
      " ",
      "invalid db name",
      "invalid/database",
      "invalid.database",
      123,
      null,
    ])(
      "Invalid database name is rejected: %p",
      (databaseName) => {
        expect(() =>
          loadRagConfig(
            validEnv({
              RAG_MONGODB_DB:
                databaseName,
            })
          )
        ).toThrow(
          RagConfigurationError
        );
      }
    );

    // ==================================================
    // 10. ENVIRONMENT VALIDATION
    // ==================================================

    test.each([
      null,
      undefined,
      "invalid",
      [],
    ])(
      "Invalid explicit environment %p is rejected",
      (env) => {
        if (env === undefined) {
          // Undefined uses process.env by design.
          // It is not an invalid explicit argument.
          return;
        }

        expect(() =>
          loadRagConfig(env)
        ).toThrow(
          RagConfigurationError
        );
      }
    );

    // ==================================================
    // 11. IMMUTABLE CONFIGURATION
    // ==================================================

    test(
      "Returned configuration is immutable",
      () => {
        const config = loadRagConfig(
          validEnv()
        );

        expect(Object.isFrozen(config))
          .toBe(true);

        expect(Object.isFrozen(config.mongo))
          .toBe(true);

        expect(
          Object.isFrozen(
            config.mongo.clientOptions
          )
        ).toBe(true);

        expect(
          Object.isFrozen(
            config.collections
          )
        ).toBe(true);

        expect(
          Object.isFrozen(
            config.vector
          )
        ).toBe(true);

        expect(
          Object.isFrozen(
            config.embedding
          )
        ).toBe(true);

        expect(
          Object.isFrozen(
            config.embedding.taskTypes
          )
        ).toBe(true);

        expect(
          Object.isFrozen(
            config.retrieval
          )
        ).toBe(true);
      }
    );

    test(
      "Default RAG settings are frozen",
      () => {
        expect(
          Object.isFrozen(
            DEFAULT_RAG_SETTINGS
          )
        ).toBe(true);
      }
    );

    // ==================================================
    // 12. ERROR SAFETY
    // ==================================================

    test(
      "Configuration errors never expose database credentials",
      () => {
        const secret =
          "private_test_password_123";

        let receivedError;

        try {
          loadRagConfig(
            validEnv({
              RAG_MONGODB_URI:
                `mongodb+srv://user:${secret}@`,
            })
          );
        } catch (error) {
          receivedError = error;
        }

        expect(receivedError)
          .toBeInstanceOf(
            RagConfigurationError
          );

        expect(receivedError.message)
          .not.toContain(secret);

        expect(
          JSON.stringify({
            code: receivedError.code,
            message: receivedError.message,
          })
        ).not.toContain(secret);
      }
    );

    test(
      "Missing URI returns a stable safe error code",
      () => {
        let error;

        try {
          loadRagConfig({});
        } catch (received) {
          error = received;
        }

        expect(error)
          .toBeInstanceOf(
            RagConfigurationError
          );

        expect(error.code)
          .toBe(
            "RAG_MONGODB_URI_MISSING"
          );
      }
    );

    // ==================================================
    // 13. PUBLIC EXPORTS
    // ==================================================

    test(
      "RAG config preserves expected exports",
      () => {
        const exported = require(
          "../../../ai/rag/rag.config"
        );

        expect(
          Object.keys(exported).sort()
        ).toEqual([
          "DEFAULT_RAG_SETTINGS",
          "RagConfigurationError",
          "loadRagConfig",
        ].sort());
      }
    );

  }
);
