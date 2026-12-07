"use strict";

// Convert the HTML-format fields of the official MedlinePlus
// health-topic search API into reviewable medical plain text.
// This does not fetch any websites or interpret HTML as instructions.

const { DOMParser } = require("@xmldom/xmldom");

const BLOCK_TAGS = new Set([
  "p", "div", "ul", "ol", "li", "section", "article",
  "h1", "h2", "h3", "h4", "h5", "h6",
  "br", "hr", "blockquote", "tr", "table",
]);
const IGNORED_TAGS = new Set([
  "script", "style", "iframe", "object", "svg", "noscript",
]);

function extractCellText(node) {
  const parts = [];
  function walk(current) {
    if (!current) return;
    if (current.nodeType === 3 || current.nodeType === 4) {
      parts.push(current.nodeValue || "");
      return;
    }
    if (current.nodeType !== 1) return;
    const tag = String(current.nodeName).toLowerCase();
    if (IGNORED_TAGS.has(tag)) return;
    if (tag === "br") parts.push(" ");
    let child = current.firstChild;
    while (child) {
      walk(child);
      child = child.nextSibling;
    }
  }
  walk(node);
  return parts.join("").replace(/\s+/g, " ").trim();
}

function cleanMedlinePlusText(input) {
  if (typeof input !== "string" ||
      input.length > 120000 ||
      /<!\s*(DOCTYPE|ENTITY)\b/i.test(input)) {
    throw new Error("Invalid MedlinePlus text field");
  }

  let document;
  try {
    document = new DOMParser({
      onError(level) {
        if (level === "error" || level === "fatalError") {
          throw new Error("Invalid MedlinePlus HTML fragment");
        }
      },
    }).parseFromString(`<div>${input}</div>`, "text/html");
  } catch (_) {
    throw new Error("Invalid MedlinePlus HTML fragment");
  }

  if (!document?.documentElement ||
      document.documentElement.nodeName.toLowerCase() !== "div") {
    throw new Error("Invalid MedlinePlus HTML fragment");
  }

  const parts = [];
  function addBreak() {
    if (parts.length && parts[parts.length - 1] !== "\n") {
      parts.push("\n");
    }
  }
  function visit(node) {
    if (!node) return;
    if (node.nodeType === 3 || node.nodeType === 4) {
      parts.push(node.nodeValue || "");
      return;
    }
    if (node.nodeType !== 1) return;

    const tag = String(node.nodeName).toLowerCase();
    if (IGNORED_TAGS.has(tag)) return;

    // Each MedlinePlus medical table row must retain its cell boundaries.
    // Without separators, categories and numerical thresholds are fused.
    if (tag === "tr") {
      const cells = [];
      let child = node.firstChild;
      while (child) {
        const cellTag = child.nodeType === 1
          ? String(child.nodeName).toLowerCase()
          : "";
        if (cellTag === "th" || cellTag === "td") {
          cells.push(extractCellText(child));
        }
        child = child.nextSibling;
      }
      if (cells.length) {
        addBreak();
        parts.push(cells.join(" | "));
        addBreak();
        return;
      }
      // Preserve ordinary content if source markup has a malformed row.
    }

    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock) addBreak();
    if (tag === "br" || tag === "hr") return;

    let child = node.firstChild;
    while (child) {
      visit(child);
      child = child.nextSibling;
    }
    if (isBlock) addBreak();
  }

  visit(document.documentElement);
  const text = parts.join("")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .normalize("NFC")
    .replace(/\r\n?/g, "\n");

  // Never silently publish markup or an empty result.
  if (!text || /<\/?[A-Za-z][^>]*>/.test(text)) {
    throw new Error("MedlinePlus HTML was not fully normalized");
  }
  return text;
}

module.exports = { cleanMedlinePlusText };
