
"use strict";

// ============================================================
// PHASE 6 - MEDICAL CITATION VALIDATION BEFORE PERSISTENCE
//
// Smart Pharmacy Management System
//
// Purpose:
// - Reject invented medical citations
// - Accept approved citation IDs
// - Reject internal tool names used as citations
// - Prevent citation reuse from previous conversations
// - Ensure invalid responses are not saved to MongoDB
// - Preserve deterministic medical safety corrections
//
// MongoDB, Gemini, and tool sessions are mocked.
// No real database or API connections.
// ============================================================

const {
  createChatOrchestrator,
} = require("../../../ai/services/chat.orchestrator");

const {
  validateMedicalCitations,
} = require("../../../ai/services/chat.medical-citations");

// ============================================================
// 1. TEST CONSTANTS
// ============================================================

const CONVERSATION_ID =
  "507f1f77bcf86cd799439011";

const REQUEST_ID =
  "a4231bbc-e73b-4f1b-a498-d37fcb91d72f";

const CITATION_ID =
  "medical-507f1f77bcf86cd799439012-1";

const OTHER_CITATION_ID =
  "medical-507f1f77bcf86cd799439013-1";

const QUESTION =
  "What are the symptoms of asthma?";

const USERS = {
  Admin: {
    role: "Admin",
    userId: 1,
  },

  Pharmacist: {
    role: "Pharmacist",
    userId: 2,
  },

  Customer: {
    role: "Customer",
    userId: 3,
  },
};

// ============================================================
// 2. TEST HARNESS
// ============================================================

function createHarness({
  answer =
    "No approved medical references matched this question.",

  allowedCitationIds = [],

  history = [],

  hasCitationGetter = true,
} = {}) {

  // ==========================================================
  // MOCK USER MESSAGE
  // ==========================================================

  const userMessage = {
    id: "507f1f77bcf86cd799439014",

    sender: "user",

    sequence: 1,

    content: QUESTION,

    conversationId: CONVERSATION_ID,
  };

  // ==========================================================
  // MOCK MONGODB CHAT SERVICE
  // ==========================================================

  const chatService = {

    beginMessageRequest: jest.fn(
      async () => ({
        state: "started",

        userMessage,

        memoryVersion: 5,
      })
    ),

    getRecentContextMessages: jest.fn(
      async () => history
    ),

    completeMessageRequest: jest.fn(
      async ({ content }) => ({
        userMessage,

        assistantMessage: {
          sender: "assistant",

          sequence: 2,

          content,
        },
      })
    ),

    failMessageRequest: jest.fn(
      async () => undefined
    ),
  };

  // ==========================================================
  // MOCK GEMINI KEY MANAGER
  // ==========================================================

  const keyManager = {
    generate: jest.fn(
      async () => ({
        text: answer,
      })
    ),
  };

  // ==========================================================
  // MOCK SECURE TOOL SESSION
  // ==========================================================

  const toolSession = {

    runToolCalls: jest.fn(
      async () => []
    ),

    getUsedCount: jest.fn(
      () => 0
    ),

    getRemainingCount: jest.fn(
      () => 6
    ),
  };

  if (hasCitationGetter) {

    toolSession.getAllowedMedicalCitationIds =
      jest.fn(
        () =>
          Object.freeze([
            ...allowedCitationIds,
          ])
      );
  }

  const makeToolSession =
    jest.fn(() => toolSession);

  const getToolDefinitions =
    jest.fn(() => [
      {
        name:
          "search_verified_medical_knowledge",
      },
    ]);

  // ==========================================================
  // CREATE REAL ORCHESTRATOR WITH MOCKED DEPENDENCIES
  // ==========================================================

  const orchestrator =
    createChatOrchestrator({

      chatService,

      keyManager,

      makeMessages: jest.fn(
        () => [
          {
            role: "user",
            content: QUESTION,
          },
        ]
      ),

      validateQuestion: jest.fn(
        (text) => text.trim()
      ),

      getToolDefinitions,

      makeToolSession,

      enablePharmacyTools: true,
    });

  // ==========================================================
  // SEND TEST MESSAGE
  // ==========================================================

  function send({
    user = USERS.Customer,

    content = QUESTION,
  } = {}) {

    return orchestrator.sendMessage({
      user,

      conversationId:
        CONVERSATION_ID,

      content,

      clientRequestId:
        REQUEST_ID,
    });
  }

  return {
    send,

    chatService,

    keyManager,

    toolSession,

    makeToolSession,
  };
}

