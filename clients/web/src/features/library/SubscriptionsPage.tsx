import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import { Link, useLocation, useSearchParams } from "react-router";

import { apiRequest } from "../../api/client";
import { ActionIcon } from "../../components/ActionIcon";
import { Button } from "../../components/Control";
import { formatDate } from "../../lib/formatters";
import { usePlayer } from "../../player/PlayerProvider";
import { plural } from "./ImportExportPage";
import { type EpisodePage, errorMessage, type FeedPage, LibraryEpisodeList, MutationStatus, Pagination, refreshLibraryQueries, removeSubscription, safeHTTPURL, type SubscribeResult, usePageParameter } from "./library";
import { useOPMLImport } from "./opmlImport";

const searchDebounceMilliseconds = 250;
const minimumEpisodeSearchLength = 2;
const sortStorageKey = "castdock.librarySort";

const feedSortOptions = [
  { value: "name", label: "Podcast name" },
  { value: "latest-episode", label: "Newest episode" },
  { value: "added", label: "Recently added" },
] as const;
type FeedSort = (typeof feedSortOptions)[number]["value"];

function storedFeedSort(): FeedSort {
  try {
    const value = window.localStorage.getItem(sortStorageKey);
    return feedSortOptions.find((option) => option.value === value)?.value ?? "name";
  } catch { return "name"; }
}

function storeFeedSort(value: FeedSort) {
  try { window.localStorage.setItem(sortStorageKey, value); } catch { /* The choice still applies for this visit. */ }
}

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Orders subscriptions for display only; the server's list order stays alphabetical. Ties fall back to the podcast name. */
function sortFeeds(feeds: Feed[], sort: FeedSort): Feed[] {
  const byName = (a: Feed, b: Feed) => nameCollator.compare(feedTitle(a), feedTitle(b)) || a.id - b.id;
  const time = (value?: string) => (value ? Date.parse(value) || 0 : 0);
  const compare = sort === "latest-episode"
    ? (a: Feed, b: Feed) => time(b.lastEpisodePublished) - time(a.lastEpisodePublished) || byName(a, b)
    : sort === "added"
      ? (a: Feed, b: Feed) => time(b.createdAt) - time(a.createdAt) || b.id - a.id
      : byName;
  return [...feeds].sort(compare);
}

