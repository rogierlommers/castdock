import { type QueryClient, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, type ReactNode } from "react";

import { APIClientError, apiRequest, type APIPath } from "../../api/client";
import type { components } from "../../api/generated";
import { trapTabKey } from "../../lib/focusTrap";
import { formatDate, formatDuration, formatRelativeTime } from "../../lib/formatters";
import { plural } from "../library/ImportExportPage";
import { errorMessage, safeHTTPURL } from "../library/library";

export type DirectoryPodcast = components["schemas"]["DirectoryPodcast"];
export type SavedPodcast = components["schemas"]["SavedPodcast"];
export type SavedPodcastList = components["schemas"]["SavedPodcastList"];
type DirectoryPreview = components["schemas"]["DirectoryPreview"];

/** What the details dialog shows before the show's own feed answers. */
export interface PodcastSummary {
  feedUrl: string;
  author: string;
  artworkUrl?: string;
  description: string;
  categories: string[];
  episodeCount?: number;
  lastUpdated?: string;
}

export const savedPodcastsKey = ["saved-podcasts"] as const;

/**
 * Puts a show on the server's saved-for-later list. Nothing is fetched or subscribed; the server
 * keeps the text and artwork sent here so the list can be shown without the directory.
 */
export function savePodcastForLater(podcast: Pick<DirectoryPodcast, "feedUrl" | "title" | "author" | "artworkUrl" | "description">): Promise<SavedPodcast> {
  const body: components["schemas"]["SavePodcast"] = {
    feedUrl: podcast.feedUrl, title: podcast.title, author: podcast.author, description: podcast.description,
    ...(podcast.artworkUrl ? { artworkUrl: podcast.artworkUrl } : {}),
  };
  return apiRequest<SavedPodcast>("/api/saved-podcasts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

/** Takes a show off the saved list. An entry that is already gone (removed or subscribed elsewhere) counts as removed. */
export async function removeSavedPodcast(id: number): Promise<void> {
  try {
    await apiRequest<void>(`/api/saved-podcasts/${id}` as APIPath, { method: "DELETE" });
  } catch (error) {
    if (error instanceof APIClientError && error.code === "saved_podcast_not_found") return;
    throw error;
  }
}

/** Directory answers carry each show's saved and subscribed state, so they go stale with the list. */
export function refreshSavedState(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: savedPodcastsKey });
  void queryClient.invalidateQueries({ queryKey: ["discover-search"] });
  void queryClient.invalidateQueries({ queryKey: ["discover-trending"] });
}

export function factsLine(episodeCount: number | undefined, lastUpdated: string | undefined) {
  const facts = [
    episodeCount ? plural(episodeCount, "episode") : "",
    lastUpdated ? `latest ${formatRelativeTime(lastUpdated)}` : "",
  ].filter(Boolean).join(" · ");
  return facts.charAt(0).toUpperCase() + facts.slice(1);
}

export function hostOf(url: string) {
  try { return new URL(url).host || url; } catch { return url; }
}

export function BookmarkIcon({ filled }: { filled: boolean }) {
  return <svg aria-hidden="true" fill={filled ? "currentColor" : "none"} focusable="false" height="14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="14"><path d="M6 4h12a1 1 0 0 1 1 1v15l-7-4.5L5 20V5a1 1 0 0 1 1-1z" /></svg>;
}

/**
 * The Save for later toggle. Its name stays the same in both states and `aria-pressed` carries the
 * state; on a tile only the bookmark shows, in the dialog the caption too.
 */
export function SaveToggle({ title, saved, busy, labeled = false, onToggle }: { title: string; saved: boolean; busy: boolean; labeled?: boolean; onToggle: () => void }) {
  return (
    <button aria-disabled={busy} aria-label={`Save for later: ${title}`} aria-pressed={saved} className={`discover-save${labeled ? " discover-save-labeled" : ""}`} onClick={() => { if (!busy) onToggle(); }} title={labeled ? undefined : saved ? "Saved for later" : "Save for later"} type="button">
      <BookmarkIcon filled={saved} />
      {labeled && "Save for later"}
    </button>
  );
}

