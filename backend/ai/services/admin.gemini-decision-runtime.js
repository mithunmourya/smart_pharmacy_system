
"use strict";

// Admin Gemini runtime.
// Supports disabling API-key slot 5 without changing
// the shared Customer/Pharmacist runtime.

const { loadGeminiCredentials } =
  require("../config/geminiKeys");

const { DEFAULT_GEMINI_MODEL } =
  require("./gemini.runtime");

const { createGeminiAdapter } =
  require("./gemini.adapter");

const { createAdminGeminiReasoner } =
  require("../agents/admin.gemini-reasoning");

const TRANSIENT_COOLDOWN_MS = 60000;

function unavailable() {
  const error = new Error(
    "Admin Gemini reasoning is unavailable"
  );
  error.code = "AI_SERVICE_UNAVAILABLE";
  error.status = 503;
  return error;
}

async function defaultCreateModel(options) {
  const { ChatGoogle } =
    await import("@langchain/google/node");

  return new ChatGoogle(options);
}

function createAdminGeminiDecisionRuntime({
  env = process.env,
  credentialLoader = loadGeminiCredentials,
  createModel = defaultCreateModel,
  adapter = createGeminiAdapter(),
  now = () => Date.now()
} = {}) {
  if (
    !env ||
    typeof env !== "object" ||
    typeof credentialLoader !== "function" ||
    typeof createModel !== "function" ||
    typeof adapter?.reasonOnce !== "function" ||
    typeof now !== "function"
  ) {
    throw new Error(
      "ADMIN_GEMINI_REASONING_CONFIG_INVALID"
    );
  }

  // Keep the shared five-key configuration valid.
  const credentials = credentialLoader(env);

  if (
    !Array.isArray(credentials) ||
    credentials.length !== 5 ||
    credentials.some(
      slot =>
        typeof slot?.apiKey !== "string" ||
        !slot.apiKey.trim()
    ) ||
    new Set(
      credentials.map(slot => slot.apiKey)
    ).size !== 5
  ) {
    throw new Error(
      "ADMIN_GEMINI_FIVE_KEYS_INVALID"
    );
  }

  // Exclude slot 5 when explicitly configured.
  // Otherwise, existing behavior remains unchanged.
  const disableSlot5 =
    env.ADMIN_GEMINI_DISABLE_SLOT_5 === "true";

  const activeCredentials = disableSlot5
    ? credentials.slice(0, 4)
    : credentials;

  const modelName =
    env.GEMINI_MODEL?.trim() ||
    DEFAULT_GEMINI_MODEL;

  const cooldownUntil =
    new Array(activeCredentials.length).fill(0);

  let cursor = 0;

  return async function reasonAboutQuestion(
    args = {}
  ) {
    const at = now();

    if (args.signal?.aborted) {
      const error = new Error("Request cancelled");
      error.code = "AI_REQUEST_CANCELLED";
      error.status = 503;
      throw error;
    }

    for (
      let attempt = 0;
      attempt < activeCredentials.length;
      attempt += 1
    ) {
      const index =
        (cursor + attempt) %
        activeCredentials.length;

      if (cooldownUntil[index] > at) {
        continue;
      }

      const credential = activeCredentials[index];

      try {
        const model = await createModel({
          apiKey: credential.apiKey,
          model: modelName,
          maxRetries: 0,
          maxOutputTokens: 1024
        });

        const reasoner =
          createAdminGeminiReasoner({
            model,
            adapter
          });

        const decision = await reasoner(args);

        cursor =
          (index + 1) %
          activeCredentials.length;

        return decision;
      } catch (error) {
        if (
          args.signal?.aborted ||
          error?.code === "AI_REQUEST_CANCELLED"
        ) {
          throw error;
        }

        const status = Number(
          error?.status ?? error?.statusCode
        );

        // Preserve existing retry and safety behavior.
        if (
          status !== 429 &&
          !(status >= 500 && status <= 599)
        ) {
          throw error;
        }

        cooldownUntil[index] =
          now() + TRANSIENT_COOLDOWN_MS;
      }
    }

    throw unavailable();
  };
}

module.exports = {
  createAdminGeminiDecisionRuntime
};
