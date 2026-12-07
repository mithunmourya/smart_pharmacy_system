
"use strict";

// Phase 7.28.6C3D7 — safe finalization without Gemini/tool replay.
// Real MongoDB + MongoDBSaver + LangGraph.
// Only test-created records are deleted.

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
  Annotation,
  StateGraph,
  START,
  END
} = require("@langchain/langgraph");

const {
  createAdminMongoCheckpointer
} = require("../../../ai/memory/checkpoint");

const {
  createAdminRequestBoundCheckpointer
} = require("../../../ai/memory/admin.request-bound-checkpointer");

const {
  createAdminRequestRecoveryInspection
} = require("../../../ai/memory/admin.request-recovery-inspection");

const {
  createAdminRequestIdempotency
} = require("../../../ai/memory/admin.request-idempotency");

const {
  createAdminRequestLeaseRelease
} = require("../../../ai/memory/admin.request-lease-release");

const {
  createAdminSavedAnswerRecovery
} = require("../../../ai/memory/admin.saved-answer-recovery");

const {
  ensureAdminRequestMessageIndex
} = require("../../../ai/memory/admin.request-message-index");

const {
  ensureAdminAssistantMessageIndex
} = require("../../../ai/memory/admin.message-persistence");

jest.setTimeout(45000);

// =====================================================
// TEST CONFIGURATION
// =====================================================

const URI = process.env.MONGODB_TEST_URI;
const DB = process.env.MONGODB_TEST_DB_NAME;

const ADMIN = {
  role: "Admin",
  userId: randomInt(1000000, 1000000000)
};

const OTHER = {
  role: "Admin",
  userId: ADMIN.userId + 1
};

const QUESTION = "Summarize inventory for November.";
const ANSWER = "This is the saved inventory answer.";

let client;
let saver;
let conversations;
let messages;
let inspection;
let idempotency;
let release;

const created = [];

// =====================================================
// HELPERS
// =====================================================

function config(threadId) {
  return {
    configurable: {
      thread_id: threadId
    }
  };
}

// Create a request whose assistant answer may already
// be saved, while its user turn is still processing.

async function fixture({
  assistantSaved = true
} = {}) {
  const f = {
    conversationId: new ObjectId(),
    graphThreadId: randomUUID(),
    clientRequestId: randomUUID(),
    leaseId: randomUUID(),
    userMessageId: new ObjectId(),
    assistantMessageId: new ObjectId()
  };

  created.push(f);

  await conversations.insertOne({
    _id: f.conversationId,
    userId: ADMIN.userId,
    role: "Admin",
    kind: "admin",
    status: "active",
    adminSlot: 1,
    graphThreadId: f.graphThreadId,
    memoryVersion: 0,
    lastSequence: assistantSaved ? 2 : 1,

    activeRequest: {
      leaseId: f.leaseId,
      clientRequestId: f.clientRequestId,
      memoryVersion: 0,
      startedAt: new Date(Date.now() - 1000),
      expiresAt: new Date(Date.now() + 180000)
    }
  });

  await messages.insertOne({
    _id: f.userMessageId,
    conversationId: f.conversationId,
    memoryVersion: 0,
    sender: "user",
    content: QUESTION,
    sequence: 1,
    clientRequestId: f.clientRequestId,
    leaseId: f.leaseId,
    requestStatus: "processing"
  });

  if (assistantSaved) {
    await messages.insertOne({
      _id: f.assistantMessageId,
      conversationId: f.conversationId,
      memoryVersion: 0,
      sender: "assistant",
      userMessageId: f.userMessageId,
      leaseId: f.leaseId,
      content: ANSWER,
      sequence: 2
    });
  }

  f.input = {
    trustedAuthContext: ADMIN,
    conversationId: f.conversationId.toHexString(),
    clientRequestId: f.clientRequestId,
    content: QUESTION
  };

  return f;
}

// =====================================================
// WRITE AN ACTUAL LANGGRAPH CHECKPOINT
// =====================================================

async function saveCompletedCheckpoint(
  f,
  {
    bound = true,
    answer = ANSWER
  } = {}
) {
  const checkpointer = bound
    ? createAdminRequestBoundCheckpointer({
        checkpointer: saver,
        conversationsCollection: conversations,
        messagesCollection: messages,
        trustedAuthContext: ADMIN,
        conversationId: f.input.conversationId,
        clientRequestId: f.clientRequestId,
        leaseId: f.leaseId,
        graphThreadId: f.graphThreadId,
        memoryVersion: 0
      })
    : saver;

  const State = Annotation.Root({
    question: Annotation(),
    validatedQuestion: Annotation(),
    status: Annotation(),
    answer: Annotation(),
    pendingDecision: Annotation()
  });

  const graph = new StateGraph(State)
    .addNode("complete", async state => ({
      validatedQuestion: state.question,
      status: "completed",
      answer,
      pendingDecision: null
    }))
    .addEdge(START, "complete")
    .addEdge("complete", END)
    .compile({ checkpointer });

  await graph.invoke(
    { question: QUESTION },
    config(f.graphThreadId)
  );
}

