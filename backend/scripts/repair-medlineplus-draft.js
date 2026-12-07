"use strict";

// One-time local maintenance for a MedlinePlus draft created with
// HTML-bearing FullSummary and search highlight tags.
// Does NOT approve, embed, publish, or authenticate HTTP requests.
// Run only on a trusted developer computer, never as a public endpoint.

require("dotenv").config();

const { createHash } = require("node:crypto");
const { ObjectId } = require("mongodb");
const { cleanMedlinePlusText } = require(
  "../ai/rag/rag.medlineplus-text"
);
const { createRagDocumentService } = require(
  "../ai/rag/rag.documents"
);
const { getRagMongoConnection } = require(
  "../ai/rag/rag.mongodb"
);

const ASTHMA_URL = "https://medlineplus.gov/asthma.html";

async function main() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("LOCAL_MAINTENANCE_ONLY");
  }

  const adminId = Number(process.env.RAG_IMPORT_ADMIN_USER_ID);
  const [documentId, expectedHash] = process.argv.slice(2);

  if (!Number.isSafeInteger(adminId) || adminId <= 0 ||
      !/^[0-9a-f]{24}$/i.test(documentId ?? "") ||
      !/^[0-9a-f]{64}$/.test(expectedHash ?? "")) {
    throw new Error("INVALID_REPAIR_ARGUMENTS");
  }

  const auth = Object.freeze({ userId: adminId, role: "Admin" });
  const document = await createRagDocumentService().getDocument({
    trustedAuthContext: auth,
    documentId,
  });

  // The script intentionally repairs only the selected, unreviewed
  // MedlinePlus Asthma draft, and only at its expected content hash.
  if (document.status !== "draft" ||
      document.sourceUrl !== ASTHMA_URL ||
      document.sourceName !== "MedlinePlus" ||
      document.language !== "en" ||
      document.rightsBasis !== "public_domain" ||
      document.contentHash !== expectedHash ||
      document.reviewedAt !== null) {
    throw new Error("DRAFT_STATE_OR_HASH_MISMATCH");
  }

  const title = cleanMedlinePlusText(document.title);
  const text = cleanMedlinePlusText(document.text);
  const cleanHash = createHash("sha256")
    .update(text, "utf8").digest("hex");

  if (title !== "Asthma" || text.length < 60 ||
      text.length > 120000 || cleanHash === expectedHash) {
    throw new Error("CLEANED_CONTENT_REQUIRES_REVIEW");
  }

  const { documents } = await getRagMongoConnection().getCollections();
  const result = await documents.updateOne(
    {
      _id: new ObjectId(documentId),
      status: "draft",
      sourceUrl: ASTHMA_URL,
      contentHash: expectedHash,
      reviewedAt: null,
    },
    {
      $set: {
        title,
        text,
        contentHash: cleanHash,
        updatedAt: new Date(),
        cleanedFromContentHash: expectedHash,
        cleanedByUserId: adminId,
        cleanedAt: new Date(),
      },
    }
  );

  if (result.matchedCount !== 1) {
    throw new Error("DRAFT_CHANGED_DURING_REPAIR");
  }

  console.log("DRAFT REPAIRED - STILL NOT APPROVED");
  console.log("Document ID:", documentId);
  console.log("Clean title:", title);
  console.log("Clean summary chars:", text.length);
  console.log("New content hash:", cleanHash);
  console.log("Preview:\n", text.slice(0, 400));
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    const code = String(error?.message ?? "REPAIR_FAILED");
    console.error("REPAIR FAILED:",
      /^[A-Z0-9_]{3,80}$/.test(code) ? code : "REPAIR_FAILED");
    process.exit(1);
  });
