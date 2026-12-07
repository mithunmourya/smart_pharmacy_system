
"use strict";

// Phase 7.29.2B: read-only compatibility audit for existing Admin chats.
// Does not migrate conversations, replace leases, or delete checkpoints.

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function error(code, status = 503) {
  const e = new Error(code);
  e.code = code;
  e.status = status;
  return e;
}

function isUuid(value) {
  return typeof value === "string" && UUID_V4.test(value);
}

function isNonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function requireValidConversation(doc, threads, time) {
  if (
    !doc ||
    typeof doc !== "object" ||
    !Number.isSafeInteger(doc.userId) ||
    doc.userId <= 0 ||
    doc.role !== "Admin" ||
    doc.kind !== "admin" ||
    !["active", "deleting"].includes(doc.status) ||
    !Number.isInteger(doc.adminSlot) ||
    doc.adminSlot < 1 ||
    doc.adminSlot > 5 ||
    !isUuid(doc.graphThreadId) ||
    !isNonnegativeInteger(doc.memoryVersion) ||
    !isNonnegativeInteger(doc.lastSequence) ||
    !Object.prototype.hasOwnProperty.call(doc, "activeRequest")
  ) {
    throw error("ADMIN_CONVERSATION_SCHEMA_NOT_READY");
  }

  if (threads.has(doc.graphThreadId)) {
    throw error("ADMIN_GRAPH_THREAD_DUPLICATED");
  }

  threads.add(doc.graphThreadId);

  const lease = doc.activeRequest;

  if (lease == null) {
    return {
      active: false,
      expired: false
    };
  }

  if (
    typeof lease !== "object" ||
    Array.isArray(lease) ||
    Object.prototype.hasOwnProperty.call(lease, "leaseExpiresAt") ||
    !isUuid(lease.leaseId) ||
    !isUuid(lease.clientRequestId) ||
    lease.memoryVersion !== doc.memoryVersion ||
    !(lease.startedAt instanceof Date) ||
    !(lease.expiresAt instanceof Date) ||
    !Number.isFinite(lease.startedAt.getTime()) ||
    !Number.isFinite(lease.expiresAt.getTime()) ||
    lease.expiresAt.getTime() <= lease.startedAt.getTime() ||
    lease.expiresAt.getTime() - lease.startedAt.getTime() > 600000
  ) {
    throw error("ADMIN_CONVERSATION_LEGACY_LEASE_DETECTED");
  }

  return {
    active: true,
    expired: lease.expiresAt.getTime() <= time.getTime()
  };
}

// =====================================================
// CREATE ADMIN CONVERSATION READINESS AUDIT
// =====================================================

function createAdminConversationSchemaReadiness({
  conversationsCollection,
  now = () => new Date(),
  maxRecords = 100000
} = {}) {

  if (
    typeof conversationsCollection?.find !== "function" ||
    typeof now !== "function" ||
    !Number.isSafeInteger(maxRecords) ||
    maxRecords < 1 ||
    maxRecords > 100000
  ) {
    throw error("ADMIN_CONVERSATION_AUDIT_CONFIG_INVALID", 500);
  }

  async function assertReady() {
    const time = now();

    if (
      !(time instanceof Date) ||
      !Number.isFinite(time.getTime())
    ) {
      throw error("ADMIN_CONVERSATION_AUDIT_CLOCK_INVALID", 500);
    }

    const seenThreads = new Set();

    let checked = 0;
    let activeLeases = 0;
    let expiredLeases = 0;
    let deletingConversations = 0;

    try {
      const cursor = conversationsCollection.find(
        {
          role: "Admin",
          kind: "admin"
        },
        {
          projection: {
            _id: 1,
            userId: 1,
            role: 1,
            kind: 1,
            status: 1,
            adminSlot: 1,
            graphThreadId: 1,
            memoryVersion: 1,
            lastSequence: 1,
            activeRequest: 1
          }
        }
      );

      for await (const doc of cursor) {
        checked += 1;

        if (checked > maxRecords) {
          throw error("ADMIN_CONVERSATION_AUDIT_LIMIT_EXCEEDED");
        }

        const lease = requireValidConversation(
          doc,
          seenThreads,
          time
        );

        if (lease.active) activeLeases += 1;
        if (lease.expired) expiredLeases += 1;

        if (doc.status === "deleting") {
          deletingConversations += 1;
        }
      }

    } catch (e) {
      if (
        typeof e?.code === "string" &&
        e.code.startsWith("ADMIN_")
      ) {
        throw e;
      }

      throw error("ADMIN_CONVERSATION_AUDIT_READ_FAILED");
    }

    // Expired leases are never reclaimed here.
    // Request preflight must continue to block them
    // until explicit recovery is performed.

    return Object.freeze({
      ready: true,
      checked,
      activeLeases,
      expiredLeases,
      deletingConversations
    });
  }

  return Object.freeze({
    assertReady
  });
}

module.exports = {
  createAdminConversationSchemaReadiness
};
