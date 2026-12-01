import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";

import { APIClientError, apiRequest, type APIPath } from "../../api/client";
import type { components } from "../../api/generated";
import { EpisodeRow, type EpisodeAction } from "../../components/EpisodeRow";
import { type Episode, usePlayer } from "../../player/PlayerProvider";

export type Feed = components["schemas"]["Feed"];
export type FeedPage = components["schemas"]["FeedPage"];
export type FeedDetail = components["schemas"]["FeedDetail"];
export type EpisodePage = components["schemas"]["EpisodePage"];
export type SubscribeResult = components["schemas"]["SubscribeFeedResult"];

export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

export const feedPath = (id: number, suffix = "") => `/api/feeds/${id}${suffix}` as APIPath;
export const episodePath = (id: number, suffix: string) => `/api/episodes/${id}/${suffix}` as APIPath;

export function errorMessage(error: unknown, fallback: string) {
  return error instanceof APIClientError ? error.message : fallback;
}

export async function refreshLibraryQueries(queryClient: QueryClient, episodeId?: number) {
  const keys: (readonly unknown[])[] = [["feeds"], ["feed"], ["recent"], ["archive"], ["history"], ["home"]];
  if (episodeId !== undefined) keys.push(["episode", episodeId]);
  await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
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
  queryClient,
  setStatus,
  archiveEnabled = true,
  episodeSupplement,
  incompleteLabel,
}: {
  episodes: Episode[];
  emptyTitle: string;
  emptyDetail: string;
  queryClient: QueryClient;
  setStatus: Dispatch<SetStateAction<string>>;
  archiveEnabled?: boolean;
  episodeSupplement?: (episode: Episode) => ReactNode;
  incompleteLabel?: string;
}) {
  const player = usePlayer();
  const [pendingEpisodeId, setPendingEpisodeId] = useState<number>();

  async function mutate(label: string, episode: Episode, operation: () => Promise<void>) {
    setStatus(`${label}…`);
    setPendingEpisodeId(episode.id);
    try {
      await operation();
      setStatus(`${label} completed.`);
    } catch (error) {
      setStatus(errorMessage(error, `${label} couldn’t be completed.`));
    } finally {
      try { await refreshLibraryQueries(queryClient, episode.id); }
      finally { setPendingEpisodeId(undefined); }
    }
  }

  function actions(episode: Episode): EpisodeAction[] {
    const result: EpisodeAction[] = [
      { label: "Play", disabled: pendingEpisodeId === episode.id, onAction: () => void player.loadEpisode(episode.id, true) },
    ];
    if (episode.state === "queued") {
      result.push({ label: "Remove from Up Next", disabled: pendingEpisodeId === episode.id, onAction: () => void mutate("Remove from Up Next", episode, () => apiRequest<void>(episodePath(episode.id, "archive"), { method: "POST" })) });
    } else {
      result.push({ label: "Add to Up Next", disabled: pendingEpisodeId === episode.id, onAction: () => void mutate("Add to Up Next", episode, () => apiRequest<void>(episodePath(episode.id, "queue"), { method: "POST" })) });
    }
    if (archiveEnabled && episode.state === "inbox") {
      result.push({ label: "Archive", disabled: pendingEpisodeId === episode.id, onAction: () => void mutate("Archive", episode, () => apiRequest<void>(episodePath(episode.id, "archive"), { method: "POST" })) });
    }
    if (!episode.completed) {
      result.push({
        label: "Mark as played",
        disabled: pendingEpisodeId === episode.id,
        onAction: () => {
          if (player.episode?.id === episode.id) {
            setPendingEpisodeId(episode.id);
            setStatus("Mark as played…");
            void player.markPlayed().then(() => refreshLibraryQueries(queryClient, episode.id)).finally(() => {
              setStatus("");
              setPendingEpisodeId(undefined);
            });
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
