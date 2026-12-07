
"use strict";

// ============================================================
// SMART PHARMACY - REAL GEMINI SMOKE TEST
//
// One live request using Gemini credential slot 1.
//
// Does NOT connect to MySQL, MongoDB, Express,
// or chatbot conversation memory.
//
// This file runs manually, outside Jest.
// ============================================================

const path = require("node:path");

// Load the backend's local .env file.
require("dotenv").config({
    path: path.resolve(__dirname, "..", ".env"),
    quiet: true
});

const {
    loadGeminiCredentials
} = require("../ai/config/geminiKeys");

const {
    createGeminiAdapter
} = require("../ai/services/gemini.adapter");

const {
    DEFAULT_GEMINI_MODEL,
    GEMINI_PROVIDER_TIMEOUT_MS
} = require("../ai/services/gemini.runtime");

const EXPECTED_REPLY = "SMART_PHARMACY_GEMINI_OK";
const ABSOLUTE_TIMEOUT_MS = 25000;

// ============================================================
// SAFE FAILURE CLASSIFICATION
// ============================================================

function failureHint(error, wasAborted) {

    if (
        wasAborted ||
        error?.status === 499 ||
        error?.status === 504
    ) {
        return "Request timed out or was cancelled. Check network and provider availability.";
    }

    if (
        error?.status === 401 ||
        error?.status === 403
    ) {
        return "Credential rejected. Check API key permissions and Google project.";
    }

    if (
        error?.status === 404 ||
        error?.status === 400
    ) {
        return "Model or request rejected. Check GEMINI_MODEL and model access.";
    }

    if (error?.status === 429) {
        return "Gemini quota or rate limit exceeded.";
    }

    if (error?.status === 422) {
        return "Gemini blocked the response.";
    }

    return "Gemini request failed. Check model access, network, API configuration and quota.";
}

// ============================================================
// REAL GEMINI CONNECTIVITY TEST
// ============================================================

async function main() {

    // Never run the live provider test inside Jest.
    if (process.env.NODE_ENV === "test") {
        throw new Error(
            "Run this smoke test outside Jest."
        );
    }

    // Keep this manual check local.
    if (process.env.NODE_ENV === "production") {
        throw new Error(
            "Run this smoke test locally, not in production."
        );
    }

    // Validate all five configured credential slots.
    // Only the first slot is used in this smoke test.
    const credentials = loadGeminiCredentials();

    const firstCredential = credentials.find(
        credential => credential.slot === 1
    );

    if (!firstCredential) {
        throw new Error(
            "Gemini credential slot 1 is missing."
        );
    }

    // Use the exact same model selection as production.
    const modelName =
        process.env.GEMINI_MODEL?.trim() ||
        DEFAULT_GEMINI_MODEL;

    // Reuse the real LangChain Gemini adapter.
    const adapter = createGeminiAdapter({
        modelName,
        timeoutMs: GEMINI_PROVIDER_TIMEOUT_MS
    });

    const controller = new AbortController();

    const timer = setTimeout(
        () => controller.abort(),
        ABSOLUTE_TIMEOUT_MS
    );

    console.log(
        "Starting controlled Gemini connectivity check..."
    );

    console.log(`Model: ${modelName}`);

    console.log(
        "Credential: slot 1 only (key not displayed)"
    );

    console.log(
        "No pharmacy data or databases are accessed."
    );

    try {

        // Exactly one call to our real adapter.
        // Internal LangChain retries are disabled
        // by the adapter's maxRetries: 0 setting.
        const response = await adapter.generateText({
            apiKey: firstCredential.apiKey,

            input: [
                {
                    role: "system",
                    content:
                        "This is a connectivity test. Reply to the user message exactly as instructed."
                },
                {
                    role: "user",
                    content:
                        `Reply with exactly ${EXPECTED_REPLY} and no other characters.`
                }
            ],

            signal: controller.signal
        });

        // Test expected model behavior.
        if (response.trim() !== EXPECTED_REPLY) {
            throw new Error(
                "AI_SMOKE_UNEXPECTED_OUTPUT"
            );
        }

        console.log(
            "PASS: Gemini returned the expected connectivity marker."
        );

        console.log(
            "PASS: LangChain adapter and model responded successfully."
        );

        console.log(
            "Live requests attempted: 1 (slot 1 only)."
        );

    } catch (error) {

        process.exitCode = 1;

        if (
            error?.message ===
            "AI_SMOKE_UNEXPECTED_OUTPUT"
        ) {

            console.error(
                "FAIL: Gemini responded, but not with the exact expected marker."
            );

        } else {

            console.error(
                `FAIL: ${failureHint(
                    error,
                    controller.signal.aborted
                )}`
            );

        }

        // Never print raw provider errors,
        // credentials, request data or stack traces.

    } finally {

        clearTimeout(timer);

    }
}

// ============================================================
// START
// ============================================================

main().catch(() => {

    process.exitCode = 1;

    console.error(
        "FAIL: Smoke-test setup failed. Verify local .env and all five Gemini credential slots."
    );
});
