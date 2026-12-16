import type { PageCheckInput, SfIssue } from "./types.js";

export interface StructuredDataEntry {
  type: string;
  source: "json-ld" | "microdata" | "rdfa";
  raw: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const REQUIRED_PROPS_BY_TYPE: Record<string, string[]> = {
  Organization: ["name", "url"],
  Article: ["headline", "author", "datePublished"],
  NewsArticle: ["headline", "author", "datePublished"],
  BlogPosting: ["headline", "author", "datePublished"],
  Product: ["name", "offers"],
  BreadcrumbList: ["itemListElement"],
  FAQPage: ["mainEntity"],
  LocalBusiness: ["name", "address"],
  Review: ["itemReviewed", "reviewRating"],
  Event: ["name", "startDate", "location"],
  VideoObject: ["name", "thumbnailUrl", "uploadDate"],
};

function validateEntityObject(obj: Record<string, unknown>, results: StructuredDataEntry[], raw: string): void {
  const rawType = obj["@type"];
  const types = Array.isArray(rawType) ? rawType.map(String) : rawType ? [String(rawType)] : [];

  for (const t of types) {
    const cleanType = t.replace(/^https?:\/\/schema\.org\//i, "");
    const required = REQUIRED_PROPS_BY_TYPE[cleanType];
    const errors: string[] = [];
    const warnings: string[] = [];

    if (required) {
      for (const prop of required) {
        if (obj[prop] === undefined || obj[prop] === null || obj[prop] === "") {
          errors.push(`Missing required property "${prop}" for ${cleanType}`);
        }
      }
    }

    if (cleanType === "Product" && !obj.image) {
      warnings.push("Recommended property \"image\" is missing on Product");
    }

    results.push({
      type: cleanType,
      source: "json-ld",
      raw,
      valid: errors.length === 0,
      errors,
      warnings,
    });
  }

  if (Array.isArray(obj["@graph"])) {
    for (const item of obj["@graph"]) {
      if (item && typeof item === "object") {
        validateEntityObject(item as Record<string, unknown>, results, raw);
      }
    }
  }
}

export function runStructuredDataChecks(page: PageCheckInput): {
  entries: StructuredDataEntry[];
  issues: SfIssue[];
} {
  const { doc } = page;
  const entries: StructuredDataEntry[] = [];
  const issues: SfIssue[] = [];

  // 1. JSON-LD
  const jsonLdScripts = Array.from(doc.querySelectorAll('script[type="application/ld+json" i]'));
  for (const script of jsonLdScripts) {
    const raw = (script.textContent || "").trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object") {
            validateEntityObject(item as Record<string, unknown>, entries, raw);
          }
        }
      } else if (parsed && typeof parsed === "object") {
        validateEntityObject(parsed as Record<string, unknown>, entries, raw);
      }
    } catch (err) {
      entries.push({
        type: "InvalidJSON-LD",
        source: "json-ld",
        raw: raw.slice(0, 500),
        valid: false,
        errors: [`Invalid JSON-LD syntax: ${(err as Error).message}`],
        warnings: [],
      });
    }
  }

  // 2. Microdata
  const microdataEls = Array.from(doc.querySelectorAll("[itemscope][itemtype]"));
  for (const el of microdataEls) {
    const itemType = el.getAttribute("itemtype") || "Microdata";
    const cleanType = itemType.replace(/^https?:\/\/schema\.org\//i, "");
    entries.push({
      type: cleanType,
      source: "microdata",
      raw: el.outerHTML.slice(0, 500),
      valid: true,
      errors: [],
      warnings: [],
    });
  }

  // 3. RDFa
  const rdfaEls = Array.from(doc.querySelectorAll("[typeof]"));
  for (const el of rdfaEls) {
    const typeofAttr = el.getAttribute("typeof") || "RDFa";
    entries.push({
      type: typeofAttr,
      source: "rdfa",
      raw: el.outerHTML.slice(0, 500),
      valid: true,
      errors: [],
      warnings: [],
    });
  }

  if (entries.length === 0) {
    issues.push({
      id: "structured-data",
      category: "Structured Data",
      status: "info",
      label: "Missing Structured Data",
      detail: "No JSON-LD, Microdata, or RDFa structured data detected.",
    });
  } else {
    const invalid = entries.filter((e) => !e.valid);
    if (invalid.length > 0) {
      issues.push({
        id: "schema-validation",
        category: "Structured Data",
        status: "fail",
        label: "Structured Data Validation Errors",
        detail: `${invalid.length} structured data block(s) have errors: ${invalid.flatMap((i) => i.errors).slice(0, 3).join("; ")}`,
        value: invalid.map((i) => i.type).join(", "),
      });
    }
  }

  return { entries, issues };
}
