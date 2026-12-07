
"use strict";

const express = require("express");

// Existing authentication and authorization middleware
const authenticate = require("../middleware/auth.middleware");
const authorize = require("../middleware/role.middleware");

// AI chatbot controller
const chatController = require("../controllers/chat.controller");
const { ensureAdminCheckpointsDeleted } = require("../ai/services/admin.checkpoint-delete.middleware");

// Main chatbot router
const router = express.Router();

// Separate routers for role-based chatbot access
const adminRouter = express.Router();
const dailyRouter = express.Router();

// ============================================================
// AUTHENTICATION
// ============================================================

// Every chatbot API requires a valid JWT.
// Existing middleware verifies the token and loads req.user
// using the current MySQL/TiDB user record.
router.use(authenticate);

// ============================================================
// ADMIN ROUTES - 7 ENDPOINTS
// ============================================================

// 1. GET  /chat/admin/conversations
// 2. POST /chat/admin/conversations
adminRouter
    .route("/conversations")
    .get(chatController.listAdminConversations)
    .post(chatController.createAdminConversation);

// 3. GET    /chat/admin/conversations/:id
// 4. PATCH  /chat/admin/conversations/:id
// 5. DELETE /chat/admin/conversations/:id
adminRouter
    .route("/conversations/:id")
    .get(chatController.getAdminConversation)
    .patch(chatController.renameAdminConversation)
    .delete(ensureAdminCheckpointsDeleted, chatController.deleteAdminConversation);

// 6. GET  /chat/admin/conversations/:id/messages
// 7. POST /chat/admin/conversations/:id/messages
adminRouter
    .route("/conversations/:id/messages")
    .get(chatController.listAdminMessages)
    .post(chatController.sendAdminMessage);

// Only Admin users can access the Admin router.
router.use(
    "/admin",
    authorize("Admin"),
    adminRouter
);

// ============================================================
// PHARMACIST AND CUSTOMER ROUTES - 4 ENDPOINTS
// ============================================================

// 8. POST /chat/daily/session
dailyRouter
    .route("/session")
    .post(chatController.openDailySession);

// 9.  GET    /chat/daily/session/:id/messages
// 10. POST   /chat/daily/session/:id/messages
// 11. DELETE /chat/daily/session/:id/messages
dailyRouter
    .route("/session/:id/messages")
    .get(chatController.listDailyMessages)
    .post(chatController.sendDailyMessage)
    .delete(chatController.clearDailyChat);

// Only Pharmacist and Customer users can access daily chats.
router.use(
    "/daily",
    authorize("Pharmacist", "Customer"),
    dailyRouter
);

// ============================================================
// EXPORT CHAT ROUTER
// ============================================================

module.exports = router;
