import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";

import { apiRequest } from "../../api/client";
import { Button } from "../../components/Control";
import { formatDate, formatRelativeTime } from "../../lib/formatters";
import { errorMessage, MutationStatus, safeHTTPURL, subscribeToFeed } from "../library/library";
import { hostOf, PodcastDialog, refreshSavedState, removeSavedPodcast, savedPodcastsKey, type SavedPodcast, type SavedPodcastList } from "./shared";

/**
 * The saved-for-later list: shows found in the directory that are not subscribed yet. The list
 * lives on the server, so it is the same in every client, and a show leaves it when it is
 * subscribed to or removed.
 */
export function SavedPage() {
  const saved = useQuery({ queryKey: savedPodcastsKey, queryFn: ({ signal }) => apiRequest<SavedPodcastList>("/api/saved-podcasts", { signal }) });
  const [status, setStatus] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const items = saved.data?.items ?? [];
  return (
    <>
      <MutationStatus value={status} />
      <section aria-busy={saved.isFetching} aria-labelledby="saved-heading" className="list-section search-results">
        <h2 id="saved-heading" ref={heading} tabIndex={-1}>Saved for later {saved.data && <span className="secondary-text" aria-live="polite">{items.length}</span>}</h2>
        {saved.isPending && <p role="status">Loading your saved podcasts…</p>}
        {saved.isError && <><p role="alert">{errorMessage(saved.error, "We couldn’t load your saved podcasts.")}</p><Button onClick={() => void saved.refetch()} type="button">Try again</Button></>}
        {saved.data && (items.length === 0
          ? <div className="empty-state" role="status"><h3>Nothing saved yet</h3><p>Use the bookmark on a show in the <Link to="/discover">directory</Link> to keep it here until you decide to subscribe.</p></div>
          // A tile leaves the list together with the button that had focus, so the heading takes it.
          : <ul className="discover-grid">{items.map((podcast) => <SavedTile key={podcast.id} onLeft={() => heading.current?.focus()} podcast={podcast} setStatus={setStatus} />)}</ul>)}
      </section>
    </>
  );
}

function SavedTile({ podcast, setStatus, onLeft }: { podcast: SavedPodcast; setStatus: (value: string) => void; onLeft: () => void }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const artwork = safeHTTPURL(podcast.artworkUrl);
  const title = podcast.title || hostOf(podcast.feedUrl);

  function leaveList() {
    queryClient.setQueryData<SavedPodcastList>(savedPodcastsKey, (list) => list && { items: list.items.filter((item) => item.id !== podcast.id) });
    refreshSavedState(queryClient);
    onLeft();
  }

  async function subscribe() {
    setBusy(true);
    setStatus(`Subscribing to ${title}…`);
    try {
      // The server takes a show off the list when it is subscribed to.
      const { message } = await subscribeToFeed(podcast.feedUrl, queryClient);
      setStatus(message);
      leaveList();
    } catch (error) {
      setStatus(errorMessage(error, `${title} couldn’t be added.`));
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await removeSavedPodcast(podcast.id);
      setStatus(`Removed ${title} from Saved for later.`);
      leaveList();
    } catch (error) {
      setStatus(errorMessage(error, `${title} couldn’t be removed.`));
      setBusy(false);
    }
  }

  function close() {
    setOpen(false);
    queueMicrotask(() => detailsButton.current?.focus());
  }

  const subscribeControl = (
    <button aria-label={`Subscribe to ${title}`} className="discover-subscribe" disabled={busy} onClick={() => void subscribe()} type="button">
      <svg aria-hidden="true" fill="none" focusable="false" height="14" stroke="currentColor" strokeLinecap="round" strokeWidth="2.2" viewBox="0 0 24 24" width="14"><path d="M12 5v14M5 12h14" /></svg>
      Subscribe
    </button>
  );
  const removeControl = <button aria-label={`Remove ${title} from Saved for later`} className="discover-remove" disabled={busy} onClick={() => void remove()} type="button">Remove</button>;
  return (
    <li className="discover-tile">
      <div className="discover-tile-main">
        {artwork ? <img alt="" loading="lazy" referrerPolicy="no-referrer" src={artwork} /> : <span aria-hidden="true" className="artwork-placeholder">⌁</span>}
        <div className="discover-tile-text">
          <h3 className="discover-tile-title">{title}</h3>
          {podcast.author && <p className="discover-tile-author">{podcast.author}</p>}
          <p className="discover-tile-facts" title={`Saved ${formatDate(podcast.savedAt)}`}>Saved {formatRelativeTime(podcast.savedAt)}</p>
        </div>
      </div>
      {podcast.description && <p className="discover-tile-description">{podcast.description}</p>}
      <div className="discover-tile-footer">
        <button aria-haspopup="dialog" aria-label={`Show details for ${title}`} className="discover-details-toggle" onClick={() => setOpen(true)} ref={detailsButton} type="button">
          Details
          <svg aria-hidden="true" fill="none" focusable="false" height="14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="14"><path d="m9 6 6 6-6 6" /></svg>
        </button>
        {removeControl}
        {subscribeControl}
      </div>
      {open && createPortal(<PodcastDialog actions={<>{subscribeControl}{removeControl}</>} onClose={close} podcast={{ ...podcast, categories: [] }} title={title} />, document.body)}
    </li>
  );
}
