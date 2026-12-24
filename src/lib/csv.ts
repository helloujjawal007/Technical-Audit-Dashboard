import type { AuditResult, CrawlPageResult, InternalLinkStatus } from "../types.js";
import { getIssueCatalogEntry } from "./issueCatalog.js";
import { generateXlsxBytes } from "./xlsx.js";
import { assertCanExport } from "./exportAccess.js";

const UTF8_BOM = "\uFEFF";

export function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  // Formula-injection protection for spreadsheet apps (Excel / Sheets)
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function withBom(csvBody: string): string {
  return csvBody.startsWith(UTF8_BOM) ? csvBody : `${UTF8_BOM}${csvBody}`;
}

function checkStatus(result: AuditResult, id: string): string {
  const check = (result.checks || []).find((c) => c.id === id);
  return check ? check.status : "n/a";
}

function checkDetail(result: AuditResult, id: string): string {
  const check = (result.checks || []).find((c) => c.id === id);
  return check ? check.detail : "";
}

export function generateCrawlCsv(pages: CrawlPageResult[]): string {
  const headers = [
    "URL", "Score", "Title", "Meta Description", "Title Tag Status", "Meta Description Status",
    "H1", "H2 Count", "Content Words", "Images Count", "Images Missing Alt",
    "Canonical URL", "OG Tags (of 4)", "Twitter Card", "Has TOC", "Has FAQ", "Has Infographic",
    "Primary Keyword", "Keyword Density (%)", "Schema Types",
    "Internal Links", "External Links", "Dofollow Links", "Nofollow Links",
    "HTTPS", "HTTP Status", "Viewport", "Charset", "robots.txt", "Sitemap",
    "Security Headers (of 4)", "Compression", "HTML Language",
    "Response Time (ms)", "HTML Size (KB)", "Scripts", "Stylesheets", "Resources",
    "Favicon", "Error",
    "Noindex Status", "Noindex Source", "Noindex Directive",
    "Title Issue", "Title Current Content", "Title Updated Content",
    "Description Issue", "Description Current Content", "Description Updated Content",
    "H1 Issue", "H1 Current Content", "H1 Updated Content",
    "Broken Internal Links", "Redirected Internal Links", "Internal Link Details",
    "Schema Validation", "Schema Validation Errors",
    "Google Properties", "Google Property IDs",
  ];

  const rows: string[][] = [headers.map(csvEscape)];

  for (const page of pages) {
    const r = page.result;
    if (!r) {
      rows.push([
        csvEscape(page.url),
        ...Array(headers.length - 2).fill(""),
        csvEscape(page.error),
      ]);
      continue;
    }

    const headings = r.headings || [];
    const images = r.images || [];
    const social = r.socialPreview;
    const schemas = r.schema || [];
    const keywords = r.keywords || [];
    const pageSpeed = r.pageSpeed;
    const links = r.linkAnalysis;

    const h2Count = headings.filter((h) => h.level === 2).length;
    const imgsMissingAlt = images.filter((i) => !i.alt && i.src).length;
    const ogCount = [social?.ogTitle, social?.ogDescription, social?.ogImage].filter(Boolean).length;
    const schemaTypes = [...new Set(schemas.map((s) => s.type))].join("; ");
    const primaryKw = keywords[0]?.keyword || "";
    const primaryDensity = keywords[0]?.density || 0;
    const htmlSizeKb = ((pageSpeed?.htmlSizeBytes ?? 0) / 1024).toFixed(1);

    const noindex = r.noindex;
    const cr = r.contentRecommendations || [];
    const titleRec = cr.find((c) => c.element === "title");
    const descRec = cr.find((c) => c.element === "meta-description");
    const h1Rec = cr.find((c) => c.element === "h1");
    const brokenLinks = (r.internalLinkStatuses || []).filter((l) => (l.status ?? 0) === 0 || (l.status ?? 0) >= 400);
    const redirectedLinks = (r.internalLinkStatuses || []).filter(isRedirectedInternalLink);
    const internalLinkDetails = (r.internalLinkStatuses || []).map((l) =>
      `${l.href} → ${l.status || l.error}${l.redirect ? ` → ${l.redirect}` : ""}`
    ).join(" | ");
    const invalidSchemas = (r.schemaValidation || []).filter((s) => !s.valid);
    const schemaValidation = invalidSchemas.length > 0
      ? `${invalidSchemas.length} invalid`
      : (r.schemaValidation || []).length > 0 ? "All valid" : "No schemas";
    const schemaErrors = invalidSchemas.map((s) =>
      `${s.type}: ${(s.errors || []).join("; ")}`
    ).join(" | ");
    const googlePropNames = (r.googleProperties || []).map((p) => p.property).join("; ");
    const googlePropIds = (r.googleProperties || []).map((p) => `${p.property}: ${p.id || "detected"}`).join("; ");

    rows.push([
      csvEscape(page.url),
      csvEscape(r.score),
      csvEscape(r.title),
      csvEscape(r.description),
      csvEscape(checkStatus(r, "title")),
      csvEscape(checkStatus(r, "meta-description")),
      csvEscape(checkDetail(r, "h1")),
      csvEscape(h2Count),
      csvEscape(checkDetail(r, "content-length").match(/\d+/)?.[0] || ""),
      csvEscape(images.length),
      csvEscape(imgsMissingAlt),
      csvEscape(checkDetail(r, "canonical")),
      csvEscape(ogCount),
      csvEscape(social?.twitterCard),
      csvEscape(r.hasTOC ? "Yes" : "No"),
      csvEscape(r.hasFAQ ? "Yes" : "No"),
      csvEscape(r.hasInfographic ? "Yes" : "No"),
      csvEscape(primaryKw),
      csvEscape(primaryDensity),
      csvEscape(schemaTypes),
      csvEscape(links?.internal?.length ?? 0),
      csvEscape(links?.external?.length ?? 0),
      csvEscape(links?.dofollow?.length ?? 0),
      csvEscape(links?.nofollow?.length ?? 0),
      csvEscape(checkStatus(r, "https")),
      csvEscape(checkDetail(r, "status")),
      csvEscape(checkStatus(r, "viewport")),
      csvEscape(checkDetail(r, "charset")),
      csvEscape(checkStatus(r, "robots-txt")),
      csvEscape(checkStatus(r, "sitemap")),
      csvEscape(checkDetail(r, "security-headers").match(/\d+\/4/)?.[0] || ""),
      csvEscape(checkStatus(r, "compression")),
      csvEscape(checkDetail(r, "html-lang")),
      csvEscape(pageSpeed?.responseTimeMs ?? 0),
      csvEscape(htmlSizeKb),
      csvEscape(pageSpeed?.scripts ?? 0),
      csvEscape(pageSpeed?.stylesheets ?? 0),
      csvEscape(pageSpeed?.resources ?? 0),
      csvEscape(checkStatus(r, "favicon")),
      csvEscape(page.error),
      csvEscape(noindex ? (noindex.indexable ? "Indexable" : "Noindex") : ""),
      csvEscape(noindex?.source || ""),
      csvEscape(noindex?.directive || ""),
      csvEscape(titleRec?.issue || ""),
      csvEscape(titleRec?.currentContent || ""),
      csvEscape(titleRec?.updatedContent || ""),
      csvEscape(descRec?.issue || ""),
      csvEscape(descRec?.currentContent || ""),
      csvEscape(descRec?.updatedContent || ""),
      csvEscape(h1Rec?.issue || ""),
      csvEscape(h1Rec?.currentContent || ""),
      csvEscape(h1Rec?.updatedContent || ""),
      csvEscape(brokenLinks.length),
      csvEscape(redirectedLinks.length),
      csvEscape(internalLinkDetails),
      csvEscape(schemaValidation),
      csvEscape(schemaErrors),
      csvEscape(googlePropNames),
      csvEscape(googlePropIds),
    ]);
  }

  return withBom(rows.map((row) => row.join(",")).join("\r\n"));
}

