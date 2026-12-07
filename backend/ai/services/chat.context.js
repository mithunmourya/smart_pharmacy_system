
"use strict";

const {
    getRoleSystemPrompt
} = require("../prompts/chat.prompts");

// ============================================================
// SMART PHARMACY - PHASE 4
// GEMINI CONVERSATION CONTEXT
//
// Responsibilities:
// - Validate new user questions
// - Detect recognizable credentials
// - Build role-specific Gemini messages
// - Filter incomplete and failed chat history
// - Enforce context limits
// - Maintain chronological message order
//
// Authorization, ownership, IST expiry and memoryVersion
// are enforced by the existing chat.service.js.
// ============================================================

// ============================================================
// 1. CONTEXT LIMITS
// ============================================================

const MAX_HISTORY_MESSAGES = 20;

const DEFAULT_HISTORY_CHARACTER_BUDGET = 12000;

const DEFAULT_TOTAL_TOKEN_BUDGET = 6144;

const CONVERSATION_ID_RE = /^[a-f\d]{24}$/i;

// ============================================================
// 2. LOCAL TOKEN ESTIMATION
//
// This is an estimation, not Gemini's exact tokenizer.
// Model-aware token counting must be added before production.
// ============================================================

function estimateMessageTokens(message) {
    return (
        Math.ceil(
            Buffer.byteLength(
                message.content,
                "utf8"
            ) / 2
        ) + 8
    );
}

function estimateInputTokens(messages) {
    return messages.reduce(
        (sum, item) =>
            sum + estimateMessageTokens(item),
        0
    );
}

// ============================================================
// 3. SENSITIVE CREDENTIAL DETECTION
//
// High-confidence detection only.
// This does not guarantee detection of all secrets or PII.
// ============================================================

