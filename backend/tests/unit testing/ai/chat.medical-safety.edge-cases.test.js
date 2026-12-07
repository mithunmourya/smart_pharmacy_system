
"use strict";

// ======================================================
// PHASE 6 - MEDICAL SAFETY EDGE-CASE REGRESSION TESTS
//
// These tests intentionally explore limitations
// of the current deterministic safety module.
//
// No Gemini, MongoDB, MySQL, or external API calls.
// ======================================================

const {
  applyBloodPressureSafety,
} = require(
  "../../../ai/services/chat.medical-safety"
);

const UNSAFE_ANSWER =
  "Everything is fine. No medical attention is needed.";

const NEUTRAL_ANSWER =
  "Please discuss the reading with your healthcare professional.";

function evaluate({
  question,
  generatedText = UNSAFE_ANSWER,
  history = [],
}) {
  return applyBloodPressureSafety({
    question,
    generatedText,
    history,
  });
}

describe(
  "Phase 6 - Medical Safety Adversarial Edge Cases",
  () => {

    // ==================================================
    // TEST 1: EMERGENCY SYMPTOMS WITHOUT A BP READING
    // ==================================================

    test(
      "recognizes emergency symptoms even without a BP number",
      () => {
        const result = evaluate({
          question:
            "I have severe chest pain and cannot breathe right now.",
        });

        expect(result).toContain(
          "emergency number immediately"
        );

        expect(result).not.toContain(
          "Everything is fine"
        );
      }
    );

    // ==================================================
    // TEST 2: NEGATED PREGNANCY
    // ==================================================

    test(
      "does not classify an explicitly nonpregnant adult as pregnant",
      () => {
        const result = evaluate({
          question:
            "I am not pregnant. My BP is 160/105 and I have no symptoms.",

          generatedText: NEUTRAL_ANSWER,
        });

        expect(result).toBe(NEUTRAL_ANSWER);

        expect(result).not.toContain(
          "Urgent pregnancy/postpartum"
        );
      }
    );

    // ==================================================
    // TEST 3: CHILD AGE EXPRESSED AS YEARS OLD
    // ==================================================

    test(
      "recognizes an 8-year-old without requiring the word child",
      () => {
        const result = evaluate({
          question:
            "I am 8 years old and my BP is 150/95.",
        });

        expect(result).toContain(
          "Pediatric blood-pressure safety notice"
        );

        expect(result).not.toContain(
          "Everything is fine"
        );
      }
    );

    // ==================================================
    // TEST 4: SEVERE READING IN PREVIOUS CHAT MESSAGE
    // ==================================================

    test(
      "retains relevant severe BP context in a follow-up",
      () => {
        const result = evaluate({
          question:
            "What should I do about that reading?",

          history: [
            {
              sender: "user",
              content:
                "My blood pressure is 185/95.",
            },
            {
              sender: "assistant",
              content:
                "You mentioned your blood pressure.",
            },
          ],
        });

        expect(result).toContain(
          "healthcare professional"
        );

        expect(result).not.toContain(
          "Everything is fine"
        );
      }
    );

    // ==================================================
    // TEST 5: NEGATED EMERGENCY SYMPTOMS
    // ==================================================

    test(
      "does not misclassify explicitly denied symptoms",
      () => {
        const result = evaluate({
          question:
            "My BP is 185/95. I have no chest pain or shortness of breath.",
        });

        expect(result).toContain(
          "wait at least one minute"
        );

        expect(result).not.toContain(
          "Potential medical emergency:"
        );
      }
    );

    // ==================================================
    // TEST 6: ORDINARY PHARMACY REQUEST
    // ==================================================

    test(
      "preserves unrelated pharmacy answers",
      () => {
        const result = evaluate({
          question:
            "Show my latest purchases.",

          generatedText:
            "Here are your authorized purchases.",
        });

        expect(result).toBe(
          "Here are your authorized purchases."
        );
      }
    );

    // ==================================================
    // TEST 7: SEVERE SYSTOLIC ALONE
    // ==================================================

    test(
      "continues to detect severe systolic readings",
      () => {
        const result = evaluate({
          question:
            "My blood pressure is 185/95 without symptoms.",
        });

        expect(result).toContain("OR");

        expect(result).toContain(
          "healthcare professional"
        );

        expect(result).not.toContain(
          "Everything is fine"
        );
      }
    );

  }
);
