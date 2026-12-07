"use strict";

// Phase 7.29.3 — Real Admin HTTP + MongoDB + LangGraph integration.
// Uses the EXISTING chat.routes.js and chat.controller.js.
// Real: Express, authenticated routes, MongoDB, MongoDBSaver, request
// leases, canonical messages, request-bound LangGraph, cleanup.
// Mocked: MySQL account lookup, Gemini reasoning, older chat rate limiter.
// NEVER connects to a production database or a live Gemini provider.

const os = require("node:os");
const { randomUUID, randomInt } = require("node:crypto");
const { MongoClient, ObjectId } = require("mongodb");
const express = require("express");
const request = require("supertest");
const jwt = require("jsonwebtoken");

let mockDatabase;

jest.mock("../../../config/mongo", () => ({
  getMongoDB: jest.fn(() => {
    if (!mockDatabase) throw new Error("TEST_MONGODB_NOT_READY");
    return mockDatabase;
  })
}));

jest.mock("../../../models/user.model", () => ({
  getUserAuthById: jest.fn()
}));

jest.mock("../../../ai/services/gemini.runtime", () => ({
  getGeminiRuntime: jest.fn(() => ({
    generate: jest.fn()
  }))
}));

jest.mock("../../../ai/services/chat.rateLimit", () => ({
  reserveAiMessage: jest.fn().mockResolvedValue({ reserved: true })
}));

const userModel = require("../../../models/user.model");
const chatRoutes = require("../../../routes/chat.routes");
const errorMiddleware = require("../../../middleware/error.middleware");
const {
  initializeAdminChatRuntime
} = require("../../../ai/services/admin.runtime-initializer");
const {
  createAdminPipelineBootstrap
} = require("../../../ai/memory/admin.pipeline-bootstrap");
const {
  ensureAdminRequestMessageIndex
} = require("../../../ai/memory/admin.request-message-index");
const {
  ensureAdminAssistantMessageIndex
} = require("../../../ai/memory/admin.message-persistence");
const {
  createAdminMongoCheckpointer
} = require("../../../ai/memory/checkpoint");

jest.setTimeout(60000);

const URI = process.env.MONGODB_TEST_URI;
const DB_NAME = process.env.MONGODB_TEST_DB_NAME;
const SECRET = "admin-http-langgraph-test-secret-only";
const oldJwtSecret = process.env.JWT_SECRET;

const ADMIN_ID = randomInt(1000000, 2000000000);
const SECOND_ADMIN_ID = ADMIN_ID + 1;
const CUSTOMER_ID = ADMIN_ID + 2;

const ADMIN = { userId: ADMIN_ID, role: "Admin" };
const SECOND_ADMIN = { userId: SECOND_ADMIN_ID, role: "Admin" };
const CUSTOMER = { userId: CUSTOMER_ID, role: "Customer" };

const QUESTION = "Which medicines should I review in inventory?";
const ANSWER = "Check the medicines near their reorder levels.";
const OTHER_QUESTION = "Give me a concise stock review summary.";
const OTHER_ANSWER = "Review the currently flagged stock items.";

let client;
let conversations;
let messages;
let saver;
let app;
const createdConversations = [];
let reasonAboutQuestion;

function authToken(user) {
  return jwt.sign(
    { userId: user.userId, token_version: 0 },
    SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
  );
}

function send(user, conversationId, content, clientRequestId) {
  return request(app)
    .post(`/chat/admin/conversations/${conversationId}/messages`)
    .set("Authorization", `Bearer ${authToken(user)}`)
    .send({ content, clientRequestId });
}

async function createConversation(user = ADMIN) {
  const response = await request(app)
    .post("/chat/admin/conversations")
    .set("Authorization", `Bearer ${authToken(user)}`)
    .send({ title: `Integration ${randomUUID()}` });

  expect(response.status).toBe(201);
  const id = response.body?.data?.conversation?.id;
  expect(id).toMatch(/^[0-9a-f]{24}$/i);
  createdConversations.push(id);
  return id;
}