/** Show details in a modal: the summary we already have at once, then the show's own feed. */
export function PodcastDialog({ podcast, title, actions, onClose }: { podcast: PodcastSummary; title: string; actions: ReactNode; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const preview = useQuery({
    queryKey: ["discover-preview", podcast.feedUrl],
    queryFn: ({ signal }) => apiRequest<DirectoryPreview>(`/api/discover/preview?${new URLSearchParams({ url: podcast.feedUrl }).toString()}` as "/api/discover/preview", { signal }),
    staleTime: 60 * 60_000,
  });

  // Subscribing replaces the focused Subscribe button with a label. Focus would fall to the page
  // behind the dialog, so it moves to the close button, which is always there.
  useEffect(() => {
    if (!dialogRef.current?.contains(document.activeElement)) closeRef.current?.focus();
  }, [actions]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
      if (event.key === "Tab") trapTabKey(event, dialog);
    };
    document.addEventListener("keydown", keydown);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", keydown); document.body.style.overflow = overflow; };
  }, [onClose]);

  const artwork = safeHTTPURL(podcast.artworkUrl);
  const site = safeHTTPURL(preview.data?.siteUrl);
  const description = preview.data?.description || podcast.description;
  const facts = factsLine(preview.data?.episodeCount || podcast.episodeCount, preview.data?.lastPublished ?? podcast.lastUpdated);
  return (
    <div className="discover-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div aria-labelledby={headingId} aria-modal="true" className="discover-dialog" ref={dialogRef} role="dialog">
        <button aria-label="Close details" autoFocus className="discover-dialog-close" onClick={onClose} ref={closeRef} type="button">
          <svg aria-hidden="true" fill="none" focusable="false" height="18" stroke="currentColor" strokeLinecap="round" strokeWidth="2" viewBox="0 0 24 24" width="18"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
        <header className="discover-dialog-header">
          {artwork ? <img alt="" referrerPolicy="no-referrer" src={artwork} /> : <span aria-hidden="true" className="artwork-placeholder">⌁</span>}
          <div className="discover-dialog-heading">
            <h2 id={headingId}>{title}</h2>
            {podcast.author && <p className="secondary-text">{podcast.author}</p>}
            {facts && <p className="secondary-text discover-dialog-facts">{facts}</p>}
            <div className="discover-dialog-actions">{actions}</div>
          </div>
        </header>
        {podcast.categories.length > 0 && <ul aria-label="Categories" className="discover-dialog-categories">{podcast.categories.slice(0, 4).map((category) => <li className="discover-category" key={category}>{category}</li>)}</ul>}
        <div aria-busy={preview.isFetching} className="discover-dialog-body">
          {description
            ? <p className="discover-dialog-description">{description}</p>
            : preview.data && <p className="secondary-text">This show has no description.</p>}
          {preview.isPending && <p className="secondary-text" role="status">Loading show details…</p>}
          {preview.isError && <p className="discover-details-error" role="alert">{errorMessage(preview.error, "The show’s details couldn’t be loaded.")} <button className="link-like" onClick={() => void preview.refetch()} type="button">Try again</button></p>}
          {preview.data && <>
            {site && <p className="discover-dialog-site"><a href={site} rel="noopener noreferrer" target="_blank">Visit website</a></p>}
            {preview.data.latestEpisodes.length > 0 && <section aria-labelledby={`${headingId}-episodes`} className="discover-dialog-episodes">
              <h3 id={`${headingId}-episodes`}>Recent episodes</h3>
              <ul className="discover-episodes">
                {preview.data.latestEpisodes.map((episode, index) => (
                  <li key={`${index}-${episode.title}`}>
                    <span className="discover-episode-title">{episode.title}</span>
                    <span className="secondary-text">{[episode.publishedAt ? formatDate(episode.publishedAt) : "", episode.durationSeconds ? formatDuration(episode.durationSeconds) : ""].filter(Boolean).join(" · ")}</span>
                  </li>
                ))}
              </ul>
            </section>}
          </>}
        </div>
      </div>
    </div>
  );
}
