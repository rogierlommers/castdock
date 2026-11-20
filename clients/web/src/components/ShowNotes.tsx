import DOMPurify from "dompurify";
import { useMemo } from "react";

export function ShowNotes({ html, fallback }: { html?: string; fallback: string }) {
  const clean = useMemo(() => sanitizeShowNotes(html ?? ""), [html]);
  if (clean === "") return <p className="secondary-text">{fallback || "No show notes available."}</p>;
  return <div className="show-notes" dangerouslySetInnerHTML={{ __html: clean }} />;
}

export function sanitizeShowNotes(html: string): string {
  const clean = DOMPurify.sanitize(html, {
    FORBID_TAGS: ["img", "script", "style", "iframe", "object", "embed", "form"],
    FORBID_ATTR: ["style"],
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
  });
  const document = new DOMParser().parseFromString(clean, "text/html");
  for (const link of document.querySelectorAll("a")) {
    const href = link.getAttribute("href");
    if (!href || !/^https?:\/\//i.test(href)) {
      link.removeAttribute("href");
      link.removeAttribute("target");
      link.removeAttribute("rel");
    } else {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
  }
  return document.body.innerHTML.trim();
}
