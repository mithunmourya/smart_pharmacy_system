"use strict";

// Route guard: finish owned LangGraph thread cleanup before the existing
// chat.service deletes transcript and conversation metadata.
// No client-supplied graph thread IDs are ever accepted.

const { ObjectId } = require("mongodb");
const chatModel = require("../../models/chat.model");

const HEX_ID = /^[0-9a-f]{24}$/i;
let registeredCleanup = null;

function registerAdminCheckpointCleanup({ cleanup } = {}) {
  if (registeredCleanup) {
    throw new Error("ADMIN_CHECKPOINT_CLEANUP_ALREADY_REGISTERED");
  }
  if (typeof cleanup?.cleanup !== "function") {
    throw new Error("ADMIN_CHECKPOINT_CLEANUP_INVALID");
  }
  registeredCleanup = cleanup;
}

function respond(res, status, message) {
  return res.status(status).json({
    status,
    success: false,
    message,
    data: null
  });
}

async function ensureAdminCheckpointsDeleted(req, res, next) {
  // Before startup registration, legacy chat behavior is unchanged.
  // The production server registers this guard before app.listen().
  if (!registeredCleanup) return next();

  const id = req.params.id;
  const userId = req.user?.userId;
  if (typeof id !== "string" || !HEX_ID.test(id)) {
    return respond(res, 400, "Invalid conversation ID.");
  }
  if (req.user?.role !== "Admin" ||
      !Number.isSafeInteger(userId) || userId <= 0) {
    return respond(res, 403, "Access denied.");
  }

  try {
    const collection = chatModel.getChatConversationsCollection();
    const owned = {
      _id: new ObjectId(id),
      userId,
      role: "Admin",
      kind: "admin"
    };
    const conversation = await collection.findOne({
      ...owned,
      status: { $in: ["active", "deleting"] }
    });
    if (!conversation) {
      return respond(res, 404, "Conversation not found.");
    }

    if (conversation.status === "active") {
      const marked = await chatModel.markAdminConversationDeleting({
        conversationId: id,
        userId
      });
      if (!marked) {
        return respond(res, 409, "Conversation state changed during deletion.");
      }
    }

    // Cleanup service independently rechecks owner, status and thread UUID.
    // If it fails, the 'deleting' record remains hidden and retryable.
    await registeredCleanup.cleanup({
      trustedAuthContext: { userId, role: "Admin" },
      conversationId: id
    });

    // Existing chat controller now removes messages and the metadata record.
    return next();
  } catch (error) {
    if (error?.status === 404) return respond(res, 404, "Conversation not found.");
    if (error?.status === 409) return respond(res, 409, "Conversation deletion requires recovery.");
    return respond(res, 503, "Conversation deletion is temporarily unavailable.");
  }
}

module.exports = {
  registerAdminCheckpointCleanup,
  ensureAdminCheckpointsDeleted
};
