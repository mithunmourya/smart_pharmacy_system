
"use strict";

// =====================================================
// PHASE 7.28.6C1 — REAL MONGODB REQUEST LEASE TESTS
//
// FIX:
// - Assign Admin slots 1–5
// - Remove test conversations after EACH test
// - Use an isolated test Admin identity
// - Preserve the unique_admin_slot_idx index
//
// Uses smart_pharmacy_ai_test only.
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
  createAdminRequestLease
} = require(
  "../../../ai/memory/admin.request-lease"
);

jest.setTimeout(45000);

// =====================================================
// TEST DATABASE CONFIGURATION
// =====================================================

const URI = process.env.MONGODB_TEST_URI;

const DB_NAME =
  process.env.MONGODB_TEST_DB_NAME;

// Isolate this suite from previous test records.

const TEST_USER_ID =
  randomInt(1000000, 1000000000);

const ADMIN_A = {
  role: "Admin",
  userId: TEST_USER_ID
};

const ADMIN_B = {
  role: "Admin",
  userId: TEST_USER_ID + 1
};

// =====================================================
// TEST RESOURCES
// =====================================================

let client;
let conversations;
let service;

let nextAdminSlot = 1;

const createdIds = new Map();

// =====================================================
// CREATE AN ADMIN TEST CONVERSATION
// =====================================================

async function createConversation(
  overrides = {}
) {

  // Each conversation must occupy a valid slot.

  const adminSlot = nextAdminSlot++;

  if (adminSlot > 5) {
    throw new Error(
      "TEST_ADMIN_SLOT_LIMIT_EXCEEDED"
    );
  }

  const doc = {
    _id: new ObjectId(),

    userId: ADMIN_A.userId,

    role: "Admin",

    kind: "admin",

    status: "active",

    adminSlot,

    graphThreadId: randomUUID(),

    memoryVersion: 0,

    activeRequest: null,

    ...overrides
  };

  await conversations.insertOne(doc);

  createdIds.set(
    doc._id.toHexString(),
    doc._id
  );

  return doc;
}

// =====================================================
// ACQUIRE REQUEST LEASE
// =====================================================

function acquire(
  doc,
  clientRequestId = randomUUID(),
  trustedAuthContext = ADMIN_A,
  extras = {}
) {

  return service.acquire({
    trustedAuthContext,

    conversationId:
      doc._id.toHexString(),

    clientRequestId,

    ...extras
  });
}

// =====================================================
// CLEAN UP ONLY TEST-CREATED CONVERSATIONS
// =====================================================

async function cleanCreatedConversations() {

  if (
    !conversations ||
    createdIds.size === 0
  ) {
    return;
  }

  const ids = [
    ...createdIds.values()
  ];

  await conversations.deleteMany({
    _id: {
      $in: ids
    }
  });

  createdIds.clear();
}

// =====================================================
// CONNECT TO REAL TEST MONGODB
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
      DB_NAME !==
      "smart_pharmacy_ai_test"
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
      createAdminRequestLease({
        conversationsCollection:
          conversations
      });

  },
  45000
);

// =====================================================
// RESET SLOTS BEFORE EACH TEST
// =====================================================

beforeEach(() => {
  nextAdminSlot = 1;
});

// =====================================================
// CLEAN UP AFTER EACH TEST
//
// This prevents duplicate key errors when the next
// test creates another Admin conversation in slot 1.
// =====================================================

afterEach(async () => {
  await cleanCreatedConversations();
});

// =====================================================
// FINAL CLEANUP
// =====================================================

afterAll(
  async () => {

    try {
      await cleanCreatedConversations();

    } finally {

      if (client) {
        await client.close();
      }
    }
  },
  45000
);

// =====================================================
// INTEGRATION TESTS
// =====================================================

