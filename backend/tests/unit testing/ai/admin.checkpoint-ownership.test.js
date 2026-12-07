
"use strict";

// =====================================================
// PHASE 7.28.4 — CHECKPOINT OWNERSHIP TESTS
//
// 10 tests:
// - Owned conversation
// - Cross-Admin isolation
// - Invalid role
// - Invalid conversation ID
// - Deleted conversation
// - Invalid checkpoint thread
// - Forged client fields
// - Separate conversation threads
// - MongoDB failure
// - Cancellation forwarding
// =====================================================

const {
  randomUUID
} = require("node:crypto");

const {
  ObjectId
} = require("mongodb");

// =====================================================
// MOCK AGENT FACTORY
// =====================================================

jest.mock(
  "../../../ai/agents/admin.multi-step.agent",
  () => ({
    createAdminMultiStepGraph: jest.fn()
  })
);

const {
  createAdminMultiStepGraph
} = require(
  "../../../ai/agents/admin.multi-step.agent"
);

const {
  createAdminCheckpointRunner
} = require(
  "../../../ai/memory/admin.checkpoint-ownership"
);

// =====================================================
// TEST DATA
// =====================================================

const ADMIN_A = {
  userId: 101,
  role: "Admin"
};

const ADMIN_B = {
  userId: 202,
  role: "Admin"
};

const QUESTION =
  "Analyze November sales.";

// =====================================================
// CREATE MOCK CONVERSATION
// =====================================================

function makeConversation({
  _id = new ObjectId(),
  userId = ADMIN_A.userId,
  role = "Admin",
  kind = "admin",
  status = "active",
  graphThreadId = randomUUID()
} = {}) {

  return {
    _id,
    userId,
    role,
    kind,
    status,
    graphThreadId
  };
}

// =====================================================
// TEST HARNESS
// =====================================================

