
"use strict";

// Phase 7.28.6C3D2 — read-only checkpoint decision tests.

const { ObjectId } = require("mongodb");
const { randomUUID } = require("node:crypto");

jest.mock("../../../ai/agents/admin.agent", () => ({
  validateTrustedAdmin: jest.fn(ctx => {
    if (
      ctx?.role !== "Admin" ||
      !Number.isSafeInteger(ctx.userId)
    ) {
      const error = new Error("ADMIN_AUTH_REQUIRED");
      error.code = "ADMIN_AUTH_REQUIRED";
      error.status = 403;
      throw error;
    }

    return {
      role: "Admin",
      userId: ctx.userId
    };
  })
}));

const {
  createAdminCheckpointRecoveryDecision
} = require("../../../ai/memory/admin.checkpoint-recovery-decision");

// =====================================================
// FIXTURES
// =====================================================

const ADMIN = {
  role: "Admin",
  userId: 101
};

const OBJECT_ID = new ObjectId();
const THREAD = randomUUID();

const REQUEST = {
  trustedAuthContext: ADMIN,
  conversationId: OBJECT_ID.toHexString(),
  clientRequestId: randomUUID(),
  content: "Summarize stock."
};

function tuple(status, extra = {}) {
  return {
    checkpoint: {
      channel_values: {
        status,
        validatedQuestion: REQUEST.content,
        pendingDecision: null,
        exchanges: [],
        toolResults: [],
        toolCallCount: 0,
        reasoningRounds: 0,
        ...extra
      }
    }
  };
}

