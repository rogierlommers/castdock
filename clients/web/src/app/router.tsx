import type { ReactNode } from "react";
import { Link } from "react-router";

export interface Destination {
  label: string;
  path: string;
}

export const destinations: readonly Destination[] = [
  { label: "Listen", path: "/" },
  { label: "Library", path: "/library" },
  { label: "Play History", path: "/history" },
  { label: "System", path: "/system" },
] as const;

export interface RoutePresentation {
  headingId: string;
  title: string;
}

export function routePresentation(pathname: string): RoutePresentation {
  if (pathname === "/") return { headingId: "listen-heading", title: "Listen" };
  if (pathname === "/library" || pathname.startsWith("/library/")) {
    return { headingId: "library-heading", title: "Library" };
  }
  if (pathname === "/history") return { headingId: "history-heading", title: "Play History" };
  if (pathname === "/system") return { headingId: "system-heading", title: "System" };
  return { headingId: "not-found-heading", title: "Page not found" };
}

export function RoutePlaceholder({ children, headingId, title }: RoutePresentation & { children: ReactNode }) {
  return (
    <section className="list-section route-section" aria-labelledby={headingId}>
      <div>
        <p className="eyebrow">CastDock</p>
        <h1 id={headingId} tabIndex={-1}>{title}</h1>
      </div>
      <div className="empty-state" role="status">{children}</div>
    </section>
  );
}

export function NotFoundPage() {
  return (
    <section className="list-section route-section" aria-labelledby="not-found-heading">
      <div>
        <p className="eyebrow">CastDock</p>
        <h1 id="not-found-heading" tabIndex={-1}>Page not found</h1>
      </div>
      <p>The requested page isn’t available.</p>
      <Link className="control button link-button" to="/">Return to Listen</Link>
    </section>
  );
}
