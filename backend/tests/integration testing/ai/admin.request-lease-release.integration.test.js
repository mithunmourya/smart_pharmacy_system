
"use strict";

// =====================================================
// PHASE 7.28.6C2A — REAL MONGODB LEASE RELEASE TESTS
//
// Uses:
// - Real MongoDB
// - Atomic findOneAndUpdate
// - Isolated Admin test identity
// - Existing valid adminSlot index
//
// No Gemini or pharmacy SQL calls.
// =====================================================

const os = require("node:os");

const {
  randomUUID,
  randomInt
} = require("node:crypto");

const {
  MongoClient,
  ObjectId
} = require("mongodb");

const {
  createAdminRequestLeaseRelease
} = require(
  "../../../ai/memory/admin.request-lease-release"
);

jest.setTimeout(45000);

// =====================================================
// TEST DATABASE
// =====================================================

const URI =
  process.env.MONGODB_TEST_URI;

const DB_NAME =
  process.env.MONGODB_TEST_DB_NAME;

// Isolate this suite from other Admin test users.

const TEST_USER_ID =
  randomInt(1000000, 1000000000);

const ADMIN = {
  role: "Admin",
  userId: TEST_USER_ID
};

const OTHER_ADMIN = {
  role: "Admin",
  userId: TEST_USER_ID + 1
};

// =====================================================
// TEST RESOURCES
// =====================================================

let client;
let conversations;
let service;

const createdIds = [];

// =====================================================
// CREATE ONE TEST CONVERSATION WITH ACTIVE LEASE
// =====================================================

async function fixture(overrides = {}) {

  const activeRequest = {
    leaseId: randomUUID(),

    clientRequestId: randomUUID(),

    memoryVersion: 0,

    startedAt: new Date(
      Date.now() - 1000
    ),

    expiresAt: new Date(
      Date.now() + 180000
    )
  };

  const doc = {
    _id: new ObjectId(),

    userId: ADMIN.userId,

    role: "Admin",

    kind: "admin",

    status: "active",

    adminSlot: 1,

    graphThreadId: randomUUID(),

    memoryVersion: 0,

    activeRequest,

    ...overrides
  };

  await conversations.insertOne(doc);

  createdIds.push(doc._id);

  return doc;
}

// =====================================================
// RELEASE HELPER
// =====================================================

function release(doc, options = {}) {

  return service.release({
    trustedAuthContext: ADMIN,

    conversationId:
      doc._id.toHexString(),

    clientRequestId:
      doc.activeRequest.clientRequestId,

    leaseId:
      doc.activeRequest.leaseId,

    graphThreadId:
      doc.graphThreadId,

    memoryVersion:
      doc.memoryVersion,

    ...options
  });
}

// =====================================================
// READ STORED TEST CONVERSATION
// =====================================================

async function persisted(doc) {
  return conversations.findOne({
    _id: doc._id
  });
}

// =====================================================
// CONNECT TO MONGODB
// =====================================================

beforeAll(
  async () => {

    if (
      !URI ||
      !/^mongodb(\+srv)?:\/\//.test(URI)
    ) {
      throw new Error(
        "MONGODB_TEST_URI_REQUIRED"
      );
    }

    if (
      DB_NAME !== "smart_pharmacy_ai_test"
    ) {
      throw new Error(
        "UNSAFE_MONGODB_TEST_DATABASE"
      );
    }

    client = new MongoClient(
      URI,

      {
        serverSelectionTimeoutMS: 10000,

        runtimeAdapters: {
          os
        }
      }
    );

    await client.connect();

    conversations =
      client
        .db(DB_NAME)
        .collection(
          "chat_conversations"
        );

    service =
      createAdminRequestLeaseRelease({
        conversationsCollection:
          conversations
      });
  },
  45000
);

// =====================================================
// CLEAN UP AFTER EACH TEST
// =====================================================

afterEach(async () => {

  if (
    conversations &&
    createdIds.length > 0
  ) {
    await conversations.deleteMany({
      _id: {
        $in: createdIds
      }
    });

    createdIds.length = 0;
  }
});

// =====================================================
// CLOSE DATABASE CONNECTION
// =====================================================

afterAll(
  async () => {

    try {
      if (
        conversations &&
        createdIds.length > 0
      ) {
        await conversations.deleteMany({
          _id: {
            $in: createdIds
          }
        });
      }

    } finally {
      if (client) {
        await client.close();
      }
    }
  },
  45000
);

// =====================================================
// REAL MONGODB TESTS
// =====================================================

