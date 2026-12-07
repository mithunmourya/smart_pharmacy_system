
"use strict";

// ============================================================
// PHASE 4 - GEMINI FIVE-KEY CONFIGURATION
// Reads credentials without making API calls.
// ============================================================

const MAX_GEMINI_KEYS = 5;

function readEnvString(env, name) {
    const value = env[name];

    return typeof value === "string"
        ? value.trim()
        : "";
}

function loadGeminiCredentials(env = process.env) {
    const credentials = [];
    const seenKeys = new Set();

    for (let slot = 1; slot <= MAX_GEMINI_KEYS; slot++) {
        const apiKey = readEnvString(
            env,
            `GEMINI_API_KEY_${slot}`
        );

        const projectId = readEnvString(
            env,
            `GEMINI_PROJECT_ID_${slot}`
        );

        if (!apiKey || !projectId) {
            throw new Error(
                `Gemini credential slot ${slot} is incomplete`
            );
        }

        if (seenKeys.has(apiKey)) {
            throw new Error(
                `Duplicate Gemini credential in slot ${slot}`
            );
        }

        seenKeys.add(apiKey);

        credentials.push({
            slot,
            projectId,
            apiKey
        });
    }

    return credentials;
}

// Group keys by Google Cloud project.
// Multiple keys from one project share quota limits.
function groupGeminiCredentials(credentials) {
    const projects = new Map();

    for (const credential of credentials) {
        if (!projects.has(credential.projectId)) {
            projects.set(credential.projectId, {
                projectId: credential.projectId,
                credentials: []
            });
        }

        projects.get(
            credential.projectId
        ).credentials.push(credential);
    }

    return Array.from(projects.values());
}

module.exports = {
    MAX_GEMINI_KEYS,
    loadGeminiCredentials,
    groupGeminiCredentials
};
