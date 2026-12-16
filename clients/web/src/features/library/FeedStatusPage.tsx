import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatDate, formatRelativeTime } from "../../lib/formatters";
import { FeedErrorNotice } from "./FeedErrorNotice";
import { plural } from "./ImportExportPage";
import { errorMessage, feedPath, type FeedPage, MutationStatus, refreshLibraryQueries } from "./library";

type Feed = components["schemas"]["Feed"];

/** Matches the server's "quiet for 90 days" trivia count. */
const quietDays = 90;
const dayMilliseconds = 86_400_000;

type FeedHealth = "failed" | "unchecked" | "healthy";
const filterOptions = [
  { value: "all", label: "All feeds" },
  { value: "attention", label: "Needs attention" },
  { value: "failed", label: "Refresh failed" },
  { value: "quiet", label: `Quiet for ${quietDays} days` },
  { value: "unchecked", label: "Not checked yet" },
] as const;
type Filter = (typeof filterOptions)[number]["value"];

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const healthOrder: Record<FeedHealth, number> = { failed: 0, unchecked: 1, healthy: 2 };

function feedHealth(feed: Feed): FeedHealth {
  if (feed.lastError) return "failed";
  if (!feed.lastChecked) return "unchecked";
  return "healthy";
}

function isQuiet(feed: Feed, now: number): boolean {
  if (!feed.lastEpisodePublished) return false;
  const published = Date.parse(feed.lastEpisodePublished);
  return Number.isFinite(published) && now - published > quietDays * dayMilliseconds;
}

const feedTitle = (feed: Feed) => feed.title || feed.url;

/** "Needs attention" hides feeds whose last refresh succeeded and that still publish. */
function matchesFilter(feed: Feed, filter: Filter, now: number): boolean {
  switch (filter) {
    case "all": return true;
    case "attention": return feedHealth(feed) !== "healthy" || isQuiet(feed, now);
    case "quiet": return isQuiet(feed, now);
    default: return feedHealth(feed) === filter;
  }
}

/** Per-feed refresh health: failing feeds first, with their error and a retry. */
export function FeedStatusPage() {
  const queryClient = useQueryClient();
  const feeds = useQuery({ queryKey: ["feeds"], queryFn: ({ signal }) => apiRequest<FeedPage>("/api/feeds", { signal }) });
  const [filter, setFilter] = useState<Filter>("all");
  const [status, setStatus] = useState("");
  const [refreshingId, setRefreshingId] = useState<number | null>(null);
  const now = Date.now();
  const items = feeds.data?.items;
  const sorted = useMemo(() => [...(items ?? [])].sort((a, b) => healthOrder[feedHealth(a)] - healthOrder[feedHealth(b)] || nameCollator.compare(feedTitle(a), feedTitle(b)) || a.id - b.id), [items]);
  const counts = {
    failed: sorted.filter((feed) => feedHealth(feed) === "failed").length,
    unchecked: sorted.filter((feed) => feedHealth(feed) === "unchecked").length,
    quiet: sorted.filter((feed) => isQuiet(feed, now)).length,
  };
  const visible = sorted.filter((feed) => matchesFilter(feed, filter, now));

  async function refreshFeed(feed: Feed) {
    setRefreshingId(feed.id);
    setStatus(`Refreshing ${feedTitle(feed)}…`);
    try {
      await apiRequest<{ refreshed: true }>(feedPath(feed.id, "/refresh"), { method: "POST" });
      await refreshLibraryQueries(queryClient);
      setStatus(`${feedTitle(feed)} refreshed.`);
    } catch (error) {
      setStatus(errorMessage(error, `${feedTitle(feed)} could not be refreshed.`));
    } finally { setRefreshingId(null); }
  }

  return (
    <div className="library-content">
      <h1 className="visually-hidden" id="library-heading" tabIndex={-1}>Feed status</h1>
      <MutationStatus value={status} />
      {feeds.isPending && <section className="list-section" role="status">Loading feed status…</section>}
      {feeds.isError && <section className="list-section"><p role="alert">{errorMessage(feeds.error, "We couldn’t load your subscriptions.")}</p><Button onClick={() => void feeds.refetch()} type="button">Try again</Button></section>}
      {feeds.data && sorted.length === 0 && <section className="list-section"><p>No subscriptions yet. <Link to="/library">Add a podcast</Link> to see its feed status here.</p></section>}
      {sorted.length > 0 && (
        <>
          <div className="feed-status-toolbar">
            <p className="feed-status-summary" role="status">
              {plural(sorted.length, "feed")} · {counts.failed} failing · {counts.quiet} quiet for {quietDays} days{counts.unchecked > 0 && ` · ${counts.unchecked} not checked yet`}
            </p>
            <label className="library-sort" htmlFor="feed-status-filter">
              <span>Show</span>
              <select id="feed-status-filter" onChange={(event) => setFilter(event.target.value as Filter)} value={filter}>
                {filterOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
          </div>
          {visible.length === 0
            ? <section className="list-section"><p>{filter === "attention" ? "Every feed refreshed successfully and is still publishing." : "No feeds match this filter."}</p></section>
            : <ul aria-label="Feed status" className="feed-status-list">{visible.map((feed) => <FeedStatusCard feed={feed} key={feed.id} now={now} onRefresh={() => void refreshFeed(feed)} refreshing={refreshingId === feed.id} refreshDisabled={refreshingId !== null} />)}</ul>}
        </>
      )}
    </div>
  );
}

function FeedStatusCard({ feed, now, onRefresh, refreshing, refreshDisabled }: { feed: Feed; now: number; onRefresh: () => void; refreshing: boolean; refreshDisabled: boolean }) {
  const health = feedHealth(feed);
  const quiet = isQuiet(feed, now);
  const rows: Array<readonly [string, string]> = [
    ["Last checked", when(feed.lastChecked, "Never")],
    ["Last successful refresh", when(feed.lastSuccess, "Never")],
    ["Newest episode", when(feed.lastEpisodePublished, "No dated episodes")],
    ["Episodes", feed.episodeCount.toLocaleString()],
    ["Playback speed", `${feed.playbackSpeed}×`],
    ["Subscribed", formatDate(feed.createdAt)],
  ];
  const label = refreshing ? "Refreshing…" : "Refresh now";
  // Only a failing feed gets the accent button; elsewhere it matches "Refresh all".
  const refreshButton = feed.lastError
    ? <Button disabled={refreshDisabled} onClick={onRefresh} type="button">{label}</Button>
    : <button className="control secondary-button" disabled={refreshDisabled} onClick={onRefresh} type="button">{label}</button>;
  return (
    <li className={`list-section feed-status-card feed-status-${health}`}>
      <div className="feed-status-heading">
        <h2><Link to={`/library/feeds/${feed.id}`}>{feedTitle(feed)}</Link></h2>
        <span className="feed-status-badges">
          <span className={`status-pill status-pill-${health}`}>{health === "failed" ? "Refresh failed" : health === "unchecked" ? "Not checked yet" : "Healthy"}</span>
          {quiet && <span className="status-pill status-pill-quiet">Quiet</span>}
        </span>
      </div>
      <p className="feed-status-url secondary-text">{feed.url}</p>
      <dl className="fact-list">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {feed.lastError ? <FeedErrorNotice error={feed.lastError}>{refreshButton}</FeedErrorNotice> : <div className="feed-status-actions">{refreshButton}</div>}
    </li>
  );
}

function when(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  return `${formatDate(value)} (${formatRelativeTime(value)})`;
}