async function getDoc(id) {
  return conversations.findOne({ _id: new ObjectId(id) });
}

async function cleanupCreated() {
  const ids = createdConversations.splice(0);
  for (const id of ids) {
    const document = await getDoc(id);
    if (document?.graphThreadId) {
      await saver.deleteThread(document.graphThreadId);
    }
    const mongoId = new ObjectId(id);
    await messages.deleteMany({ conversationId: mongoId });
    await conversations.deleteOne({ _id: mongoId });
  }
}

beforeAll(async () => {
  if (!URI || !/^mongodb(\+srv)?:\/\//.test(URI)) {
    throw new Error("MONGODB_TEST_URI_REQUIRED");
  }
  if (DB_NAME !== "smart_pharmacy_ai_test") {
    throw new Error("UNSAFE_MONGODB_TEST_DATABASE");
  }

  process.env.JWT_SECRET = SECRET;
  client = new MongoClient(URI, {
    serverSelectionTimeoutMS: 10000,
    runtimeAdapters: { os }
  });
  await client.connect();
  mockDatabase = client.db(DB_NAME);
  conversations = mockDatabase.collection("chat_conversations");
  messages = mockDatabase.collection("chat_messages");

  await ensureAdminRequestMessageIndex({ messagesCollection: messages });
  await ensureAdminAssistantMessageIndex({ messagesCollection: messages });

  const accounts = new Map([
    [ADMIN_ID, "Admin"],
    [SECOND_ADMIN_ID, "Admin"],
    [CUSTOMER_ID, "Customer"]
  ]);
  userModel.getUserAuthById.mockImplementation(async id => {
    const role = accounts.get(id);
    return role ? {
      user_id: id,
      email: `test-${id}@example.invalid`,
      role,
      is_active: 1,
      token_version: 0
    } : null;
  });

  reasonAboutQuestion = jest.fn(async ({ question }) => ({
    type: "answer",
    answer: question === OTHER_QUESTION ? OTHER_ANSWER : ANSWER
  }));

  await initializeAdminChatRuntime({
    mongoClient: client,
    dbName: DB_NAME,
    createReasoner: () => reasonAboutQuestion
  });

  saver = await createAdminMongoCheckpointer({
    client,
    dbName: DB_NAME
  });

  // Mount the actual existing chat router/controller and global error handler.
  app = express();
  app.use(express.json());
  app.use("/chat", chatRoutes);
  app.use(errorMiddleware);
}, 60000);

afterEach(async () => {
  if (client && saver) await cleanupCreated();
  reasonAboutQuestion?.mockClear();
});

