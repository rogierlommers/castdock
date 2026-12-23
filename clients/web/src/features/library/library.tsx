import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";

import { coordinateAuthoritativeRefresh } from "../../api/authoritativeRefresh";
import { APIClientError, apiRequest, markEpisodePlayed, type APIPath } from "../../api/client";
import type { components } from "../../api/generated";
import { EpisodeRow, type EpisodeAction } from "../../components/EpisodeRow";
import { type Episode, usePlayer } from "../../player/PlayerProvider";

export type FeedPage = components["schemas"]["FeedPage"];
export type FeedDetail = components["schemas"]["FeedDetail"];
export type EpisodePage = components["schemas"]["EpisodePage"];
export type SubscribeResult = components["schemas"]["SubscribeFeedResult"];

export const feedPath = (id: number, suffix = "") => `/api/feeds/${id}${suffix}` as APIPath;
export const episodePath = (id: number, suffix: string) => `/api/episodes/${id}/${suffix}` as APIPath;

/**
 * Deletes a subscription on the server, then stops a loaded episode of it (its
 * rows are gone, so it can no longer save progress) and drops its cached page.
 * Rejects without side effects when the server refuses.
 */
export async function removeSubscription(feedId: number, queryClient: QueryClient, player: Pick<ReturnType<typeof usePlayer>, "episode" | "stop">) {
  await apiRequest<void>(feedPath(feedId), { method: "DELETE" });
  if (player.episode?.feedId === feedId) player.stop();
  queryClient.removeQueries({ queryKey: ["feed", feedId] });
}

/**
 * Subscribes to a feed URL, refreshes the library queries, and returns the
 * status line to show. Rejects with the server's error when it refuses.
 */
export async function subscribeToFeed(url: string, queryClient: QueryClient): Promise<{ result: SubscribeResult; message: string }> {
  const result = await apiRequest<SubscribeResult>("/api/feeds", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
  const name = result.feed.title || result.feed.url;
  const message = result.outcome === "existing"
    ? `${name} is already in your library.`
    : result.outcome === "created_with_refresh_error"
      ? result.refreshError ?? "Subscribed, but the first refresh failed."
      : `Subscribed to ${name}.`;
  // Subscribing takes the show off the saved-for-later list on the server.
  void queryClient.invalidateQueries({ queryKey: ["saved-podcasts"] });
  try { await refreshLibraryQueries(queryClient); }
  catch { /* The subscription is stored; queries retry later. */ }
  return { result, message };
}

export function errorMessage(error: unknown, fallback: string) {
  return error instanceof APIClientError ? error.message : fallback;
}

export async function refreshLibraryQueries(queryClient: QueryClient, episodeId?: number) {
  return coordinateAuthoritativeRefresh(queryClient, () => refreshLibraryQueriesRaw(queryClient, episodeId));
}

async function refreshLibraryQueriesRaw(queryClient: QueryClient, episodeId?: number) {
  const keys: (readonly unknown[])[] = [["feeds"], ["feed"], ["recent"], ["episode-search"], ["history"], ["home"]];
  if (episodeId !== undefined) keys.push(["episode", episodeId]);
  await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey, refetchType: "none" })));
  await Promise.all(keys.map((queryKey) => queryClient.refetchQueries({ queryKey, type: "active" }, { cancelRefetch: true })));
}

export function usePageParameter() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const rawPage = searchParams.get("page");
  const parsed = rawPage === null ? 1 : Number(rawPage);
  const valid = Number.isSafeInteger(parsed) && parsed > 0;
  const page = valid ? parsed : 1;

  useEffect(() => {
    if (valid) return;
    const cleaned = new URLSearchParams(searchParams);
    cleaned.set("page", "1");
    void navigate(`${location.pathname}?${cleaned.toString()}`, { replace: true });
  }, [location.pathname, navigate, searchParams, valid]);

  return page;
}

