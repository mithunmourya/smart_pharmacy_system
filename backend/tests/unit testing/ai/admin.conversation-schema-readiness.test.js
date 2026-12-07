
"use strict";

const { randomUUID } = require("node:crypto");

const {
  createAdminConversationSchemaReadiness
} = require(
  "../../../ai/memory/admin.conversation-schema-readiness"
);

const NOW = new Date("2026-12-03T12:00:00.000Z");

// =====================================================
// TEST FIXTURES
// =====================================================

function conversation(overrides = {}) {
  return {
    userId: 1001,
    role: "Admin",
    kind: "admin",
    status: "active",
    adminSlot: 1,
    graphThreadId: randomUUID(),
    memoryVersion: 0,
    lastSequence: 0,
    activeRequest: null,
    ...overrides
  };
}

function lease(overrides = {}) {
  return {
    leaseId: randomUUID(),
    clientRequestId: randomUUID(),
    memoryVersion: 0,
    startedAt: new Date(NOW.getTime() - 30000),
    expiresAt: new Date(NOW.getTime() + 150000),
    ...overrides
  };
}

// =====================================================
// MOCK READ-ONLY MONGODB COLLECTION
// =====================================================

function setup(rows = []) {
  const collection = {
    find: jest.fn(() => ({
      async *[Symbol.asyncIterator]() {
        for (const row of rows) {
          yield row;
        }
      }
    })),

    insertOne: jest.fn(),
    updateOne: jest.fn(),
    deleteOne: jest.fn(),
    dropIndex: jest.fn()
  };

  const audit = createAdminConversationSchemaReadiness({
    conversationsCollection: collection,
    now: () => NOW
  });

  return {
    collection,
    audit
  };
}

const code = name => ({
  code: name,
  status: 503
});

// =====================================================
// UNIT TESTS
// =====================================================

