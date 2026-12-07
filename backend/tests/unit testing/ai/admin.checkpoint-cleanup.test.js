
"use strict";

// =====================================================
// PHASE 7.28.6A — ADMIN CHECKPOINT CLEANUP TESTS
//
// MongoDB and MongoDBSaver are mocked.
// No actual database records will be deleted.
// =====================================================

const {
  randomUUID
} = require("node:crypto");

const {
  ObjectId
} = require("mongodb");

const {
  createAdminCheckpointCleanup
} = require(
  "../../../ai/memory/admin.checkpoint-cleanup"
);

// =====================================================
// AUTHENTICATED USERS
// =====================================================

const ADMIN_A = {
  userId: 101,
  role: "Admin"
};

const ADMIN_B = {
  userId: 202,
  role: "Admin"
};

// =====================================================
// MOCK CONVERSATION
// =====================================================

function conversation(overrides = {}) {
  return {
    _id: new ObjectId(),

    userId: 101,

    role: "Admin",

    kind: "admin",

    status: "deleting",

    graphThreadId: randomUUID(),

    activeRequest: null,

    ...overrides
  };
}

// =====================================================
// TEST HARNESS
// =====================================================

function harness(records = []) {

  const conversationsCollection = {
    findOne: jest.fn(
      async filter =>
        records.find(
          doc =>
            String(doc._id) ===
              String(filter._id) &&

            doc.userId ===
              filter.userId &&

            doc.role ===
              filter.role &&

            doc.kind ===
              filter.kind &&

            doc.status ===
              filter.status
        ) ?? null
    )
  };

  const checkpointer = {
    deleteThread: jest.fn()
      .mockResolvedValue(undefined)
  };

  const service =
    createAdminCheckpointCleanup({
      conversationsCollection,
      checkpointer
    });

  return {
    service,
    conversationsCollection,
    checkpointer
  };
}

// =====================================================
// EXECUTION HELPER
// =====================================================

function cleanup(
  h,
  doc,
  auth = ADMIN_A,
  extras = {}
) {
  return h.service.cleanup({
    trustedAuthContext: auth,

    conversationId:
      doc._id.toHexString(),

    ...extras
  });
}

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.28.6A — Owned Admin checkpoint cleanup",
  () => {

    test(
      "deletes only the stored thread of a deleting, owned Admin conversation",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await expect(
          cleanup(h, doc)
        ).resolves.toEqual({
          checkpointDeleted: true
        });

        expect(
          h.conversationsCollection.findOne
        ).toHaveBeenCalledWith(
          {
            _id: doc._id,
            userId: ADMIN_A.userId,
            role: "Admin",
            kind: "admin",
            status: "deleting"
          },

          expect.objectContaining({
            projection:
              expect.any(Object)
          })
        );

        expect(
          h.checkpointer.deleteThread
        ).toHaveBeenCalledTimes(1);

        expect(
          h.checkpointer.deleteThread
        ).toHaveBeenCalledWith(
          doc.graphThreadId
        );
      }
    );

    test(
      "does not expose another Admin's checkpoint",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await expect(
          cleanup(h, doc, ADMIN_B)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",
          status: 404
        });

        expect(
          h.checkpointer.deleteThread
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "unknown conversation returns the same 404 as unauthorized access",
      async () => {
        const doc = conversation();
        const h = harness([]);

        await expect(
          cleanup(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",
          status: 404
        });

        expect(
          h.checkpointer.deleteThread
        ).not.toHaveBeenCalled();
      }
    );

    test.each([
      "active",
      "deleted"
    ])(
      "will not delete checkpoints for a %s conversation",
      async status => {
        const doc = conversation({
          status
        });

        const h = harness([doc]);

        await expect(
          cleanup(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",
          status: 404
        });

        expect(
          h.checkpointer.deleteThread
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects non-Admin identity before MongoDB lookup",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await expect(
          cleanup(h, doc, {
            role: "Customer",
            userId: 101
          })
        ).rejects.toThrow(
          "ADMIN_AUTH_REQUIRED"
        );

        expect(
          h.conversationsCollection.findOne
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "rejects invalid conversation IDs without MongoDB lookup",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await expect(
          cleanup(
            h,
            doc,
            ADMIN_A,
            {
              conversationId: "bad-id"
            }
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_ID_INVALID",
          status: 400
        });

        expect(
          h.conversationsCollection.findOne
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "ignores caller-provided thread IDs and user fields",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await cleanup(
          h,
          doc,
          ADMIN_A,
          {
            graphThreadId: randomUUID(),
            thread_id: randomUUID(),
            role: "Customer",
            userId: 999
          }
        );

        expect(
          h.checkpointer.deleteThread
        ).toHaveBeenCalledWith(
          doc.graphThreadId
        );
      }
    );

    test(
      "rejects an invalid server-stored graph thread ID",
      async () => {
        const doc = conversation({
          graphThreadId:
            "untrusted-thread"
        });

        const h = harness([doc]);

        await expect(
          cleanup(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_THREAD_INVALID",
          status: 503
        });

        expect(
          h.checkpointer.deleteThread
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "blocks cleanup while a request lease remains active",
      async () => {
        const doc = conversation({
          activeRequest: {
            requestId: "r1"
          }
        });

        const h = harness([doc]);

        await expect(
          cleanup(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_REQUEST_ACTIVE",
          status: 409
        });

        expect(
          h.checkpointer.deleteThread
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "normalizes MongoDB lookup failures and does not delete checkpoints",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.conversationsCollection.findOne
          .mockRejectedValueOnce(
            new Error(
              "mongodb://secret-password"
            )
          );

        await expect(
          cleanup(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_LOOKUP_FAILED",
          status: 503
        });

        expect(
          h.checkpointer.deleteThread
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "normalizes deletion failures so caller can retry cleanup",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        h.checkpointer.deleteThread
          .mockRejectedValueOnce(
            new Error(
              "MongoDB transient error"
            )
          );

        await expect(
          cleanup(h, doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_DELETE_FAILED",
          status: 503
        });

        expect(
          h.checkpointer.deleteThread
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "supports repeating cleanup while the record remains in deleting state",
      async () => {
        const doc = conversation();
        const h = harness([doc]);

        await cleanup(h, doc);
        await cleanup(h, doc);

        expect(
          h.checkpointer.deleteThread
        ).toHaveBeenNthCalledWith(
          1,
          doc.graphThreadId
        );

        expect(
          h.checkpointer.deleteThread
        ).toHaveBeenNthCalledWith(
          2,
          doc.graphThreadId
        );
      }
    );
  }
);
