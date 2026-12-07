"use strict";

// Phase 7.29 live runtime registration: no provider or DB calls.
const {
  initializeAdminChatRuntime
} = require("../../../ai/services/admin.runtime-initializer");

function setup() {
  const log = [];
  const conversationsCollection = { findOne: jest.fn() };
  const mongoClient = {
    db: jest.fn(() => ({
      collection: jest.fn(() => conversationsCollection)
    }))
  };
  const checkpointer = { deleteThread: jest.fn() };
  const pipeline = { send: jest.fn() };
  const schemaReadiness = { ready: true, checked: 0 };
  const indexReadiness = { ready: true, indexes: ["request", "assistant"] };
  const cleanup = { cleanup: jest.fn() };
  const reasonAboutQuestion = jest.fn();

  const deps = {
    mongoClient,
    dbName: "smart_pharmacy_ai_test",
    createSchemaAudit: jest.fn(() => ({
      assertReady: jest.fn(async () => {
        log.push("schema");
        return schemaReadiness;
      })
    })),
    createReasoner: jest.fn(() => {
      log.push("reasoner");
      return reasonAboutQuestion;
    }),
    createBootstrap: jest.fn(async () => {
      log.push("bootstrap");
      return { pipeline, checkpointer, indexReadiness };
    }),
    createCleanup: jest.fn(() => {
      log.push("createCleanup");
      return cleanup;
    }),
    registerCleanup: jest.fn(() => log.push("registerCleanup")),
    registerPipeline: jest.fn(() => log.push("registerPipeline"))
  };
  return { deps, log, conversationsCollection, checkpointer,
    pipeline, cleanup, reasonAboutQuestion, schemaReadiness, indexReadiness };
}

describe("Phase 7.29 — live Admin runtime registration", () => {
  test("initializes schema, reasoner, bootstrap and both guards in safe order", async () => {
    const s = setup();
    const result = await initializeAdminChatRuntime(s.deps);
    expect(result).toEqual({
      ready: true,
      schemaReadiness: s.schemaReadiness,
      indexReadiness: s.indexReadiness
    });
    expect(s.log).toEqual([
      "schema", "reasoner", "bootstrap", "createCleanup",
      "registerCleanup", "registerPipeline"
    ]);
    expect(s.deps.createBootstrap).toHaveBeenCalledWith({
      mongoClient: s.deps.mongoClient,
      dbName: s.deps.dbName,
      reasonAboutQuestion: s.reasonAboutQuestion
    });
    expect(s.deps.createCleanup).toHaveBeenCalledWith({
      conversationsCollection: s.conversationsCollection,
      checkpointer: s.checkpointer
    });
    expect(s.deps.registerPipeline).toHaveBeenCalledWith({ pipeline: s.pipeline });
  });

  test("schema mismatch stops every later dependency", async () => {
    const s = setup();
    s.deps.createSchemaAudit.mockReturnValue({
      assertReady: jest.fn().mockResolvedValue({ ready: false })
    });
    await expect(initializeAdminChatRuntime(s.deps))
      .rejects.toMatchObject({ code: "ADMIN_CHAT_CONVERSATION_SCHEMA_NOT_READY" });
    expect(s.deps.createReasoner).not.toHaveBeenCalled();
    expect(s.deps.registerPipeline).not.toHaveBeenCalled();
  });

  test("index or bootstrap failure prevents both registrations", async () => {
    const s = setup();
    s.deps.createBootstrap.mockRejectedValue(new Error("index unavailable"));
    await expect(initializeAdminChatRuntime(s.deps))
      .rejects.toThrow("index unavailable");
    expect(s.deps.registerCleanup).not.toHaveBeenCalled();
    expect(s.deps.registerPipeline).not.toHaveBeenCalled();
  });

  test("missing saver deleteThread prevents activation", async () => {
    const s = setup();
    s.deps.createBootstrap.mockResolvedValue({
      pipeline: s.pipeline,
      checkpointer: {},
      indexReadiness: s.indexReadiness
    });
    await expect(initializeAdminChatRuntime(s.deps))
      .rejects.toMatchObject({ code: "ADMIN_CHAT_PIPELINE_NOT_READY" });
    expect(s.deps.registerPipeline).not.toHaveBeenCalled();
  });

  test("reasoner initialization failure prevents graph registration", async () => {
    const s = setup();
    s.deps.createReasoner.mockReturnValue(null);
    await expect(initializeAdminChatRuntime(s.deps))
      .rejects.toMatchObject({ code: "ADMIN_CHAT_REASONER_NOT_READY" });
    expect(s.deps.createBootstrap).not.toHaveBeenCalled();
  });

  test("invalid config fails before database access", async () => {
    const s = setup();
    await expect(initializeAdminChatRuntime({
      ...s.deps,
      mongoClient: null
    })).rejects.toMatchObject({ code: "ADMIN_CHAT_STARTUP_CONFIG_INVALID" });
    expect(s.deps.mongoClient.db).not.toHaveBeenCalled();
  });
});
