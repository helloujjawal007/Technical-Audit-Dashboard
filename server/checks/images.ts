import type { PageCheckInput, SfIssue } from "./types.js";

export interface ImageDetail {
  src: string;
  alt: string;
  width: string;
  height: string;
  loading: string;
  isModernFormat: boolean;
  sizeBytes?: number;
  status?: number;
}

export interface ImagesSummary {
  images: ImageDetail[];
  backgroundImages: string[];
  issues: SfIssue[];
}

export function runImageChecks(page: PageCheckInput): ImagesSummary {
  const { doc } = page;
  const issues: SfIssue[] = [];
  const imgEls = Array.from(doc.querySelectorAll("img"));

  const images: ImageDetail[] = [];
  const missingAlt: string[] = [];
  const altOver100: string[] = [];
  const missingDimensions: string[] = [];
  const missingLazy: string[] = [];
  const nonModern: string[] = [];

  imgEls.forEach((el, idx) => {
    const src = (el.getAttribute("src") || el.getAttribute("data-src") || "").trim();
    const alt = el.getAttribute("alt") ?? "";
    const width = el.getAttribute("width") || "";
    const height = el.getAttribute("height") || "";
    const loading = (el.getAttribute("loading") || "").toLowerCase();

    const cleanSrcPath = src.split("?")[0].toLowerCase();
    const isModernFormat = /\.(webp|avif|svg)$/i.test(cleanSrcPath) || src.startsWith("data:image/svg");

    images.push({ src, alt, width, height, loading, isModernFormat });

    if (!el.hasAttribute("alt") || (src && alt.trim().length === 0 && el.getAttribute("alt") === null)) {
      if (src) missingAlt.push(src);
    }
    if (alt.length > 100) {
      altOver100.push(src || alt.slice(0, 40));
    }
    if (!width || !height) {
      if (src) missingDimensions.push(src);
    }
    if (idx > 0 && loading !== "lazy" && src && !src.startsWith("data:")) {
      missingLazy.push(src);
    }
    if (src && /\.(jpe?g|png|gif|bmp)$/i.test(cleanSrcPath)) {
      nonModern.push(src);
    }
  });

  if (missingAlt.length > 0) {
    issues.push({
      id: "img-alt",
      category: "Images",
      status: "warn",
      label: "Images Missing Alt Text",
      detail: `${missingAlt.length} image(s) missing alt attribute.`,
      value: missingAlt.slice(0, 5).join(", "),
    });
  }
  if (altOver100.length > 0) {
    issues.push({
      id: "img-alt-over-100",
      category: "Images",
      status: "info",
      label: "Image Alt Text Over 100 Characters",
      detail: `${altOver100.length} image(s) have alt text over 100 characters.`,
      value: altOver100.slice(0, 5).join(", "),
    });
  }
  if (missingDimensions.length > 0) {
    issues.push({
      id: "cls-image-dimensions",
      category: "Images",
      status: "warn",
      label: "Images Missing Size Attributes (CLS Risk)",
      detail: `${missingDimensions.length} image(s) lack explicit width/height attributes.`,
      value: missingDimensions.slice(0, 5).join(", "),
    });
  }
  if (missingLazy.length > 0) {
    issues.push({
      id: "img-missing-lazy",
      category: "Images",
      status: "info",
      label: "Images Missing Lazy-Loading Hint",
      detail: `${missingLazy.length} below-the-fold image(s) lack loading="lazy".`,
      value: missingLazy.slice(0, 5).join(", "),
    });
  }
  if (nonModern.length > 0) {
    issues.push({
      id: "img-non-modern-format",
      category: "Images",
      status: "info",
      label: "Non-Modern Image Format",
      detail: `${nonModern.length} image(s) use JPEG/PNG/GIF instead of WebP/AVIF.`,
      value: nonModern.slice(0, 5).join(", "),
    });
  }

  // Background images (informational)
  const bgImages: string[] = [];
  for (const el of Array.from(doc.querySelectorAll("[style]"))) {
    const style = el.getAttribute("style") || "";
    const match = style.match(/background-image\s*:\s*url\((['"]?)([^'")]+)\1\)/i);
    if (match?.[2]) bgImages.push(match[2].trim());
  }
  if (bgImages.length > 0) {
    issues.push({
      id: "img-background",
      category: "Images",
      status: "info",
      label: "CSS Background Images (Informational)",
      detail: `${bgImages.length} inline CSS background-image URL(s) detected.`,
      value: bgImages.slice(0, 5).join(", "),
    });
  }

  return { images, backgroundImages: bgImages, issues };
}
