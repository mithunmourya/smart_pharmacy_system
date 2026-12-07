
"use strict";

const path = require("path");
const dotenv = require("dotenv");

// Load dedicated integration-test environment.
dotenv.config({
    path: path.resolve(__dirname, "../../.env.test"),
    override: true,
    quiet: true
});

// ============================================================
// MYSQL TEST DATABASE SAFETY
// ============================================================

if (!process.env.DB_NAME) {
    throw new Error(
        "Integration test database is not configured."
    );
}

if (process.env.DB_NAME !== "smart_pharmacy_test") {
    throw new Error(
        `Unsafe integration database: ${process.env.DB_NAME}. ` +
        "Expected smart_pharmacy_test."
    );
}

// ============================================================
// MONGODB TEST DATABASE SAFETY
// ============================================================

const EXPECTED_MONGO_DB = "smart_pharmacy_ai_test";

const testUri = process.env.MONGODB_TEST_URI;
const testDbName = process.env.MONGODB_TEST_DB_NAME;

if (!testUri || !testUri.trim()) {
    throw new Error(
        "MONGODB_TEST_URI is required for integration testing."
    );
}

if (testDbName !== EXPECTED_MONGO_DB) {
    throw new Error(
        `Unsafe MongoDB test database: ${testDbName}. ` +
        `Expected ${EXPECTED_MONGO_DB}.`
    );
}

// Validate the URI format and reject a URI explicitly
// targeting another database.
let parsedUri;

try {
    parsedUri = new URL(testUri);
} catch {
    throw new Error(
        "MONGODB_TEST_URI is not a valid connection URI."
    );
}

if (
    !["mongodb:", "mongodb+srv:"].includes(
        parsedUri.protocol
    )
) {
    throw new Error(
        "MONGODB_TEST_URI must use a MongoDB URI."
    );
}

const uriDatabase = decodeURIComponent(
    parsedUri.pathname.replace(/^\/+/, "")
);

if (
    uriDatabase &&
    uriDatabase !== EXPECTED_MONGO_DB
) {
    throw new Error(
        "MongoDB test URI targets an unsafe database."
    );
}

// ============================================================
// MAP TEST SETTINGS TO EXISTING MONGO.JS CONFIGURATION
// ============================================================

// These assignments intentionally override any development
// MongoDB settings already present in the environment.

process.env.MONGODB_URI = testUri;
process.env.MONGODB_DB_NAME = EXPECTED_MONGO_DB;