const SENSITIVE_PATTERNS = [

    // Google API keys
    /AIza[\w-]{35}/g,

    // JWT tokens
    /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g,

    // Bearer tokens
    /\bBearer\s+[A-Za-z0-9._~+/-]{12,}={0,2}\b/gi,

    // Common secret keys
    /\bsk-[A-Za-z0-9_-]{16,}\b/g,

    // Explicit credential assignments
    /\b(?:GEMINI_API_KEY(?:_\d+)?|GOOGLE_API_KEY|API[_-]?KEY|PASSWORD|PASSWD|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|JWT_SECRET|DB_PASSWORD|MONGODB_URI)\s*[:=]\s*["']?[^\s"']{8,}/gi,

    // Database connection strings with credentials
    /\b(?:mongodb(?:\+srv)?|mysql):\/\/[^\s@]+@[^\s]+/gi,

    // Private keys
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g

];

function redactSensitiveText(text) {
    return SENSITIVE_PATTERNS.reduce(
        (value, pattern) =>
            value.replace(
                pattern,
                "[REDACTED_CREDENTIAL]"
            ),
        text
    );
}

// ============================================================
// 4. VALIDATE NEW USER QUESTION
//
// IMPORTANT:
// This function is called by chat.orchestrator.js
// BEFORE chatService.beginMessageRequest().
//
// Recognizable credentials must be rejected before
// the user message is saved in MongoDB.
// ============================================================

function validateNewUserQuestion(content) {

    if (
        typeof content !== "string" ||
        !content.trim() ||
        content.trim().length > 2000
    ) {
        throw new Error(
            "Invalid current user message"
        );
    }

    const question = content.trim();

    if (
        redactSensitiveText(question) !== question
    ) {
        throw new Error(
            "Message contains sensitive credentials"
        );
    }

    return question;
}

// ============================================================
// 5. MESSAGE VALIDATION
// ============================================================

function validSequence(value) {
    return (
        Number.isSafeInteger(value) &&
        value > 0
    );
}

function validateStoredMessage(
    message,
    conversationId
) {

    if (
        !message ||
        typeof message !== "object" ||
        message.conversationId !== conversationId ||
        !validSequence(message.sequence) ||
        !["user", "assistant"].includes(message.sender) ||
        typeof message.content !== "string" ||
        !message.content.trim() ||
        message.content.length > 20000 ||
        (
            message.sender === "user" &&
            message.requestStatus !== undefined &&
            ![
                "pending",
                "processing",
                "completed",
                "failed"
            ].includes(message.requestStatus)
        )
    ) {
        throw new Error(
            "Invalid or mismatched chat history message"
        );
    }
}

// ============================================================
// 6. BUILD GEMINI CONVERSATION CONTEXT
//
// History must come from:
// chatService.getRecentContextMessages()
//
// Never accept history directly from req.body.
//
// The existing chat service enforces:
// - Authenticated user and role
// - Conversation ownership
// - Current IST daily session
// - Current memoryVersion
// ============================================================

function buildGeminiMessages({

    role,

    currentMessage,

    history = [],

    maxHistoryMessages = MAX_HISTORY_MESSAGES,

    historyCharacterBudget =
        DEFAULT_HISTORY_CHARACTER_BUDGET,

    totalTokenBudget =
        DEFAULT_TOTAL_TOKEN_BUDGET,

    tokenEstimator =
        estimateMessageTokens

} = {}) {

    // ========================================================
    // STEP 1 - GET AUTHENTICATED ROLE PROMPT
    // ========================================================

    const systemPrompt =
        getRoleSystemPrompt(role);

    // ========================================================
    // STEP 2 - VALIDATE CURRENT SAVED MESSAGE
    // ========================================================

    if (
        !currentMessage ||
        currentMessage.sender !== "user" ||
        typeof currentMessage.conversationId !== "string" ||
        !CONVERSATION_ID_RE.test(
            currentMessage.conversationId
        ) ||
        !validSequence(currentMessage.sequence) ||
        typeof currentMessage.content !== "string" ||
        !currentMessage.content.trim() ||
        currentMessage.content.trim().length > 2000
    ) {
        throw new Error(
            "Invalid current user message"
        );
    }

    // ========================================================
    // STEP 3 - VALIDATE CONTEXT LIMITS
    // ========================================================

    if (
        !Array.isArray(history) ||

        !Number.isSafeInteger(maxHistoryMessages) ||
        maxHistoryMessages < 0 ||
        maxHistoryMessages > MAX_HISTORY_MESSAGES ||

        !Number.isSafeInteger(historyCharacterBudget) ||
        historyCharacterBudget < 0 ||
        historyCharacterBudget >
            DEFAULT_HISTORY_CHARACTER_BUDGET ||

        !Number.isSafeInteger(totalTokenBudget) ||
        totalTokenBudget < 1 ||
        totalTokenBudget >
            DEFAULT_TOTAL_TOKEN_BUDGET ||

        typeof tokenEstimator !== "function"
    ) {
        throw new Error(
            "Invalid chat context limits"
        );
    }

    // ========================================================
    // STEP 4 - VALIDATE CURRENT QUESTION
    //
    // Reuse the same security check performed before
    // persistence by the AI orchestrator.
    // ========================================================

    const question = validateNewUserQuestion(
        currentMessage.content
    );

    // ========================================================
    // STEP 5 - BUILD SYSTEM AND CURRENT MESSAGES
    // ========================================================

    const system = {
        role: "system",
        content: systemPrompt
    };

    const current = {
        role: "user",
        content: question
    };

    // ========================================================
    // STEP 6 - SAFE TOKEN COUNT HELPER
    // ========================================================

    function count(message) {

        const value = tokenEstimator(message);

        if (
            !Number.isSafeInteger(value) ||
            value < 0
        ) {
            throw new Error(
                "Invalid token estimate"
            );
        }

        return value;
    }

    // Include system prompt and current question
    // in the overall estimated token budget.
    let usedTokens =
        count(system) + count(current);

    if (usedTokens > totalTokenBudget) {
        throw new Error(
            "Current input exceeds chat token budget"
        );
    }

    // ========================================================
    // STEP 7 - VALIDATE AND FILTER HISTORY
    // ========================================================

    const seen = new Set();
    const earlier = [];

    for (const item of history) {

        validateStoredMessage(
            item,
            currentMessage.conversationId
        );

        if (seen.has(item.sequence)) {
            throw new Error(
                "Duplicate chat history sequence"
            );
        }

        seen.add(item.sequence);

        // Exclude current question and later messages.
        if (
            item.sequence >= currentMessage.sequence
        ) {
            continue;
        }

        // Exclude incomplete and failed user requests.
        // Missing requestStatus is allowed for legacy data.
        if (
            item.sender === "user" &&
            [
                "pending",
                "processing",
                "failed"
            ].includes(item.requestStatus)
        ) {
            continue;
        }

        // Remove recognizable credentials from history.
        earlier.push({
            role: item.sender,
            sequence: item.sequence,
            content: redactSensitiveText(
                item.content.trim()
            )
        });
    }

    // ========================================================
    // STEP 8 - SORT NEWEST HISTORY FIRST
    // ========================================================

    earlier.sort(
        (a, b) => b.sequence - a.sequence
    );

    const selected = [];

    let usedHistoryCharacters = 0;

    // ========================================================
    // STEP 9 - APPLY HISTORY AND TOKEN LIMITS
    // ========================================================

    for (const item of earlier) {

        if (
            selected.length >= maxHistoryMessages
        ) {
            break;
        }

        const candidate = {
            role: item.role,
            content: item.content
        };

        const cost = count(candidate);

        // Preserve recent context first.
        // Do not discard newer history in favor of older.
        if (
            usedHistoryCharacters +
                candidate.content.length >
                historyCharacterBudget ||

            usedTokens + cost >
                totalTokenBudget
        ) {
            break;
        }

        selected.push(candidate);

        usedHistoryCharacters +=
            candidate.content.length;

        usedTokens += cost;
    }

    // ========================================================
    // STEP 10 - RETURN CHRONOLOGICAL GEMINI MESSAGES
    // ========================================================

    return [
        system,

        ...selected.reverse(),

        current
    ];
}

// ============================================================
// EXPORTS
// ============================================================

module.exports = {

    MAX_HISTORY_MESSAGES,

    DEFAULT_HISTORY_CHARACTER_BUDGET,

    DEFAULT_TOTAL_TOKEN_BUDGET,

    estimateMessageTokens,

    estimateInputTokens,

    buildGeminiMessages,

    validateNewUserQuestion

};
