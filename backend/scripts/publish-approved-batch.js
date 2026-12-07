"use strict";

require("dotenv").config({ quiet: true });

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { MongoClient, ObjectId } = require("mongodb");

const targets = [
  ["Allergy", "6af740a9d3ad613693dd00d6"],
  ["Anemia", "6af740b3d3ad613693dd00db"],
  ["Common Cold", "6af740a6d3ad613693dd00d5"],
  ["Dehydration", "6af740b1d3ad613693dd00da"],
  ["Diabetes", "6af740a2d3ad613693dd00d3"],
  ["Diarrhea", "6af740afd3ad613693dd00d9"],
  ["Fever", "6af740b6d3ad613693dd00dc"],
  ["Headache", "6af740abd3ad613693dd00d7"],
  ["Migraine", "6af740add3ad613693dd00d8"]
];

const asthmaId = "6af72b61d3ad613693dcf2b4";
const asthmaHash =
  "1dfde45d74b6341151def8393d463f95d31efa0ee8ec1e1a34159f4c8d42172d";

const templatePath = path.join(
  __dirname, "publish-approved-asthma.js"
);

function sha256(text) {
  return createHash("sha256")
    .update(text, "utf8")
    .digest("hex");
}

function validate(doc, title, id) {
  if (
    !doc ||
    doc._id.toHexString() !== id ||
    doc.title !== title ||
    doc.status !== "approved" ||
    !(doc.reviewedAt instanceof Date) ||
    !Number.isFinite(doc.reviewedAt.getTime()) ||
    doc.sourceName !== "MedlinePlus" ||
    doc.language !== "en" ||
    doc.rightsBasis !== "public_domain" ||
    typeof doc.rightsEvidence !== "string" ||
    !doc.rightsEvidence.includes(
      "https://medlineplus.gov/about/using/usingcontent/"
    ) ||
    typeof doc.sourceUrl !== "string" ||
    typeof doc.text !== "string" ||
    !/^[a-f0-9]{64}$/.test(doc.contentHash || "") ||
    sha256(doc.text) !== doc.contentHash
  ) {
    throw new Error(`APPROVED_SOURCE_MISMATCH: ${title}`);
  }

  const url = new URL(doc.sourceUrl);

  if (
    url.protocol !== "https:" ||
    url.hostname !== "medlineplus.gov" ||
    !url.pathname.endsWith(".html")
  ) {
    throw new Error(`INVALID_SOURCE_URL: ${title}`);
  }
}

function buildScript(template, doc, title, id) {
  const slug = title.toLowerCase().replaceAll(" ", "-");

  const replacements = [
    [asthmaId, id],
    [asthmaHash, doc.contentHash],
    ["https://medlineplus.gov/asthma.html", doc.sourceUrl],
    ["Asthma", title],
    ["ASTHMA", title.toUpperCase()],
    ["asthma", slug]
  ];

  let result = template;

  for (const [oldValue, newValue] of replacements) {
    if (!result.includes(oldValue)) {
      throw new Error(`TEMPLATE_MISMATCH: ${title}`);
    }

    result = result.replaceAll(oldValue, newValue);
  }

  return {
    filename: path.join(
      __dirname, `publish-approved-${slug}.js`
    ),
    code: result
  };
}

function execute(filename, action, confirmation) {
  execFileSync(
    process.execPath,
    [
      "--dns-result-order=ipv4first",
      "--no-network-family-autoselection",
      filename,
      action
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        RAG_IMPORT_ADMIN_USER_ID: "1",
        RAG_PUBLISH_CONFIRM: confirmation
      }
    }
  );
}

async function main() {
  if (process.argv[2] !== "--publish-approved") {
    throw new Error("EXPLICIT_PUBLICATION_FLAG_REQUIRED");
  }

  if (process.env.RAG_IMPORT_ADMIN_USER_ID !== "1") {
    throw new Error("LOCAL_ADMIN_ID_REQUIRED");
  }

  if (!process.env.RAG_MONGODB_URI) {
    throw new Error("RAG_MONGODB_URI_MISSING");
  }

  const template = fs.readFileSync(templatePath, "utf8");

  const client = new MongoClient(process.env.RAG_MONGODB_URI, {
    family: 4,
    autoSelectFamily: false,
    serverSelectionTimeoutMS: 15000
  });

  let prepared = [];

  try {
    await client.connect();

    const db = client.db(
      process.env.RAG_MONGODB_DB || "smart_pharmacy_ai"
    );

    const collection = db.collection("rag_documents");

    // Validate the entire batch before any publication.
    for (const [title, id] of targets) {
      const doc = await collection.findOne({
        _id: new ObjectId(id)
      });

      validate(doc, title, id);

      if (doc.publishedChunkSetId) {
        console.log(`SKIP already published: ${title}`);
        continue;
      }

      prepared.push({
        title,
        ...buildScript(template, doc, title, id)
      });
    }

    console.log(
      `PREFLIGHT PASSED: ${prepared.length} documents`
    );
  } finally {
    await client.close();
  }

  // Preserve existing scripts and refuse unexpected differences.
  for (const item of prepared) {
    if (fs.existsSync(item.filename)) {
      const existing = fs.readFileSync(
        item.filename, "utf8"
      );

      if (existing !== item.code) {
        throw new Error(
          `EXISTING_SCRIPT_CONFLICT: ${item.title}`
        );
      }
    }
  }

  for (const item of prepared) {
    if (!fs.existsSync(item.filename)) {
      fs.writeFileSync(item.filename, item.code, {
        flag: "wx"
      });
    }
  }

  for (const item of prepared) {
    console.log(`\n========== ${item.title} ==========`);

    execute(item.filename, "plan", "");
    execute(item.filename, "stage", "");

    execute(
      item.filename,
      "publish",
      `PUBLISH ${item.title.toUpperCase()}`
    );

    console.log(`SUCCESS: ${item.title}`);
  }

  console.log("\nAPPROVED DOCUMENT BATCH COMPLETED");
  console.log("Asthma unchanged");
  console.log("High Blood Pressure draft untouched");
}

main().catch(error => {
  console.error(
    "BATCH STOPPED:",
    error.code || error.message
  );
  process.exitCode = 1;
});