export function SubscriptionsPage() {
  const queryClient = useQueryClient();
  const feeds = useQuery({ queryKey: ["feeds"], queryFn: ({ signal }) => apiRequest<FeedPage>("/api/feeds", { signal }) });
  const { job, running: importRunning } = useOPMLImport();
  const location = useLocation();
  const [status, setStatus] = useState(() => locationStatus(location.state));
  const [subscribing, setSubscribing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const items = feeds.data?.items ?? [];
  const [sort, setSort] = useState<FeedSort>(storedFeedSort);
  const sortedItems = useMemo(() => sortFeeds(items, sort), [items, sort]);

  const [searchParams, setSearchParams] = useSearchParams();
  const query = searchParams.get("q") ?? "";
  const term = query.trim();
  const [draft, setDraft] = useState(query);
  // The query this input last wrote to the URL. React Router commits that write as a transition, so it can land
  // after the user has typed more; only a query from elsewhere (Back, a link) may replace what is in the input.
  const writtenQuery = useRef(query);
  useEffect(() => {
    if (query === writtenQuery.current) return;
    writtenQuery.current = query;
    setDraft(query);
  }, [query]);
  const draftQuery = draft.trim() ? draft : "";
  useEffect(() => {
    if (draftQuery === query) return;
    const timer = window.setTimeout(() => {
      writtenQuery.current = draftQuery;
      // A new search starts again at the first page of episode matches.
      setSearchParams(draftQuery ? { q: draftQuery } : {}, { replace: true });
    }, searchDebounceMilliseconds);
    return () => window.clearTimeout(timer);
  }, [draftQuery, query, setSearchParams]);

  async function subscribe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const url = String(new FormData(form).get("url") ?? "").trim();
    setSubscribing(true);
    setStatus("Subscribing…");
    try {
      const result = await apiRequest<SubscribeResult>("/api/feeds", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
      if (result.outcome === "existing") setStatus(`${result.feed.title || result.feed.url} is already in your library.`);
      else if (result.outcome === "created_with_refresh_error") setStatus(result.refreshError ?? "Subscribed, but the first refresh failed.");
      else setStatus(`Subscribed to ${result.feed.title || result.feed.url}.`);
      form.reset();
      await refreshLibraryQueries(queryClient);
    } catch (error) {
      setStatus(errorMessage(error, "The subscription could not be added."));
    } finally {
      setSubscribing(false);
    }
  }

  async function refreshAll() {
    setRefreshing(true);
    setStatus("Starting library refresh…");
    try {
      const result = await apiRequest<{ started: boolean }>("/api/feeds/refresh", { method: "POST" });
      setStatus(result.started ? "Library refresh started in the background." : "A library refresh is already in progress.");
      await refreshLibraryQueries(queryClient);
    } catch (error) {
      setStatus(errorMessage(error, "The library refresh couldn’t be started."));
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="library-content">
      <header className="library-heading"><div><p className="eyebrow">Subscriptions</p><h1 id="library-heading" tabIndex={-1}>Library</h1><p>Add podcasts and manage feed refreshes.</p></div>{items.length > 0 && <button className="control secondary-button" disabled={refreshing} onClick={() => void refreshAll()} type="button">Refresh all</button>}</header>
      <MutationStatus value={status} />
      {importRunning && job && <p className="import-banner" role="status"><span><strong>Importing subscriptions</strong> <span className="secondary-text">{job.processed} of {job.total} feeds processed</span></span><Link to="/library/import-export">View progress</Link></p>}
      <form className="list-section library-form" onSubmit={(event) => void subscribe(event)}>
        <label className="field" htmlFor="feed-url">Podcast feed URL<input id="feed-url" name="url" placeholder="https://example.com/feed.xml" required type="url" /></label>
        <Button disabled={subscribing} type="submit">Subscribe</Button>
      </form>
      {feeds.isPending && <div className="list-section" role="status">Loading subscriptions…</div>}
      {feeds.isError && <div className="list-section"><p role="alert">We couldn’t load subscriptions.</p><Button onClick={() => void feeds.refetch()} type="button">Try again</Button></div>}
      {feeds.data && (items.length === 0
        ? <div className="empty-state" role="status"><h2>No subscriptions yet</h2><p>Add a feed above or <Link to="/library/import-export">import an OPML file</Link>.</p></div>
        : <>
          <div className="library-toolbar">
            <form className="library-search" onSubmit={(event) => event.preventDefault()} role="search">
              <label className="visually-hidden" htmlFor="library-search">Search subscriptions and episodes</label>
              <input autoComplete="off" id="library-search" onChange={(event) => setDraft(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Escape") setDraft(""); }} placeholder="Search podcasts, episode titles and show notes" type="search" value={draft} />
            </form>
            {!term && (
              <label className="library-sort" htmlFor="library-sort">
                <span>Sort by</span>
                <select id="library-sort" onChange={(event) => { const value = event.currentTarget.value as FeedSort; setSort(value); storeFeedSort(value); }} value={sort}>
                  {feedSortOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            )}
          </div>
          {term
            ? <SearchResults feeds={items} importRunning={importRunning} setStatus={setStatus} term={term} />
            : <div className="feed-grid">{sortedItems.map((feed) => <FeedCard feed={feed} importRunning={importRunning} key={feed.id} setStatus={setStatus} />)}</div>}
        </>)}
    </div>
  );
}

function SearchResults({ term, feeds, importRunning, setStatus }: { term: string; feeds: Feed[]; importRunning: boolean; setStatus: Dispatch<SetStateAction<string>> }) {
  const page = usePageParameter();
  const needle = term.toLocaleLowerCase();
  const matchingFeeds = feeds.filter((feed) => (feed.title || feed.url).toLocaleLowerCase().includes(needle));
  const searchEpisodes = term.length >= minimumEpisodeSearchLength;
  const episodes = useQuery({
    queryKey: ["episode-search", term, page],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ q: term, page: String(page) });
      return apiRequest<EpisodePage>(`/api/episodes/search?${params.toString()}` as "/api/episodes/search", { signal });
    },
    enabled: searchEpisodes,
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <section aria-labelledby="subscription-results-heading" className="list-section search-results">
        <h2 id="subscription-results-heading">Subscriptions <span className="secondary-text">{matchingFeeds.length}</span></h2>
        {matchingFeeds.length > 0
          ? <div className="feed-grid">{matchingFeeds.map((feed) => <FeedCard feed={feed} importRunning={importRunning} key={feed.id} setStatus={setStatus} />)}</div>
          : <p className="secondary-text">No subscriptions match “{term}”.</p>}
      </section>
      <section aria-busy={episodes.isFetching} aria-labelledby="episode-results-heading" className="list-section search-results">
        <h2 id="episode-results-heading">Episodes</h2>
        {!searchEpisodes && <p className="secondary-text">Type at least {minimumEpisodeSearchLength} characters to search episodes.</p>}
        {searchEpisodes && episodes.isPending && <p role="status">Searching episodes…</p>}
        {searchEpisodes && episodes.isError && <><p role="alert">{errorMessage(episodes.error, "We couldn’t search episodes.")}</p><Button onClick={() => void episodes.refetch()} type="button">Try again</Button></>}
        {searchEpisodes && episodes.data && <>
          <LibraryEpisodeList emptyDetail="Try another word from the episode title or show notes." emptyTitle={`No episodes match “${term}”`} episodes={episodes.data.items} setStatus={setStatus} />
          <Pagination basePath="/library" hasNext={episodes.data.hasNext} hasPrevious={episodes.data.hasPrevious} page={page} query={term} />
        </>}
      </section>
    </>
  );
}

type Feed = FeedPage["items"][number];

function FeedCard({ feed, importRunning, setStatus }: { feed: Feed; importRunning: boolean; setStatus: Dispatch<SetStateAction<string>> }) {
  const queryClient = useQueryClient();
  const player = usePlayer();
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const confirmTextId = useId();
  const fetched = Boolean(feed.lastSuccess);
  const title = feedTitle(feed);

  useEffect(() => {
    if (confirming || !restoreFocus.current) return;
    restoreFocus.current = false;
    deleteButton.current?.focus();
  }, [confirming]);

  function cancel() {
    restoreFocus.current = true;
    setConfirming(false);
  }

  async function unsubscribe() {
    setRemoving(true);
    setStatus(`Unsubscribing from ${title}…`);
    try {
      await removeSubscription(feed.id, queryClient, player);
    } catch (error) {
      setRemoving(false);
      setStatus(errorMessage(error, "The subscription could not be removed."));
      return;
    }
    // Drop the tile at once; the refresh below confirms the server's list.
    queryClient.setQueryData<FeedPage>(["feeds"], (page) => page && { ...page, items: page.items.filter((item) => item.id !== feed.id) });
    setStatus(`Unsubscribed from ${title}.`);
    // The focused tile is gone, so keep keyboard users anchored on the page.
    document.getElementById("library-heading")?.focus();
    try { await refreshLibraryQueries(queryClient); }
    catch { /* The deletion is authoritative while queries retry later. */ }
  }

  if (confirming) {
    return (
      <div aria-labelledby={confirmTextId} className="feed-card feed-card-confirm" onKeyDown={(event) => { if (event.key === "Escape" && !removing) cancel(); }} role="group">
        <p id={confirmTextId}><strong>Unsubscribe from {title}?</strong> <span className="secondary-text">Its episodes, playback progress, and chapters are deleted. This can’t be undone.</span></p>
        <div className="episode-actions">
          <Button className="danger-button" disabled={removing} onClick={() => void unsubscribe()} type="button">Yes, unsubscribe</Button>
          <Button autoFocus className="secondary-button" disabled={removing} onClick={cancel} type="button">Cancel</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="feed-tile">
      <Link className={`feed-card${fetched ? "" : " pending"}`} to={`/library/feeds/${feed.id}`}>
        {safeHTTPURL(feed.imageUrl) ? <img alt="" loading="lazy" src={feed.imageUrl} /> : <span aria-hidden="true" className="artwork-placeholder">⌁</span>}
        <span className="feed-card-text">
          <strong className="feed-card-title">{title}</strong>
          {fetched
            ? <>
              <span className="secondary-text">{plural(feed.episodeCount, "episode")}</span>
              <span className="feed-dates">Last scan: {formatDate(feed.lastChecked)} · Latest episode: {formatDate(feed.lastEpisodePublished)}</span>
            </>
            : <>
              {!feed.title && <span className="feed-card-url">{feed.url}</span>}
              {feed.lastError
                ? <span className="feed-card-state form-error">First fetch failed</span>
                : <span className="feed-card-state secondary-text">{importRunning ? "Fetching…" : "Waiting for first refresh"}</span>}
            </>}
        </span>
      </Link>
      <button aria-label={`Unsubscribe from ${title}`} className="feed-card-delete" onClick={() => setConfirming(true)} ref={deleteButton} title="Unsubscribe" type="button">
        <ActionIcon name="delete" />
      </button>
    </div>
  );
}

function feedTitle(feed: Feed) {
  return feed.title || (feed.lastSuccess ? feed.url : feedHost(feed.url));
}

function feedHost(url: string) {
  try { return new URL(url).host || url; } catch { return url; }
}

/** Reads a status message handed over by navigation, such as after unsubscribing. */
function locationStatus(state: unknown): string {
  if (typeof state !== "object" || state === null || !("status" in state)) return "";
  return typeof state.status === "string" ? state.status : "";
}
