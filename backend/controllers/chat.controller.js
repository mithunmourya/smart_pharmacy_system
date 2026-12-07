
"use strict";

const chatService = require("../services/chat.service");

const {
    ok,
    created
} = require("../utils/response");

const {
    getChatOrchestrator
} = require("../ai/services/chat.runtime");

// ============================================================
// INTERNAL HELPERS
// ============================================================

// Forward asynchronous errors to the error middleware.
function asyncHandler(handler) {
    return (req, res, next) => {
        Promise.resolve()
            .then(() => handler(req, res))
            .catch(next);
    };
}

// Create standardized chatbot service errors.
function chatError(status, code, message) {
    const error = new Error(message);

    error.name = "ChatServiceError";
    error.status = status;
    error.code = code;

    return error;
}

// ============================================================
// AUTHENTICATION AND ROLE VALIDATION
// ============================================================

function requireRole(user, allowedRoles) {
    if (
        !user ||
        !Number.isSafeInteger(user.userId) ||
        user.userId <= 0
    ) {
        throw chatError(
            401,
            "AUTH_REQUIRED",
            "Authentication is required"
        );
    }

    if (!allowedRoles.includes(user.role)) {
        throw chatError(
            403,
            "CHAT_ROLE_FORBIDDEN",
            "You cannot use this chat operation"
        );
    }
}

// ============================================================
// ADMIN CHAT TITLE VALIDATION
// ============================================================

function readTitle(body, required = false) {
    const title = body?.title;

    if (!required && title === undefined) {
        return "New Chat";
    }

    if (
        typeof title !== "string" ||
        title.trim().length < 1 ||
        title.trim().length > 120
    ) {
        throw chatError(
            400,
            "INVALID_CHAT_TITLE",
            "Title must contain 1 to 120 characters"
        );
    }

    return title.trim();
}

// ============================================================
// PAGINATION VALIDATION
// ============================================================

function positiveIntegerQuery(
    value,
    name,
    defaultValue,
    max
) {
    if (value === undefined) {
        return defaultValue;
    }

    if (
        typeof value !== "string" ||
        !/^[1-9]\d*$/.test(value)
    ) {
        throw chatError(
            400,
            "INVALID_PAGINATION",
            `${name} must be a positive integer`
        );
    }

    const parsed = Number(value);

    if (
        !Number.isSafeInteger(parsed) ||
        parsed > max
    ) {
        throw chatError(
            400,
            "INVALID_PAGINATION",
            `${name} is out of range`
        );
    }

    return parsed;
}

function paginationFromQuery(query = {}) {
    return {
        limit: positiveIntegerQuery(
            query.limit,
            "limit",
            30,
            50
        ),

        beforeSequence: positiveIntegerQuery(
            query.beforeSequence,
            "beforeSequence",
            null,
            Number.MAX_SAFE_INTEGER
        )
    };
}

// ============================================================
// MESSAGE INPUT VALIDATION
// ============================================================

function validateMessageInput(body) {
    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        throw chatError(
            400,
            "INVALID_MESSAGE",
            "Message content and clientRequestId are required"
        );
    }

    if (
        typeof body.content !== "string" ||
        !body.content.trim() ||
        body.content.trim().length > 2000
    ) {
        throw chatError(
            400,
            "INVALID_MESSAGE",
            "Message must contain 1 to 2000 characters"
        );
    }

    if (
        typeof body.clientRequestId !== "string" ||
        !body.clientRequestId.trim() ||
        body.clientRequestId.trim().length > 128
    ) {
        throw chatError(
            400,
            "INVALID_REQUEST_ID",
            "A clientRequestId (up to 128 characters) is required"
        );
    }
}

// ============================================================
// SHARED AI MESSAGE SEND HANDLER
//
// Used by Admin, Pharmacist and Customer.
//
// Reuses existing authentication and MongoDB services.
// ============================================================

async function executeAiSend(req, res, kind) {

    const isAdmin = kind === "admin";

    // ========================================================
    // 1. VALIDATE AUTHENTICATED ROLE
    // ========================================================

    requireRole(
        req.user,
        isAdmin
            ? ["Admin"]
            : ["Pharmacist", "Customer"]
    );

    // ========================================================
    // 2. VALIDATE MESSAGE INPUT
    // ========================================================

    validateMessageInput(req.body);

    const conversationId = req.params.id;

    // ========================================================
    // 3. VERIFY CONVERSATION OWNERSHIP
    //
    // Run authorization before Gemini initialization.
    //
    // Admin:
    //   Must own the specified Admin conversation.
    //
    // Pharmacist / Customer:
    //   Must own the current valid IST daily session.
    // ========================================================

    if (isAdmin) {

        await chatService.getAdminConversation({
            user: req.user,
            conversationId
        });

    } else {

        await chatService.getDailySession({
            user: req.user,
            conversationId
        });

    }

    // ========================================================
    // 4. EXECUTE AI ORCHESTRATOR
    //
    // Orchestrator responsibilities:
    //
    // - Validate sensitive input before persistence
    // - Begin MongoDB request lifecycle
    // - Handle idempotent retries
    // - Load authorized conversation context
    // - Apply role-specific prompts
    // - Execute shared Gemini five-key fallback
    // - Save the final assistant response
    // - Handle failed requests
    // ========================================================

    const result =
        await getChatOrchestrator().sendMessage({
            user: req.user,
            conversationId,
            content: req.body.content,
            clientRequestId: req.body.clientRequestId
        });

    // ========================================================
    // 5. VALIDATE AI RESPONSE STATUS
    // ========================================================

    const responseMessages = {
        200: "Existing AI response retrieved successfully.",
        201: "AI response saved successfully.",
        202: "AI request is already being processed."
    };

    if (
        !result ||
        !Object.prototype.hasOwnProperty.call(
            responseMessages,
            result.status
        ) ||
        !result.data ||
        typeof result.data !== "object"
    ) {
        throw chatError(
            503,
            "AI_RESPONSE_INVALID",
            "AI returned an invalid response"
        );
    }

    // ========================================================
    // 6. RETURN STANDARD API RESPONSE
    //
    // 200 = Previously completed request
    // 201 = New assistant response saved
    // 202 = Existing request still processing
    // ========================================================

    return res.status(result.status).json({
        status: result.status,
        success: true,
        message: responseMessages[result.status],
        data: result.data
    });
}

