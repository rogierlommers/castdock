import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";

import { coordinateAuthoritativeRefresh } from "../../api/authoritativeRefresh";
import { APIClientError, apiRequest, type APIPath } from "../../api/client";
import type { components } from "../../api/generated";
import { EpisodeRow, type EpisodeAction } from "../../components/EpisodeRow";
import { type Episode, usePlayer } from "../../player/PlayerProvider";

export type FeedPage = components["schemas"]["FeedPage"];
export type FeedDetail = components["schemas"]["FeedDetail"];
export type EpisodePage = components["schemas"]["EpisodePage"];
export type SubscribeResult = components["schemas"]["SubscribeFeedResult"];

export const feedPath = (id: number, suffix = "") => `/api/feeds/${id}${suffix}` as APIPath;
export const episodePath = (id: number, suffix: string) => `/api/episodes/${id}/${suffix}` as APIPath;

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
            void mutate("Mark as played", episode, player.markPlayed, false);
          } else {
            void mutate("Mark as played", episode, () => apiRequest<void>(episodePath(episode.id, "played"), { method: "POST" }));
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

export function MutationStatus({ value }: { value: string }) {
  if (!value) return null;
  const isError = /couldn|could not|failed|limit|invalid|exceed|choose|use a valid/i.test(value);
  return <p className={isError ? "form-error" : "secondary-text"} role={isError ? "alert" : "status"}>{value}</p>;
}
