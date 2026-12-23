import {
  measureTitlePixelWidth,
  measureDescriptionPixelWidth,
  TITLE_MAX_PX,
  TITLE_MIN_PX,
  DESCRIPTION_MAX_PX,
  DESCRIPTION_MIN_PX,
} from "./pixelWidth.js";
import type { PageCheckInput, SfIssue } from "./types.js";

export interface TitlesMetaSummary {
  title: string | null;
  titlePx: number;
  description: string | null;
  descriptionPx: number;
  metaKeywords: string | null;
  h1s: string[];
  h2s: string[];
  issues: SfIssue[];
}

export function runTitlesMetaChecks(page: PageCheckInput): TitlesMetaSummary {
  const { doc } = page;
  const issues: SfIssue[] = [];

  // 1. Page Titles
  const titleEls = Array.from(doc.querySelectorAll("title"));
  const titleText = (titleEls[0]?.textContent || "").trim() || null;
  const titlePx = measureTitlePixelWidth(titleText);

  if (titleEls.length > 1) {
    issues.push({
      id: "title-multiple",
      category: "Page Titles",
      status: "fail",
      label: "Multiple Title Tags",
      detail: `Found ${titleEls.length} <title> elements; expected exactly 1.`,
      value: String(titleEls.length),
    });
  }

  if (!titleText) {
    issues.push({
      id: "missing-title-tag",
      category: "Page Titles",
      status: "fail",
      label: "Missing Page Title",
      detail: "No <title> tag or empty <title> found.",
    });
  } else {
    if (titleText.length > 60) {
      issues.push({
        id: "title-over-60-chars",
        category: "Page Titles",
        status: "warn",
        label: "Title Over 60 Characters",
        detail: `Title is ${titleText.length} characters (recommended <= 60).`,
        value: String(titleText.length),
      });
    } else if (titleText.length < 30) {
      issues.push({
        id: "title-below-30-chars",
        category: "Page Titles",
        status: "warn",
        label: "Title Below 30 Characters",
        detail: `Title is ${titleText.length} characters (recommended >= 30).`,
        value: String(titleText.length),
      });
    }

    if (titlePx > TITLE_MAX_PX) {
      issues.push({
        id: "title-over-561-px",
        category: "Page Titles",
        status: "warn",
        label: "Title Over 561 Pixels",
        detail: `Estimated title width is ${titlePx}px (limit ${TITLE_MAX_PX}px).`,
        value: `${titlePx}px`,
      });
    } else if (titlePx < TITLE_MIN_PX) {
      issues.push({
        id: "title-below-200-px",
        category: "Page Titles",
        status: "info",
        label: "Title Below 200 Pixels",
        detail: `Estimated title width is ${titlePx}px (recommended >= ${TITLE_MIN_PX}px).`,
        value: `${titlePx}px`,
      });
    }
  }

  // 2. Meta Description
  const descEls = Array.from(doc.querySelectorAll('meta[name="description" i]'));
  const descText = (descEls[0]?.getAttribute("content") || "").trim() || null;
  const descriptionPx = measureDescriptionPixelWidth(descText);

  if (descEls.length > 1) {
    issues.push({
      id: "meta-description-multiple",
      category: "Meta Description",
      status: "warn",
      label: "Multiple Meta Descriptions",
      detail: `Found ${descEls.length} meta description tags; expected 1.`,
      value: String(descEls.length),
    });
  }

  if (!descText) {
    issues.push({
      id: "missing-meta-description",
      category: "Meta Description",
      status: "warn",
      label: "Missing Meta Description",
      detail: "No <meta name='description'> tag found.",
    });
  } else {
    if (descText.length > 155) {
      issues.push({
        id: "meta-description-over-155-chars",
        category: "Meta Description",
        status: "info",
        label: "Meta Description Over 155 Characters",
        detail: `Meta description is ${descText.length} characters (recommended <= 155).`,
        value: String(descText.length),
      });
    } else if (descText.length < 70) {
      issues.push({
        id: "meta-description-below-70-chars",
        category: "Meta Description",
        status: "info",
        label: "Meta Description Below 70 Characters",
        detail: `Meta description is ${descText.length} characters (recommended >= 70).`,
        value: String(descText.length),
      });
    }

    if (descriptionPx > DESCRIPTION_MAX_PX) {
      issues.push({
        id: "meta-description-over-985-px",
        category: "Meta Description",
        status: "info",
        label: "Meta Description Over 985 Pixels",
        detail: `Estimated description width is ${descriptionPx}px (limit ${DESCRIPTION_MAX_PX}px).`,
        value: `${descriptionPx}px`,
      });
    } else if (descriptionPx < DESCRIPTION_MIN_PX) {
      issues.push({
        id: "meta-description-below-400-px",
        category: "Meta Description",
        status: "info",
        label: "Meta Description Below 400 Pixels",
        detail: `Estimated description width is ${descriptionPx}px (recommended >= ${DESCRIPTION_MIN_PX}px).`,
        value: `${descriptionPx}px`,
      });
    }
  }

  // 3. Meta Keywords (Informational)
  const kwEls = Array.from(doc.querySelectorAll('meta[name="keywords" i]'));
  const metaKeywords = (kwEls[0]?.getAttribute("content") || "").trim() || null;
  if (kwEls.length === 0 || !metaKeywords) {
    issues.push({
      id: "meta-keywords-missing",
      category: "Meta Keywords",
      status: "info",
      label: "Missing Meta Keywords (Informational)",
      detail: "No <meta name='keywords'> tag present (ignored by Google).",
    });
  }
  if (kwEls.length > 1) {
    issues.push({
      id: "meta-keywords-multiple",
      category: "Meta Keywords",
      status: "info",
      label: "Multiple Meta Keywords Tags",
      detail: `Found ${kwEls.length} <meta name='keywords'> tags.`,
      value: String(kwEls.length),
    });
  }

  // 4. H1
  const rawH1Els = Array.from(doc.querySelectorAll("h1"));
  const h1s = rawH1Els
    .map((el) => (el.textContent || "").trim())
    .filter(Boolean);

  if (rawH1Els.length === 0) {
    issues.push({
      id: "h1-missing",
      category: "H1",
      status: "fail",
      label: "Missing H1 Heading",
      detail: "No <h1> tag found on page.",
    });
  } else if (h1s.length === 0) {
    issues.push({
      id: "h1-empty",
      category: "H1",
      status: "fail",
      label: "Empty H1 Heading",
      detail: `Found ${rawH1Els.length} empty <h1> tag(s) with no text content.`,
    });
  } else {
    if (rawH1Els.length > 1) {
      issues.push({
        id: "h1-multiple",
        category: "H1",
        status: "warn",
        label: "Multiple H1 Tags",
        detail: `Found ${rawH1Els.length} H1 tags; expected 1.`,
        value: h1s.join(" | "),
      });
    }
    if (h1s[0].length > 70) {
      issues.push({
        id: "h1-over-70-chars",
        category: "H1",
        status: "info",
        label: "H1 Over 70 Characters",
        detail: `Primary H1 is ${h1s[0].length} characters (recommended <= 70).`,
        value: String(h1s[0].length),
      });
    }
    if (titleText && titleText.toLowerCase() === h1s[0].toLowerCase()) {
      issues.push({
        id: "title-same-as-h1",
        category: "Page Titles",
        status: "info",
        label: "Title Same as H1",
        detail: "<title> and primary <h1> are identical.",
        value: h1s[0],
      });
    }
  }

  // 5. H2 & Heading Order
  const h2s = Array.from(doc.querySelectorAll("h2"))
    .map((el) => (el.textContent || "").trim())
    .filter(Boolean);

  if (h2s.length === 0) {
    issues.push({
      id: "headings",
      category: "H2",
      status: "warn",
      label: "Missing H2 Subheadings",
      detail: "No <h2> tags found on page.",
    });
  } else {
    if (h2s.length > 1) {
      issues.push({
        id: "h2-multiple",
        category: "H2",
        status: "info",
        label: "Multiple H2 Tags",
        detail: `${h2s.length} H2 subheadings present.`,
        value: String(h2s.length),
      });
    }
    const longH2s = h2s.filter((h) => h.length > 70);
    if (longH2s.length > 0) {
      issues.push({
        id: "h2-over-70-chars",
        category: "H2",
        status: "info",
        label: "H2 Over 70 Characters",
        detail: `${longH2s.length} H2 heading(s) exceed 70 characters.`,
        value: longH2s[0],
      });
    }
  }

  // Non-sequential heading order across H1-H6
  const allHeadings = Array.from(doc.querySelectorAll("h1, h2, h3, h4, h5, h6"));
  let prevLevel = 0;
  let skippedMsg: string | null = null;
  for (const h of allHeadings) {
    const lvl = parseInt(h.tagName.slice(1), 10);
    if (prevLevel > 0 && lvl - prevLevel > 1) {
      skippedMsg = `H${prevLevel} jumped to H${lvl}`;
      break;
    }
    prevLevel = lvl;
  }
  if (skippedMsg) {
    issues.push({
      id: "non-sequential-headings",
      category: "H2",
      status: "warn",
      label: "Non-Sequential Heading Order",
      detail: `Heading hierarchy skips a level (${skippedMsg}).`,
      value: skippedMsg,
    });
  }

  return {
    title: titleText,
    titlePx,
    description: descText,
    descriptionPx,
    metaKeywords,
    h1s,
    h2s,
    issues,
  };
}