export function safeHTTPURL(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function Pagination({ basePath, page, hasPrevious, hasNext, query }: { basePath: string; page: number; hasPrevious: boolean; hasNext: boolean; query?: string }) {
  if (!hasPrevious && !hasNext) return null;
  const href = (nextPage: number) => {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    params.set("page", String(nextPage));
    return `${basePath}?${params.toString()}`;
  };
  return (
    <nav aria-label="Episode pages" className="pagination">
      {hasPrevious ? <Link className="control secondary-button link-button" to={href(page - 1)}>Newer</Link> : <span />}
      <span>Page {page}</span>
      {hasNext ? <Link className="control secondary-button link-button" to={href(page + 1)}>Older</Link> : <span />}
    </nav>
  );
}

export function LibraryEpisodeList({
  episodes,
  emptyTitle,
  emptyDetail,
  setStatus,
  episodeSupplement,
  incompleteLabel,
}: {
  episodes: Episode[];
  emptyTitle: string;
  emptyDetail: string;
  setStatus: Dispatch<SetStateAction<string>>;
  episodeSupplement?: (episode: Episode) => ReactNode;
  incompleteLabel?: string;
}) {
  const queryClient = useQueryClient();
  const player = usePlayer();
  // The player reports its own outcome and shows the reason; a rejection makes the banner honest too.
  const markLoadedEpisodePlayed = async () => {
    if (!(await player.markPlayed())) throw new Error("The loaded episode was not marked as played.");
  };
  const [pendingEpisodeIds, setPendingEpisodeIds] = useState<Set<number>>(() => new Set());
  const pendingEpisodeIdsRef = useRef(new Set<number>());
  const latestMutation = useRef(0);

  async function mutate(label: string, episode: Episode, operation: () => Promise<void>, refreshAfter = true) {
    if (pendingEpisodeIdsRef.current.has(episode.id)) return;
    pendingEpisodeIdsRef.current.add(episode.id);
    setPendingEpisodeIds((current) => new Set(current).add(episode.id));
    const mutationToken = ++latestMutation.current;
    setStatus(`${label}…`);
    try {
      await operation();
      if (latestMutation.current === mutationToken) setStatus(`${label} completed.`);
    } catch (error) {
      if (latestMutation.current === mutationToken) setStatus(errorMessage(error, `${label} couldn’t be completed.`));
    } finally {
      try { if (refreshAfter) await refreshLibraryQueries(queryClient, episode.id); }
      finally {
        pendingEpisodeIdsRef.current.delete(episode.id);
        setPendingEpisodeIds((current) => {
          const next = new Set(current);
          next.delete(episode.id);
          return next;
        });
      }
    }
  }

  function actions(episode: Episode): EpisodeAction[] {
    const pending = pendingEpisodeIds.has(episode.id);
    const result: EpisodeAction[] = [
      { label: "Play", icon: "play", prominent: true, onAction: () => void player.loadEpisode(episode.id, true) },
    ];
    if (episode.state === "queued") {
      result.push({ label: "Remove from Up Next", shortLabel: "Remove", icon: "removeFromQueue", disabled: pending, onAction: () => void mutate("Remove from Up Next", episode, () => apiRequest<void>(episodePath(episode.id, "archive"), { method: "POST" })) });
    } else {
      result.push({ label: "Add to Up Next", shortLabel: "Up Next", icon: "addToQueue", disabled: pending, onAction: () => void mutate("Add to Up Next", episode, () => apiRequest<void>(episodePath(episode.id, "queue"), { method: "POST" })) });
    }
    if (episode.state === "inbox") {
      result.push({ label: "Archive", icon: "archive", disabled: pending, onAction: () => void mutate("Archive", episode, () => apiRequest<void>(episodePath(episode.id, "archive"), { method: "POST" })) });
    }
    if (!episode.completed) {
      result.push({
        label: "Mark as played",
        shortLabel: "Played",
        icon: "played",
        disabled: pending,
        onAction: () => {
          if (player.episode?.id === episode.id) {
            void mutate("Mark as played", episode, markLoadedEpisodePlayed, false);
          } else {
            void mutate("Mark as played", episode, () => markEpisodePlayed(episode.id));
          }
        },
      });
    }
    return result;
  }

  if (episodes.length === 0) {
    return <div className="empty-state" role="status"><h2>{emptyTitle}</h2><p>{emptyDetail}</p></div>;
  }
  return <div className="episode-list">{episodes.map((episode) => <EpisodeRow actions={actions(episode)} episode={episode} incompleteLabel={incompleteLabel} key={episode.id} showStatus supplemental={episodeSupplement?.(episode)} />)}</div>;
}

/** Shows the outcome of a library action as a tinted banner: red for errors, green for completed actions, neutral while pending or for informational notes. */
export function MutationStatus({ value }: { value: string }) {
  if (!value) return null;
  const isError = /couldn|could not|failed|limit|invalid|exceed|choose|use a valid/i.test(value);
  const tone = isError ? "error" : /…$|already/i.test(value) ? "info" : "success";
  return (
    <p className={`status-banner status-banner-${tone}`} role={isError ? "alert" : "status"}>
      {tone !== "info" && (
        <svg aria-hidden="true" className="status-banner-icon" fill="none" focusable="false" height="20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width="20">
          <path d={tone === "success" ? "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8 12.2l2.7 2.7L16.2 9.4" : "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5v5.5M12 16.2v.3"} />
        </svg>
      )}
      <span>{value}</span>
    </p>
  );
}
