
"use strict";

// Phase 7.28.6C3A — Admin request preflight tests.
// No real database or Gemini calls.

const {
  randomUUID
} = require("node:crypto");

const {
  ObjectId
} = require("mongodb");

jest.mock(
  "../../../ai/agents/admin.agent",
  () => ({
    validateTrustedAdmin: jest.fn(
      (ctx) => {

        if (
          ctx?.role !== "Admin" ||
          !Number.isSafeInteger(ctx.userId)
        ) {
          const error =
            new Error("ADMIN_AUTH_REQUIRED");

          error.code = "ADMIN_AUTH_REQUIRED";
          error.status = 403;

          throw error;
        }

        return {
          role: "Admin",
          userId: ctx.userId
        };
      }
    )
  })
);

const {
  createAdminRequestPreflight
} = require(
  "../../../ai/memory/admin.request-preflight"
);

// =====================================================
// FIXTURES
// =====================================================

const ADMIN = {
  role: "Admin",
  userId: 101
};

const INPUT = {
  trustedAuthContext: ADMIN,

  conversationId:
    new ObjectId().toHexString(),

  clientRequestId: randomUUID(),

  content: "Summarize low stock."
};

function reservation(overrides = {}) {

  return {
    status: "acquired",

    leaseId: randomUUID(),

    clientRequestId:
      INPUT.clientRequestId,

    graphThreadId: randomUUID(),

    memoryVersion: 0,

    expiresAt:
      new Date(
        Date.now() + 180000
      ),

    ...overrides
  };
}

function setup({
  lookups = [
    { status: "new" },
    { status: "new" }
  ],

  lease = reservation()
} = {}) {

  const idempotency = {
    lookup: jest.fn()
  };

  for (const response of lookups) {
    if (response instanceof Error) {
      idempotency.lookup
        .mockRejectedValueOnce(response);
    } else {
      idempotency.lookup
        .mockResolvedValueOnce(response);
    }
  }

  const requestLease = {
    acquire: jest.fn()
      .mockResolvedValue(lease)
  };

  return {
    idempotency,
    requestLease,

    service:
      createAdminRequestPreflight({
        idempotency,
        requestLease
      })
  };
}

// =====================================================
// TESTS
// =====================================================

