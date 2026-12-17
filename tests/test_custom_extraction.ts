import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { runCustomExtraction, runCustomSearch } from "../server/checks/customExtraction.js";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { csvEscape, generateMultiTabWorkbookXml } from "../src/lib/csv.js";
import { generateXlsxBytes } from "../src/lib/xlsx.js";
import { validateWebsiteUrl } from "../server/ssrfValidator.js";
import type { PageCheckInput } from "../server/checks/types.js";

const html = `
  <html><body>
    <span class="price">$49.99</span>
    <a class="cta" href="/buy">Buy Now</a>
    <p>Contact us at support@example.com</p>
  </body></html>
`;
const { document: doc } = parseHTML(html);
const page: PageCheckInput = {
  url: "https://example.com/", finalUrl: "https://example.com/", statusCode: 200, statusText: "OK",
  contentType: "text/html", html, doc, bodyText: "", headers: {},
  responseTimeMs: 50, htmlSizeBytes: html.length, redirectChain: ["https://example.com/"],
};

// 1. Custom Extraction (CSS, XPath, Regex)
const ext = runCustomExtraction(page, [
  { name: "Price", type: "css", selector: ".price" },
  { name: "CTA Link", type: "xpath", selector: "//a[@class='cta']/@href" },
  { name: "Email", type: "regex", selector: "([a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,})" },
]);
assert.deepEqual(ext[0].values, ["$49.99"]);
assert.deepEqual(ext[1].values, ["/buy"]);
assert.deepEqual(ext[2].values, ["support@example.com"]);

// 2. Custom Search
const srch = runCustomSearch(page, [
  { name: "Has Price", mode: "contains", pattern: "$49.99" },
  { name: "No GTM", mode: "does-not-contain", pattern: "googletagmanager.com" },
]);
assert.equal(srch[0].matched, true);
assert.equal(srch[1].matched, true);

// 3. CSV formula injection protection
assert.equal(csvEscape("=CMD('calc')"), "'=CMD('calc')");
assert.equal(csvEscape("+123"), "'+123");
assert.equal(csvEscape("-123"), "'-123");
assert.equal(csvEscape("@SUM(A1)"), "'@SUM(A1)");

// 4. Multi-Tab Workbook XML generation (proper named tabs + formula injection escaping)
const xml = generateMultiTabWorkbookXml([
  { name: "Issues Overview", headers: ["Issue", "Count"], rows: [["Title Tag", 3]] },
  { name: "Title Tag: Too Long / Invalid?", headers: ["URL"], rows: [["https://example.com/a"], ["=CMD('calc')"]] },
  { name: "Title Tag: Too Long / Invalid?", headers: ["URL"], rows: [["https://example.com/b"]] },
]);
assert.ok(xml.includes('<Worksheet ss:Name="Issues Overview">'));
assert.ok(xml.includes('<Worksheet ss:Name="Title Tag Too Long Invalid">'));
assert.ok(xml.includes('<Worksheet ss:Name="Title Tag Too Long Invalid (2)">'));
assert.ok(xml.includes("&apos;=CMD(&apos;calc&apos;)"));

// 4b. Real .xlsx ZIP archive generation with multiple tabs
const xlsxBytes = generateXlsxBytes([
  { name: "Issues Summary", headers: ["#", "Issue", "Count"], rows: [[1, "Title Too Long", 2]] },
  { name: "Title Too Long", headers: ["#", "URL"], rows: [[1, "https://example.com/a"], [2, "=CMD()"]] },
  { name: "404 Not Found", headers: ["#", "URL"], rows: [[1, "https://example.com/missing"]] },
]);
fs.writeFileSync("/tmp/test_multi_tab.xlsx", xlsxBytes);
execSync("unzip -t /tmp/test_multi_tab.xlsx", { stdio: "pipe" });
const workbookXml = execSync("unzip -p /tmp/test_multi_tab.xlsx xl/workbook.xml", { encoding: "utf8" });
assert.ok(workbookXml.includes('name="Issues Summary"'));
assert.ok(workbookXml.includes('name="Title Too Long"'));
assert.ok(workbookXml.includes('name="404 Not Found"'));
fs.unlinkSync("/tmp/test_multi_tab.xlsx");

// 5. SSRF regression check
const ssrfRes = await validateWebsiteUrl("http://127.0.0.1:8080/admin");
assert.equal(ssrfRes.valid, false, "Loopback IP must be blocked by SSRF validator");

console.log("PASS: test_custom_extraction");
