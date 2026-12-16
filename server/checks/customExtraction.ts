import type { CustomExtractionRule, CustomSearchRule, PageCheckInput } from "./types.js";

export interface CustomExtractionResult {
  name: string;
  values: string[];
}

export interface CustomSearchResult {
  name: string;
  mode: "contains" | "does-not-contain";
  matched: boolean;
  occurrences: number;
}

/**
 * Minimal safe XPath-to-CSS converter for common Screaming Frog XPath expressions
 * (e.g., //h1, //div[@class='price'], //meta[@name='author']/@content).
 */
function runSimpleXpath(page: PageCheckInput, xpath: string): string[] {
  const trimmed = xpath.trim();
  const attrMatch = trimmed.match(/^(.*)\/@([a-zA-Z0-9_-]+)$/);
  const targetAttr = attrMatch ? attrMatch[2] : null;
  const pathPart = attrMatch ? attrMatch[1] : trimmed;

  // Convert //tag[@attr='val'] -> tag[attr="val"]
  const css = pathPart
    .replace(/^\/\//, "")
    .replace(/\//g, " ")
    .replace(/\[@([a-zA-Z0-9_-]+)=['"]([^'"]+)['"]\]/g, '[$1="$2"]')
    .replace(/\[@([a-zA-Z0-9_-]+)\]/g, "[$1]")
    .trim();

  if (!css) return [];
  try {
    const els = Array.from(page.doc.querySelectorAll(css));
    return els
      .slice(0, 50)
      .map((el) => (targetAttr ? el.getAttribute(targetAttr) || "" : (el.textContent || "").trim()))
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function runCustomExtraction(
  page: PageCheckInput,
  rules: CustomExtractionRule[] = []
): CustomExtractionResult[] {
  const results: CustomExtractionResult[] = [];
  for (const rule of rules) {
    if (!rule.name || !rule.selector) continue;
    let values: string[] = [];
    if (rule.type === "css") {
      try {
        const els = Array.from(page.doc.querySelectorAll(rule.selector));
        values = els
          .slice(0, 50)
          .map((el) => {
            if (rule.attribute && rule.attribute !== "text") {
              return (el.getAttribute(rule.attribute) || "").trim();
            }
            return (el.textContent || "").trim();
          })
          .filter(Boolean);
      } catch {
        values = [];
      }
    } else if (rule.type === "regex") {
      try {
        const re = new RegExp(rule.selector, "gi");
        const matches = page.html.matchAll(re);
        for (const m of matches) {
          values.push((m[1] ?? m[0] ?? "").trim());
          if (values.length >= 50) break;
        }
      } catch {
        values = [];
      }
    } else if (rule.type === "xpath") {
      values = runSimpleXpath(page, rule.selector);
    }
    results.push({ name: rule.name, values });
  }
  return results;
}

export function runCustomSearch(
  page: PageCheckInput,
  rules: CustomSearchRule[] = []
): CustomSearchResult[] {
  const results: CustomSearchResult[] = [];
  for (const rule of rules) {
    if (!rule.name || !rule.pattern) continue;
    let occurrences = 0;
    if (rule.isRegex) {
      try {
        const re = new RegExp(rule.pattern, "gi");
        const matches = page.html.match(re);
        occurrences = matches ? matches.length : 0;
      } catch {
        occurrences = 0;
      }
    } else {
      const needle = rule.pattern.toLowerCase();
      const hay = page.html.toLowerCase();
      let idx = 0;
      while ((idx = hay.indexOf(needle, idx)) !== -1) {
        occurrences++;
        idx += needle.length;
        if (occurrences >= 1000) break;
      }
    }
    const matched =
      rule.mode === "contains" ? occurrences > 0 : occurrences === 0;
    results.push({
      name: rule.name,
      mode: rule.mode,
      matched,
      occurrences,
    });
  }
  return results;
}