// =====================================================
// RECOVERY SERVICE
// =====================================================

function makeRecovery(overrides = {}) {
  return createAdminSavedAnswerRecovery({
    recoveryInspection: inspection,
    conversationsCollection: conversations,
    messagesCollection: messages,
    checkpointer: saver,
    idempotency,
    leaseRelease: release,
    ...overrides
  });
}

async function readUser(f) {
  return messages.findOne({
    _id: f.userMessageId
  });
}

// =====================================================
// CLEANUP
// =====================================================

async function cleanup() {
  if (!created.length) {
    return;
  }

  const all = created.splice(0);

  for (const f of all) {
    if (saver) {
      await saver.deleteThread(f.graphThreadId);
    }
  }

  const ids = all.map(f => f.conversationId);

  await messages.deleteMany({
    conversationId: {
      $in: ids
    }
  });

  await conversations.deleteMany({
    _id: {
      $in: ids
    }
  });
}

// =====================================================
// DATABASE SETUP
// =====================================================

beforeAll(async () => {
  if (
    !URI ||
    !/^mongodb(\+srv)?:\/\//.test(URI)
  ) {
    throw new Error("MONGODB_TEST_URI_REQUIRED");
  }

  if (DB !== "smart_pharmacy_ai_test") {
    throw new Error("UNSAFE_MONGODB_TEST_DATABASE");
  }

  client = new MongoClient(URI, {
    serverSelectionTimeoutMS: 10000,

    // Required Jest compatibility workaround.
    runtimeAdapters: {
      os
    }
  });

  await client.connect();

  saver = await createAdminMongoCheckpointer({
    client,
    dbName: DB
  });

  const db = client.db(DB);

  conversations = db.collection("chat_conversations");
  messages = db.collection("chat_messages");

  await ensureAdminRequestMessageIndex({
    messagesCollection: messages
  });

  await ensureAdminAssistantMessageIndex({
    messagesCollection: messages
  });

  inspection = createAdminRequestRecoveryInspection({
    conversationsCollection: conversations,
    messagesCollection: messages
  });

  idempotency = createAdminRequestIdempotency({
    conversationsCollection: conversations,
    messagesCollection: messages
  });

  release = createAdminRequestLeaseRelease({
    conversationsCollection: conversations
  });
}, 45000);

afterEach(cleanup);

afterAll(async () => {
  try {
    await cleanup();
  } finally {
    if (client) {
      await client.close();
    }
  }
}, 45000);

// =====================================================
// INTEGRATION TESTS
// =====================================================

