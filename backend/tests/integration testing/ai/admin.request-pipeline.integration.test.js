
"use strict";

// Phase 7.28.6C3C — Complete Admin pipeline against real test MongoDB.
// Graph execution is mocked: no Gemini, TiDB, or live external tools.

const os = require("node:os");
const { randomUUID, randomInt } = require("node:crypto");
const { MongoClient, ObjectId } = require("mongodb");

const { createAdminRequestLease } = require("../../../ai/memory/admin.request-lease");
const { createAdminRequestLeaseRelease } = require("../../../ai/memory/admin.request-lease-release");
const { createAdminRequestIdempotency } = require("../../../ai/memory/admin.request-idempotency");
const { createAdminRequestPreflight } = require("../../../ai/memory/admin.request-preflight");
const {
  createAdminMessagePersistence,
  ensureAdminAssistantMessageIndex
} = require("../../../ai/memory/admin.message-persistence");
const { ensureAdminRequestMessageIndex } = require("../../../ai/memory/admin.request-message-index");
const { createAdminRequestPipeline } = require("../../../ai/memory/admin.request-pipeline");

jest.setTimeout(45000);

const URI = process.env.MONGODB_TEST_URI;
const DB_NAME = process.env.MONGODB_TEST_DB_NAME;
const ADMIN = { role: "Admin", userId: randomInt(1000000, 1000000000) };
const OTHER_ADMIN = { role: "Admin", userId: ADMIN.userId + 1 };
const QUESTION = "Show low stock medicines.";
const ANSWER = "Saved low-stock analysis.";

let client;
let conversations;
let messages;
let lease;
let release;
let idempotency;
let persistence;
let preflight;
let createGraph;
let pipeline;

const createdIds = [];

function createPipeline(overrides = {}) {
  return createAdminRequestPipeline({
    preflight,
    messagePersistence: persistence,
    idempotency,
    leaseRelease: release,
    createGraph,
    ...overrides
  });
}

async function fixture() {
  const conversation = {
    _id: new ObjectId(),
    userId: ADMIN.userId,
    role: "Admin",
    kind: "admin",
    status: "active",
    adminSlot: 1,
    graphThreadId: randomUUID(),
    memoryVersion: 0,
    lastSequence: 0,
    activeRequest: null
  };
  await conversations.insertOne(conversation);
  createdIds.push(conversation._id);
  return {
    conversation,
    input: {
      trustedAuthContext: ADMIN,
      conversationId: conversation._id.toHexString(),
      clientRequestId: randomUUID(),
      content: QUESTION
    }
  };
}

async function stored(f) {
  return messages
    .find({ conversationId: f.conversation._id })
    .sort({ sequence: 1 })
    .toArray();
}

async function cleanup() {
  if (!client || !createdIds.length) return;
  const ids = createdIds.splice(0);
  await messages.deleteMany({ conversationId: { $in: ids } });
  await conversations.deleteMany({ _id: { $in: ids } });
}

beforeAll(async () => {
  if (!URI || !/^mongodb(\+srv)?:\/\//.test(URI)) {
    throw new Error("MONGODB_TEST_URI_REQUIRED");
  }
  if (DB_NAME !== "smart_pharmacy_ai_test") {
    throw new Error("UNSAFE_MONGODB_TEST_DATABASE");
  }
  client = new MongoClient(URI, {
    serverSelectionTimeoutMS: 10000,
    runtimeAdapters: { os }
  });
  await client.connect();
  const db = client.db(DB_NAME);
  conversations = db.collection("chat_conversations");
  messages = db.collection("chat_messages");
  await ensureAdminRequestMessageIndex({ messagesCollection: messages });
  await ensureAdminAssistantMessageIndex({ messagesCollection: messages });
  lease = createAdminRequestLease({ conversationsCollection: conversations });
  release = createAdminRequestLeaseRelease({ conversationsCollection: conversations });
  idempotency = createAdminRequestIdempotency({
    conversationsCollection: conversations,
    messagesCollection: messages
  });
  persistence = createAdminMessagePersistence({
    conversationsCollection: conversations,
    messagesCollection: messages
  });
  preflight = createAdminRequestPreflight({ idempotency, requestLease: lease });
}, 45000);

beforeEach(() => {
  createGraph = jest.fn(({ graphThreadId }) => ({
    invoke: jest.fn(async () => ({ status: "completed", answer: ANSWER, graphThreadId }))
  }));
  pipeline = createPipeline();
});

afterEach(cleanup);

afterAll(async () => {
  try { await cleanup(); } finally { if (client) await client.close(); }
}, 45000);

