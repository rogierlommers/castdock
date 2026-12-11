import { useQuery } from "@tanstack/react-query";

import { apiRequest, type APIPath } from "../api/client";
import type { components } from "../api/generated";

export type Chapter = components["schemas"]["Chapter"];
export type EpisodeChapters = components["schemas"]["EpisodeChapters"];

/** Poll a pending lookup every few seconds, for about a minute. */
const PENDING_POLL_MS = 5_000;
const PENDING_POLL_LIMIT = 12;
/** A start this close ahead of the playhead counts as reached, so seeking onto a chapter selects it. */
const START_TOLERANCE_SECONDS = 0.5;
/** Previous restarts the current chapter when more than this has played. */
const RESTART_THRESHOLD_SECONDS = 3;

export const chaptersQueryKey = (episodeId: number) => ["chapters", episodeId] as const;

export function useEpisodeChapters(episodeId: number | undefined) {
  return useQuery({
    queryKey: chaptersQueryKey(episodeId ?? 0),
    enabled: episodeId !== undefined,
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) => apiRequest<EpisodeChapters>(`/api/episodes/${episodeId}/chapters` as APIPath, { signal }),
    refetchInterval: (query) =>
      query.state.data?.status === "pending" && query.state.dataUpdateCount < PENDING_POLL_LIMIT ? PENDING_POLL_MS : false,
  });
}

/** Chapters meant for a table of contents, in playback order. */
export function listedChapters(chapters: EpisodeChapters | undefined): Chapter[] {
  return (chapters?.chapters ?? []).filter((chapter) => !chapter.hidden && Number.isFinite(chapter.startSeconds));
}

/** Index of the chapter playing at time, or -1 before the first chapter. */
export function currentChapterIndex(chapters: Chapter[], time: number): number {
  let current = -1;
  chapters.forEach((chapter, index) => {
    if (chapter.startSeconds <= time + START_TOLERANCE_SECONDS) current = index;
  });
  return current;
}

/** Where Previous chapter goes: the current chapter's start once it has played a little, otherwise the chapter before. */
export function previousChapterStart(chapters: Chapter[], time: number): number | undefined {
  const index = currentChapterIndex(chapters, time);
  if (index < 0) return chapters.length > 0 ? 0 : undefined;
  const current = chapters[index];
  if (time - current.startSeconds > RESTART_THRESHOLD_SECONDS || index === 0) return current.startSeconds;
  return chapters[index - 1].startSeconds;
}

export function nextChapterStart(chapters: Chapter[], time: number): number | undefined {
  return chapters[currentChapterIndex(chapters, time) + 1]?.startSeconds;
}

/** Publisher chapter links are server-validated; check again before rendering a link. */
export function safeChapterLink(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
