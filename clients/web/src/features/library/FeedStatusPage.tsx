import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatDate, formatRelativeTime } from "../../lib/formatters";
import { FeedErrorNotice } from "./FeedErrorNotice";
import { plural } from "./ImportExportPage";
import { errorMessage, feedPath, type FeedPage, MutationStatus, refreshLibraryQueries, safeHTTPURL } from "./library";

type Feed = components["schemas"]["Feed"];

/** Matches the server's "quiet for 90 days" trivia count. */
const quietDays = 90;
const dayMilliseconds = 86_400_000;

type FeedHealth = "failed" | "unchecked" | "healthy";
const healthLabels: Record<FeedHealth, string> = { failed: "Refresh failed", unchecked: "Not checked yet", healthy: "Healthy" };
const healthOrder: Record<FeedHealth, number> = { failed: 0, unchecked: 1, healthy: 2 };

const filterOptions = [
  { value: "all", label: "All feeds" },
  { value: "attention", label: "Needs attention" },
  { value: "failed", label: "Refresh failed" },
  { value: "quiet", label: `Quiet for ${quietDays} days` },
  { value: "unchecked", label: "Not checked yet" },
] as const;
type Filter = (typeof filterOptions)[number]["value"];

type SortKey = "podcast" | "status" | "checked" | "newest" | "episodes";
type SortDirection = "ascending" | "descending";
interface Sort { key: SortKey; direction: SortDirection }
/** The first click on a column sorts the way people usually want it: names A–Z, problems first, newest dates and biggest counts first. */
const defaultDirections: Record<SortKey, SortDirection> = { podcast: "ascending", status: "ascending", checked: "descending", newest: "descending", episodes: "descending" };

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const numberFormat = new Intl.NumberFormat();

function feedHealth(feed: Feed): FeedHealth {
  if (feed.lastError) return "failed";
  if (!feed.lastChecked) return "unchecked";
  return "healthy";
}

const time = (value?: string) => (value ? Date.parse(value) : Number.NaN);

function isQuiet(feed: Feed, now: number): boolean {
  const published = time(feed.lastEpisodePublished);
  return Number.isFinite(published) && now - published > quietDays * dayMilliseconds;
}

/** The feed address without its scheme, which tells two feeds of one publisher apart. */
function feedAddress(feed: Feed): string {
  try {
    const url = new URL(feed.url);
    return `${url.host}${url.pathname === "/" ? "" : url.pathname}${url.search}`;
  } catch { return feed.url; }
}

/** Untitled feeds (never fetched) show their host, like Subscriptions does. */
function feedTitle(feed: Feed): string {
  if (feed.title) return feed.title;
  try { return new URL(feed.url).host; } catch { return feed.url; }
}

/** "Needs attention" hides feeds whose last refresh succeeded and that still publish. */
function matchesFilter(feed: Feed, filter: Filter, now: number): boolean {
  switch (filter) {
    case "all": return true;
    case "attention": return feedHealth(feed) !== "healthy" || isQuiet(feed, now);
    case "quiet": return isQuiet(feed, now);
    default: return feedHealth(feed) === filter;
  }
}

