import crypto from "node:crypto";
import type { PageCheckInput, SfIssue } from "./types.js";

export interface ContentSummary {
  wordCount: number;
  textRatio: number;
  contentHash: string;
  simhash: bigint;
  fleschScore: number;
  isSoft404: boolean;
  hasLoremIpsum: boolean;
  isSpaShell: boolean;
  issues: SfIssue[];
}

export function computeMd5(text: string): string {
  const normalized = text.toLowerCase().replace(/\s+/g, " ").trim();
  return crypto.createHash("md5").update(normalized).digest("hex");
}

/**
 * Computes a 64-bit SimHash over 3-word shingles for fast near-duplicate detection.
 */
export function computeSimHash(text: string): bigint {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) return 0n;

  const shingles: string[] = [];
  if (words.length < 3) {
    shingles.push(words.join(" "));
  } else {
    for (let i = 0; i <= words.length - 3; i++) {
      shingles.push(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
    }
  }

  const bits = new Int32Array(64);
  for (const shingle of shingles) {
    const hash = crypto.createHash("md5").update(shingle).digest();
    // Read first 8 bytes as 64-bit unsigned integer
    const h = hash.readBigUInt64BE(0);
    for (let b = 0; b < 64; b++) {
      if ((h >> BigInt(b)) & 1n) bits[b] += 1;
      else bits[b] -= 1;
    }
  }

  let fingerprint = 0n;
  for (let b = 0; b < 64; b++) {
    if (bits[b] > 0) {
      fingerprint |= 1n << BigInt(b);
    }
  }
  return fingerprint;
}

export function simhashSimilarity(a: bigint, b: bigint): number {
  if (a === 0n && b === 0n) return 100;
  if (a === 0n || b === 0n) return 0;
  let x = a ^ b;
  let dist = 0;
  while (x > 0n) {
    dist += Number(x & 1n);
    x >>= 1n;
  }
  return Math.round(((64 - dist) / 64) * 1000) / 10; // percentage with 1 decimal
}

function countSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!clean) return 0;
  if (clean.length <= 3) return 1;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  const matches = trimmed.match(/[aeiouy]{1,2}/g);
  return matches ? matches.length : 1;
}

export function computeFleschScore(text: string): number {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 10) return 100;
  const sentences = Math.max(1, text.split(/[.!?]+/).filter((s) => s.trim().length > 0).length);
  const syllables = words.reduce((sum, w) => sum + countSyllables(w), 0);
  const flesch = 206.835 - 1.015 * (words.length / sentences) - 84.6 * (syllables / words.length);
  return Math.max(0, Math.min(100, Math.round(flesch)));
}

export function runContentChecks(page: PageCheckInput): ContentSummary {
  const issues: SfIssue[] = [];
  const cleanText = page.bodyText.replace(/\s+/g, " ").trim();
  const words = cleanText ? cleanText.split(" ").filter(Boolean) : [];
  const wordCount = words.length;
  const textBytes = Buffer.byteLength(cleanText, "utf8");
  const textRatio = page.htmlSizeBytes > 0 ? Math.round((textBytes / page.htmlSizeBytes) * 1000) / 10 : 0;
  const contentHash = computeMd5(cleanText);
  const simhash = computeSimHash(cleanText);
  const fleschScore = computeFleschScore(cleanText);

  if (wordCount < 200) {
    issues.push({
      id: "content-length",
      category: "Content",
      status: wordCount < 100 ? "fail" : "warn",
      label: "Low Content Page (<200 Words)",
      detail: `Page contains only ${wordCount} words (recommended >= 200).`,
      value: String(wordCount),
    });
  }

  if (wordCount >= 30 && fleschScore < 50) {
    issues.push({
      id: "readability",
      category: "Content",
      status: "info",
      label: "Low Readability Score",
      detail: `Flesch Reading Ease is ${fleschScore}/100 (dense/difficult prose).`,
      value: String(fleschScore),
    });
  }

  // Soft 404 detection
  const titleText = (page.doc.querySelector("title")?.textContent || "").toLowerCase();
  const h1Text = (page.doc.querySelector("h1")?.textContent || "").toLowerCase();
  const notFoundPattern = /\b(404|page\s+not\s+found|not\s+found|page\s+doesn'?t\s+exist|cannot\s+be\s+found)\b/i;
  const isSoft404 =
    page.statusCode === 200 &&
    wordCount < 250 &&
    (notFoundPattern.test(titleText) || notFoundPattern.test(h1Text));

  if (isSoft404) {
    issues.push({
      id: "soft-404",
      category: "Content",
      status: "fail",
      label: "Soft 404 Detected",
      detail: "Page returned HTTP 200 OK but title/H1 indicates a 404/not-found page.",
      value: titleText || h1Text,
    });
  }

  // Lorem ipsum detection
  const hasLoremIpsum = /\blorem\s+ipsum\b/i.test(cleanText);
  if (hasLoremIpsum) {
    issues.push({
      id: "lorem-ipsum",
      category: "Content",
      status: "fail",
      label: "Lorem Ipsum Placeholder Text",
      detail: "Placeholder 'lorem ipsum' text detected in page body.",
    });
  }

  // SPA Shell detection
  const spaRoot = page.doc.querySelector("#root, #app, #__next, #__nuxt, app-root");
  const scriptCount = page.doc.querySelectorAll("script[src]").length;
  const isSpaShell = Boolean(spaRoot && wordCount < 40 && scriptCount >= 1);
  if (isSpaShell) {
    issues.push({
      id: "js-spa-shell",
      category: "JavaScript",
      status: "warn",
      label: "JS-Rendered SPA Shell Detected",
      detail: "Content likely rendered by JS; raw HTML audit is incomplete.",
      value: `${wordCount} words, ${scriptCount} scripts`,
    });
  }

  return {
    wordCount,
    textRatio,
    contentHash,
    simhash,
    fleschScore,
    isSoft404,
    hasLoremIpsum,
    isSpaShell,
    issues,
  };
}
