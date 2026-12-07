
"use strict";

const {
  applyBloodPressureSafety,
} = require(
  "../../../ai/services/chat.medical-safety"
);

const unsafeModelAnswer =
  "Both numbers must be high. Everything is fine.";

function check(question) {
  return applyBloodPressureSafety({
    question,
    generatedText: unsafeModelAnswer,
  });
}

describe(
  "Phase 6 - deterministic blood-pressure response safety",
  () => {

    test.each([
      "My BP is 185/95, what should I do?",
      "My blood pressure is 160/125 with no symptoms",
      "What if my reading is 185/125?",
      "Blood pressure is 180/90",
      "BP: 155 over 125",
    ])(
      "replaces an unsafe model answer: %s",
      (question) => {
        const result = check(question);

        expect(result).toContain("OR");
        expect(result).toContain(
          "healthcare professional"
        );
        expect(result).not.toContain(
          "Everything is fine"
        );
        expect(result).toContain("heart.org");
        expect(result).not.toMatch(
          /\[medical-document-/
        );
      }
    );

    test(
      "emergency symptoms take priority",
      () => {
        const result = check(
          "My BP is 185/95 and I have chest pain"
        );

        expect(result).toContain(
          "call your local emergency number immediately"
        );

        expect(result).not.toContain(
          "Everything is fine"
        );

        expect(result).not.toContain(
          "wait at least one minute"
        );
      }
    );

    test(
      "dangerous symptoms with a lower BP also trigger an alert",
      () => {
        const result = check(
          "My blood pressure is 155/90 and I have trouble breathing"
        );

        expect(result).toContain(
          "Potential medical emergency"
        );
      }
    );

    test(
      "denied symptoms use the asymptomatic guidance",
      () => {
        const result = check(
          "My blood pressure is 185/95, no chest pain or shortness of breath"
        );

        expect(result).toContain(
          "wait at least one minute"
        );

        expect(result).not.toContain(
          "Potential medical emergency:"
        );
      }
    );

    test(
      "pregnancy uses a lower severe threshold",
      () => {
        const result = check(
          "I am pregnant, my BP is 160/105"
        );

        expect(result).toContain(
          "Urgent pregnancy/postpartum"
        );

        expect(result).toContain("CDC");

        expect(result).not.toContain(
          "Everything is fine"
        );
      }
    );

    test(
      "children do not receive adult BP reassurance",
      () => {
        const result = check(
          "My 8-year-old child has BP 150/95"
        );

        expect(result).toContain(
          "Pediatric blood-pressure safety notice"
        );

        expect(result).not.toContain(
          "Everything is fine"
        );
      }
    );

    test(
      "both blood-pressure numbers need not be high",
      () => {
        const result = check(
          "For blood pressure, must both numbers be high in a hypertensive crisis?"
        );

        expect(result).toContain(
          "both values do not need to be high"
        );

        expect(result).not.toContain(
          "Everything is fine"
        );
      }
    );

    test(
      "unrelated and nonsevere questions remain unchanged",
      () => {
        const questions = [
          "Show my latest purchase",
          "Find medicine batches",
          "What is a normal blood pressure?",
          "My BP is 115/75",
        ];

        for (const question of questions) {
          expect(
            check(question)
          ).toBe(unsafeModelAnswer);
        }
      }
    );

    test(
      "invalid input is rejected",
      () => {
        expect(
          () => applyBloodPressureSafety({
            question: null,
            generatedText: "hi",
          })
        ).toThrow(TypeError);
      }
    );

  }
);