afterAll(async () => {
  try {
    if (client && saver) await cleanupCreated();
  } finally {
    if (client) await client.close();
    mockDatabase = undefined;
    if (oldJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldJwtSecret;
  }
}, 60000);

describe("Phase 7.29.3 — real Admin HTTP + LangGraph", () => {
  test("existing Admin create and send endpoints save durable messages", async () => {
    const id = await createConversation();
    const requestId = randomUUID();
    const response = await send(ADMIN, id, QUESTION, requestId);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      success: true,
      data: {
        conversationId: id,
        state: "completed",
        reused: false,
        userMessage: { content: QUESTION, sequence: 1 },
        assistantMessage: { content: ANSWER, sequence: 2 }
      }
    });
    expect(reasonAboutQuestion).toHaveBeenCalledTimes(1);
    expect(await messages.countDocuments({ conversationId: new ObjectId(id) }))
      .toBe(2);
  });

  test("identical request ID retry returns saved answer without Gemini replay", async () => {
    const id = await createConversation();
    const requestId = randomUUID();
    const first = await send(ADMIN, id, QUESTION, requestId);
    const second = await send(ADMIN, id, QUESTION, requestId);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.reused).toBe(true);
    expect(second.body.data.userMessage.id)
      .toBe(first.body.data.userMessage.id);
    expect(second.body.data.assistantMessage.id)
      .toBe(first.body.data.assistantMessage.id);
    expect(reasonAboutQuestion).toHaveBeenCalledTimes(1);
    expect(await messages.countDocuments({ conversationId: new ObjectId(id) }))
      .toBe(2);
  });

  test("a second distinct Admin turn reuses the conversation safely", async () => {
    const id = await createConversation();
    expect((await send(ADMIN, id, QUESTION, randomUUID())).status).toBe(201);
    const second = await send(ADMIN, id, OTHER_QUESTION, randomUUID());

    expect(second.status).toBe(201);
    expect(second.body.data.assistantMessage.content).toBe(OTHER_ANSWER);
    expect(reasonAboutQuestion).toHaveBeenCalledTimes(2);
    expect(await messages.countDocuments({ conversationId: new ObjectId(id) }))
      .toBe(4);
  });

  test("missing JWT is rejected before any AI execution", async () => {
    const id = await createConversation();
    const response = await request(app)
      .post(`/chat/admin/conversations/${id}/messages`)
      .send({ content: QUESTION, clientRequestId: randomUUID() });

    expect(response.status).toBe(401);
    expect(reasonAboutQuestion).not.toHaveBeenCalled();
  });

  test("the same request ID cannot be reused with different content", async () => {
    const id = await createConversation();
    const requestId = randomUUID();
    expect((await send(ADMIN, id, QUESTION, requestId)).status).toBe(201);
    reasonAboutQuestion.mockClear();

    const response = await send(ADMIN, id, OTHER_QUESTION, requestId);
    // A 500 here means the global error middleware must preserve
    // safe 409 ChatServiceError/ChatAiError statuses.
    expect(response.status).toBe(409);
    expect(reasonAboutQuestion).not.toHaveBeenCalled();
    expect(await messages.countDocuments({ conversationId: new ObjectId(id) }))
      .toBe(2);
  });

  test("a Customer cannot invoke the Admin endpoint or the AI pipeline", async () => {
    const id = await createConversation();
    const response = await send(CUSTOMER, id, QUESTION, randomUUID());

    expect(response.status).toBe(403);
    expect(reasonAboutQuestion).not.toHaveBeenCalled();
  });

  test("a different Admin cannot read or answer another Admin's conversation", async () => {
    const id = await createConversation();
    const result = await send(SECOND_ADMIN, id, QUESTION, randomUUID());

    // Expected 404. A 500 here indicates the global error middleware
    // is flattening ChatServiceError instead of preserving its safe status.
    expect(result.status).toBe(404);
    expect(reasonAboutQuestion).not.toHaveBeenCalled();
  });

  test("real request-bound LangGraph checkpoints are saved on the stored thread", async () => {
    const id = await createConversation();
    const storedBefore = await getDoc(id);
    expect(storedBefore.graphThreadId).toMatch(/^[0-9a-f-]{36}$/i);
    expect((await send(ADMIN, id, QUESTION, randomUUID())).status).toBe(201);

    const latest = await saver.getTuple({
      configurable: { thread_id: storedBefore.graphThreadId }
    });
    expect(latest?.checkpoint?.channel_values).toMatchObject({
      status: "completed",
      answer: ANSWER
    });
    expect((await getDoc(id)).activeRequest).toBeNull();
  });

  test("deleting an owned Admin conversation removes its checkpoints and messages", async () => {
    const id = await createConversation();
    const stored = await getDoc(id);
    expect((await send(ADMIN, id, QUESTION, randomUUID())).status).toBe(201);

    const response = await request(app)
      .delete(`/chat/admin/conversations/${id}`)
      .set("Authorization", `Bearer ${authToken(ADMIN)}`);

    expect(response.status).toBe(200);
    expect(response.body.data.deleted).toBe(true);
    expect(await getDoc(id)).toBeNull();
    expect(await messages.countDocuments({ conversationId: new ObjectId(id) }))
      .toBe(0);
    const checkpoint = await saver.getTuple({
      configurable: { thread_id: stored.graphThreadId }
    });
    expect(checkpoint).toBeFalsy();
  });
});
