
"use strict";

// ============================================================
// SMART PHARMACY - PHASE 4
// SHARED GEMINI RUNTIME
//
// Responsibilities:
// - Load all five Gemini credentials
// - Create the LangChain Gemini adapter
// - Create one shared five-key fallback manager
// - Preserve cooldowns between requests in this process
// - Expose only the generation interface
//
// No MongoDB, TiDB or Gemini API calls during initialization.
// ============================================================

const {
    loadGeminiCredentials
} = require("../config/geminiKeys");

const {
    createGeminiAdapter
} = require("./gemini.adapter");

const {
    createGeminiKeyManager
} = require("./gemini.keyManager");

// ============================================================
// CONFIGURATION
// ============================================================

const DEFAULT_GEMINI_MODEL =
    "gemini-3.5-flash-lite";

const GEMINI_PROVIDER_TIMEOUT_MS = 15000;

// ============================================================
// CREATE GEMINI RUNTIME
//
// Dependencies are injectable for unit testing.
//
// Production uses the actual config, adapter and key manager.
// ============================================================

function createGeminiRuntime({

    env = process.env,

    credentialLoader = loadGeminiCredentials,

    adapterFactory = createGeminiAdapter,

    managerFactory = createGeminiKeyManager

} = {}) {

    // ========================================================
    // 1. VALIDATE RUNTIME DEPENDENCIES
    // ========================================================

    if (
        !env ||
        typeof env !== "object" ||

        typeof credentialLoader !== "function" ||

        typeof adapterFactory !== "function" ||

        typeof managerFactory !== "function"
    ) {
        throw new Error(
            "Invalid Gemini runtime configuration"
        );
    }

    // ========================================================
    // 2. LOAD FIVE GEMINI CREDENTIALS
    //
    // geminiKeys.js checks:
    // - All five keys
    // - All five project IDs
    // - Duplicate API keys
    // - Credential priority order
    // ========================================================

    const credentials = credentialLoader(env);

    if (
        !Array.isArray(credentials) ||
        credentials.length !== 5
    ) {
        throw new Error(
            "Five Gemini credential slots are required"
        );
    }

    // ========================================================
    // 3. SELECT GEMINI MODEL
    // ========================================================

    const rawModel = env.GEMINI_MODEL;

    if (
        rawModel !== undefined &&
        typeof rawModel !== "string"
    ) {
        throw new Error(
            "Invalid Gemini model configuration"
        );
    }

    const modelName =
        rawModel?.trim() ||
        DEFAULT_GEMINI_MODEL;

    // ========================================================
    // 4. CREATE LANGCHAIN ADAPTER
    //
    // The adapter is created once.
    // Actual Gemini model requests happen only when
    // generateText() is called by the key manager.
    // ========================================================

    const adapter = adapterFactory({
        modelName,
        timeoutMs: GEMINI_PROVIDER_TIMEOUT_MS
    });

    if (
        !adapter ||
        typeof adapter.generateText !== "function"
    ) {
        throw new Error(
            "Invalid Gemini adapter"
        );
    }

    // ========================================================
    // 5. CREATE SHARED FIVE-KEY FALLBACK MANAGER
    //
    // Cooldown state is shared for all requests handled
    // by this Node.js process.
    // ========================================================

    const manager = managerFactory({
        credentials,
        generateText: adapter.generateText,
        maxAttempts: 5
    });

    if (
        !manager ||
        typeof manager.generate !== "function"
    ) {
        throw new Error(
            "Invalid Gemini key manager"
        );
    }

    // ========================================================
    // 6. RETURN MINIMAL RUNTIME INTERFACE
    //
    // This interface is compatible with:
    // createChatOrchestrator({ keyManager: runtime })
    //
    // Never expose the credentials or project configuration
    // through an HTTP response.
    // ========================================================

    return Object.freeze({

        generate(input, options) {
            return manager.generate(
                input,
                options
            );
        }

    });
}

// ============================================================
// APPLICATION-LEVEL SINGLETON
//
// One runtime per Node.js process.
//
// The first call initializes the runtime.
// All later calls reuse the same instance.
//
// Initialization is lazy so process.env can be loaded first,
// and Jest imports do not require real credentials.
// ============================================================

let sharedRuntime = null;

function getGeminiRuntime() {

    if (sharedRuntime === null) {
        sharedRuntime = createGeminiRuntime();
    }

    return sharedRuntime;
}

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
    DEFAULT_GEMINI_MODEL,
    GEMINI_PROVIDER_TIMEOUT_MS,
    createGeminiRuntime,
    getGeminiRuntime
};