describe(
  "Phase 7.29.2B — Admin conversation schema readiness",
  () => {

    test("empty database is compatible", async () => {
      expect(
        await setup().audit.assertReady()
      ).toEqual({
        ready: true,
        checked: 0,
        activeLeases: 0,
        expiredLeases: 0,
        deletingConversations: 0
      });
    });

    test("compatible idle conversations pass", async () => {
      const s = setup([
        conversation(),
        conversation({ userId: 1002 })
      ]);

      expect(
        await s.audit.assertReady()
      ).toMatchObject({
        ready: true,
        checked: 2
      });

      expect(s.collection.find).toHaveBeenCalledWith(
        {
          role: "Admin",
          kind: "admin"
        },
        expect.objectContaining({
          projection: expect.objectContaining({
            graphThreadId: 1
          })
        })
      );
    });

    test("new-format active lease is allowed", async () => {
      const s = setup([
        conversation({
          activeRequest: lease()
        })
      ]);

      expect(
        await s.audit.assertReady()
      ).toMatchObject({
        activeLeases: 1,
        expiredLeases: 0
      });
    });

    test(
      "expired new-format lease is counted but never reclaimed",
      async () => {
        const s = setup([
          conversation({
            activeRequest: lease({
              expiresAt: new Date(
                NOW.getTime() - 100
              )
            })
          })
        ]);

        expect(
          await s.audit.assertReady()
        ).toMatchObject({
          activeLeases: 1,
          expiredLeases: 1
        });

        expect(
          s.collection.updateOne
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "deleting conversations are counted without modification",
      async () => {
        const s = setup([
          conversation({
            status: "deleting"
          })
        ]);

        expect(
          await s.audit.assertReady()
        ).toMatchObject({
          deletingConversations: 1
        });
      }
    );

    test("legacy leaseExpiresAt structure is rejected", async () => {
      const s = setup([
        conversation({
          activeRequest: {
            clientRequestId: "old-request-id",
            memoryVersion: 0,
            leaseExpiresAt: new Date(
              NOW.getTime() + 1000
            )
          }
        })
      ]);

      await expect(
        s.audit.assertReady()
      ).rejects.toMatchObject(
        code("ADMIN_CONVERSATION_LEGACY_LEASE_DETECTED")
      );
    });

    test("lease without UUID token is rejected", async () => {
      await expect(
        setup([
          conversation({
            activeRequest: lease({
              leaseId: "old"
            })
          })
        ]).audit.assertReady()
      ).rejects.toMatchObject(
        code("ADMIN_CONVERSATION_LEGACY_LEASE_DETECTED")
      );
    });

    test(
      "lease from another memory generation is rejected",
      async () => {
        await expect(
          setup([
            conversation({
              memoryVersion: 2,
              activeRequest: lease()
            })
          ]).audit.assertReady()
        ).rejects.toMatchObject(
          code("ADMIN_CONVERSATION_LEGACY_LEASE_DETECTED")
        );
      }
    );

    test("invalid checkpoint thread is rejected", async () => {
      await expect(
        setup([
          conversation({
            graphThreadId: "old-thread"
          })
        ]).audit.assertReady()
      ).rejects.toMatchObject(
        code("ADMIN_CONVERSATION_SCHEMA_NOT_READY")
      );
    });

    test("duplicate checkpoint threads are rejected", async () => {
      const a = conversation();

      const b = conversation({
        userId: 1002,
        graphThreadId: a.graphThreadId
      });

      await expect(
        setup([a, b]).audit.assertReady()
      ).rejects.toMatchObject(
        code("ADMIN_GRAPH_THREAD_DUPLICATED")
      );
    });

    test("missing activeRequest field is rejected", async () => {
      const a = conversation();
      delete a.activeRequest;

      await expect(
        setup([a]).audit.assertReady()
      ).rejects.toMatchObject(
        code("ADMIN_CONVERSATION_SCHEMA_NOT_READY")
      );
    });

    test("missing or invalid memoryVersion is rejected", async () => {
      await expect(
        setup([
          conversation({
            memoryVersion: undefined
          })
        ]).audit.assertReady()
      ).rejects.toMatchObject(
        code("ADMIN_CONVERSATION_SCHEMA_NOT_READY")
      );
    });

    test("unsafe lastSequence is rejected", async () => {
      await expect(
        setup([
          conversation({
            lastSequence: -1
          })
        ]).audit.assertReady()
      ).rejects.toMatchObject(
        code("ADMIN_CONVERSATION_SCHEMA_NOT_READY")
      );
    });

    test("invalid Admin slot is rejected", async () => {
      await expect(
        setup([
          conversation({
            adminSlot: 6
          })
        ]).audit.assertReady()
      ).rejects.toMatchObject(
        code("ADMIN_CONVERSATION_SCHEMA_NOT_READY")
      );
    });

    test("reading database failure is sanitized", async () => {
      const s = setup();

      s.collection.find.mockImplementation(() => {
        throw new Error("secret URI");
      });

      await expect(
        s.audit.assertReady()
      ).rejects.toMatchObject(
        code("ADMIN_CONVERSATION_AUDIT_READ_FAILED")
      );
    });

    test(
      "limits records rather than scanning an unbounded dataset",
      async () => {
        const s = setup([
          conversation(),
          conversation()
        ]);

        const audit = createAdminConversationSchemaReadiness({
          conversationsCollection: s.collection,
          now: () => NOW,
          maxRecords: 1
        });

        await expect(
          audit.assertReady()
        ).rejects.toMatchObject(
          code("ADMIN_CONVERSATION_AUDIT_LIMIT_EXCEEDED")
        );
      }
    );

    test(
      "database remains unchanged and no migration calls occur",
      async () => {
        const row = conversation({
          activeRequest: lease()
        });

        const snapshot = structuredClone(row);
        const s = setup([row]);

        await s.audit.assertReady();

        expect(row).toEqual(snapshot);

        for (const name of [
          "insertOne",
          "updateOne",
          "deleteOne",
          "dropIndex"
        ]) {
          expect(
            s.collection[name]
          ).not.toHaveBeenCalled();
        }
      }
    );

    test("invalid factory dependencies fail closed", () => {
      expect(
        () => createAdminConversationSchemaReadiness({})
      ).toThrow(
        "ADMIN_CONVERSATION_AUDIT_CONFIG_INVALID"
      );
    });
  }
);
