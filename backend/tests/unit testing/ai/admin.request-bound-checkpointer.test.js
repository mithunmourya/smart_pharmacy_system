
"use strict";

// Phase 7.28.6C3D3 — Request-bound checkpoint tests.
// Uses a mocked saver and collections.
// Does not call Gemini or modify a real database.

const {
  ObjectId
} = require("mongodb");

const {
  randomUUID
} = require("node:crypto");

jest.mock(
  "../../../ai/agents/admin.agent",
  () => ({
    validateTrustedAdmin: jest.fn(ctx => {
      if (
        ctx?.role !== "Admin" ||
        !Number.isSafeInteger(ctx.userId)
      ) {
        const error =
          new Error("ADMIN_AUTH_REQUIRED");

        error.code =
          "ADMIN_AUTH_REQUIRED";

        error.status = 403;

        throw error;
      }

      return {
        role: "Admin",
        userId: ctx.userId
      };
    })
  })
);

const {
  BINDING_KEY,
  createAdminRequestBoundCheckpointer
} = require(
  "../../../ai/memory/admin.request-bound-checkpointer"
);

// =====================================================
// FIXTURES
// =====================================================

const NOW =
  new Date("2026-12-03T12:00:00Z");

const ADMIN = {
  role: "Admin",
  userId: 101
};

const CONVERSATION_ID =
  new ObjectId();

const CLIENT_REQUEST_ID =
  randomUUID();

const LEASE_ID =
  randomUUID();

const THREAD =
  randomUUID();

const QUESTION =
  "Summarize stock.";

const cfg = () => ({
  configurable: {
    thread_id: THREAD
  }
});

function state(overrides = {}) {
  return {
    status: "ready",

    validatedQuestion: QUESTION,

    pendingDecision: null,

    exchanges: [],

    toolResults: [],

    toolCallCount: 0,

    reasoningRounds: 0,

    ...overrides
  };
}

function setup(overrides = {}) {
  const conversation = {
    _id: CONVERSATION_ID,

    userId: 101,

    role: "Admin",

    kind: "admin",

    status: "active",

    graphThreadId: THREAD,

    memoryVersion: 0,

    activeRequest: {
      clientRequestId:
        CLIENT_REQUEST_ID,

      leaseId:
        LEASE_ID,

      memoryVersion: 0,

      expiresAt:
        new Date(
          NOW.getTime() + 180000
        )
    },

    ...overrides.conversation
  };

  const user = {
    _id: new ObjectId(),

    content: QUESTION,

    requestStatus:
      "processing",

    ...overrides.user
  };

  let tuple =
    overrides.tuple ?? {
      metadata: {},

      checkpoint: {
        channel_values: state()
      },

      pendingWrites: []
    };

  const checkpointer = {
    marker: "original-saver",

    getNextVersion() {
      return this.marker;
    },

    getTuple:
      jest.fn(async () => tuple),

    put: jest.fn(
      async (
        config,
        checkpoint,
        metadata
      ) => {
        tuple = {
          checkpoint,
          metadata,
          pendingWrites: []
        };

        return config;
      }
    ),

    putWrites:
      jest.fn(
        async () => undefined
      ),

    list: jest.fn(
      async function* () {
        yield tuple;
      }
    ),

    deleteThread:
      jest.fn()
  };

  const conversationsCollection = {
    findOne: jest.fn(
      async () => conversation
    )
  };

  const messagesCollection = {
    findOne: jest.fn(
      async () => user
    )
  };

  const input = {
    checkpointer,

    conversationsCollection,

    messagesCollection,

    trustedAuthContext:
      ADMIN,

    conversationId:
      CONVERSATION_ID.toHexString(),

    clientRequestId:
      CLIENT_REQUEST_ID,

    leaseId:
      LEASE_ID,

    graphThreadId:
      THREAD,

    memoryVersion: 0,

    now: () => NOW,

    ...overrides.args
  };

  const bound =
    createAdminRequestBoundCheckpointer(
      input
    );

  return {
    bound,
    checkpointer,
    conversationsCollection,
    messagesCollection,
    conversation,
    user
  };
}

async function stamp(
  s,
  savedState = state(),
  metadata = {
    source: "loop",
    step: 2
  }
) {
  return s.bound.put(
    cfg(),

    {
      channel_values:
        savedState
    },

    metadata,

    {}
  );
}