function isRedirectedInternalLink(link: InternalLinkStatus): boolean {
  return Boolean(link.redirect) || ((link.status ?? 0) >= 300 && (link.status ?? 0) < 400);
}

export function getRedirectedInternalLinks(pages: CrawlPageResult[]): { page: string; link: InternalLinkStatus }[] {
  return pages.flatMap(({ url, result }) =>
    (result?.internalLinkStatuses || [])
      .filter(isRedirectedInternalLink)
      .map((link) => ({ page: url, link }))
  );
}

export function generateRedirectedInternalLinksCsv(pages: CrawlPageResult[]): string {
  const rows: (string | number | null)[][] = [
    ["Page", "Redirecting URL", "HTTP Status", "Redirect Destination"],
    ...getRedirectedInternalLinks(pages).map(({ page, link }) => [
      page,
      link.href,
      link.status,
      link.redirect,
    ]),
  ];
  return withBom(rows.map((row) => row.map(csvEscape).join(",")).join("\r\n"));
}

export function downloadCsv(filename: string, csv: string): void {
  if (!assertCanExport()) return;
  const safeCsv = withBom(csv);
  const blob = new Blob([safeCsv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function downloadExcel(filename: string, rows: string[][]): void {
  if (!assertCanExport()) return;
  const escapeHtml = (value: string): string => {
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return safe
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  };
  const table = rows.map((row, rowIndex) =>
    `<tr>${row.map((cell) => { const tag = rowIndex === 0 ? "th" : "td"; return `<${tag}>${escapeHtml(cell)}</${tag}>`; }).join("")}</tr>`
  ).join("");
  const html = `<html><head><meta charset="utf-8"></head><body><table>${table}</table></body></html>`;
  const blob = new Blob([html], { type: "application/vnd.ms-excel" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function generateIssueCsv(rows: string[][]): string {
  return withBom(rows.map((row) => row.map(csvEscape).join(",")).join("\r\n"));
}

export function generateDuplicateMissingCsv(rows: string[][]): string {
  return withBom(rows.map((row) => row.map(csvEscape).join(",")).join("\r\n"));
}

function toCsv(headers: string[], bodyRows: (string | number | null | undefined)[][]): string {
  return withBom([headers.map(csvEscape).join(","), ...bodyRows.map((r) => r.map(csvEscape).join(","))].join("\r\n"));
}

export function generateSfTabCsv(pages: CrawlPageResult[], categoryFilter?: string): string {
  const headers = [
    "URL", "Content Type", "Status Code", "Indexability", "Indexability Status",
    "Title", "Title Length", "Title Pixel Width",
    "Meta Description", "Description Length", "Description Pixel Width",
    "H1", "Word Count", "Text Ratio (%)", "Crawl Depth",
    "Inlinks", "Unique Inlinks", "Outlinks", "External Outlinks", "Link Score",
    "Canonical URL", "Canonical Type", "Directives", "Content Hash",
    "Near Duplicates", "Closest Similarity Match",
    "Response Time (ms)", "HTML Size (KB)", "Redirect URL", "Redirect Type",
    "Last Modified", "Crawl Timestamp", "Issues",
  ];

  const rows: (string | number | null | undefined)[][] = [];
  for (const p of pages) {
    const r = p.result;
    if (!r) continue;
    const sf = r.sfData;
    const issues = (sf?.sfIssues || []).filter((i) => !categoryFilter || categoryFilter === "Internal" || i.category === categoryFilter);
    if (categoryFilter && categoryFilter !== "Internal" && categoryFilter !== "All" && issues.length === 0) {
      continue;
    }
    const h1 = (r.headings || []).find((h) => h.level === 1)?.text || "";
    rows.push([
      p.url,
      sf?.contentType || "text/html",
      sf?.statusCode ?? 200,
      sf?.indexability || (r.noindex?.indexable === false ? "Non-Indexable" : "Indexable"),
      sf?.indexabilityStatus || "Indexable",
      r.title || "",
      (r.title || "").length,
      sf?.titlePx ?? 0,
      r.description || "",
      (r.description || "").length,
      sf?.descriptionPx ?? 0,
      h1,
      sf?.wordCount ?? 0,
      sf?.textRatio ?? 0,
      sf?.crawlDepth ?? 0,
      sf?.inlinksCount ?? 0,
      sf?.uniqueInlinksCount ?? 0,
      sf?.outlinksCount ?? r.linkAnalysis?.internal?.length ?? 0,
      sf?.externalOutlinksCount ?? r.linkAnalysis?.external?.length ?? 0,
      sf?.linkScore ?? 0,
      r.canonicalUrl || "",
      sf?.canonicalType || "",
      (sf?.directives || []).join(", "),
      sf?.contentHash || "",
      sf?.nearDuplicatesCount ?? 0,
      sf?.closestSimilarityMatch ? `${sf.closestSimilarityMatch.url} (${sf.closestSimilarityMatch.similarity}%)` : "",
      r.pageSpeed?.responseTimeMs ?? 0,
      ((r.pageSpeed?.htmlSizeBytes ?? 0) / 1024).toFixed(1),
      sf?.redirectUrl || "",
      sf?.redirectType || "none",
      sf?.lastModified || "",
      sf?.crawlTimestamp || "",
      issues.map((i) => `${i.label}: ${i.detail}`).join(" | "),
    ]);
  }
  return toCsv(headers, rows);
}

export function generateIssuesOverviewCsv(pages: CrawlPageResult[]): string {
  const map = new Map<string, { name: string; category: string; type: string; priority: string; urls: Set<string> }>();
  for (const p of pages) {
    const issues = p.result?.sfData?.sfIssues || [];
    for (const iss of issues) {
      if (iss.status === "pass") continue;
      const cat = getIssueCatalogEntry(iss.id);
      if (!map.has(iss.id)) {
        map.set(iss.id, {
          name: cat?.name || iss.label,
          category: cat?.category || iss.category,
          type: cat?.type || (iss.status === "fail" ? "issue" : iss.status === "warn" ? "warning" : "opportunity"),
          priority: cat?.priority || (iss.status === "fail" ? "high" : "medium"),
          urls: new Set(),
        });
      }
      map.get(iss.id)!.urls.add(p.url);
    }
  }
  const total = Math.max(1, pages.length);
  const rows = Array.from(map.entries()).map(([id, d]) => [
    id,
    d.name,
    d.category,
    d.type,
    d.priority,
    d.urls.size,
    `${((d.urls.size / total) * 100).toFixed(1)}%`,
    Array.from(d.urls).join(" | "),
  ]);
  return toCsv(["Issue ID", "Issue Name", "Category", "Type", "Priority", "URLs Affected", "% of Total", "Affected URLs"], rows);
}

export interface WorkbookSheet {
  name: string;
  headers: string[];
  rows: (string | number | null | undefined)[][];
}

function sanitizeSheetName(raw: string, used: Set<string>): string {
  // Excel worksheet names: max 31 chars, cannot contain : \ / ? * [ ]
  let clean = raw.replace(/[:\\/?*[\]]/g, " ").replace(/\s+/g, " ").trim() || "Sheet";
  if (clean.length > 31) clean = clean.slice(0, 31).trim();
  let candidate = clean;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${n++})`;
    candidate = `${clean.slice(0, 31 - suffix.length)}${suffix}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function escapeXmlCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Generates an Excel-compatible XML Spreadsheet (.xls) containing multiple named tabs
 * (one Overview tab + one tab per issue with its affected URLs).
 */
export function generateMultiTabWorkbookXml(sheets: WorkbookSheet[]): string {
  const usedNames = new Set<string>();
  const worksheetsXml = sheets
    .map((sheet) => {
      const tabName = escapeXmlCell(sanitizeSheetName(sheet.name, usedNames));
      const allRows = [sheet.headers, ...sheet.rows];

      // Compute readable column widths (in pt) from header + sample row lengths
      const colCount = sheet.headers.length;
      const colWidths: number[] = Array.from({ length: colCount }, (_, cIdx) => {
        let maxLen = String(sheet.headers[cIdx] ?? "").length;
        for (let r = 0; r < Math.min(sheet.rows.length, 50); r++) {
          const valLen = String(sheet.rows[r]?.[cIdx] ?? "").length;
          if (valLen > maxLen) maxLen = valLen;
        }
        return Math.max(70, Math.min(360, maxLen * 6.2 + 18));
      });
      const columnsXml = colWidths
        .map((w) => `<Column ss:AutoFitWidth="0" ss:Width="${w.toFixed(1)}"/>`)
        .join("");

      const rowsXml = allRows
        .map((row, rIdx) => {
          const isHeader = rIdx === 0;
          const styleId = isHeader ? "Header" : rIdx % 2 === 0 ? "RowAlt" : "Row";
          const cellsXml = row
            .map((cell) => {
              const isNum = typeof cell === "number" && Number.isFinite(cell) && !isHeader;
              const type = isNum ? "Number" : "String";
              const val = isNum ? String(cell) : escapeXmlCell(cell);
              return `<Cell ss:StyleID="${styleId}"><Data ss:Type="${type}">${val}</Data></Cell>`;
            })
            .join("");
          return `<Row${isHeader ? ' ss:Height="24"' : ""}>${cellsXml}</Row>`;
        })
        .join("");
      return `<Worksheet ss:Name="${tabName}"><Table>${columnsXml}${rowsXml}</Table></Worksheet>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Header">
   <Alignment ss:Vertical="Center" ss:WrapText="1"/>
   <Font ss:Bold="1" ss:Color="#FFFFFF" ss:Size="10"/>
   <Interior ss:Color="#1E293B" ss:Pattern="Solid"/>
   <Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#0F172A"/></Borders>
  </Style>
  <Style ss:ID="Row">
   <Alignment ss:Vertical="Top" ss:WrapText="1"/>
   <Font ss:Size="10" ss:Color="#1E293B"/>
   <Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/></Borders>
  </Style>
  <Style ss:ID="RowAlt">
   <Alignment ss:Vertical="Top" ss:WrapText="1"/>
   <Font ss:Size="10" ss:Color="#1E293B"/>
   <Interior ss:Color="#F8FAFC" ss:Pattern="Solid"/>
   <Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E2E8F0"/></Borders>
  </Style>
 </Styles>
 ${worksheetsXml}
</Workbook>`;
}

export function downloadMultiTabWorkbook(filename: string, sheets: WorkbookSheet[]): void {
  if (!assertCanExport()) return;
  const bytes = generateXlsxBytes(sheets);
  const safeName = filename.endsWith(".xlsx") ? filename : filename.replace(/\.[^.]+$/, "") + ".xlsx";
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function buildIssueCsvFilename(issueLabel: string, host?: string): string {
  const cleanIssue = issueLabel
    .replace(/[^a-zA-Z0-9\s-]/g, " ")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 60) || "issue";
  const cleanHost = (host || "")
    .replace(/^https?:\/\//i, "")
    .replace(/[^a-zA-Z0-9.-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleanHost ? `${cleanIssue}_${cleanHost}.csv` : `${cleanIssue}.csv`;
}

export function generateSingleIssueUrlsCsv(
  issueId: string,
  issueName: string,
  entries: { url: string; detail?: string }[]
): string {
  const rows = entries.map((e) => [issueId, issueName, e.url, e.detail || ""]);
  return toCsv(["Issue ID", "Issue Name", "Affected URL", "Detail"], rows);
}

export function generateRedirectChainsCsv(pages: CrawlPageResult[]): string {
  const rows: (string | number | null | undefined)[][] = [];
  for (const p of pages) {
    const chain = p.result?.redirectChain || [];
    if (chain.length > 1 || (p.result?.sfData?.statusCode ?? 200) >= 300) {
      rows.push([
        p.url,
        p.result?.sfData?.statusCode ?? 200,
        p.result?.sfData?.redirectType || "none",
        chain.length,
        p.result?.sfData?.redirectUrl || chain[chain.length - 1] || "",
        chain.join(" -> "),
      ]);
    }
  }
  return toCsv(["Source URL", "Status Code", "Redirect Type", "Hops", "Final URL", "Chain"], rows);
}

export function generateCanonicalErrorsCsv(pages: CrawlPageResult[]): string {
  const rows: (string | number | null | undefined)[][] = [];
  for (const p of pages) {
    const sf = p.result?.sfData;
    const canonIssues = (sf?.sfIssues || []).filter((i) => i.category === "Canonicals");
    if (canonIssues.length > 0 || sf?.canonicalType === "canonicalised") {
      rows.push([
        p.url,
        p.result?.canonicalUrl || "",
        sf?.canonicalType || "",
        canonIssues.map((i) => `${i.label} (${i.detail})`).join(" | "),
      ]);
    }
  }
  return toCsv(["URL", "Canonical URL", "Canonical Type", "Issues"], rows);
}

export function generateHreflangReportCsv(pages: CrawlPageResult[]): string {
  const rows: (string | number | null | undefined)[][] = [];
  for (const p of pages) {
    const sf = p.result?.sfData;
    const hIssues = (sf?.sfIssues || []).filter((i) => i.category === "Hreflang").map((i) => i.label).join(" | ");
    for (const h of sf?.hreflangs || []) {
      rows.push([p.url, h.lang, h.href, h.source, hIssues]);
    }
  }
  return toCsv(["URL", "Hreflang", "Target URL", "Source", "Issues"], rows);
}

export function generateOrphanPagesCsv(pages: CrawlPageResult[]): string {
  const rows: (string | number | null | undefined)[][] = [];
  for (const p of pages) {
    const sf = p.result?.sfData;
    const isOrphan = (sf?.sfIssues || []).some((i) => i.id === "orphan-page-no-inbound" || i.id === "orphan-page-no-internal");
    if (isOrphan || (sf && sf.inlinksCount === 0 && sf.crawlDepth !== 0)) {
      rows.push([p.url, sf?.statusCode ?? 200, sf?.indexability || "", sf?.inlinksCount ?? 0, sf?.outlinksCount ?? 0]);
    }
  }
  return toCsv(["URL", "Status Code", "Indexability", "Inlinks", "Outlinks"], rows);
}

export function generateInsecureContentCsv(pages: CrawlPageResult[]): string {
  const rows: (string | number | null | undefined)[][] = [];
  for (const p of pages) {
    const secIssues = (p.result?.sfData?.sfIssues || []).filter((i) => i.category === "Security" || i.category === "Protocol");
    for (const iss of secIssues) {
      rows.push([p.url, iss.category, iss.label, iss.status, iss.detail, iss.value || ""]);
    }
  }
  return toCsv(["URL", "Category", "Issue", "Severity", "Detail", "Value"], rows);
}

export function generateNearDuplicatesCsv(pages: CrawlPageResult[]): string {
  const rows: (string | number | null | undefined)[][] = [];
  for (const p of pages) {
    const sf = p.result?.sfData;
    if (sf && (sf.nearDuplicatesCount > 0 || (sf.sfIssues || []).some((i) => i.id === "duplicate-content"))) {
      rows.push([
        p.url,
        sf.wordCount,
        sf.contentHash,
        sf.nearDuplicatesCount,
        sf.closestSimilarityMatch?.url || "",
        sf.closestSimilarityMatch ? `${sf.closestSimilarityMatch.similarity}%` : "",
      ]);
    }
  }
  return toCsv(["URL", "Word Count", "MD5 Content Hash", "Near Duplicates", "Closest Match URL", "Similarity"], rows);
}

export function generateAllInlinksCsv(pages: CrawlPageResult[]): string {
  const rows: (string | number | null | undefined)[][] = [];
  for (const p of pages) {
    for (const edge of p.result?.sfData?.inlinkSources || []) {
      rows.push([edge.sourceUrl, p.url, edge.anchorText, edge.rel || "dofollow"]);
    }
  }
  return toCsv(["Source URL", "Destination URL", "Anchor Text", "Rel"], rows);
}

export function generateAllOutlinksCsv(pages: CrawlPageResult[]): string {
  const rows: (string | number | null | undefined)[][] = [];
  for (const p of pages) {
    for (const link of p.result?.linkAnalysis?.internal || []) {
      rows.push([p.url, link.href, "Internal", link.text, link.rel || "dofollow"]);
    }
    for (const link of p.result?.linkAnalysis?.external || []) {
      rows.push([p.url, link.href, "External", link.text, link.rel || "dofollow"]);
    }
  }
  return toCsv(["Source URL", "Destination URL", "Type", "Anchor Text", "Rel"], rows);
}

export function generateCrawlOverviewCsv(pages: CrawlPageResult[]): string {
  const completed = pages.filter((p) => p.status === "completed" && p.result);
  const indexable = completed.filter((p) => p.result?.sfData?.indexability !== "Non-Indexable").length;
  const nonIndexable = completed.length - indexable;
  const status2xx = completed.filter((p) => (p.result?.sfData?.statusCode ?? 200) >= 200 && (p.result?.sfData?.statusCode ?? 200) < 300).length;
  const status3xx = completed.filter((p) => (p.result?.sfData?.statusCode ?? 200) >= 300 && (p.result?.sfData?.statusCode ?? 200) < 400).length;
  const status4xx = completed.filter((p) => (p.result?.sfData?.statusCode ?? 200) >= 400 && (p.result?.sfData?.statusCode ?? 200) < 500).length;
  const status5xx = completed.filter((p) => (p.result?.sfData?.statusCode ?? 200) >= 500).length;

  return toCsv(["Metric", "Count"], [
    ["Total URLs Crawled", pages.length],
    ["Completed Audits", completed.length],
    ["Indexable URLs", indexable],
    ["Non-Indexable URLs", nonIndexable],
    ["2xx Success", status2xx],
    ["3xx Redirection", status3xx],
    ["4xx Client Error", status4xx],
    ["5xx Server Error", status5xx],
  ]);
}