describe(
  "Phase 7.28.6C1 — Real MongoDB Admin request lease",
  () => {

    // ===============================================
    // TEST 1 — SUCCESSFUL LEASE
    // ===============================================

    test(
      "atomically reserves a backend-generated lease on the owned conversation",
      async () => {

        const doc =
          await createConversation();

        const requestId =
          randomUUID();

        const result =
          await acquire(
            doc,
            requestId
          );

        expect(
          doc.adminSlot
        ).toBe(1);

        expect(result).toMatchObject({
          status: "acquired",

          clientRequestId:
            requestId,

          graphThreadId:
            doc.graphThreadId,

          memoryVersion: 0
        });

        expect(
          result.leaseId
        ).toMatch(
          /^[0-9a-f-]{36}$/i
        );

        const stored =
          await conversations.findOne({
            _id: doc._id
          });

        expect(
          stored.activeRequest
        ).toMatchObject({
          leaseId:
            result.leaseId,

          clientRequestId:
            requestId,

          memoryVersion: 0
        });

        expect(
          stored.activeRequest.startedAt
        ).toBeInstanceOf(Date);

        expect(
          stored.activeRequest.expiresAt
        ).toBeInstanceOf(Date);

        expect(
          stored.activeRequest.expiresAt
            .getTime()
        ).toBeGreaterThan(
          stored.activeRequest.startedAt
            .getTime()
        );
      }
    );

    // ===============================================
    // TEST 2 — SIMULTANEOUS REQUESTS
    // ===============================================

    test(
      "two simultaneous different requests cannot both acquire the same thread",
      async () => {

        const doc =
          await createConversation();

        const ids = [
          randomUUID(),
          randomUUID()
        ];

        const results =
          await Promise.allSettled(
            ids.map(
              id => acquire(doc, id)
            )
          );

        const winners =
          results.filter(
            r =>
              r.status ===
              "fulfilled"
          );

        const losers =
          results.filter(
            r =>
              r.status ===
              "rejected"
          );

        expect(
          winners
        ).toHaveLength(1);

        expect(
          winners[0].value.status
        ).toBe("acquired");

        expect(
          losers
        ).toHaveLength(1);

        expect(
          losers[0].reason
        ).toMatchObject({
          code:
            "ADMIN_CONVERSATION_BUSY",

          status: 409
        });

        const stored =
          await conversations.findOne({
            _id: doc._id
          });

        expect(
          stored.activeRequest.leaseId
        ).toBe(
          winners[0].value.leaseId
        );
      }
    );

    // ===============================================
    // TEST 3 — DUPLICATE REQUEST
    // ===============================================

    test(
      "an in-flight duplicate returns processing without making a new lease",
      async () => {

        const doc =
          await createConversation();

        const requestId =
          randomUUID();

        const first =
          await acquire(
            doc,
            requestId
          );

        const duplicate =
          await acquire(
            doc,
            requestId
          );

        expect(
          duplicate
        ).toEqual({
          status: "processing"
        });

        const stored =
          await conversations.findOne({
            _id: doc._id
          });

        expect(
          stored.activeRequest.leaseId
        ).toBe(
          first.leaseId
        );
      }
    );

    // ===============================================
    // TEST 4 — CROSS-ADMIN ACCESS
    // ===============================================

    test(
      "another Admin cannot acquire a conversation they do not own",
      async () => {

        const doc =
          await createConversation();

        await expect(
          acquire(
            doc,
            randomUUID(),
            ADMIN_B
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });

        const stored =
          await conversations.findOne({
            _id: doc._id
          });

        expect(
          stored.activeRequest
        ).toBeNull();
      }
    );

    // ===============================================
    // TEST 5 — UNKNOWN CONVERSATION
    // ===============================================

    test(
      "unknown conversations also return 404",
      async () => {

        await expect(
          acquire({
            _id: new ObjectId()
          })
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_NOT_FOUND",

          status: 404
        });
      }
    );

    // ===============================================
    // TEST 6 — NON-ADMIN ROLE
    // ===============================================

    test(
      "non-Admin authentication is rejected before acquiring",
      async () => {

        const doc =
          await createConversation();

        await expect(
          acquire(
            doc,
            randomUUID(),
            {
              role: "Customer",

              userId:
                ADMIN_A.userId
            }
          )
        ).rejects.toThrow(
          "ADMIN_AUTH_REQUIRED"
        );

        const stored =
          await conversations.findOne({
            _id: doc._id
          });

        expect(
          stored.activeRequest
        ).toBeNull();
      }
    );

    // ===============================================
    // TEST 7 — REQUEST CONFLICT
    // ===============================================

    test(
      "a different request conflicts while the lease is live",
      async () => {

        const doc =
          await createConversation();

        await acquire(doc);

        await expect(
          acquire(doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_BUSY",

          status: 409
        });
      }
    );

    // ===============================================
    // TEST 8 — EXPIRED LEASE
    // ===============================================

    test(
      "an expired lease is never stolen or automatically replayed",
      async () => {

        const doc =
          await createConversation({
            activeRequest: {
              leaseId:
                randomUUID(),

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

        const before =
          (
            await conversations.findOne({
              _id: doc._id
            })
          ).activeRequest;

        await expect(
          acquire(doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_RECOVERY_REQUIRED",

          status: 409
        });

        const after =
          (
            await conversations.findOne({
              _id: doc._id
            })
          ).activeRequest;

        expect(after).toEqual(
          before
        );
      }
    );

    // ===============================================
    // TEST 9 — INVALID STORED THREAD
    // ===============================================

    test(
      "invalid stored checkpoint thread prevents acquiring",
      async () => {

        const doc =
          await createConversation({
            graphThreadId: "forged"
          });

        await expect(
          acquire(doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CHECKPOINT_THREAD_INVALID",

          status: 503
        });

        const stored =
          await conversations.findOne({
            _id: doc._id
          });

        expect(
          stored.activeRequest
        ).toBeNull();
      }
    );

    // ===============================================
    // TEST 10 — INVALID MEMORY VERSION
    // ===============================================

    test(
      "invalid memory generation prevents acquiring",
      async () => {

        const doc =
          await createConversation({
            memoryVersion: -1
          });

        await expect(
          acquire(doc)
        ).rejects.toMatchObject({
          code:
            "ADMIN_CONVERSATION_STATE_INVALID",

          status: 503
        });

        const stored =
          await conversations.findOne({
            _id: doc._id
          });

        expect(
          stored.activeRequest
        ).toBeNull();
      }
    );

    // ===============================================
    // TEST 11 — INVALID REQUEST ID
    // ===============================================

    test(
      "malformed clientRequestId is rejected without changing the conversation",
      async () => {

        const doc =
          await createConversation();

        await expect(
          acquire(
            doc,
            "bad-request-id"
          )
        ).rejects.toMatchObject({
          code:
            "ADMIN_REQUEST_ID_INVALID",

          status: 400
        });

        const stored =
          await conversations.findOne({
            _id: doc._id
          });

        expect(
          stored.activeRequest
        ).toBeNull();
      }
    );

    // ===============================================
    // TEST 12 — FORGED CLIENT FIELDS
    // ===============================================

    test(
      "forged thread and identity fields are ignored",
      async () => {

        const doc =
          await createConversation();

        const result =
          await acquire(
            doc,
            randomUUID(),
            ADMIN_A,
            {
              graphThreadId:
                randomUUID(),

              role: "Customer",

              userId: 999
            }
          );

        expect(
          result.graphThreadId
        ).toBe(
          doc.graphThreadId
        );

        const stored =
          await conversations.findOne({
            _id: doc._id
          });

        expect(
          stored.activeRequest.leaseId
        ).toBe(
          result.leaseId
        );
      }
    );

    // ===============================================
    // TEST 13 — INDEPENDENT CONVERSATIONS
    // ===============================================

    test(
      "the same request ID can reserve two independently slotted conversations",
      async () => {

        const first =
          await createConversation();

        const second =
          await createConversation();

        expect(
          first.adminSlot
        ).toBe(1);

        expect(
          second.adminSlot
        ).toBe(2);

        const requestId =
          randomUUID();

        const a =
          await acquire(
            first,
            requestId
          );

        const b =
          await acquire(
            second,
            requestId
          );

        expect(a.status).toBe(
          "acquired"
        );

        expect(b.status).toBe(
          "acquired"
        );

        expect(
          a.leaseId
        ).not.toBe(
          b.leaseId
        );

        expect(
          a.graphThreadId
        ).not.toBe(
          b.graphThreadId
        );
      }
    );
  }
);
