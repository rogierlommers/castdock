import { NavLink, Route, Routes } from "react-router";

import { ArchivePage } from "./ArchivePage";
import { FeedPage } from "./FeedPage";
import { RecentPage } from "./RecentPage";
import { SubscriptionsPage } from "./SubscriptionsPage";

const links = [
  { to: "/library", label: "Subscriptions", end: true },
  { to: "/library/recent", label: "Recent Published", end: false },
  { to: "/library/archive", label: "Archive", end: false },
] as const;

export function LibraryRoutes() {
  return (
    <div className="library-page">
      <nav aria-label="Library" className="library-nav">
        {links.map((link) => <NavLink className={({ isActive }) => `library-nav-link${isActive ? " active" : ""}`} end={link.end} key={link.to} to={link.to}>{link.label}</NavLink>)}
      </nav>
      <Routes>
        <Route index element={<SubscriptionsPage />} />
        <Route path="feeds/:id" element={<FeedPage />} />
        <Route path="recent" element={<RecentPage />} />
        <Route path="archive" element={<ArchivePage />} />
        <Route path="*" element={<section className="list-section"><h1 id="library-heading" tabIndex={-1}>Library page not found</h1><p>The requested Library page isn’t available.</p></section>} />
      </Routes>
    </div>
  );
}
