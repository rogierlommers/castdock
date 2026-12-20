import DOMPurify from "dompurify";
import { useMemo } from "react";

export function ShowNotes({ html, fallback }: { html?: string; fallback: string }) {
  const clean = useMemo(() => sanitizeShowNotes(html ?? ""), [html]);
  if (clean === "") return <p className="secondary-text">{fallback || "No show notes available."}</p>;
  return <div className="show-notes" dangerouslySetInnerHTML={{ __html: clean }} />;
}

// Text formatting only. Anything that loads a resource or plays by itself (images, audio, video,
// SVG, picture sources) is left out, as are class and id, which would let stored markup pick up
// the app's own styles. The server sanitizes during ingestion; this list stands on its own because
// persisted markup is never trusted.
const ALLOWED_TAGS = [
  "a", "abbr", "b", "blockquote", "br", "caption", "cite", "code", "dd", "del", "details", "div", "dl", "dt",
  "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "ins", "kbd", "li", "mark", "ol", "p", "pre", "q", "s",
  "samp", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead",
  "time", "tr", "u", "ul", "var",
];
const ALLOWED_ATTR = ["href", "title", "colspan", "rowspan", "start", "datetime"];

export function sanitizeShowNotes(html: string): string {
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    // DOMPurify holds every attribute value to the URI pattern unless the attribute is listed here.
    ADD_URI_SAFE_ATTR: ["colspan", "rowspan", "start", "datetime"],
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
  });
  const document = new DOMParser().parseFromString(clean, "text/html");
  for (const link of document.querySelectorAll("a")) {
    const href = link.getAttribute("href");
    if (!href || !/^https?:\/\//i.test(href)) {
      link.removeAttribute("href");
    } else {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
  }
  return document.body.innerHTML.trim();
}