// ============================================================
// ADMIN CHAT CONTROLLERS
// ============================================================

// ============================================================
// 1. GET /chat/admin/conversations
// ============================================================

const listAdminConversations = asyncHandler(
    async (req, res) => {

        const result =
            await chatService.listAdminConversations({
                user: req.user
            });

        res.status(200).json(
            ok(
                "Admin conversations retrieved successfully.",
                result
            )
        );
    }
);

// ============================================================
// 2. POST /chat/admin/conversations
// ============================================================

const createAdminConversation = asyncHandler(
    async (req, res) => {

        requireRole(req.user, ["Admin"]);

        const title = readTitle(req.body);

        const result =
            await chatService.createAdminConversation({
                user: req.user,
                title
            });

        res.status(201).json(
            created(
                "Admin conversation created successfully.",
                result
            )
        );
    }
);

// ============================================================
// 3. GET /chat/admin/conversations/:id
// ============================================================

const getAdminConversation = asyncHandler(
    async (req, res) => {

        const result =
            await chatService.getAdminConversation({
                user: req.user,
                conversationId: req.params.id
            });

        res.status(200).json(
            ok(
                "Admin conversation retrieved successfully.",
                result
            )
        );
    }
);

// ============================================================
// 4. PATCH /chat/admin/conversations/:id
// ============================================================

const renameAdminConversation = asyncHandler(
    async (req, res) => {

        requireRole(req.user, ["Admin"]);

        const title = readTitle(req.body, true);

        const result =
            await chatService.renameAdminConversation({
                user: req.user,
                conversationId: req.params.id,
                title
            });

        res.status(200).json(
            ok(
                "Admin conversation renamed successfully.",
                result
            )
        );
    }
);

// ============================================================
// 5. DELETE /chat/admin/conversations/:id
// ============================================================

const deleteAdminConversation = asyncHandler(
    async (req, res) => {

        const result =
            await chatService.deleteAdminConversation({
                user: req.user,
                conversationId: req.params.id
            });

        if (!result.deleted) {
            throw chatError(
                409,
                "CHAT_DELETE_IN_PROGRESS",
                "Conversation deletion could not be completed"
            );
        }

        res.status(200).json(
            ok(
                "Admin conversation deleted successfully.",
                result
            )
        );
    }
);

// ============================================================
// 6. GET /chat/admin/conversations/:id/messages
// ============================================================

const listAdminMessages = asyncHandler(
    async (req, res) => {

        requireRole(req.user, ["Admin"]);

        const result =
            await chatService.listMessages({
                user: req.user,
                conversationId: req.params.id,
                ...paginationFromQuery(req.query)
            });

        res.status(200).json(
            ok(
                "Admin conversation messages retrieved successfully.",
                result
            )
        );
    }
);

// ============================================================
// 7. POST /chat/admin/conversations/:id/messages
//
// GEMINI AI INTEGRATION
// ============================================================

const sendAdminMessage = asyncHandler(
    (req, res) => executeAiSend(req, res, "admin")
);

// ============================================================
// PHARMACIST AND CUSTOMER DAILY CHAT CONTROLLERS
// ============================================================

// ============================================================
// 8. POST /chat/daily/session
// ============================================================

const openDailySession = asyncHandler(
    async (req, res) => {

        const result =
            await chatService.openDailySession({
                user: req.user
            });

        // 201 = New daily chat.
        // 200 = Existing daily chat restored.

        const response = result.restored
            ? ok(
                "Today's chat session restored successfully.",
                result
            )
            : created(
                "Today's chat session created successfully.",
                result
            );

        res.status(response.status).json(response);
    }
);

// ============================================================
// 9. GET /chat/daily/session/:id/messages
// ============================================================

const listDailyMessages = asyncHandler(
    async (req, res) => {

        requireRole(
            req.user,
            ["Pharmacist", "Customer"]
        );

        const result =
            await chatService.listMessages({
                user: req.user,
                conversationId: req.params.id,
                ...paginationFromQuery(req.query)
            });

        res.status(200).json(
            ok(
                "Daily chat messages retrieved successfully.",
                result
            )
        );
    }
);

// ============================================================
// 10. POST /chat/daily/session/:id/messages
//
// GEMINI AI INTEGRATION
// ============================================================

const sendDailyMessage = asyncHandler(
    (req, res) => executeAiSend(req, res, "daily")
);

// ============================================================
// 11. DELETE /chat/daily/session/:id/messages
// ============================================================

const clearDailyChat = asyncHandler(
    async (req, res) => {

        const result =
            await chatService.clearDailyChat({
                user: req.user,
                conversationId: req.params.id
            });

        res.status(200).json(
            ok(
                "Today's chat messages cleared successfully.",
                result
            )
        );
    }
);

// ============================================================
// EXPORT ALL 11 CHAT CONTROLLERS
// ============================================================

module.exports = {
    listAdminConversations,
    createAdminConversation,
    getAdminConversation,
    renameAdminConversation,
    deleteAdminConversation,
    listAdminMessages,
    sendAdminMessage,

    openDailySession,
    listDailyMessages,
    sendDailyMessage,
    clearDailyChat
};
