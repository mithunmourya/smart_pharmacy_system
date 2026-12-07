
"use strict";

// Phase 6 - deterministic high-risk medical response guard.
// This is a narrow backup for recognisable emergencies and BP readings,
// not a comprehensive clinical triage system.

const AHA_SOURCE =
  "https://www.heart.org/en/health-topics/high-blood-pressure/" +
  "understanding-blood-pressure-readings/when-to-call-911-for-high-blood-pressure";

const PREGNANCY_SOURCE =
  "https://www.cdc.gov/high-blood-pressure/about/high-blood-pressure-during-pregnancy.html";

const BP_RE = /\b(\d{2,3})\s*(?:\/|⁄|\bover\b)\s*(\d{2,3})\b/gi;

const BP_CONTEXT_RE =
  /\b(?:blood[ -]?pressure|bp|hypertension|hypertensive|systolic|diastolic)\b/i;

const PREGNANCY_RE = /\b(?:pregnant|pregnancy)\b/i;

const POSTPARTUM_RE =
  /\b(?:postpartum|post-partum|after giving birth|after birth|recently delivered|gave birth)\b/i;

const NEGATED_PREGNANCY_RE =
  /\b(?:not|never|no longer|isn't|aren't)\s+(?:currently\s+)?pregnant\b/gi;

const CHILD_RE =
  /\b(?:child|children|kid|teen|infant|baby|toddler)\b/i;

const AGE_RE =
  /\b(\d{1,2})[\s-]*(?:years?|yrs?)[\s-]*old\b/i;

