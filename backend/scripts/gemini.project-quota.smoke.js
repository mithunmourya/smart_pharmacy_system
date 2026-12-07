
"use strict";

// ============================================================
// PHASE 4 - GEMINI PROJECT QUOTA VERIFICATION
//
// All Gemini failures and responses are simulated.
//
// No live Gemini requests.
// No real API keys used for generation.
// No MySQL or MongoDB access.
// ============================================================

const assert = require("node:assert/strict");
const path = require("node:path");

const {
    createGeminiKeyManager
} = require("../ai/services/gemini.keyManager");

const {
    GeminiAdapterError
} = require("../ai/services/gemini.adapter");

const MARKER = "SIMULATED_PROJECT_FALLBACK_OK";

const INPUT = [
    {
        role: "system",
        content: "This is an offline test."
    },
    {
        role: "user",
        content: "Return a test marker."
    }
];

// Three fake keys belong to Project A.
// Two fake keys belong to Project B.

const credentials = [
    {
        slot: 1,
        apiKey: "FAKE_QUOTA_TEST_KEY_1",
        projectId: "synthetic-project-A"
    },
    {
        slot: 2,
        apiKey: "FAKE_QUOTA_TEST_KEY_2",
        projectId: "synthetic-project-A"
    },
    {
        slot: 3,
        apiKey: "FAKE_QUOTA_TEST_KEY_3",
        projectId: "synthetic-project-A"
    },
    {
        slot: 4,
        apiKey: "FAKE_QUOTA_TEST_KEY_4",
        projectId: "synthetic-project-B"
    },
    {
        slot: 5,
        apiKey: "FAKE_QUOTA_TEST_KEY_5",
        projectId: "synthetic-project-B"
    }
];

const byKey = new Map(
    credentials.map(item => [
        item.apiKey,
        item
    ])
);

// ============================================================
// SIMULATE A DAILY PROJECT QUOTA FAILURE
// ============================================================

function dailyQuotaError() {
    return new GeminiAdapterError(
        "QUOTA_EXCEEDED",
        "Simulated daily project quota exhaustion",
        429,
        {
            quotaScope: "daily",
            reason: "quota_exceeded",
            retryAfterMs: 600000
        }
    );
}

function responseText(value) {
    if (typeof value === "string") {
        return value;
    }

    if (typeof value?.text === "string") {
        return value.text;
    }

    return null;
}

function makeManager(items, generateText) {
    return createGeminiKeyManager({
        credentials: items,
        maxAttempts: 5,
        generateText
    });
}

// ============================================================
// TEST 1
//
// A quota failure should put the entire project on
// cooldown, not just one individual API key.
// ============================================================

async function testSwitchesToDifferentProject() {

    const attempts = [];

    let exhaustedProject = null;

    const manager = makeManager(
        credentials,
        async ({ apiKey }) => {

            const credential = byKey.get(apiKey);

            assert.ok(
                credential,
                "Unknown synthetic credential"
            );

            attempts.push(credential);

            // First selected project fails.
            if (exhaustedProject === null) {

                exhaustedProject = credential.projectId;

                throw dailyQuotaError();
            }

            // Other eligible project succeeds.
            return MARKER;
        }
    );

    const result = await manager.generate(INPUT);

    assert.equal(
        responseText(result),
        MARKER
    );

    assert.equal(
        attempts.length,
        2,
        "Manager must skip keys in the exhausted project"
    );

    assert.notEqual(
        attempts[1].projectId,
        exhaustedProject,
        "Manager retried the exhausted project"
    );

    console.log(
        "PASS: Quota failure triggered project-level fallback"
    );

    console.log(
        "PASS: Sibling keys in the exhausted project were skipped"
    );

    // Verify that the cooldown persists for subsequent
    // requests using the same key-manager instance.

    for (let i = 0; i < 6; i += 1) {

        const repeated = await manager.generate(INPUT);

        assert.equal(
            responseText(repeated),
            MARKER
        );
    }

    assert.ok(
        attempts.slice(2).every(
            item =>
                item.projectId !== exhaustedProject
        ),
        "Exhausted project was reused during cooldown"
    );

    console.log(
        "PASS: Project cooldown persisted across later requests"
    );
}

// ============================================================
// TEST 2
//
// All five keys share ONE project.
//
// When that project's daily quota is exhausted,
// the manager must not retry its sibling keys.
// ============================================================

async function testSingleProjectStops() {

    const oneProjectCredentials =
        credentials.map(item => ({
            ...item,
            projectId: "synthetic-only-project"
        }));

    let attempts = 0;

    const manager = makeManager(
        oneProjectCredentials,
        async () => {

            attempts += 1;

            throw dailyQuotaError();
        }
    );

    let failed = false;

    try {

        await manager.generate(INPUT);

    } catch (_) {

        failed = true;
    }

    assert.equal(
        failed,
        true,
        "Expected quota failure with no other project"
    );

    assert.equal(
        attempts,
        1,
        "Manager must not retry another key in the same exhausted project"
    );

    console.log(
        "PASS: Same-project keys were not retried after quota exhaustion"
    );
}

// ============================================================
// OPTIONAL REAL CONFIGURATION CHECK
//
// Only reads the configured project IDs to count groups.
// Does NOT load or send API keys to Google.
// Does NOT print project IDs.
// ============================================================

function reportConfiguredProjectCount() {

    try {

        require("dotenv").config({
            path: path.resolve(
                __dirname,
                "..",
                ".env"
            ),
            quiet: true
        });

        const ids = [1, 2, 3, 4, 5].map(
            slot =>
                process.env[
                    `GEMINI_PROJECT_ID_${slot}`
                ]?.trim()
        );

        if (ids.every(Boolean)) {

            const count = new Set(ids).size;

            console.log(
                `Configured distinct project IDs: ${count} of 5 key slots`
            );

            if (count === 1) {
                console.log(
                    "NOTE: All five configured keys share one project quota."
                );
            }

        } else {

            console.log(
                "NOTE: Project-count check skipped; some project IDs are unset."
            );
        }

    } catch (_) {

        console.log(
            "NOTE: Project-count check was skipped."
        );
    }
}

// ============================================================
// RUN ALL TESTS
// ============================================================

async function main() {

    console.log(
        "Gemini offline project-quota verification"
    );

    console.log(
        "Provider calls: 0; fake credentials only"
    );

    await testSwitchesToDifferentProject();

    await testSingleProjectStops();

    reportConfiguredProjectCount();

    console.log(
        "PASS: Both offline quota scenarios completed"
    );
}

main().catch(error => {

    process.exitCode = 1;

    // Never print raw provider errors or secrets.
    const code =
        typeof error?.code === "string" &&
        /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)
            ? error.code
            : "OFFLINE_QUOTA_CHECK_FAILED";

    console.error(`FAIL: ${code}`);

    console.error(
        "The key manager did not satisfy the simulated project-quota contract."
    );
});
