import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link } from "react-router";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatDate } from "../../lib/formatters";
import { errorMessage, type FeedPage, MutationStatus, refreshLibraryQueries, safeHTTPURL, type SubscribeResult } from "./library";

type OPMLImport = components["schemas"]["OPMLImport"];
type OPMLImportStatus = components["schemas"]["OPMLImportStatus"];

const importQueryKey = ["library-import"] as const;
const importPollMilliseconds = 1000;
const importFeedsRefreshMilliseconds = 3000;
const dismissedImportStorageKey = "castdock.dismissedImportId";

function readDismissedImport() {
  try { return window.localStorage.getItem(dismissedImportStorageKey) ?? ""; } catch { return ""; }
}

function storeDismissedImport(id: string) {
  try { window.localStorage.setItem(dismissedImportStorageKey, id); } catch { /* Dismissal still applies for this page. */ }
}

export function SubscriptionsPage() {
  const queryClient = useQueryClient();
  const feeds = useQuery({ queryKey: ["feeds"], queryFn: ({ signal }) => apiRequest<FeedPage>("/api/feeds", { signal }) });
  const importStatus = useQuery({
    queryKey: importQueryKey,
    queryFn: ({ signal }) => apiRequest<OPMLImportStatus>("/api/library/import", { signal }),
    refetchInterval: (query) => query.state.data?.job?.state === "running" ? importPollMilliseconds : false,
  });
  const job = importStatus.data?.job;
  const importRunning = job?.state === "running";
  const [dismissedImport, setDismissedImport] = useState(readDismissedImport);
  const observedImportState = useRef<{ id: string; state: OPMLImport["state"] } | undefined>(undefined);
  const [status, setStatus] = useState("");
  const [subscribing, setSubscribing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const items = feeds.data?.items ?? [];

  const feedsRefreshedAt = useRef({ processed: -1, at: 0 });
  useEffect(() => {
    if (job?.state !== "running") return;
    const last = feedsRefreshedAt.current;
    if (job.processed === last.processed || Date.now() - last.at < importFeedsRefreshMilliseconds) return;
    feedsRefreshedAt.current = { processed: job.processed, at: Date.now() };
    void queryClient.invalidateQueries({ queryKey: ["feeds"] });
  }, [job, queryClient]);

  useEffect(() => {
    const previous = observedImportState.current;
    observedImportState.current = job ? { id: job.id, state: job.state } : undefined;
    if (job && previous?.id === job.id && previous.state === "running" && job.state !== "running") void refreshLibraryQueries(queryClient);
  }, [job, queryClient]);

  function dismissImport(id: string) {
    storeDismissedImport(id);
    setDismissedImport(id);
  }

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

  async function importOPML(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportMessage(`Uploading ${file.name}…`);
    const body = new FormData();
    body.append("opml", file);
    try {
      const accepted = await apiRequest<OPMLImport>("/api/library/import", { method: "POST", body });
      setImportMessage("");
      queryClient.setQueryData<OPMLImportStatus>(importQueryKey, { job: accepted });
      await refreshLibraryQueries(queryClient);
    } catch (error) {
      setImportMessage(errorMessage(error, "The OPML file couldn’t be imported."));
    } finally {
      input.value = "";
      setImporting(false);
    }
  }

  return (
    <div className="library-content">
      <header className="library-heading"><div><p className="eyebrow">Subscriptions</p><h1 id="library-heading" tabIndex={-1}>Library</h1><p>Add podcasts and manage feed refreshes.</p></div>{items.length > 0 && <button className="control secondary-button" disabled={refreshing} onClick={() => void refreshAll()} type="button">Refresh all</button>}</header>
      <MutationStatus value={status} />
      <form className="list-section library-form" onSubmit={(event) => void subscribe(event)}>
        <label className="field" htmlFor="feed-url">Podcast feed URL<input id="feed-url" name="url" placeholder="https://example.com/feed.xml" required type="url" /></label>
        <Button disabled={subscribing} type="submit">Subscribe</Button>
      </form>
      <section aria-labelledby="opml-heading" className="list-section opml-tools">
        <div><p className="eyebrow">Move subscriptions</p><h2 id="opml-heading">Switch apps or back up</h2><p>Podcast apps use OPML files to move subscriptions between each other.</p></div>
        <div className="opml-actions">
          <section aria-labelledby="opml-import-heading" className="opml-action">
            <h3 id="opml-import-heading">Import from another app</h3>
            <p className="secondary-text">Choose an OPML file exported from your previous podcast app. Podcasts you already follow are skipped.</p>
            <label className="visually-hidden" htmlFor="opml-file">OPML file</label>
            <input accept=".opml,.xml,text/x-opml,application/xml,text/xml" className="visually-hidden" disabled={importing || importRunning} id="opml-file" onChange={(event) => void importOPML(event)} ref={fileInput} tabIndex={-1} type="file" />
            <Button disabled={importing || importRunning} onClick={() => fileInput.current?.click()} type="button">{importing ? "Uploading…" : importRunning ? "Import in progress…" : "Choose OPML file…"}</Button>
            <MutationStatus value={importMessage} />
            {job && (importRunning || job.id !== dismissedImport) && <ImportProgress job={job} onDismiss={() => dismissImport(job.id)} />}
          </section>
          <section aria-labelledby="opml-export-heading" className="opml-action">
            <h3 id="opml-export-heading">Back up your subscriptions</h3>
            <p className="secondary-text">Download every subscription as an OPML file to keep as a backup or open in another app.</p>
            <a className="control secondary-button link-button" download href="/api/library/export.opml">Download OPML</a>
          </section>
        </div>
      </section>
      {feeds.isPending && <div className="list-section" role="status">Loading subscriptions…</div>}
      {feeds.isError && <div className="list-section"><p role="alert">We couldn’t load subscriptions.</p><Button onClick={() => void feeds.refetch()} type="button">Try again</Button></div>}
      {feeds.data && (items.length === 0
        ? <div className="empty-state" role="status"><h2>No subscriptions yet</h2><p>Add a feed above or import an OPML file.</p></div>
        : <div className="feed-grid">{items.map((feed) => <FeedCard feed={feed} importRunning={importRunning} key={feed.id} />)}</div>)}
    </div>
  );
}

function ImportProgress({ job, onDismiss }: { job: OPMLImport; onDismiss: () => void }) {
  if (job.state === "running") {
    return (
      <div className="import-progress" role="status">
        <p><strong>Importing subscriptions</strong> <span className="secondary-text">{job.processed} of {job.total} feeds processed</span></p>
        <progress aria-label="OPML import progress" max={Math.max(job.total, 1)} value={job.processed} />
        <p className="secondary-text">You can keep using CastDock. Podcasts below fill in as they’re fetched.</p>
      </div>
    );
  }
  const omitted = job.failuresOmitted;
  return (
    <div className="import-progress" role="status">
      <p><strong>{job.state === "canceled" ? "Import stopped before it finished" : "Import finished"}</strong></p>
      <ul className="import-summary">
        <li>{plural(job.imported, "new subscription")}{job.imported > 0 && ` (${job.refreshed} loaded)`}</li>
        <li>{job.skipped} already in your library</li>
        {job.failed > 0 && <li className="form-error">{job.failed} failed</li>}
        {job.canceled > 0 && <li>{job.canceled} not fetched yet; they load on the next scheduled refresh</li>}
      </ul>
      {job.failures.length > 0 && <details>
        <summary>Show failed feeds</summary>
        <ul className="import-failures">{job.failures.map((failure, index) => <li key={`${index}-${failure.url}`}><span className="import-failure-url">{failure.url}</span><span className="secondary-text">{failure.message}</span></li>)}</ul>
        {omitted > 0 && <p className="secondary-text">…and {omitted} more.</p>}
      </details>}
      <div><button className="control secondary-button" onClick={onDismiss} type="button">Dismiss</button></div>
    </div>
  );
}

type Feed = FeedPage["items"][number];

function FeedCard({ feed, importRunning }: { feed: Feed; importRunning: boolean }) {
  const fetched = Boolean(feed.lastSuccess);
  const title = feed.title || (fetched ? feed.url : feedHost(feed.url));
  return (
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
  );
}

function feedHost(url: string) {
  try { return new URL(url).host || url; } catch { return url; }
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