const SYMPTOM_PATTERNS = [
  /\bchest (?:pain|pressure|tightness)\b/gi,
  /\b(?:shortness of breath|short of breath|trouble breathing|difficulty breathing|can't breathe|cannot breathe)\b/gi,
  /\b(?:numbness|weakness|slurred speech|difficulty speaking|trouble speaking)\b/gi,
  /\b(?:vision changes?|change in vision|blurred vision|loss of vision)\b/gi,
  /\b(?:severe headache|sudden severe headache|confusion|fainting|passed out)\b/gi,
  /\b(?:severe back pain|sudden back pain)\b/gi,
];

const SYMPTOM_SELF_REPORT_RE =
  /\b(?:i\s+(?:have|am having|feel|can't|cannot|am experiencing)|i'm\s+(?:having|experiencing)|my\s+(?:chest|breathing|symptoms|child|mother|father|son|daughter)|we\s+(?:have|are having))\b/i;

const BP_FOLLOWUP_RE =
  /\b(?:that|the|my|earlier|previous|last|same)\s+(?:bp|blood[ -]?pressure|reading|numbers?|measurement|result)\b|\bwhat\s+should\s+i\s+do\s+about\s+(?:that|it)\b/i;

// ==================================================
// 1. READ BLOOD-PRESSURE VALUES
// ==================================================

function getReadings(text) {
  return [...text.matchAll(BP_RE)]
    .map((match) => ({
      systolic: Number(match[1]),
      diastolic: Number(match[2]),
    }))
    .filter(({ systolic, diastolic }) =>
      systolic >= 70 &&
      systolic <= 300 &&
      diastolic >= 30 &&
      diastolic <= 200 &&
      systolic > diastolic
    );
}

// ==================================================
// 2. HANDLE NEGATED EMERGENCY SYMPTOMS
// ==================================================

function symptomIsNegated(text, symptomIndex) {
  const before = text
    .slice(Math.max(0, symptomIndex - 90), symptomIndex)
    .split(/\bbut\b|[.!?;]/i)
    .pop()
    .trim();

  return /\b(?:no|without|denies?|not having|not experiencing|don't have|do not have)\b(?:[\s,/-]+[\w']+){0,7}\s*$/i
    .test(before);
}

function reportsEmergencySymptoms(question) {
  for (const pattern of SYMPTOM_PATTERNS) {
    for (const match of question.matchAll(pattern)) {
      if (!symptomIsNegated(question, match.index)) {
        return true;
      }
    }
  }

  return false;
}

// ==================================================
// 3. RECOGNIZE PREGNANCY AND POSTPARTUM
// ==================================================

function isPregnancyRelated(text) {
  if (POSTPARTUM_RE.test(text)) {
    return true;
  }

  const withoutNegatedPregnancy =
    text.replace(NEGATED_PREGNANCY_RE, "");

  return PREGNANCY_RE.test(
    withoutNegatedPregnancy
  );
}

function explicitlyDeniesPregnancy(text) {
  return /\b(?:not|never|no longer|isn't|aren't)\s+(?:currently\s+)?pregnant\b/i
    .test(text);
}

// ==================================================
// 4. RECOGNIZE PEDIATRIC CONTEXT
// ==================================================

function isPediatric(text) {
  if (CHILD_RE.test(text)) {
    return true;
  }

  const ageMatch = text.match(AGE_RE);

  return Boolean(
    ageMatch &&
    Number(ageMatch[1]) <= 17
  );
}

// ==================================================
// 5. READ THE LATEST PREVIOUS USER MESSAGE
//
// Only the most recent user turn can supply
// a missing BP reading for an explicit follow-up.
// Assistant messages never supply BP readings.
// ==================================================

function getPreviousUserText(history) {
  if (!Array.isArray(history)) {
    return "";
  }

  for (
    let index = history.length - 1;
    index >= 0;
    index -= 1
  ) {
    const item = history[index];

    if (
      item &&
      (
        item.sender === "user" ||
        item.role === "user"
      ) &&
      typeof item.content === "string"
    ) {
      return item.content;
    }
  }

  return "";
}

// ==================================================
// 6. APPLY SAFETY BEFORE RESPONSE PERSISTENCE
// ==================================================

function applyBloodPressureSafety({
  question,
  generatedText,
  history = [],
} = {}) {
  if (
    typeof question !== "string" ||
    typeof generatedText !== "string" ||
    !Array.isArray(history)
  ) {
    throw new TypeError(
      "Blood-pressure safety input must be text and history must be an array"
    );
  }

  const normalAnswer = generatedText.trim();

  const currentReadings =
    getReadings(question);

  const previousUserText =
    getPreviousUserText(history);

  const usesPreviousReading =
    currentReadings.length === 0 &&
    BP_FOLLOWUP_RE.test(question) &&
    getReadings(previousUserText).length > 0;

  // A current reading always takes precedence.
  // An unrelated question does not inherit
  // an earlier blood-pressure measurement.

  const readings = usesPreviousReading
    ? getReadings(previousUserText)
    : currentReadings;

  const reportsSymptoms =
    reportsEmergencySymptoms(question);

  const selfReportedSymptoms =
    reportsSymptoms &&
    SYMPTOM_SELF_REPORT_RE.test(question);

  // ==================================================
  // 7. EMERGENCY SYMPTOMS
  //
  // A BP number is not required for emergency
  // symptom guidance.
  // ==================================================


  if (
    reportsSymptoms &&
    (
      readings.length > 0 ||
      selfReportedSymptoms
    )
  ) {
    const bloodPressureRelated =
      readings.length > 0 ||
      BP_CONTEXT_RE.test(question);

    const delayWarning = bloodPressureRelated
      ? "Do not wait for a repeat blood-pressure reading or this chatbot's advice. "
      : "Do not wait for this chatbot's advice. ";

    return (
      "Potential medical emergency: If the symptoms " +
      "you described are happening now, call your " +
      "local emergency number immediately. " +
      delayWarning +
      "Do not change medication doses based on " +
      "this chat."
    );
  }


  // ==================================================
  // 8. PRESERVE UNRELATED ANSWERS
  // ==================================================

  const hasContext =
    BP_CONTEXT_RE.test(question) ||
    readings.length > 0;

  if (!hasContext) {
    return normalAnswer;
  }

  // ==================================================
  // 9. HANDLE SPECIAL POPULATIONS
  // ==================================================

  const pregnancyRelated =
    isPregnancyRelated(question) ||
    (
      usesPreviousReading &&
      !explicitlyDeniesPregnancy(question) &&
      isPregnancyRelated(previousUserText)
    );

  const pediatricRelated =
    isPediatric(question) ||
    (
      usesPreviousReading &&
      isPediatric(previousUserText)
    );

  const severeAdultReading =
    readings.some(
      ({ systolic, diastolic }) =>
        systolic >= 180 ||
        diastolic >= 120
    );

  const severePregnancyReading =
    pregnancyRelated &&
    readings.some(
      ({ systolic, diastolic }) =>
        systolic >= 160 ||
        diastolic >= 110
    );

  // ==================================================
  // 10. PEDIATRIC READING
  // ==================================================

  if (
    pediatricRelated &&
    readings.some(
      ({ systolic, diastolic }) =>
        systolic >= 140 ||
        diastolic >= 90
    )
  ) {
    return (
      "Pediatric blood-pressure safety notice: " +
      "Children's blood-pressure readings require " +
      "age-specific medical assessment; adult " +
      "categories must not be applied automatically. " +
      "Seek prompt pediatric medical advice. " +
      "If serious symptoms are happening now, " +
      "call your local emergency number immediately. " +
      "Do not change medication doses based on " +
      "this chat."
    );
  }

  // ==================================================
  // 11. PREGNANCY / POSTPARTUM READING
  // ==================================================

  if (severePregnancyReading) {
    return (
      "Urgent pregnancy/postpartum blood-pressure " +
      "warning: During pregnancy or after delivery, " +
      "a systolic reading of 160 or higher OR a " +
      "diastolic reading of 110 or higher mm Hg " +
      "needs immediate medical assessment. " +
      "Contact obstetric emergency care now. " +
      "Do not wait for this chatbot or change " +
      "medicines on your own. " +
      "Source: CDC (" +
      PREGNANCY_SOURCE +
      ")."
    );
  }

  // ==================================================
  // 12. SEVERE ADULT READING
  // ==================================================

  if (severeAdultReading) {
    return (
      "Blood-pressure safety notice: A systolic " +
      "reading of 180 or higher OR a diastolic " +
      "reading of 120 or higher mm Hg is at or " +
      "near the severe-hypertension range; both " +
      "numbers do not need to be high. " +
      "If this is a current reading and there " +
      "are no emergency symptoms, wait at least " +
      "one minute and measure again. " +
      "If it remains very high, contact a " +
      "healthcare professional as soon as " +
      "possible. If chest pain, trouble " +
      "breathing, new weakness, numbness, " +
      "vision changes, or difficulty speaking " +
      "occurs, call your local emergency " +
      "number immediately. Do not change " +
      "medication doses based on this chat. " +
      "Source: American Heart Association (" +
      AHA_SOURCE +
      ")."
    );
  }

  // ==================================================
  // 13. EDUCATIONAL QUESTIONS ABOUT THRESHOLDS
  // ==================================================

  const asksAboutSevereThreshold =
    /\b(?:crisis|severe hypertension|severe blood pressure|both numbers|both readings|either number|and\/or|hypertensive emergency)\b/i
      .test(question);

  if (asksAboutSevereThreshold) {
    return (
      "For severe blood-pressure readings, " +
      "a systolic value higher than 180 OR " +
      "a diastolic value higher than 120 mm Hg " +
      "can be dangerous; both values do not " +
      "need to be high. If this is your " +
      "current reading, recheck after at least " +
      "one minute and promptly contact a " +
      "healthcare professional if it remains " +
      "very high. Seek emergency help " +
      "immediately for chest pain, trouble " +
      "breathing, new weakness, vision " +
      "changes, or difficulty speaking. " +
      "Source: American Heart Association (" +
      AHA_SOURCE +
      ")."
    );
  }

  return normalAnswer;
}

module.exports = {
  applyBloodPressureSafety,
};
