
"use strict";

// Phase 6 - Step 3K.1
// Local Admin maintenance CLI.
//
// Search MedlinePlus and explicitly import
// one selected health-topic summary as a draft.
//
// Never expose this script through an API route.
// Does not approve, embed or publish content.

require("dotenv").config();

const {
  createRagIngestionService,
} = require("../ai/rag/rag.ingestion");

function readAdminContext() {
  const userId = Number(
    process.env.RAG_IMPORT_ADMIN_USER_ID
  );

  if (
    !Number.isSafeInteger(userId) ||
    userId <= 0
  ) {
    throw new Error(
      "Set RAG_IMPORT_ADMIN_USER_ID to your " +
      "real Admin user's ID for local maintenance"
    );
  }

  // Local maintenance identity supplied by
  // the trusted operator. This is NOT an
  // HTTP authentication mechanism.
  return Object.freeze({
    userId,
    role: "Admin",
  });
}

function safeErrorCode(error) {
  const code = String(
    error?.code ?? "RAG_IMPORT_FAILED"
  );

  return /^[A-Za-z0-9_]{1,80}$/.test(code)
    ? code
    : "RAG_IMPORT_FAILED";
}

async function main() {
  const [
    action,
    topic = "asthma",
    selectedUrl,
  ] = process.argv.slice(2);

  if (
    !["search", "import"].includes(action)
  ) {
    console.log(
      "Usage:\n" +
      "  node scripts/import-medlineplus-draft.js search asthma\n" +
      "  node scripts/import-medlineplus-draft.js import asthma <selected-url>"
    );

    return 1;
  }

  const auth = readAdminContext();

  const service = createRagIngestionService();

  if (action === "search") {
    const result =
      await service.searchMedlinePlusTopics({
        trustedAuthContext: auth,
        query: topic,
        limit: 5,
      });

    console.log(
      "OFFICIAL MEDLINEPLUS RESULTS:",
      result.total
    );

    for (const item of result.topics) {
      console.log("-------------------------");
      console.log("Title:", item.title);
      console.log("URL:", item.sourceUrl);
      console.log(
        "Summary length:",
        item.summaryLength
      );
      console.log(
        "Preview:",
        item.summaryPreview
      );
    }

    return 0;
  }

  if (
    !selectedUrl ||
    !selectedUrl.startsWith(
      "https://medlineplus.gov/"
    )
  ) {
    console.log(
      "IMPORT_REQUIRES_EXACT_SELECTED_MEDLINEPLUS_URL"
    );
    return 1;
  }

  const result =
    await service.importMedlinePlusSummary({
      trustedAuthContext: auth,
      query: topic,
      sourceUrl: selectedUrl,
    });

  console.log(
    "RAG DRAFT IMPORT:",
    result.created
      ? "CREATED"
      : "ALREADY_EXISTS"
  );

  console.log(
    "Document ID:",
    result.document.id
  );

  console.log(
    "Title:",
    result.document.title
  );

  console.log(
    "Status:",
    result.document.status
  );

  console.log(
    "Source:",
    result.document.sourceUrl
  );

  console.log(
    "Content hash:",
    result.document.contentHash
  );

  console.log(
    "Rights basis:",
    result.document.rightsBasis
  );

  console.log(
    "Next step: Admin must review " +
    "the complete source and explicitly approve."
  );

  return 0;
}

main()
  .then((code) => {
    // Local CLI only. MongoDB connection pools
    // otherwise keep the process alive.
    process.exit(code);
  })
  .catch((error) => {
    console.error(
      "RAG IMPORT FAILED:",
      safeErrorCode(error)
    );
    process.exit(1);
  });
