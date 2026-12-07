
"use strict";

// Phase 6: Mocked orchestrator safety integration.
// No real Gemini, MongoDB, or external API access.

const {
  createChatOrchestrator,
} = require(
  "../../../ai/services/chat.orchestrator"
);

const CONVERSATION_ID =
  "507f1f77bcf86cd799439011";

const REQUEST_ID =
  "7606ac64-32b0-44fb-8d84-f648e7021a37";

function createHarness({
  role = "Customer",
  question = "My BP is 185/95, what should I do?",
  generatedText =
    "Both numbers must be high. Everything is fine.",
  state = "started",
} = {}) {

  const user = {
    userId: role === "Customer" ? 7 : 1,
    role,
  };

  const currentMessage = {
    sender: "user",
    content: question,
    sequence: 5,
    conversationId: CONVERSATION_ID,
  };

  const chatService = {
    beginMessageRequest: jest.fn(async () => ({
      state,
      userMessage: currentMessage,
      memoryVersion: 3,
      assistantMessage: {
        sender: "assistant",
        content: "Earlier saved answer.",
      },
    })),

    getRecentContextMessages: jest.fn(
      async () => []
    ),

    completeMessageRequest: jest.fn(
      async ({ content }) => ({
        userMessage: currentMessage,
        assistantMessage: {
          sender: "assistant",
          content,
          sequence: 6,
          conversationId: CONVERSATION_ID,
        },
      })
    ),

    failMessageRequest: jest.fn(
      async () => undefined
    ),
  };

  const keyManager = {
    generate: jest.fn(
      async () => ({
        text: generatedText,
        slot: 1,
      })
    ),
  };

  const orchestrator = createChatOrchestrator({
    chatService,
    keyManager,

    validateQuestion: (text) => text.trim(),

    makeMessages: () => [
      {
        role: "user",
        content: question,
      },
    ],

    enablePharmacyTools: false,
  });

  return {
    chatService,
    keyManager,

    async send() {
      return orchestrator.sendMessage({
        user,
        conversationId: CONVERSATION_ID,
        content: question,
        clientRequestId: REQUEST_ID,
      });
    },
  };
}

describe(
  "Phase 6 - medical safety before MongoDB persistence",
  () => {

    test.each([
      "Admin",
      "Pharmacist",
      "Customer",
    ])(
      "%s saves and returns the same safety response",
      async (role) => {

        const h = createHarness({ role });

        const result = await h.send();

        expect(result.status).toBe(201);

        expect(
          h.keyManager.generate
        ).toHaveBeenCalledTimes(1);

        expect(
          h.chatService.completeMessageRequest
        ).toHaveBeenCalledTimes(1);

        const persistedText =
          h.chatService
            .completeMessageRequest
            .mock.calls[0][0].content;

        expect(persistedText).toContain("OR");

        expect(persistedText).toContain(
          "heart.org"
        );

        expect(persistedText).not.toContain(
          "Everything is fine"
        );

        expect(persistedText).not.toMatch(
          /\[medical-document-/
        );

        expect(
          result.data.assistantMessage.content
        ).toBe(persistedText);

        expect(
          h.chatService.failMessageRequest
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "high diastolic alone triggers a replacement",
      async () => {
        const h = createHarness({
          question:
            "My blood pressure is 160/125 without symptoms",
        });

        const result = await h.send();

        expect(
          result.data.assistantMessage.content
        ).toContain("OR");

        expect(
          result.data.assistantMessage.content
        ).not.toContain("Everything is fine");
      }
    );

    test(
      "emergency symptoms override recheck guidance",
      async () => {
        const h = createHarness({
          question:
            "My BP is 185/95 and I have chest pain",
        });

        const result = await h.send();

        expect(
          result.data.assistantMessage.content
        ).toContain(
          "call your local emergency number immediately"
        );

        expect(
          result.data.assistantMessage.content
        ).not.toContain(
          "wait at least one minute"
        );
      }
    );

    test(
      "pregnancy uses the lower severe threshold",
      async () => {
        const h = createHarness({
          question:
            "I am pregnant, my BP is 160/105",
        });

        const result = await h.send();

        expect(
          result.data.assistantMessage.content
        ).toContain(
          "Urgent pregnancy/postpartum"
        );

        expect(
          result.data.assistantMessage.content
        ).toContain("cdc.gov");
      }
    );

    test(
      "unrelated pharmacy answers are unchanged",
      async () => {
        const h = createHarness({
          question: "Show my recent purchases",
          generatedText:
            "  Here is your authorized purchase history.  ",
        });

        const result = await h.send();

        expect(
          result.data.assistantMessage.content
        ).toBe(
          "Here is your authorized purchase history."
        );
      }
    );

    test.each([
      "completed",
      "processing",
    ])(
      "%s duplicate does not regenerate or rewrite",
      async (state) => {
        const h = createHarness({ state });

        const result = await h.send();

        expect(result.data.state).toBe(state);

        expect(
          h.keyManager.generate
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.completeMessageRequest
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.failMessageRequest
        ).not.toHaveBeenCalled();
      }
    );

    test(
      "empty generation is not saved and releases lease",
      async () => {
        const h = createHarness({
          generatedText: "   ",
        });

        await expect(
          h.send()
        ).rejects.toMatchObject({
          code: "AI_EMPTY_RESPONSE",
        });

        expect(
          h.chatService.completeMessageRequest
        ).not.toHaveBeenCalled();

        expect(
          h.chatService.failMessageRequest
        ).toHaveBeenCalledTimes(1);
      }
    );

  }
);