// =====================================================
// UNIT TESTS
// =====================================================

describe(
  "Phase 7.28.6C3D3 — request-bound checkpoint safeguards",
  () => {

    test(
      "stamps server-owned request IDs while preserving LangGraph metadata",
      async () => {
        const s = setup();

        const metadata = {
          source: "loop",
          step: 2,
          writes: {
            reason: true
          }
        };

        await stamp(
          s,
          state(),
          metadata
        );

        const saved =
          s.checkpointer.put.mock.calls[0][2];

        expect(saved).toMatchObject({
          source: "loop",
          step: 2,

          writes: {
            reason: true
          },

          [BINDING_KEY]: {
            clientRequestId:
              CLIENT_REQUEST_ID,

            leaseId:
              LEASE_ID,

            graphThreadId:
              THREAD,

            memoryVersion: 0
          }
        });

        expect(
          metadata
        ).not.toHaveProperty(
          BINDING_KEY
        );
      }
    );

    test(
      "caller-supplied binding in metadata is overwritten",
      async () => {
        const s = setup();

        await stamp(
          s,
          state(),
          {
            [BINDING_KEY]: {
              clientRequestId:
                randomUUID()
            }
          }
        );

        expect(
          s.checkpointer.put.mock.calls[0][2][
            BINDING_KEY
          ].clientRequestId
        ).toBe(
          CLIENT_REQUEST_ID
        );
      }
    );

    test(
      "a mismatched thread cannot read or write checkpoints",
      async () => {
        const s = setup();

        const wrong = {
          configurable: {
            thread_id:
              randomUUID()
          }
        };

        await expect(
          s.bound.getTuple(
            wrong
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_THREAD_MISMATCH"
        });

        await expect(
          s.bound.put(
            wrong,
            {},
            {},
            {}
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_THREAD_MISMATCH"
        });

        expect(
          s.checkpointer.getTuple
        ).not.toHaveBeenCalled();

        expect(
          s.checkpointer.put
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "only the authenticated conversation owner may write",
      async () => {
        const s = setup({
          conversation: {
            userId: 999
          }
        });

        s.conversationsCollection.findOne
          .mockResolvedValue(null);

        await expect(
          stamp(s)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });

        expect(
          s.checkpointer.put
        ).not.toHaveBeenCalled();

        expect(
          s.conversationsCollection.findOne
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: 101
          })
        );
      }
    );

    test(
      "a replaced lease cannot write a checkpoint",
      async () => {
        const s = setup({
          conversation: {
            activeRequest: {
              clientRequestId:
                CLIENT_REQUEST_ID,

              leaseId:
                randomUUID(),

              memoryVersion: 0,

              expiresAt:
                new Date(
                  NOW.getTime() + 180000
                )
            }
          }
        });

        await expect(
          stamp(s)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          s.checkpointer.put
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "expired leases block checkpoint writes and pending writes",
      async () => {
        const s = setup({
          conversation: {
            activeRequest: {
              clientRequestId:
                CLIENT_REQUEST_ID,

              leaseId:
                LEASE_ID,

              memoryVersion: 0,

              expiresAt:
                new Date(
                  NOW.getTime() - 1
                )
            }
          }
        });

        await expect(
          stamp(s)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE"
        });

        await expect(
          s.bound.putWrites(
            cfg(),

            [
              [
                "result",
                "data"
              ]
            ],

            "task1"
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE"
        });

        expect(
          s.checkpointer.putWrites
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "current lease permits delegated LangGraph pending writes",
      async () => {
        const s = setup();

        const writes = [
          [
            "result",
            "data"
          ]
        ];

        await s.bound.putWrites(
          cfg(),

          writes,

          "task1",

          "/reason"
        );

        expect(
          s.checkpointer.putWrites
        ).toHaveBeenCalledWith(
          cfg(),

          writes,

          "task1",

          "/reason"
        );
      }
    );

    test(
      "bound reasoning checkpoint is recognized but NOT authorized to resume",
      async () => {
        const s = setup();

        await stamp(s);

        await expect(
          s.bound.inspectRecoveryCandidate()
        ).resolves.toEqual({
          status:
            "bound_reasoning_checkpoint",

          leaseExpired: false,

          nextAction:
            "manual_review"
        });

        expect(
          s.checkpointer.put
        ).toHaveBeenCalledTimes(1);

        expect(
          s.checkpointer.getTuple
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "expired lease can be inspected but never silently renewed",
      async () => {
        const s = setup();

        await stamp(s);

        s.conversation.activeRequest.expiresAt =
          new Date(
            NOW.getTime() - 1
          );

        await expect(
          s.bound.inspectRecoveryCandidate()
        ).resolves.toMatchObject({
          leaseExpired: true,

          nextAction:
            "manual_review"
        });
      }
    );

    test(
      "checkpoint without binding is not eligible",
      async () => {
        const s = setup();

        await expect(
          s.bound.inspectRecoveryCandidate()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_REQUEST_UNBOUND",

          status: 409
        });
      }
    );

    test(
      "binding to a different lease is rejected",
      async () => {
        const s = setup();

        await stamp(s);

        s.checkpointer.getTuple
          .mockResolvedValue({
            metadata: {
              [BINDING_KEY]: {
                clientRequestId:
                  CLIENT_REQUEST_ID,

                leaseId:
                  randomUUID(),

                graphThreadId:
                  THREAD,

                memoryVersion: 0
              }
            },

            checkpoint: {
              channel_values:
                state()
            }
          });

        await expect(
          s.bound.inspectRecoveryCandidate()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_REQUEST_UNBOUND"
        });
      }
    );

    test(
      "saved user request must match the binding and still be processing",
      async () => {
        const s = setup({
          user: {
            requestStatus:
              "completed"
          }
        });

        await stamp(s);

        await expect(
          s.bound.inspectRecoveryCandidate()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_REQUEST_UNBOUND"
        });
      }
    );

    test(
      "question mismatch refuses a checkpoint from another turn",
      async () => {
        const s = setup();

        await stamp(
          s,
          state({
            validatedQuestion:
              "Previous question"
          })
        );

        await expect(
          s.bound.inspectRecoveryCandidate()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_UNSAFE_RESUME"
        });
      }
    );

    test(
      "planned tools cannot be considered for recovery",
      async () => {
        const s = setup();

        await stamp(
          s,
          state({
            status:
              "tool_calls_planned",

            pendingDecision: {
              toolCalls: []
            }
          })
        );

        await expect(
          s.bound.inspectRecoveryCandidate()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_UNSAFE_RESUME"
        });
      }
    );

    test(
      "unapplied checkpoint writes fail closed",
      async () => {
        const s = setup();

        await stamp(s);

        s.checkpointer.getTuple
          .mockResolvedValue({
            metadata:
              s.checkpointer.put.mock.calls[0][2],

            checkpoint: {
              channel_values:
                state()
            },

            pendingWrites: [
              [
                "task",
                "write",
                "value"
              ]
            ]
          });

        await expect(
          s.bound.inspectRecoveryCandidate()
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_UNSAFE_RESUME"
        });
      }
    );

    test(
      "delegates inherited saver helpers and blocks destructive thread deletion",
      () => {
        const s = setup();

        expect(
          s.bound.getNextVersion()
        ).toBe(
          "original-saver"
        );

        expect(
          s.bound.deleteThread
        ).toBeUndefined();

        expect(
          s.checkpointer.deleteThread
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "list only reveals the backend-bound thread",
      async () => {
        const s = setup();

        const rows = [];

        for await (
          const entry of s.bound.list(
            cfg()
          )
        ) {
          rows.push(entry);
        }

        expect(
          rows
        ).toHaveLength(1);

        expect(
          s.checkpointer.list
        ).toHaveBeenCalledWith(
          cfg(),

          undefined
        );
      }
    );

    test(
      "bad dependencies and non-Admin auth fail closed",
      () => {
        expect(
          () =>
            createAdminRequestBoundCheckpointer({})
        ).toThrow(
          "ADMIN_CHECKPOINT_BINDING_CONFIG_INVALID"
        );

        expect(
          () =>
            setup({
              args: {
                trustedAuthContext: {
                  role: "Customer",
                  userId: 101
                }
              }
            })
        ).toThrow(
          "ADMIN_AUTH_REQUIRED"
        );
      }
    );
  }
);