function createHarness(records = []) {

  // Emulate MongoDB's filtered findOne behavior.

  const collection = {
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

            !filter.status.$nin.includes(
              doc.status
            )
        ) ?? null
    )
  };

  // Mock the supported checkpoint interface.

  const checkpointer =
    Object.fromEntries(
      [
        "getTuple",
        "put",
        "putWrites",
        "list"
      ].map(
        method => [
          method,
          jest.fn()
        ]
      )
    );

  const invokeGraph = jest.fn(
    async () => ({
      status: "completed",
      answer: "Verified"
    })
  );

  createAdminMultiStepGraph
    .mockImplementation(
      () => ({
        invoke: invokeGraph
      })
    );

  const reasonAboutQuestion =
    jest.fn();

  const runner =
    createAdminCheckpointRunner({
      conversationsCollection: collection,
      checkpointer,
      reasonAboutQuestion
    });

  return {
    runner,
    collection,
    checkpointer,
    invokeGraph,
    reasonAboutQuestion
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.28.4 — Admin checkpoint ownership",
  () => {

    // ===============================================
    // TEST 1 — OWNED CONVERSATION
    // ===============================================

    test(
      "uses only the stored thread ID after querying the authenticated owner",
      async () => {

        const doc =
          makeConversation();

        const h =
          createHarness([doc]);

        await expect(
          h.runner.invoke({
            trustedAuthContext:
              ADMIN_A,

            conversationId:
              doc._id.toHexString(),

            question: QUESTION
          })
        ).resolves.toMatchObject({
          status: "completed"
        });

        expect(
          h.collection.findOne
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            _id: doc._id,
            userId: ADMIN_A.userId,
            role: "Admin",
            kind: "admin"
          }),

          expect.objectContaining({
            projection:
              expect.any(Object)
          })
        );

        expect(
          createAdminMultiStepGraph
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            trustedAuthContext:
              ADMIN_A,

            checkpointer:
              h.checkpointer,

            reasonAboutQuestion:
              h.reasonAboutQuestion,

            graphThreadId:
              doc.graphThreadId
          })
        );

        expect(
          h.invokeGraph
        ).toHaveBeenCalledWith({
          question: QUESTION
        });
      }
    );

    // ===============================================
    // TEST 2 — CROSS-ADMIN ISOLATION
    // ===============================================

    test(
      "other Admin and unknown conversation both return the same 404",
      async () => {

        const doc =
          makeConversation();

        const h =
          createHarness([doc]);

        for (
          const [auth, id]
          of [
            [
              ADMIN_B,
              doc._id.toHexString()
            ],
            [
              ADMIN_A,
              new ObjectId().toHexString()
            ]
          ]
        ) {

          await expect(
            h.runner.invoke({
              trustedAuthContext: auth,
              conversationId: id,
              question: QUESTION
            })
          ).rejects.toMatchObject({
            code:
              "ADMIN_CONVERSATION_NOT_FOUND",
            status: 404
          });
        }

        expect(
          createAdminMultiStepGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 3 — INVALID ROLE
    // ===============================================

    test(
      "non-Admin role is rejected before MongoDB lookup",
      async () => {

        const doc =
          makeConversation();

        const h =
          createHarness([doc]);

        await expect(
          h.runner.invoke({
            trustedAuthContext: {
              role: "Customer",
              userId: 101
            },

            conversationId:
              doc._id.toHexString(),

            question: QUESTION
          })
        ).rejects.toThrow(
          "ADMIN_AUTH_REQUIRED"
        );

        expect(
          h.collection.findOne
        ).not.toHaveBeenCalled();

        expect(
          createAdminMultiStepGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 4 — INVALID ID
    // ===============================================

    test(
      "invalid conversation ID fails before MongoDB lookup",
      async () => {

        const h =
          createHarness();

        await expect(
          h.runner.invoke({
            trustedAuthContext:
              ADMIN_A,

            conversationId:
              "not-an-object-id",

            question: QUESTION
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_ID_INVALID",
          status: 400
        });

        expect(
          h.collection.findOne
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 5 — DELETED CONVERSATIONS
    // ===============================================

    test(
      "deleted or deleting conversations cannot open checkpoints",
      async () => {

        const deleted =
          makeConversation({
            status: "deleted"
          });

        const deleting =
          makeConversation({
            status: "deleting"
          });

        const h =
          createHarness([
            deleted,
            deleting
          ]);

        for (
          const doc of [
            deleted,
            deleting
          ]
        ) {

          await expect(
            h.runner.invoke({
              trustedAuthContext:
                ADMIN_A,

              conversationId:
                doc._id.toHexString(),

              question: QUESTION
            })
          ).rejects.toMatchObject({
            code:
              "ADMIN_CONVERSATION_NOT_FOUND",
            status: 404
          });
        }

        expect(
          createAdminMultiStepGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 6 — INVALID STORED THREAD
    // ===============================================

    test(
      "invalid stored thread ID prevents invocation",
      async () => {

        const doc =
          makeConversation({
            graphThreadId:
              "unsafe-thread"
          });

        const h =
          createHarness([doc]);

        await expect(
          h.runner.invoke({
            trustedAuthContext:
              ADMIN_A,

            conversationId:
              doc._id.toHexString(),

            question: QUESTION
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_THREAD_INVALID",
          status: 503
        });

        expect(
          createAdminMultiStepGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 7 — FORGED CLIENT FIELDS
    // ===============================================

    test(
      "forged client thread, role and userId fields are ignored",
      async () => {

        const doc =
          makeConversation();

        const h =
          createHarness([doc]);

        await h.runner.invoke({
          trustedAuthContext:
            ADMIN_A,

          conversationId:
            doc._id.toHexString(),

          question: QUESTION,

          graphThreadId:
            randomUUID(),

          userId: 999,

          role: "Customer"
        });

        expect(
          createAdminMultiStepGraph
            .mock.calls[0][0]
            .graphThreadId
        ).toBe(
          doc.graphThreadId
        );

        expect(
          createAdminMultiStepGraph
            .mock.calls[0][0]
            .trustedAuthContext
        ).toEqual(
          ADMIN_A
        );
      }
    );

    // ===============================================
    // TEST 8 — SEPARATE THREADS
    // ===============================================

    test(
      "two owned conversations bind two distinct checkpoint threads",
      async () => {

        const a =
          makeConversation();

        const b =
          makeConversation();

        const h =
          createHarness([
            a,
            b
          ]);

        for (
          const doc of [
            a,
            b
          ]
        ) {
          await h.runner.invoke({
            trustedAuthContext:
              ADMIN_A,

            conversationId:
              doc._id.toHexString(),

            question: QUESTION
          });
        }

        expect(
          createAdminMultiStepGraph
            .mock.calls.map(
              ([options]) =>
                options.graphThreadId
            )
        ).toEqual([
          a.graphThreadId,
          b.graphThreadId
        ]);

        expect(
          a.graphThreadId
        ).not.toBe(
          b.graphThreadId
        );
      }
    );

    // ===============================================
    // TEST 9 — MONGODB FAILURE
    // ===============================================

    test(
      "MongoDB lookup failure stops execution without leaking details",
      async () => {

        const doc =
          makeConversation();

        const h =
          createHarness([doc]);

        h.collection.findOne
          .mockRejectedValueOnce(
            new Error(
              "secret connection error"
            )
          );

        await expect(
          h.runner.invoke({
            trustedAuthContext:
              ADMIN_A,

            conversationId:
              doc._id.toHexString(),

            question: QUESTION
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_LOOKUP_FAILED",
          status: 503
        });

        expect(
          createAdminMultiStepGraph
        ).not.toHaveBeenCalled();
      }
    );

    // ===============================================
    // TEST 10 — CANCELLATION FORWARDING
    // ===============================================

    test(
      "forwards the cancellation signal to the owned graph",
      async () => {

        const doc =
          makeConversation();

        const h =
          createHarness([doc]);

        const controller =
          new AbortController();

        await h.runner.invoke({
          trustedAuthContext:
            ADMIN_A,

          conversationId:
            doc._id.toHexString(),

          question: QUESTION,

          signal:
            controller.signal
        });

        expect(
          h.invokeGraph
        ).toHaveBeenCalledWith(
          {
            question: QUESTION
          },

          {
            signal:
              controller.signal
          }
        );
      }
    );
  }
);
