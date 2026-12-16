import { Navigate, NavLink, Route, Routes } from "react-router";

import { DiscoverPage } from "./DiscoverPage";
import { FeedPage } from "./FeedPage";
import { FeedStatusPage } from "./FeedStatusPage";
import { ImportExportPage } from "./ImportExportPage";
import { RecentPage } from "./RecentPage";
import { StatisticsPage } from "./StatisticsPage";
import { SubscriptionsPage } from "./SubscriptionsPage";

const links = [
  { to: "/library", label: "Subscriptions", end: true },
  { to: "/library/discover", label: "Discover", end: false },
  { to: "/library/recent", label: "Recent Published", end: false },
  { to: "/library/feed-status", label: "Feed status", end: false },
  { to: "/library/statistics", label: "Statistics", end: false },
  { to: "/library/import-export", label: "Import/export", end: false },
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
        <Route path="discover" element={<DiscoverPage />} />
        <Route path="recent" element={<RecentPage />} />
        {/* Archive was folded into Subscriptions search; keep old links working. */}
        <Route path="archive" element={<Navigate replace to="/library" />} />
        <Route path="feed-status" element={<FeedStatusPage />} />
        <Route path="statistics" element={<StatisticsPage />} />
        <Route path="import-export" element={<ImportExportPage />} />
        <Route path="*" element={<section className="list-section"><h1 id="library-heading" tabIndex={-1}>Library page not found</h1><p>The requested Library page isn’t available.</p></section>} />
      </Routes>
    </div>
  );
}