// ============================================================
// 3. EXPECT REJECTION BEFORE MONGODB PERSISTENCE
// ============================================================

async function expectRejectedWithoutPersistence(h) {

  await expect(
    h.send()
  ).rejects.toMatchObject({
    status: 503,

    code:
      "AI_MEDICAL_CITATION_INVALID",
  });

  // The invalid response must never be completed.

  expect(
    h.chatService.completeMessageRequest
  ).not.toHaveBeenCalled();

  // Request lease must be released.

  expect(
    h.chatService.failMessageRequest
  ).toHaveBeenCalledTimes(1);

  expect(
    h.chatService.failMessageRequest
  ).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId:
        CONVERSATION_ID,

      clientRequestId:
        REQUEST_ID,

      memoryVersion: 5,
    })
  );
}

// ============================================================
// 4. CITATION SECURITY TESTS
// ============================================================

describe(
  "Phase 6 - server-side medical citation validation",
  () => {

    // ========================================================
    // TEST 1 - ZERO MATCHES, NO CITATIONS
    // ========================================================

    test(
      "No approved matches and no citations can be saved",
      async () => {

        const h = createHarness();

        const response =
          await h.send();

        expect(
          response.status
        ).toBe(201);

        expect(
          response.data.assistantMessage.content
        ).toBe(
          "No approved medical references matched this question."
        );

        expect(
          h.chatService.completeMessageRequest
        ).toHaveBeenCalledTimes(1);

        expect(
          h.chatService.failMessageRequest
        ).not.toHaveBeenCalled();

        expect(
          h.toolSession.getAllowedMedicalCitationIds
        ).toHaveBeenCalledTimes(1);
      }
    );

    // ========================================================
    // TEST 2 - AUTHORIZED CITATIONS FOR ALL THREE ROLES
    // ========================================================

    test.each(
      Object.keys(USERS)
    )(
      "%s can save a citation returned by the current trusted tool session",
      async (role) => {

        const answer =
          `Asthma can cause wheezing [${CITATION_ID}].`;

        const h = createHarness({
          answer,

          allowedCitationIds: [
            CITATION_ID,
          ],
        });

        const result =
          await h.send({
            user: USERS[role],
          });

        expect(
          result.status
        ).toBe(201);

        expect(
          h.chatService.completeMessageRequest
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            content: answer,
          })
        );

        expect(
          h.chatService.failMessageRequest
        ).not.toHaveBeenCalled();

        expect(
          h.makeToolSession
        ).toHaveBeenCalledWith({
          trustedAuthContext: {
            role,

            userId:
              USERS[role].userId,
          },
        });
      }
    );

    // ========================================================
    // TEST 3 - INVENTED MEDICAL CITATION
    // ========================================================

    test(
      "Unknown medical citation cannot reach MongoDB completion",
      async () => {

        const h = createHarness({
          answer:
            `Unsupported claim [${OTHER_CITATION_ID}].`,

          allowedCitationIds: [
            CITATION_ID,
          ],
        });

        await expectRejectedWithoutPersistence(
          h
        );
      }
    );

    // ========================================================
    // TEST 4 - NO APPROVED EVIDENCE
    // ========================================================

    test(
      "A citation with zero approved results is rejected",
      async () => {

        const h = createHarness({
          answer:
            `Unsupported claim [${CITATION_ID}].`,
        });

        await expectRejectedWithoutPersistence(
          h
        );
      }
    );

    // ========================================================
    // TEST 5 - INTERNAL TOOL NAME AS CITATION
    // ========================================================

    test(
      "Internal tool names cannot be used as citations",
      async () => {

        const h = createHarness({
          answer:
            "No evidence [search_verified_medical_knowledge].",
        });

        await expectRejectedWithoutPersistence(
          h
        );
      }
    );

    // ========================================================
    // TEST 6 - UNAUTHORIZED SOURCE LABEL
    // ========================================================

    test(
      "Unknown bracketed source labels cannot be saved",
      async () => {

        const h = createHarness({
          answer:
            "Asthma causes wheezing [Source 1].",
        });

        await expectRejectedWithoutPersistence(
          h
        );
      }
    );

    // ========================================================
    // TEST 7 - MALFORMED CITATION
    // ========================================================

    test(
      "Malformed citation brackets cannot be saved",
      async () => {

        const h = createHarness({
          answer:
            `Asthma causes wheezing [${CITATION_ID}.`,

          allowedCitationIds: [
            CITATION_ID,
          ],
        });

        await expectRejectedWithoutPersistence(
          h
        );
      }
    );

    // ========================================================
    // TEST 8 - PREVIOUS CONVERSATION CITATIONS
    // ========================================================

    test(
      "Past chat citations are not trusted for the new request",
      async () => {

        const h = createHarness({
          answer:
            `This is supported [${CITATION_ID}].`,

          history: [
            {
              sender:
                "assistant",

              sequence: 0,

              content:
                `Earlier reference [${CITATION_ID}].`,
            },
          ],

          allowedCitationIds: [],
        });

        await expectRejectedWithoutPersistence(
          h
        );
      }
    );

    // ========================================================
    // TEST 9 - MISSING CITATION GETTER
    // ========================================================

    test(
      "Missing citation getter fails closed for citation markers",
      async () => {

        const h = createHarness({
          answer:
            `Unsupported citation [${CITATION_ID}].`,

          hasCitationGetter: false,
        });

        await expectRejectedWithoutPersistence(
          h
        );
      }
    );

    // ========================================================
    // TEST 10 - PRESERVE BLOOD-PRESSURE SAFETY
    // ========================================================

    test(
      "Safety correction still runs before saving and citations",
      async () => {

        const h = createHarness({
          answer:
            "Both numbers must be high. Everything is fine.",
        });

        const response =
          await h.send({
            content:
              "My blood pressure is 185/95. What should I do?",
          });

        expect(
          response.status
        ).toBe(201);

        const savedText =
          h.chatService.completeMessageRequest
            .mock.calls[0][0]
            .content;

        expect(
          savedText
        ).toContain("OR");

        expect(
          savedText
        ).toContain("heart.org");

        expect(
          savedText
        ).not.toContain(
          "Everything is fine."
        );

        expect(
          response.data.assistantMessage.content
        ).toBe(savedText);

        expect(
          h.chatService.failMessageRequest
        ).not.toHaveBeenCalled();
      }
    );

    // ========================================================
    // TEST 11 - STANDALONE VALIDATOR REJECTION
    // ========================================================

    test(
      "Validator rejects fabricated citations without any I/O",
      () => {

        expect(
          () =>
            validateMedicalCitations({
              text:
                `Unsupported text [${CITATION_ID}].`,

              allowedCitationIds: [],
            })
        ).toThrow(
          "unverified medical citation"
        );
      }
    );

    // ========================================================
    // TEST 12 - EXACT AUTHORIZED CITATION
    // ========================================================

    test(
      "Validator permits only the exact trusted citation ID",
      () => {

        const answer =
          `Verified medical passage [${CITATION_ID}].`;

        expect(
          validateMedicalCitations({
            text: answer,

            allowedCitationIds: [
              CITATION_ID,
            ],
          })
        ).toBe(answer);
      }
    );

  }
);
