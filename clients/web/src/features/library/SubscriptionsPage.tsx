import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";

import { apiRequest } from "../../api/client";
import { formatDate } from "../../lib/formatters";
import { errorMessage, type FeedPage, MutationStatus, refreshLibraryQueries, safeHTTPURL, type SubscribeResult } from "./library";

export function SubscriptionsPage() {
  const queryClient = useQueryClient();
  const feeds = useQuery({ queryKey: ["feeds"], queryFn: () => apiRequest<FeedPage>("/api/feeds") });
  const [status, setStatus] = useState("");
  const [subscribing, setSubscribing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const items = feeds.data?.items ?? [];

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

  async function importOPML(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = fileInput.current?.files?.[0];
    if (!file) { setStatus("Choose an OPML file to import."); return; }
    setImporting(true);
    setStatus("Importing OPML…");
    const body = new FormData();
    body.append("opml", file);
    try {
      const result = await apiRequest<{ imported: number; skipped: number; failed: number }>("/api/library/import", { method: "POST", body });
      setStatus(`${result.imported} imported, ${result.skipped} skipped, ${result.failed} failed.`);
      form.reset();
      await refreshLibraryQueries(queryClient);
    } catch (error) {
      setStatus(errorMessage(error, "The OPML file couldn’t be imported."));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="library-content">
      <header className="library-heading"><div><p className="eyebrow">Subscriptions</p><h1 id="library-heading" tabIndex={-1}>Library</h1><p>Add podcasts and manage feed refreshes.</p></div>{items.length > 0 && <button className="control secondary-button" disabled={refreshing} onClick={() => void refreshAll()} type="button">Refresh all</button>}</header>
      <MutationStatus value={status} />
      <form className="list-section library-form" onSubmit={(event) => void subscribe(event)}>
        <label className="field" htmlFor="feed-url">Podcast feed URL<input id="feed-url" name="url" placeholder="https://example.com/feed.xml" required type="url" /></label>
        <button className="control button" disabled={subscribing} type="submit">Subscribe</button>
      </form>
      <section aria-labelledby="opml-heading" className="list-section opml-tools">
        <div><p className="eyebrow">Move subscriptions</p><h2 id="opml-heading">Import or export OPML</h2><p>Bring subscriptions from another podcast app or download a portable backup.</p></div>
        <form className="library-form" onSubmit={(event) => void importOPML(event)}><label className="field" htmlFor="opml-file">OPML file<input accept=".opml,.xml,text/x-opml,application/xml,text/xml" id="opml-file" name="opml" ref={fileInput} type="file" /></label><button className="control button" disabled={importing} type="submit">Import OPML</button></form>
        <a className="control secondary-button link-button" download href="/api/library/export.opml">Export OPML</a>
      </section>
      {feeds.isPending && <div className="list-section" role="status">Loading subscriptions…</div>}
      {feeds.isError && <div className="list-section"><p role="alert">We couldn’t load subscriptions.</p><button className="control button" onClick={() => void feeds.refetch()} type="button">Try again</button></div>}
      {feeds.data && (items.length === 0
        ? <div className="empty-state" role="status"><h2>No subscriptions yet</h2><p>Add a feed above or import an OPML file.</p></div>
        : <div className="feed-grid">{items.map((feed) => <Link className="feed-card" key={feed.id} to={`/library/feeds/${feed.id}`}>
          {safeHTTPURL(feed.imageUrl) ? <img alt="" loading="lazy" src={feed.imageUrl} /> : <span aria-hidden="true" className="artwork-placeholder">⌁</span>}
          <span><strong>{feed.title || feed.url}</strong><span className="secondary-text">{feed.episodeCount} episodes</span><span className="feed-dates">Last scan: {formatDate(feed.lastChecked)} · Latest episode: {formatDate(feed.lastEpisodePublished)}</span></span>
        </Link>)}</div>)}
    </div>
  );
}