function setup(
  record = { status: "processing" },
  checkpoint = tuple("ready"),
  override = {}
) {
  const recoveryInspection = {
    inspect: jest.fn().mockResolvedValue(record)
  };

  const conversationsCollection = {
    findOne: jest.fn().mockResolvedValue({
      _id: OBJECT_ID,
      ...ADMIN,
      kind: "admin",
      status: "active",
      graphThreadId: THREAD,
      memoryVersion: 0,
      ...override
    })
  };

  const checkpointer = {
    getTuple: jest.fn().mockResolvedValue(checkpoint)
  };

  return {
    recoveryInspection,
    conversationsCollection,
    checkpointer,

    service: createAdminCheckpointRecoveryDecision({
      recoveryInspection,
      conversationsCollection,
      checkpointer
    })
  };
}

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.28.6C3D2 — checkpoint-aware recovery decisions",
  () => {

    test.each([
      [
        { status: "completed" },
        {
          status: "completed",
          nextAction: "lookup_saved_result"
        }
      ],
      [
        { status: "busy" },
        {
          status: "busy",
          nextAction: "wait"
        }
      ],
      [
        { status: "reserved" },
        {
          status: "reserved",
          nextAction: "wait"
        }
      ],
      [
        { status: "failed" },
        {
          status: "failed",
          nextAction: "manual_review"
        }
      ]
    ])(
      "short-circuits status %p without checkpoint access",
      async (record, expected) => {
        const s = setup(record);

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toEqual(expected);

        expect(
          s.checkpointer.getTuple
        ).not.toHaveBeenCalled();

        expect(
          s.conversationsCollection.findOne
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "new request with no checkpoint uses regular preflight, not resume",
      async () => {
        const s = setup({ status: "new" }, null);

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toEqual({
          status: "new",
          checkpoint: "missing",
          nextAction: "normal_preflight_only"
        });

        expect(
          s.checkpointer.getTuple
        ).toHaveBeenCalledWith({
          configurable: {
            thread_id: THREAD
          }
        });
      }
    );

    test(
      "new request with previous completed checkpoint is not auto resumed",
      async () => {
        const s = setup(
          { status: "new" },
          tuple("completed", {
            answer: "Old answer"
          })
        );

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toEqual({
          status: "recovery_required",
          stage: "new",
          checkpoint: "completed_unbound",
          nextAction: "manual_review"
        });
      }
    );

    test(
      "reasoning-ready checkpoint remains unbound to clientRequestId",
      async () => {
        const s = setup(
          { status: "processing" },
          tuple("ready")
        );

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toEqual({
          status: "processing",
          stage: "user_saved",
          checkpoint: "reasoning_state_unbound",
          nextAction: "wait_or_manual_review"
        });

        expect(
          s.recoveryInspection.inspect
        ).toHaveBeenCalledWith(REQUEST);
      }
    );

    test(
      "a tool-planned checkpoint is flagged unsafe for replay",
      async () => {
        const s = setup(
          {
            status: "recovery_required",
            stage: "user_saved"
          },
          tuple("tool_calls_planned", {
            pendingDecision: {
              toolCalls: [{ id: "tool1" }]
            }
          })
        );

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toEqual({
          status: "recovery_required",
          stage: "user_saved",
          checkpoint: "pending_tools_unsafe",
          nextAction: "manual_review"
        });
      }
    );

    test(
      "tool results ready cannot be resumed based only on matching question",
      async () => {
        const s = setup(
          {
            status: "recovery_required",
            stage: "user_saved"
          },
          tuple("tool_results_ready", {
            toolCallCount: 2,
            reasoningRounds: 2
          })
        );

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toMatchObject({
          checkpoint: "reasoning_state_unbound",
          nextAction: "manual_review"
        });
      }
    );

    test(
      "checkpoint with a different saved question is never treated as matching",
      async () => {
        const s = setup(
          {
            status: "recovery_required",
            stage: "user_saved"
          },
          tuple("ready", {
            validatedQuestion: "Different question"
          })
        );

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toMatchObject({
          checkpoint: "question_mismatch",
          nextAction: "manual_review"
        });
      }
    );

    test(
      "completed checkpoint is unbound even with an unfinished user message",
      async () => {
        const s = setup(
          {
            status: "recovery_required",
            stage: "user_saved"
          },
          tuple("completed", {
            answer: "Possibly prior answer"
          })
        );

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toMatchObject({
          checkpoint: "completed_unbound",
          nextAction: "manual_review"
        });
      }
    );

    test(
      "saved assistant answer requires manual confirmation without replay",
      async () => {
        const s = setup(
          { status: "answer_saved" },
          tuple("completed")
        );

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toEqual({
          status: "recovery_required",
          stage: "answer_saved",
          checkpoint: "completed_unbound",
          nextAction: "manual_review"
        });
      }
    );

    test(
      "expired lease with no persisted user message is not taken over",
      async () => {
        const s = setup(
          {
            status: "recovery_required",
            stage: "lease_reserved"
          },
          null
        );

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toMatchObject({
          status: "recovery_required",
          stage: "lease_reserved",
          checkpoint: "missing",
          nextAction: "manual_review"
        });
      }
    );

    test(
      "incomplete or suspicious checkpoint is classified invalid",
      async () => {
        const s = setup(
          { status: "processing" },
          { checkpoint: {} }
        );

        await expect(
          s.service.decide(REQUEST)
        ).resolves.toMatchObject({
          checkpoint: "invalid",
          nextAction: "wait_or_manual_review"
        });
      }
    );

    test(
      "cross-Admin conversation cannot reveal or read its graph checkpoint",
      async () => {
        const s = setup(
          { status: "processing" },
          tuple("ready"),
          { userId: 999 }
        );

        await expect(
          s.service.decide(REQUEST)
        ).rejects.toMatchObject({
          code: "ADMIN_CONVERSATION_NOT_FOUND",
          status: 404
        });

        expect(
          s.checkpointer.getTuple
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "forged client graphThreadId does not change authoritative checkpoint lookup",
      async () => {
        const s = setup();

        await s.service.decide({
          ...REQUEST,
          graphThreadId: randomUUID(),
          userId: 999
        });

        expect(
          s.checkpointer.getTuple
        ).toHaveBeenCalledWith({
          configurable: {
            thread_id: THREAD
          }
        });
      }
    );

    test(
      "invalid stored thread refuses checkpoint access",
      async () => {
        const s = setup(
          { status: "processing" },
          tuple("ready"),
          { graphThreadId: "bad" }
        );

        await expect(
          s.service.decide(REQUEST)
        ).rejects.toMatchObject({
          code: "ADMIN_CONVERSATION_STATE_INVALID",
          status: 503
        });

        expect(
          s.checkpointer.getTuple
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "checkpoint connection error does not convert into safe recovery",
      async () => {
        const s = setup();

        s.checkpointer.getTuple.mockRejectedValue(
          new Error("DB unavailable")
        );

        await expect(
          s.service.decide(REQUEST)
        ).rejects.toMatchObject({
          code: "ADMIN_CHECKPOINT_READ_FAILED",
          status: 503
        });
      }
    );

    test(
      "malformed inspection status fails closed",
      async () => {
        const s = setup({ status: "unknown" });

        await expect(
          s.service.decide(REQUEST)
        ).rejects.toMatchObject({
          code: "ADMIN_RECOVERY_INSPECTION_RESULT_INVALID",
          status: 503
        });

        expect(
          s.checkpointer.getTuple
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "non-Admin is rejected before any datastore read",
      async () => {
        const s = setup();

        await expect(
          s.service.decide({
            ...REQUEST,
            trustedAuthContext: {
              role: "Customer",
              userId: 101
            }
          })
        ).rejects.toMatchObject({
          code: "ADMIN_AUTH_REQUIRED"
        });

        expect(
          s.recoveryInspection.inspect
        ).not.toHaveBeenCalled();

        expect(
          s.checkpointer.getTuple
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "invalid dependencies fail during construction",
      () => {
        expect(
          () => createAdminCheckpointRecoveryDecision({})
        ).toThrow(
          "ADMIN_RECOVERY_DECISION_CONFIG_INVALID"
        );
      }
    );
  }
);