/** Case-insensitive match on the podcast title or the feed address; every word must appear. */
function matchesSearch(feed: Feed, term: string): boolean {
  if (!term) return true;
  const haystack = `${feed.title} ${feed.url}`.toLocaleLowerCase();
  return term.toLocaleLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

function compareFeeds(a: Feed, b: Feed, sort: Sort): number {
  const byName = nameCollator.compare(feedTitle(a), feedTitle(b)) || a.id - b.id;
  const sign = sort.direction === "ascending" ? 1 : -1;
  // Missing dates always sort last, whichever way the column is sorted.
  const byTime = (left?: string, right?: string) => {
    const l = time(left), r = time(right);
    if (Number.isNaN(l) || Number.isNaN(r)) return Number.isNaN(l) === Number.isNaN(r) ? 0 : Number.isNaN(l) ? 1 : -1;
    return sign * (l - r);
  };
  switch (sort.key) {
    case "podcast": return sign * byName;
    case "status": return sign * (healthOrder[feedHealth(a)] - healthOrder[feedHealth(b)]) || byName;
    case "checked": return byTime(a.lastChecked, b.lastChecked) || byName;
    case "newest": return byTime(a.lastEpisodePublished, b.lastEpisodePublished) || byName;
    case "episodes": return sign * (a.episodeCount - b.episodeCount) || byName;
  }
}

/** Per-feed refresh health as one sortable table, with client-side search and filters. */
export function FeedStatusPage() {
  const queryClient = useQueryClient();
  const feeds = useQuery({ queryKey: ["feeds"], queryFn: ({ signal }) => apiRequest<FeedPage>("/api/feeds", { signal }) });
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>({ key: "status", direction: "ascending" });
  const [status, setStatus] = useState("");
  const [refreshingId, setRefreshingId] = useState<number | null>(null);
  const now = Date.now();
  const items = useMemo(() => feeds.data?.items ?? [], [feeds.data]);
  const term = search.trim();
  const searched = useMemo(() => items.filter((feed) => matchesSearch(feed, term)), [items, term]);
  const counts = Object.fromEntries(filterOptions.map((option) => [option.value, searched.filter((feed) => matchesFilter(feed, option.value, now)).length])) as Record<Filter, number>;
  const visible = useMemo(() => searched.filter((feed) => matchesFilter(feed, filter, now)).sort((a, b) => compareFeeds(a, b, sort)), [searched, filter, sort, now]);

  function sortBy(key: SortKey) {
    setSort((current) => current.key === key
      ? { key, direction: current.direction === "ascending" ? "descending" : "ascending" }
      : { key, direction: defaultDirections[key] });
  }

  async function refreshFeed(feed: Feed) {
    setRefreshingId(feed.id);
    setStatus(`Refreshing ${feedTitle(feed)}…`);
    try {
      await apiRequest<{ refreshed: true }>(feedPath(feed.id, "/refresh"), { method: "POST" });
      await refreshLibraryQueries(queryClient);
      setStatus(`${feedTitle(feed)} refreshed.`);
    } catch (error) {
      await refreshLibraryQueries(queryClient);
      setStatus(errorMessage(error, `${feedTitle(feed)} could not be refreshed.`));
    } finally { setRefreshingId(null); }
  }

  return (
    <div className="library-content">
      <h1 className="visually-hidden" id="library-heading" tabIndex={-1}>Feed status</h1>
      <MutationStatus value={status} />
      {feeds.isPending && <section className="list-section" role="status">Loading feed status…</section>}
      {feeds.isError && <section className="list-section"><p role="alert">{errorMessage(feeds.error, "We couldn’t load your subscriptions.")}</p><Button onClick={() => void feeds.refetch()} type="button">Try again</Button></section>}
      {feeds.data && items.length === 0 && <section className="list-section"><p>No subscriptions yet. <Link to="/library">Add a podcast</Link> to see its feed status here.</p></section>}
      {items.length > 0 && (
        <>
          <div className="feed-status-toolbar">
            <form className="library-search" onSubmit={(event) => event.preventDefault()} role="search">
              <label className="visually-hidden" htmlFor="feed-status-search">Search feeds</label>
              <input autoComplete="off" id="feed-status-search" onChange={(event) => setSearch(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Escape") setSearch(""); }} placeholder="Search by podcast name or feed address" type="search" value={search} />
            </form>
            <div aria-label="Show" className="feed-status-filters" role="group">
              {filterOptions.map((option) => (
                <button aria-pressed={filter === option.value} className={`filter-chip filter-chip-${option.value}`} key={option.value} onClick={() => setFilter(option.value)} type="button">
                  {option.label}<span className="filter-chip-count">{numberFormat.format(counts[option.value])}</span>
                </button>
              ))}
            </div>
          </div>
          <p className="feed-status-summary" role="status">
            {visible.length === items.length ? plural(items.length, "feed") : `Showing ${numberFormat.format(visible.length)} of ${plural(items.length, "feed")}`}
          </p>
          {visible.length === 0
            ? <section className="list-section feed-status-empty"><p>{term ? `No feeds match “${term}”${filter === "all" ? "" : " with this filter"}.` : filter === "attention" ? "Every feed refreshed successfully and is still publishing." : "No feeds match this filter."}</p></section>
            : (
              <div className="feed-status-table-wrapper">
                <table aria-label="Feed status" className="feed-status-table">
                  <thead>
                    <tr>
                      <SortHeader className="col-podcast" label="Podcast" onSort={sortBy} sort={sort} sortKey="podcast" />
                      <SortHeader className="col-status" label="Status" onSort={sortBy} sort={sort} sortKey="status" />
                      <SortHeader className="col-checked" label="Last checked" onSort={sortBy} sort={sort} sortKey="checked" />
                      <th className="col-success" scope="col">Last success</th>
                      <SortHeader className="col-newest" label="Newest episode" onSort={sortBy} sort={sort} sortKey="newest" />
                      <SortHeader className="col-number col-episodes" label="Episodes" onSort={sortBy} sort={sort} sortKey="episodes" />
                      <th className="col-number col-speed" scope="col">Speed</th>
                      <th className="col-subscribed" scope="col">Subscribed</th>
                      <th className="col-action" scope="col"><span className="visually-hidden">Refresh</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((feed) => <FeedStatusRow feed={feed} key={feed.id} now={now} onRefresh={() => void refreshFeed(feed)} refreshing={refreshingId === feed.id} refreshDisabled={refreshingId !== null} />)}
                  </tbody>
                </table>
              </div>
            )}
        </>
      )}
    </div>
  );
}

function SortHeader({ className, label, onSort, sort, sortKey }: { className: string; label: string; onSort: (key: SortKey) => void; sort: Sort; sortKey: SortKey }) {
  const active = sort.key === sortKey;
  return (
    <th aria-sort={active ? sort.direction : undefined} className={className} scope="col">
      <button className={`sort-button${active ? " active" : ""}`} onClick={() => onSort(sortKey)} type="button">
        {label}
        <svg aria-hidden="true" className={`sort-indicator${active && sort.direction === "descending" ? " descending" : ""}`} viewBox="0 0 12 12"><path d="M3 7.5 6 4.5l3 3" /></svg>
      </button>
    </th>
  );
}

function FeedStatusRow({ feed, now, onRefresh, refreshing, refreshDisabled }: { feed: Feed; now: number; onRefresh: () => void; refreshing: boolean; refreshDisabled: boolean }) {
  const health = feedHealth(feed);
  const quiet = isQuiet(feed, now);
  const title = feedTitle(feed);
  const artwork = safeHTTPURL(feed.imageUrl);
  return (
    <Fragment>
      <tr className={`feed-status-row feed-status-${health}`}>
        <th className="col-podcast" scope="row">
          <Link className="feed-status-podcast" to={`/library/feeds/${feed.id}`}>
            {artwork ? <img alt="" loading="lazy" src={artwork} /> : <span aria-hidden="true" className="artwork-placeholder">⌁</span>}
            <span className="feed-status-name">
              <span className="feed-status-title">{title}</span>
              <span className="feed-status-host" title={feed.url}>{feedAddress(feed)}</span>
              {/* Shown instead of the Status column on phones; display: none keeps screen readers from reading both. */}
              <StatusPills className="feed-status-inline" health={health} quiet={quiet} />
            </span>
          </Link>
        </th>
        <td className="col-status"><StatusPills health={health} quiet={quiet} /></td>
        <td className="col-checked"><When fallback="Never" value={feed.lastChecked} /></td>
        <td className="col-success"><When fallback="Never" value={feed.lastSuccess} /></td>
        <td className="col-newest"><When fallback="No dated episodes" showDate value={feed.lastEpisodePublished} /></td>
        <td className="col-number col-episodes">{numberFormat.format(feed.episodeCount)}</td>
        <td className="col-number col-speed">{feed.playbackSpeed}×</td>
        <td className="col-subscribed">{formatDate(feed.createdAt)}</td>
        <td className="col-action">
          <button aria-label={`Refresh ${title}`} className={`icon-button refresh-button${refreshing ? " spinning" : ""}`} disabled={refreshDisabled} onClick={onRefresh} title="Refresh now" type="button">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 11.5a8 8 0 1 1-2.35-5.65M20 4.5v4h-4" /></svg>
          </button>
        </td>
      </tr>
      {feed.lastError && (
        <tr className="feed-status-error-row">
          <td colSpan={9}><FeedErrorNotice error={feed.lastError} /></td>
        </tr>
      )}
    </Fragment>
  );
}

function StatusPills({ health, quiet, className = "feed-status-badges" }: { health: FeedHealth; quiet: boolean; className?: string }) {
  return (
    <span className={className}>
      <span className={`status-pill status-pill-${health}`}><span aria-hidden="true" className="status-dot" />{healthLabels[health]}</span>
      {quiet && <span className="status-pill status-pill-quiet" title={`No new episode for ${quietDays} days`}>Quiet</span>}
    </span>
  );
}

/** A relative time with the full date as a tooltip, or the date with the relative time underneath. */
function When({ value, fallback, showDate = false }: { value?: string; fallback: string; showDate?: boolean }) {
  if (!value || Number.isNaN(Date.parse(value))) return <span className="feed-status-muted">{fallback}</span>;
  const relative = formatRelativeTime(value);
  const date = formatDate(value);
  if (showDate) return <time className="feed-status-when" dateTime={value}><span>{date}</span><small>{relative}</small></time>;
  return <time dateTime={value} title={`${date}, ${new Date(value).toLocaleTimeString()}`}>{relative}</time>;
}