describe("Phase 7.28.6C3C — Real MongoDB Admin request pipeline", () => {
  test("persists both canonical messages, confirms completion and releases lease", async () => {
    const f = await fixture();
    const result = await pipeline.send(f.input);
    expect(result).toMatchObject({
      status: "completed", reused: false,
      userMessage: { content: QUESTION, sequence: 1 },
      assistantMessage: { content: ANSWER, sequence: 2 }
    });
    expect(createGraph).toHaveBeenCalledWith({
      trustedAuthContext: ADMIN,
      graphThreadId: f.conversation.graphThreadId
    });
    const docs = await stored(f);
    expect(docs.map(doc => doc.sender)).toEqual(["user", "assistant"]);
    expect(docs[0].requestStatus).toBe("completed");
    expect(docs[0].assistantMessageId).toEqual(docs[1]._id);
    const conversation = await conversations.findOne({ _id: f.conversation._id });
    expect(conversation.activeRequest).toBeNull();
    expect(conversation.lastSequence).toBe(2);
  });

  test("completed duplicate returns the same saved answer without model execution", async () => {
    const f = await fixture();
    const first = await pipeline.send(f.input);
    const duplicate = await pipeline.send(f.input);
    expect(duplicate).toEqual({ ...first, reused: true });
    expect(createGraph).toHaveBeenCalledTimes(1);
    expect(await stored(f)).toHaveLength(2);
  });

  test("same clientRequestId with different question is rejected", async () => {
    const f = await fixture();
    await pipeline.send(f.input);
    await expect(pipeline.send({ ...f.input, content: "Different question." }))
      .rejects.toMatchObject({ code: "ADMIN_REQUEST_ID_REUSED", status: 409 });
    expect(createGraph).toHaveBeenCalledTimes(1);
  });

  test("in-flight duplicate reports processing and never runs a second graph", async () => {
    const f = await fixture();
    let started;
    const startedPromise = new Promise(resolve => { started = resolve; });
    let finish;
    const held = new Promise(resolve => { finish = resolve; });
    createGraph = jest.fn(() => ({
      invoke: jest.fn(async () => {
        started();
        await held;
        return { status: "completed", answer: ANSWER };
      })
    }));
    pipeline = createPipeline();
    const first = pipeline.send(f.input);
    await startedPromise;
    try {
      await expect(pipeline.send(f.input))
        .resolves.toEqual({ status: "processing" });
      expect(createGraph).toHaveBeenCalledTimes(1);
    } finally {
      finish();
    }
    await expect(first).resolves.toMatchObject({ status: "completed" });
  });

  test("a different request is rejected while another turn is running", async () => {
    const f = await fixture();
    let started;
    const startedPromise = new Promise(resolve => { started = resolve; });
    let finish;
    const held = new Promise(resolve => { finish = resolve; });
    createGraph = jest.fn(() => ({
      invoke: jest.fn(async () => {
        started();
        await held;
        return { status: "completed", answer: ANSWER };
      })
    }));
    pipeline = createPipeline();
    const first = pipeline.send(f.input);
    await startedPromise;
    try {
      await expect(pipeline.send({
        ...f.input, clientRequestId: randomUUID()
      })).rejects.toMatchObject({ code: "ADMIN_CONVERSATION_BUSY", status: 409 });
      expect(createGraph).toHaveBeenCalledTimes(1);
    } finally {
      finish();
    }
    await first;
  });

  test("cross-Admin requests cannot start a graph or read an answer", async () => {
    const f = await fixture();
    await expect(pipeline.send({
      ...f.input, trustedAuthContext: OTHER_ADMIN
    })).rejects.toMatchObject({ code: "ADMIN_CONVERSATION_NOT_FOUND", status: 404 });
    expect(createGraph).not.toHaveBeenCalled();
    expect(await stored(f)).toHaveLength(0);
  });

  test("graph failure leaves the persisted user turn and lease for explicit recovery", async () => {
    const f = await fixture();
    createGraph = jest.fn(() => ({
      invoke: jest.fn(async () => {
        throw Object.assign(new Error("Provider offline"), { code: "MOCK_GEMINI_DOWN" });
      })
    }));
    pipeline = createPipeline();
    await expect(pipeline.send(f.input))
      .rejects.toMatchObject({ code: "MOCK_GEMINI_DOWN" });
    const docs = await stored(f);
    expect(docs).toHaveLength(1);
    expect(docs[0].requestStatus).toBe("processing");
    const conversation = await conversations.findOne({ _id: f.conversation._id });
    expect(conversation.activeRequest.clientRequestId).toBe(f.input.clientRequestId);
    await expect(pipeline.send(f.input)).resolves.toEqual({ status: "processing" });
    expect(createGraph).toHaveBeenCalledTimes(1);
  });

  test("invalid graph result cannot create an assistant message or release lease", async () => {
    const f = await fixture();
    createGraph = jest.fn(() => ({
      invoke: jest.fn(async () => ({ status: "completed", answer: "  " }))
    }));
    pipeline = createPipeline();
    await expect(pipeline.send(f.input))
      .rejects.toMatchObject({ code: "ADMIN_REQUEST_GRAPH_RESULT_INVALID" });
    expect(await stored(f)).toHaveLength(1);
    expect((await conversations.findOne({ _id: f.conversation._id })).activeRequest)
      .not.toBeNull();
  });

  test("assistant persistence error keeps the lease and does not claim completion", async () => {
    const f = await fixture();
    const broken = {
      saveUser: persistence.saveUser,
      saveAssistant: jest.fn(async () => { throw new Error("Mock assistant write failed"); })
    };
    pipeline = createPipeline({ messagePersistence: broken });
    await expect(pipeline.send(f.input)).rejects.toThrow("Mock assistant write failed");
    expect(await stored(f)).toHaveLength(1);
    expect((await conversations.findOne({ _id: f.conversation._id })).activeRequest)
      .not.toBeNull();
  });

  test("confirmation error keeps saved answer and lease without fabricating success", async () => {
    const f = await fixture();
    pipeline = createPipeline({
      idempotency: {
        lookup: idempotency.lookup,
        confirmCompleted: jest.fn(async () => { throw new Error("Mock confirmation failed"); })
      }
    });
    await expect(pipeline.send(f.input)).rejects.toThrow("Mock confirmation failed");
    const docs = await stored(f);
    expect(docs).toHaveLength(2);
    expect(docs[0].requestStatus).toBe("processing");
    expect((await conversations.findOne({ _id: f.conversation._id })).activeRequest)
      .not.toBeNull();
  });

  test("release failure after confirmation remains retry-safe", async () => {
    const f = await fixture();
    pipeline = createPipeline({
      leaseRelease: {
        release: jest.fn(async () => { throw new Error("Mock release failed"); })
      }
    });
    await expect(pipeline.send(f.input)).rejects.toThrow("Mock release failed");
    const docs = await stored(f);
    expect(docs).toHaveLength(2);
    expect(docs[0].requestStatus).toBe("completed");
    expect((await conversations.findOne({ _id: f.conversation._id })).activeRequest)
      .not.toBeNull();
    const response = await pipeline.send(f.input);
    expect(response).toMatchObject({ status: "completed", reused: true });
    expect(createGraph).toHaveBeenCalledTimes(1);
  });

  test("memory generation changed during graph execution blocks stale answer", async () => {
    const f = await fixture();
    createGraph = jest.fn(() => ({
      invoke: jest.fn(async () => {
        await conversations.updateOne(
          { _id: f.conversation._id },
          { $inc: { memoryVersion: 1 } }
        );
        return { status: "completed", answer: ANSWER };
      })
    }));
    pipeline = createPipeline();
    await expect(pipeline.send(f.input))
      .rejects.toMatchObject({ code: "ADMIN_REQUEST_LEASE_STALE", status: 409 });
    expect(await stored(f)).toHaveLength(1);
    expect((await conversations.findOne({ _id: f.conversation._id })).activeRequest)
      .not.toBeNull();
  });

  test("two sequential requests keep increasing transcript sequences", async () => {
    const f = await fixture();
    await pipeline.send(f.input);
    await pipeline.send({ ...f.input, clientRequestId: randomUUID() });
    const docs = await stored(f);
    expect(docs.map(doc => doc.sequence)).toEqual([1, 2, 3, 4]);
    expect(docs.filter(doc => doc.sender === "assistant")).toHaveLength(2);
    expect(createGraph).toHaveBeenCalledTimes(2);
  });

  test("client-supplied thread and role fields are ignored", async () => {
    const f = await fixture();
    const result = await pipeline.send({
      ...f.input,
      graphThreadId: randomUUID(),
      memoryVersion: 999,
      leaseId: randomUUID(),
      role: "Customer",
      userId: 999
    });
    expect(result.status).toBe("completed");
    expect(createGraph).toHaveBeenCalledWith({
      trustedAuthContext: ADMIN,
      graphThreadId: f.conversation.graphThreadId
    });
  });

  test("invalid pipeline dependencies fail before any request runs", () => {
    expect(() => createAdminRequestPipeline({}))
      .toThrow("ADMIN_REQUEST_PIPELINE_CONFIG_INVALID");
  });
});