describe(
  "Phase 7.28.6C3D7 — safe Admin saved-answer recovery",
  () => {

    test(
      "finalizes saved answer and releases its lease without rerunning the graph",
      async () => {
        const f = await fixture();

        await saveCompletedCheckpoint(f);

        const before = await saver.getTuple(
          config(f.graphThreadId)
        );

        const count = await messages.countDocuments({
          conversationId: f.conversationId
        });

        const response = await makeRecovery().finalize(f.input);

        expect(response).toMatchObject({
          status: "completed",
          recovered: true,
          reused: true,
          userMessage: {
            content: QUESTION,
            sequence: 1
          },
          assistantMessage: {
            content: ANSWER,
            sequence: 2
          }
        });

        expect((await readUser(f)).requestStatus)
          .toBe("completed");

        expect(
          (await conversations.findOne({
            _id: f.conversationId
          })).activeRequest
        ).toBeNull();

        expect(
          await messages.countDocuments({
            conversationId: f.conversationId
          })
        ).toBe(count);

        expect(
          (await saver.getTuple(
            config(f.graphThreadId)
          )).checkpoint.id
        ).toEqual(before.checkpoint.id);
      }
    );

    test(
      "a completed retry reuses the saved answer without changing the transcript",
      async () => {
        const f = await fixture();

        await saveCompletedCheckpoint(f);

        const recovery = makeRecovery();

        await recovery.finalize(f.input);

        const again = await recovery.finalize(f.input);

        expect(again).toMatchObject({
          status: "completed",
          recovered: false,
          reused: true
        });

        expect(
          await messages.countDocuments({
            conversationId: f.conversationId
          })
        ).toBe(2);
      }
    );

    test(
      "processing without an assistant answer never reruns Gemini or the graph",
      async () => {
        const f = await fixture({
          assistantSaved: false
        });

        const response = await makeRecovery().finalize(f.input);

        expect(response).toEqual({
          status: "processing"
        });

        expect((await readUser(f)).requestStatus)
          .toBe("processing");

        expect(
          (await conversations.findOne({
            _id: f.conversationId
          })).activeRequest
        ).not.toBeNull();

        expect(
          await saver.getTuple(config(f.graphThreadId))
        ).toBeUndefined();
      }
    );

    test(
      "expired lease with saved answer requires manual recovery and remains unchanged",
      async () => {
        const f = await fixture();

        await saveCompletedCheckpoint(f);

        await conversations.updateOne(
          { _id: f.conversationId },
          {
            $set: {
              "activeRequest.expiresAt":
                new Date(Date.now() - 1000)
            }
          }
        );

        await expect(
          makeRecovery().finalize(f.input)
        ).resolves.toEqual({
          status: "recovery_required",
          stage: "answer_saved"
        });

        expect((await readUser(f)).requestStatus)
          .toBe("processing");
      }
    );

    test(
      "an unbound legacy checkpoint cannot finalize the answer",
      async () => {
        const f = await fixture();

        await saveCompletedCheckpoint(f, {
          bound: false
        });

        await expect(
          makeRecovery().finalize(f.input)
        ).rejects.toMatchObject({
          code: "ADMIN_CHECKPOINT_REQUEST_UNBOUND",
          status: 409
        });

        expect((await readUser(f)).requestStatus)
          .toBe("processing");
      }
    );

    test(
      "a checkpoint answer mismatch cannot confirm a saved answer",
      async () => {
        const f = await fixture();

        await saveCompletedCheckpoint(f, {
          answer: "Different AI answer"
        });

        await expect(
          makeRecovery().finalize(f.input)
        ).rejects.toMatchObject({
          code: "ADMIN_CHECKPOINT_UNSAFE_RECOVERY",
          status: 409
        });

        expect((await readUser(f)).requestStatus)
          .toBe("processing");
      }
    );

    test(
      "other Admin cannot finalize or see the request result",
      async () => {
        const f = await fixture();

        await saveCompletedCheckpoint(f);

        await expect(
          makeRecovery().finalize({
            ...f.input,
            trustedAuthContext: OTHER
          })
        ).rejects.toMatchObject({
          code: "ADMIN_CONVERSATION_NOT_FOUND",
          status: 404
        });

        expect((await readUser(f)).requestStatus)
          .toBe("processing");
      }
    );

    test(
      "same request ID with changed content is rejected",
      async () => {
        const f = await fixture();

        await saveCompletedCheckpoint(f);

        await expect(
          makeRecovery().finalize({
            ...f.input,
            content: "Different question"
          })
        ).rejects.toMatchObject({
          code: "ADMIN_REQUEST_ID_REUSED",
          status: 409
        });
      }
    );

    test(
      "lease replaced just before confirmation prevents a false success",
      async () => {
        const f = await fixture();

        await saveCompletedCheckpoint(f);

        const guarded = {
          lookup: idempotency.lookup,

          confirmCompleted: async args => {
            await conversations.updateOne(
              { _id: f.conversationId },
              {
                $set: {
                  "activeRequest.leaseId":
                    randomUUID()
                }
              }
            );

            return idempotency.confirmCompleted(args);
          }
        };

        await expect(
          makeRecovery({
            idempotency: guarded
          }).finalize(f.input)
        ).rejects.toMatchObject({
          code: "ADMIN_REQUEST_LEASE_STALE",
          status: 409
        });

        expect((await readUser(f)).requestStatus)
          .toBe("processing");
      }
    );

    test(
      "simultaneous recovery attempts never create duplicate messages",
      async () => {
        const f = await fixture();

        await saveCompletedCheckpoint(f);

        const recovery = makeRecovery();

        const results = await Promise.allSettled([
          recovery.finalize(f.input),
          recovery.finalize(f.input)
        ]);

        expect(
          results.some(
            r =>
              r.status === "fulfilled" &&
              r.value.status === "completed"
          )
        ).toBe(true);

        expect(
          await messages.countDocuments({
            conversationId: f.conversationId
          })
        ).toBe(2);

        expect((await readUser(f)).requestStatus)
          .toBe("completed");

        expect(
          (await conversations.findOne({
            _id: f.conversationId
          })).activeRequest
        ).toBeNull();
      }
    );

    test(
      "invalid service dependencies fail at construction",
      () => {
        expect(
          () => createAdminSavedAnswerRecovery({})
        ).toThrow(
          "ADMIN_SAVED_ANSWER_RECOVERY_CONFIG_INVALID"
        );
      }
    );
  }
);
