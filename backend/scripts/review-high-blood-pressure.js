"use strict";

require("dotenv").config({ quiet: true });

const { createHash } = require("node:crypto");
const { ObjectId } = require("mongodb");
const readline = require("node:readline/promises");
const { createRagDocumentService } = require("../ai/rag/rag.documents");
const { getRagMongoConnection } = require("../ai/rag/rag.mongodb");

const ID = "6af740a4d3ad613693dd00d4";
const HASH = "f24a95c35b1fe37496ba3849d365625f31e2b2fe70cb2ad17e8afb8c67615da9";

async function main() {
  if (process.env.RAG_IMPORT_ADMIN_USER_ID !== "1") {
    throw new Error("LOCAL_ADMIN_ID_REQUIRED");
  }

  const { documents, chunks } =
    await getRagMongoConnection().getCollections();

  const documentId = new ObjectId(ID);
  const doc = await documents.findOne({ _id: documentId });

  const actualHash = typeof doc?.text === "string"
    ? createHash("sha256").update(doc.text, "utf8").digest("hex")
    : null;

  if (
    !doc ||
    doc.title !== "High Blood Pressure" ||
    doc.status !== "draft" ||
    doc.reviewedAt != null ||
    doc.publishedChunkSetId ||
    doc.sourceName !== "MedlinePlus" ||
    doc.sourceUrl !== "https://medlineplus.gov/highbloodpressure.html" ||
    doc.rightsBasis !== "public_domain" ||
    !doc.rightsEvidence?.includes("https://medlineplus.gov/about/using/usingcontent/") ||
    doc.contentHash !== HASH ||
    actualHash !== HASH
  ) {
    throw new Error("DOCUMENT_VALIDATION_FAILED");
  }

  if (await chunks.countDocuments({ documentId }) !== 0) {
    throw new Error("UNEXPECTED_EXISTING_CHUNKS");
  }

  console.log("\nDOCUMENT:", doc.title);
  console.log("SOURCE:", doc.sourceUrl);
  console.log("INTEGRITY: VERIFIED");
  console.log("CURATION NOTE:", doc.curationNote || "(none)");
  console.log("\nDOCUMENT TEXT:\n");
  console.log(doc.text);

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  let confirmation;
  try {
    confirmation = await rl.question(
      "\nAfter reviewing the text and reuse rights, type APPROVE HIGH BLOOD PRESSURE: "
    );
  } finally {
    rl.close();
  }

  if (confirmation !== "APPROVE HIGH BLOOD PRESSURE") {
    console.log("CANCELLED - document remains draft");
    return;
  }

  const service = createRagDocumentService();

  const result = await service.reviewDocument({
    trustedAuthContext: {
      role: "Admin",
      userId: 1
    },
    documentId: ID,
    decision: "approve",
    expectedContentHash: HASH,
    rightsConfirmed: true,
    reviewNote:
      "Admin reviewed the curated MedlinePlus excerpt, source integrity and reuse rights. The conflicting hypertensive-crisis table row was excluded."
  });

  console.log("\nDOCUMENT APPROVED");
  console.log("Title:", result.title);
  console.log("Status:", result.status);
  console.log("Reviewed at:", result.reviewedAt);
  console.log("Embeddings: not yet generated");
  console.log("Publication: still pending");
}

main()
  .then(() => process.exit(0))
  .catch(error => {
    console.error("FAILED:", error.code || error.message);
    process.exit(1);
  });
