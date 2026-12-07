
"use strict";

// ============================================================
// PHASE 4 - GEMINI FIVE-KEY FALLBACK SMOKE TEST
//
// One controlled real Gemini request.
// First provider failure is simulated.
//
// Does not use Express, MySQL or MongoDB.
// Run manually outside Jest.
// ============================================================

const path = require("node:path");

require("dotenv").config({
    path: path.resolve(__dirname, "..", ".env"),
    quiet: true
});

const {
    loadGeminiCredentials
} = require("../ai/config/geminiKeys");

const {
    createGeminiKeyManager
} = require("../ai/services/gemini.keyManager");

const {
    createGeminiAdapter,
    GeminiAdapterError
} = require("../ai/services/gemini.adapter");

const {
    DEFAULT_GEMINI_MODEL,
    GEMINI_PROVIDER_TIMEOUT_MS
} = require("../ai/services/gemini.runtime");

const EXPECTED = "SMART_PHARMACY_FALLBACK_OK";

const DEADLINE_MS = 25000;

// ============================================================
// TEST
// ============================================================

async function main() {

    // No live requests from Jest or production servers.
    if (
        process.env.NODE_ENV === "test" ||
        process.env.NODE_ENV === "production"
    ) {
        throw new Error(
            "Manual local smoke test only"
        );
    }

    // ========================================================
    // 1. LOAD THE FIVE EXISTING CREDENTIALS
    // ========================================================

    const credentials = loadGeminiCredentials();

    if (
        !Array.isArray(credentials) ||
        credentials.length !== 5
    ) {
        throw new Error(
            "Expected exactly five Gemini credentials"
        );
    }

    const modelName =
        process.env.GEMINI_MODEL?.trim() ||
        DEFAULT_GEMINI_MODEL;

    // ========================================================
    // 2. CREATE THE REAL GEMINI ADAPTER
    // ========================================================

    const adapter = createGeminiAdapter({
        modelName,
        timeoutMs: GEMINI_PROVIDER_TIMEOUT_MS
    });

    let simulatedFailures = 0;
    let realCalls = 0;

    const attemptedSlots = [];

    // ========================================================
    // 3. CREATE THE FIVE-KEY MANAGER
    //
    // We wrap the real adapter:
    // - First attempt: simulated HTTP 503.
    // - Next attempt: one real Gemini request.
    // - Further attempts: no additional live calls.
    // ========================================================

    const keyManager = createGeminiKeyManager({

        credentials,

        maxAttempts: 5,

        generateText: async ({
            apiKey,
            input,
            signal
        }) => {

            const credential = credentials.find(
                item => item.apiKey === apiKey
            );

            if (!credential) {
                throw new GeminiAdapterError(
                    "AI_CONFIGURATION_ERROR",
                    "Unrecognized Gemini credential",
                    400
                );
            }

            attemptedSlots.push(
                credential.slot
            );

            // =================================================
            // FIRST ATTEMPT - SIMULATED FAILURE
            // =================================================

            if (simulatedFailures === 0) {

                simulatedFailures += 1;

                throw new GeminiAdapterError(
                    "UNAVAILABLE",
                    "Simulated Gemini service unavailability",
                    503
                );
            }

            // =================================================
            // LIMIT TO ONE REAL NETWORK REQUEST
            // =================================================

            if (realCalls >= 1) {
                throw new GeminiAdapterError(
                    "AI_INVALID_INPUT",
                    "Live-call budget reached",
                    400
                );
            }

            realCalls += 1;

            // =================================================
            // REAL GEMINI CALL THROUGH AN ALTERNATE KEY
            // =================================================

            return adapter.generateText({
                apiKey,
                input,
                signal
            });
        }
    });

    // ========================================================
    // 4. REQUEST TIMEOUT PROTECTION
    // ========================================================

    const controller = new AbortController();

    const timer = setTimeout(
        () => controller.abort(),
        DEADLINE_MS
    );

    console.log(
        "Starting controlled Gemini fallback check..."
    );

    console.log(`Model: ${modelName}`);

    console.log(
        "First provider attempt: simulated HTTP 503 (no network call)"
    );

    console.log(
        "After failover: at most one live Gemini request"
    );

    console.log(
        "No pharmacy database or chat messages accessed"
    );

    try {

        // ====================================================
        // 5. EXECUTE THE ACTUAL KEY MANAGER
        // ====================================================

        const result = await keyManager.generate(
            [
                {
                    role: "system",
                    content:
                        "Connectivity test. Follow the user's format exactly."
                },
                {
                    role: "user",
                    content:
                        `Reply with exactly ${EXPECTED} and nothing else.`
                }
            ],
            {
                signal: controller.signal
            }
        );

        // ====================================================
        // 6. EXTRACT RESPONSE
        // ====================================================

        const text =
            typeof result === "string"
                ? result
                : typeof result?.text === "string"
                    ? result.text
                    : null;

        // ====================================================
        // 7. VERIFY REAL FALLBACK BEHAVIOR
        // ====================================================

        if (
            simulatedFailures !== 1 ||
            realCalls !== 1 ||
            attemptedSlots.length < 2 ||
            attemptedSlots[0] === attemptedSlots[1] ||
            text?.trim() !== EXPECTED
        ) {
            throw new Error(
                "FALLBACK_VERIFICATION_FAILED"
            );
        }

        console.log(
            "PASS: First provider attempt failed as simulated"
        );

        console.log(
            `PASS: Manager switched from slot ${attemptedSlots[0]} to slot ${attemptedSlots[1]}`
        );

        console.log(
            "PASS: Alternate Gemini credential returned the marker"
        );

        console.log(
            "Live provider calls: 1"
        );

    } catch (error) {

        process.exitCode = 1;

        // Never print raw provider exceptions or keys.

        const code =
            typeof error?.code === "string" &&
            /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)
                ? error.code
                : "UNCLASSIFIED";

        const status =
            Number.isInteger(error?.status)
                ? error.status
                : "UNKNOWN";

        console.error(
            "FAIL: Fallback check did not complete"
        );

        console.error(
            `Safe error code: ${code}`
        );

        console.error(
            `Safe HTTP status: ${status}`
        );

        console.error(
            `Attempts observed: ${attemptedSlots.length}`
        );

        console.error(
            `Live calls made: ${realCalls}`
        );

        console.error(
            `Aborted: ${controller.signal.aborted}`
        );

        if (
            error?.message ===
            "FALLBACK_VERIFICATION_FAILED"
        ) {
            console.error(
                "The manager did not return the expected switched-key response"
            );
        }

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
        "FAIL: Setup error. Check local .env, credential loader and key manager imports."
    );
});