describe(
  "Phase 7.28.6C2A — Safe Admin request lease release",
  () => {

    // ===============================================
    // TEST 1 — RELEASE OWN LEASE
    // ===============================================

    test(
      "releases the exact active lease",
      async () => {

        const doc = await fixture();

        await expect(
          release(doc)
        ).resolves.toEqual({
          status: "released"
        });

        expect(
          (await persisted(doc)).activeRequest
        ).toBeNull();
      }
    );

    // ===============================================
    // TEST 2 — INCORRECT LEASE ID
    // ===============================================

    test(
      "does not release with an incorrect backend lease ID",
      async () => {

        const doc = await fixture();

        await expect(
          release(doc, {
            leaseId: randomUUID()
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          (await persisted(doc))
            .activeRequest.leaseId
        ).toBe(
          doc.activeRequest.leaseId
        );
      }
    );

    // ===============================================
    // TEST 3 — DIFFERENT REQUEST ID
    // ===============================================

    test(
      "does not release with a different client request ID",
      async () => {

        const doc = await fixture();

        await expect(
          release(doc, {
            clientRequestId:
              randomUUID()
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          (await persisted(doc))
            .activeRequest
        ).toEqual(
          doc.activeRequest
        );
      }
    );

    // ===============================================
    // TEST 4 — STALE MEMORY GENERATION
    // ===============================================

    test(
      "cannot release a new memory version using an old token",
      async () => {

        const doc = await fixture({
          memoryVersion: 2
        });

        await expect(
          release(doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          (await persisted(doc))
            .activeRequest
        ).toEqual(
          doc.activeRequest
        );
      }
    );

    // ===============================================
    // TEST 5 — WRONG CHECKPOINT THREAD
    // ===============================================

    test(
      "cannot clear the lease of a different checkpoint thread",
      async () => {

        const doc = await fixture();

        await expect(
          release(doc, {
            graphThreadId:
              randomUUID()
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          (await persisted(doc))
            .activeRequest
        ).toEqual(
          doc.activeRequest
        );
      }
    );

    // ===============================================
    // TEST 6 — EXPIRED LEASE
    // ===============================================

    test(
      "expired leases are not cleared automatically",
      async () => {

        const doc = await fixture({
          activeRequest: {
            leaseId: randomUUID(),

            clientRequestId:
              randomUUID(),

            memoryVersion: 0,

            startedAt:
              new Date(
                Date.now() - 300000
              ),

            expiresAt:
              new Date(
                Date.now() - 1000
              )
          }
        });

        await expect(
          release(doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          (await persisted(doc))
            .activeRequest
        ).toEqual(
          doc.activeRequest
        );
      }
    );

    // ===============================================
    // TEST 7 — CROSS-ADMIN SECURITY
    // ===============================================

    test(
      "another Admin cannot release the current owner's lease",
      async () => {

        const doc = await fixture();

        await expect(
          release(doc, {
            trustedAuthContext:
              OTHER_ADMIN
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });

        expect(
          (await persisted(doc))
            .activeRequest
        ).toEqual(
          doc.activeRequest
        );
      }
    );

    // ===============================================
    // TEST 8 — DELETING CONVERSATION
    // ===============================================

    test(
      "deleting conversations cannot have their leases released here",
      async () => {

        const doc = await fixture({
          status: "deleting"
        });

        await expect(
          release(doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });

        expect(
          (await persisted(doc))
            .activeRequest
        ).toEqual(
          doc.activeRequest
        );
      }
    );

    // ===============================================
    // TEST 9 — REPEATED RELEASE
    // ===============================================

    test(
      "a completed release cannot be repeated",
      async () => {

        const doc = await fixture();

        await release(doc);

        await expect(
          release(doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          (await persisted(doc))
            .activeRequest
        ).toBeNull();
      }
    );

    // ===============================================
    // TEST 10 — CONCURRENT RELEASE
    // ===============================================

    test(
      "simultaneous releases of one token have exactly one winner",
      async () => {

        const doc = await fixture();

        const results =
          await Promise.allSettled([
            release(doc),
            release(doc)
          ]);

        expect(
          results.filter(
            r => r.status === "fulfilled"
          )
        ).toHaveLength(1);

        const failed =
          results.filter(
            r => r.status === "rejected"
          );

        expect(failed).toHaveLength(1);

        expect(
          failed[0].reason
        ).toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_STALE",

          status: 409
        });

        expect(
          (await persisted(doc))
            .activeRequest
        ).toBeNull();
      }
    );

    // ===============================================
    // TEST 11 — MALFORMED TOKEN
    // ===============================================

    test(
      "rejects malformed token fields before writing to MongoDB",
      async () => {

        const doc = await fixture();

        await expect(
          release(doc, {
            leaseId: "invalid"
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_LEASE_TOKEN_INVALID",

          status: 400
        });

        expect(
          (await persisted(doc))
            .activeRequest
        ).toEqual(
          doc.activeRequest
        );
      }
    );

    // ===============================================
    // TEST 12 — MISSING CONVERSATION
    // ===============================================

    test(
      "a missing conversation returns the same 404 as cross-Admin access",
      async () => {

        const doc = {
          _id: new ObjectId(),

          activeRequest: {
            leaseId: randomUUID(),

            clientRequestId:
              randomUUID()
          },

          graphThreadId:
            randomUUID(),

          memoryVersion: 0
        };

        await expect(
          release(doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });
      }
    );
  }
);