describe(
  "Phase 7.28.6C3A — Admin request preflight",
  () => {

    test(
      "completed retry returns saved transcript without acquiring a lease",
      async () => {

        const saved = {
          status: "completed",

          userMessage: {
            id: "user1",
            content: INPUT.content,
            sequence: 1
          },

          assistantMessage: {
            id: "assistant1",
            content: "Saved response",
            sequence: 2
          }
        };

        const {
          service,
          idempotency,
          requestLease
        } = setup({
          lookups: [saved]
        });

        await expect(
          service.prepare(INPUT)
        ).resolves.toEqual(saved);

        expect(
          idempotency.lookup
        ).toHaveBeenCalledTimes(1);

        expect(
          requestLease.acquire
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "processing retry does not acquire a second lease",
      async () => {

        const {
          service,
          requestLease
        } = setup({
          lookups: [
            { status: "processing" }
          ]
        });

        await expect(
          service.prepare(INPUT)
        ).resolves.toEqual({
          status: "processing"
        });

        expect(
          requestLease.acquire
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "failed request is not automatically replayed",
      async () => {

        const {
          service,
          requestLease
        } = setup({
          lookups: [
            { status: "failed" }
          ]
        });

        await expect(
          service.prepare(INPUT)
        ).resolves.toEqual({
          status: "failed"
        });

        expect(
          requestLease.acquire
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "new request becomes ready after lease and second lookup",
      async () => {

        const lease = reservation();

        const {
          service,
          idempotency,
          requestLease
        } = setup({ lease });

        await expect(
          service.prepare(INPUT)
        ).resolves.toEqual({
          status: "ready",

          leaseId: lease.leaseId,

          clientRequestId:
            INPUT.clientRequestId,

          graphThreadId:
            lease.graphThreadId,

          memoryVersion: 0,

          expiresAt: lease.expiresAt
        });

        expect(
          idempotency.lookup
        ).toHaveBeenCalledTimes(2);

        expect(
          requestLease.acquire
        ).toHaveBeenCalledWith({
          trustedAuthContext: ADMIN,

          conversationId:
            INPUT.conversationId,

          clientRequestId:
            INPUT.clientRequestId
        });
      }
    );

    test(
      "concurrent lease winner makes request processing",
      async () => {

        const {
          service,
          idempotency
        } = setup({
          lookups: [
            { status: "new" },
            { status: "new" }
          ],

          lease: {
            status: "processing"
          }
        });

        await expect(
          service.prepare(INPUT)
        ).resolves.toEqual({
          status: "processing"
        });

        expect(
          idempotency.lookup
        ).toHaveBeenCalledTimes(2);
      }
    );

    test(
      "completed response arriving during a race is reused",
      async () => {

        const completed = {
          status: "completed",

          userMessage: {
            id: "user1",
            content: INPUT.content,
            sequence: 1
          },

          assistantMessage: {
            id: "assistant1",
            content: "Saved",
            sequence: 2
          }
        };

        const { service } = setup({
          lookups: [
            { status: "new" },
            completed
          ],

          lease: {
            status: "processing"
          }
        });

        await expect(
          service.prepare(INPUT)
        ).resolves.toEqual(completed);
      }
    );

    test(
      "existing canonical request after acquiring lease requires recovery",
      async () => {

        const { service } = setup({
          lookups: [
            { status: "new" },
            { status: "processing" }
          ]
        });

        await expect(
          service.prepare(INPUT)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_RECOVERY_REQUIRED",

          status: 409
        });
      }
    );

    test(
      "completed record appearing after lease does not start another run",
      async () => {

        const { service } = setup({
          lookups: [
            { status: "new" },

            {
              status: "completed",

              userMessage: {
                id: "u"
              },

              assistantMessage: {
                content: "done"
              }
            }
          ]
        });

        await expect(
          service.prepare(INPUT)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_RECOVERY_REQUIRED"
        });
      }
    );

    test(
      "ownership lookup error stops before lease acquisition",
      async () => {

        const error = Object.assign(
          new Error("Not owned"),
          {
            code:
              "ADMIN_CONVERSATION_NOT_FOUND",

            status: 404
          }
        );

        const {
          service,
          requestLease
        } = setup({
          lookups: [error]
        });

        await expect(
          service.prepare(INPUT)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND"
        });

        expect(
          requestLease.acquire
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "lease contention propagates without retrying acquisition",
      async () => {

        const {
          service,
          requestLease
        } = setup();

        requestLease.acquire
          .mockRejectedValueOnce(
            Object.assign(
              new Error("Busy"),
              {
                code:
                  "ADMIN_CONVERSATION_BUSY",

                status: 409
              }
            )
          );

        await expect(
          service.prepare(INPUT)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_BUSY"
        });

        expect(
          requestLease.acquire
        ).toHaveBeenCalledTimes(1);
      }
    );

    test(
      "forged client fields cannot override backend identity",
      async () => {

        const {
          service,
          idempotency,
          requestLease
        } = setup();

        const result =
          await service.prepare({
            ...INPUT,

            graphThreadId:
              randomUUID(),

            userId: 9000,

            role: "Customer",

            memoryVersion: 999
          });

        expect(
          result.status
        ).toBe("ready");

        expect(
          requestLease.acquire.mock.calls[0][0]
        ).toEqual({
          trustedAuthContext: ADMIN,

          conversationId:
            INPUT.conversationId,

          clientRequestId:
            INPUT.clientRequestId
        });

        expect(
          idempotency.lookup.mock.calls[0][0]
        ).toEqual({
          trustedAuthContext: ADMIN,

          conversationId:
            INPUT.conversationId,

          clientRequestId:
            INPUT.clientRequestId,

          content: INPUT.content
        });
      }
    );

    test(
      "non-Admin role is rejected before data access",
      async () => {

        const {
          service,
          idempotency,
          requestLease
        } = setup();

        await expect(
          service.prepare({
            ...INPUT,

            trustedAuthContext: {
              role: "Customer",
              userId: 101
            }
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_AUTH_REQUIRED"
        });

        expect(
          idempotency.lookup
        ).not.toHaveBeenCalled();

        expect(
          requestLease.acquire
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "invalid dependencies fail during construction",
      () => {

        expect(
          () =>
            createAdminRequestPreflight({
              idempotency: {},
              requestLease: {}
            })
        ).toThrow(
          "ADMIN_REQUEST_PREFLIGHT_CONFIG_INVALID"
        );
      }
    );

    test(
      "malformed lookup results fail closed",
      async () => {

        const {
          service,
          requestLease
        } = setup({
          lookups: [
            { status: "unexpected" }
          ]
        });

        await expect(
          service.prepare(INPUT)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_PREFLIGHT_RESULT_INVALID",

          status: 503
        });

        expect(
          requestLease.acquire
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "malformed lease result cannot authorize execution",
      async () => {

        const { service } = setup({
          lease: reservation({
            graphThreadId: "forged"
          })
        });

        await expect(
          service.prepare(INPUT)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_PREFLIGHT_LEASE_INVALID",

          status: 503
        });
      }
    );

    test(
      "incomplete completed result is not treated as success",
      async () => {

        const {
          service,
          requestLease
        } = setup({
          lookups: [
            {
              status: "completed",

              userMessage: {},

              assistantMessage: {}
            }
          ]
        });

        await expect(
          service.prepare(INPUT)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_PREFLIGHT_RESULT_INVALID",

          status: 503
        });

        expect(
          requestLease.acquire
        ).not.toHaveBeenCalled();
      }
    );
  }
);
