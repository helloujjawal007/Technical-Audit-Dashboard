import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { runTitlesMetaChecks } from "../server/checks/titlesMeta.js";
import { measureTitlePixelWidth, measureDescriptionPixelWidth } from "../server/checks/pixelWidth.js";
import type { PageCheckInput } from "../server/checks/types.js";

function makePage(html: string, url = "https://example.com/"): PageCheckInput {
  const { document: doc } = parseHTML(html);
  return {
    url, finalUrl: url, statusCode: 200, statusText: "OK", contentType: "text/html",
    html, doc, bodyText: doc.body?.textContent || "", headers: {},
    responseTimeMs: 100, htmlSizeBytes: html.length, redirectChain: [url],
  };
}

// 1. Multiple title tags, over 60 chars, over 561px, same as H1
const longTitle = "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW";
const res1 = runTitlesMetaChecks(makePage(`
  <html><head>
    <title>${longTitle}</title>
    <title>Second Title</title>
    <meta name="description" content="Short" />
  </head><body><h1>${longTitle}</h1></body></html>
`));
assert.ok(res1.issues.some((i) => i.id === "title-multiple"), "Expected title-multiple");
assert.ok(res1.issues.some((i) => i.id === "title-over-60-chars"), "Expected title-over-60-chars");
assert.ok(res1.issues.some((i) => i.id === "title-over-561-px"), "Expected title-over-561-px");
assert.ok(res1.issues.some((i) => i.id === "title-same-as-h1"), "Expected title-same-as-h1");
assert.ok(res1.issues.some((i) => i.id === "meta-description-below-70-chars"), "Expected meta-description-below-70-chars");
assert.ok(res1.issues.some((i) => i.id === "meta-description-below-400-px"), "Expected meta-description-below-400-px");

// 2. Missing title, missing description, non-sequential headings (H1 -> H3)
const res2 = runTitlesMetaChecks(makePage(`
  <html><head></head><body><h1>Main</h1><h3>Skipped H2</h3></body></html>
`));
assert.ok(res2.issues.some((i) => i.id === "missing-title-tag"), "Expected missing-title-tag");
assert.ok(res2.issues.some((i) => i.id === "missing-meta-description"), "Expected missing-meta-description");
assert.ok(res2.issues.some((i) => i.id === "headings"), "Expected missing H2");
assert.ok(res2.issues.some((i) => i.id === "non-sequential-headings"), "Expected non-sequential-headings");

// 3. H1 states: missing, empty, multiple
const resMissingH1 = runTitlesMetaChecks(makePage(`<html><head><title>Valid Page Title For Testing</title></head><body><p>Hello</p></body></html>`));
assert.ok(resMissingH1.issues.some((i) => i.id === "h1-missing" && i.status === "fail"), "Expected h1-missing fail");

const resEmptyH1 = runTitlesMetaChecks(makePage(`<html><head><title>Valid Page Title For Testing</title></head><body><h1>   </h1></body></html>`));
assert.ok(resEmptyH1.issues.some((i) => i.id === "h1-empty" && i.status === "fail"), "Expected h1-empty fail");

const resMultipleH1 = runTitlesMetaChecks(makePage(`<html><head><title>Valid Page Title For Testing</title></head><body><h1>First</h1><h1>Second</h1></body></html>`));
assert.ok(resMultipleH1.issues.some((i) => i.id === "h1-multiple" && i.status === "warn"), "Expected h1-multiple warn");

// 4. Pixel width sanity
assert.ok(measureTitlePixelWidth("Hello World") > 50);
assert.ok(measureDescriptionPixelWidth("Hello World") > 40);

console.log("PASS: test_checks_titles_meta");
