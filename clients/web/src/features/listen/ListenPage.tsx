import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useRef, useState, type ReactNode } from "react";

import { coordinateAuthoritativeRefresh } from "../../api/authoritativeRefresh";
import { apiRequest, type APIPath } from "../../api/client";
import { Button } from "../../components/Control";
import { EpisodeRow, type EpisodeAction } from "../../components/EpisodeRow";
import { formatSpan } from "../../lib/formatters";
import { type Episode, usePlayer } from "../../player/PlayerProvider";

interface Home { inbox: Episode[]; upNext: Episode[]; currentPlaying?: Episode }
const episodePath = (id: number, suffix: string) => `/api/episodes/${id}/${suffix}` as APIPath;

export function ListenPage() {
  const queryClient = useQueryClient();
  const player = usePlayer();
  // The player reports its own outcome and shows the reason; a rejection makes the banner honest too.
  const markLoadedEpisodePlayed = async () => {
    if (!(await player.markPlayed())) throw new Error("The loaded episode was not marked as played.");
  };
  const [mutationStatus, setMutationStatus] = useState("");
  const [queueAnnouncement, setQueueAnnouncement] = useState("");
  // The order shown while a dropped move is saved, so the row stays where it was dropped.
  const [previewIds, setPreviewIds] = useState<number[]>();
  const [pendingEpisodeIds, setPendingEpisodeIds] = useState<Set<number>>(() => new Set());
  const pendingEpisodeIdsRef = useRef(new Set<number>());
  const latestMutation = useRef(0);
  const home = useQuery({ queryKey: ["home"], queryFn: ({ signal }) => apiRequest<Home>("/api/home", { signal }) });
  const visibleQueue = (home.data?.upNext ?? []).filter((episode) => episode.id !== player.episode?.id);
  const displayedQueue = previewIds ? orderedByIds(visibleQueue, previewIds) : visibleQueue;
  const sensors = useSensors(
    // A short distance keeps a tap on the handle from starting a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  async function refreshAuthoritative(episodeId?: number) {
    await queryClient.invalidateQueries({ queryKey: ["home"], refetchType: "none" });
    await queryClient.refetchQueries({ queryKey: ["home"], type: "active" }, { cancelRefetch: true });
    if (episodeId !== undefined) {
      await queryClient.invalidateQueries({ queryKey: ["episode", episodeId], refetchType: "none" });
      await queryClient.refetchQueries({ queryKey: ["episode", episodeId], type: "active" }, { cancelRefetch: true });
    }
  }

  function enqueueAuthoritativeRefresh(episodeId: number) {
    return coordinateAuthoritativeRefresh(queryClient, () => refreshAuthoritative(episodeId));
  }

  async function mutate(label: string, operation: () => Promise<void>, episodeId: number, refreshAfter = true) {
    if (pendingEpisodeIdsRef.current.has(episodeId)) return false;
    pendingEpisodeIdsRef.current.add(episodeId);
    setPendingEpisodeIds((current) => new Set(current).add(episodeId));
    const mutationToken = ++latestMutation.current;
    setMutationStatus(`${label}…`);
    let succeeded = false;
    try {
      await operation();
      succeeded = true;
      if (latestMutation.current === mutationToken) setMutationStatus(`${label} completed.`);
    } catch {
      if (latestMutation.current === mutationToken) setMutationStatus(`${label} couldn’t be completed. Server state was reloaded.`);
    }
    try {
      if (refreshAfter) await enqueueAuthoritativeRefresh(episodeId);
    } catch {
      if (latestMutation.current === mutationToken) setMutationStatus(`${label} finished, but the latest server state couldn’t be reloaded.`);
    } finally {
      pendingEpisodeIdsRef.current.delete(episodeId);
      setPendingEpisodeIds((current) => {
        const next = new Set(current);
        next.delete(episodeId);
        return next;
      });
    }
    return succeeded;
  }

  async function reorder(episode: Episode, targetPosition: number) {
    if (targetPosition < 1 || targetPosition > visibleQueue.length) return false;
    const absoluteTarget = absoluteQueuePosition(home.data?.upNext ?? [], visibleQueue, episode.id, targetPosition, player.episode?.id);
    if (absoluteTarget === undefined || episode.queuePosition === absoluteTarget) return false;
    const succeeded = await mutate("Queue move", () => apiRequest<void>("/api/queue/reorder", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ episodeId: episode.id, targetPosition: absoluteTarget }),
    }), episode.id);
    setQueueAnnouncement(succeeded ? `${episode.title} moved to position ${absoluteTarget}.` : `${episode.title} was not moved.`);
    return succeeded;
  }

  async function dropQueueEpisode({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const ids = displayedQueue.map((episode) => episode.id);
    const from = ids.indexOf(Number(active.id));
    const to = ids.indexOf(Number(over.id));
    const episode = displayedQueue[from];
    if (from < 0 || to < 0 || !episode) return;
    setPreviewIds(arrayMove(ids, from, to));
    try {
      await reorder(episode, to + 1);
    } finally {
      setPreviewIds(undefined);
    }
  }

  const titleOf = (id: number | string) => displayedQueue.find((episode) => episode.id === Number(id))?.title ?? "episode";
  const positionOf = (id: number | string) => displayedQueue.findIndex((episode) => episode.id === Number(id)) + 1;

  function inboxActions(episode: Episode): EpisodeAction[] {
    const pending = pendingEpisodeIds.has(episode.id);
    return [
      { label: "Play", icon: "play", prominent: true, onAction: () => void player.loadEpisode(episode.id, true) },
      { label: "Play Next", shortLabel: "Next", icon: "playNext", disabled: pending, onAction: () => void mutate("Play next", () => apiRequest<void>(episodePath(episode.id, "queue"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetPosition: 1 }),
      }), episode.id) },
      { label: "Play Last", shortLabel: "Last", icon: "playLast", disabled: pending, onAction: () => void mutate("Play last", () => apiRequest<void>(episodePath(episode.id, "queue"), { method: "POST" }), episode.id) },
      { label: "Archive", icon: "archive", disabled: pending, onAction: () => void mutate("Archive", () => apiRequest<void>(episodePath(episode.id, "archive"), { method: "POST" }), episode.id) },
      {
        label: "Mark as played",
        shortLabel: "Played",
        icon: "played",
        disabled: pending,
        onAction: () => {
          if (player.episode?.id === episode.id) {
            void mutate("Mark as played", markLoadedEpisodePlayed, episode.id, false);
          } else {
            void mutate("Mark as played", () => apiRequest<void>(episodePath(episode.id, "played"), { method: "POST" }), episode.id);
          }
        },
      },
    ];
  }

  function queueActions(episode: Episode): EpisodeAction[] {
    const pending = pendingEpisodeIds.has(episode.id);
    return [
      { label: "Play now", shortLabel: "Play", icon: "play", prominent: true, onAction: () => void player.loadEpisode(episode.id, true) },
      { label: "Archive", icon: "archive", disabled: pending, onAction: () => void mutate("Archive", () => apiRequest<void>(episodePath(episode.id, "archive"), { method: "POST" }), episode.id) },
      { label: "Mark as played", shortLabel: "Played", icon: "played", disabled: pending, onAction: () => void mutate("Mark as played", () => apiRequest<void>(episodePath(episode.id, "played"), { method: "POST" }), episode.id) },
    ];
  }

  if (home.isPending) return <section className="list-section route-section"><h1 id="listen-heading" tabIndex={-1}>Listen</h1><p role="status">Loading Listen…</p></section>;
  if (home.isError) return <section className="list-section route-section"><h1 id="listen-heading" tabIndex={-1}>Listen</h1><p role="alert">We couldn’t load Listen. Check the connection and try again.</p><Button onClick={() => void home.refetch()} type="button">Try again</Button></section>;
  return (
    <div className="listen-page">
      <header><p className="eyebrow">CastDock</p><h1 id="listen-heading" tabIndex={-1}>Listen</h1></header>
      {mutationStatus && <p className={mutationStatus.includes("couldn’t") ? "form-error" : "secondary-text"} role={mutationStatus.includes("couldn’t") ? "alert" : "status"}>{mutationStatus}</p>}
      <p aria-label="Queue update" className="visually-hidden" role="status">{queueAnnouncement}</p>
      <EpisodeSection empty="Inbox zero" episodes={home.data?.inbox ?? []} label={`Inbox · ${home.data?.inbox.length ?? 0}`} remainingSeconds={timeLeft(home.data?.inbox ?? [])} render={(episode) => <EpisodeRow actions={inboxActions(episode)} episode={episode} key={episode.id} showReleaseDate />} />
      <EpisodeSection empty="Nothing queued" episodes={displayedQueue} label={`Up Next · ${visibleQueue.length}`} remainingSeconds={timeLeft(visibleQueue)} wrap={(rows) => (
        <DndContext
          accessibility={{
            screenReaderInstructions: { draggable: "To reorder an episode, press Space or Enter to pick it up. Use the up and down arrow keys to move it. Press Space or Enter to drop it, or Escape to cancel." },
            announcements: {
              onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}, position ${positionOf(active.id)} of ${displayedQueue.length}.`,
              onDragOver: ({ active, over }) => over ? `${titleOf(active.id)} is over position ${positionOf(over.id)} of ${displayedQueue.length}.` : `${titleOf(active.id)} is no longer over Up Next.`,
              onDragEnd: ({ active, over }) => over ? `${titleOf(active.id)} dropped at position ${positionOf(over.id)} of ${displayedQueue.length}.` : `${titleOf(active.id)} was dropped outside Up Next and not moved.`,
              onDragCancel: ({ active }) => `Moving ${titleOf(active.id)} was canceled.`,
            },
          }}
          collisionDetection={closestCenter}
          onDragEnd={(event) => void dropQueueEpisode(event)}
          sensors={sensors}
        >
          <SortableContext items={displayedQueue.map((episode) => episode.id)} strategy={verticalListSortingStrategy}>{rows}</SortableContext>
        </DndContext>
      )} render={(episode, index) => {
        const pending = pendingEpisodeIds.has(episode.id);
        return (
          <SortableQueueItem disabled={pending || previewIds !== undefined || displayedQueue.length < 2} episode={episode} key={episode.id}>
            {(handle) => (
              <EpisodeRow
                actions={queueActions(episode)}
                episode={episode}
                handle={handle}
                showReleaseDate
                movement={displayedQueue.length < 2 ? undefined : [
                  { label: `Move ${episode.title} up`, shortLabel: "Up", icon: "moveUp", disabled: pending || index === 0, onAction: () => void reorder(episode, index) },
                  { label: `Move ${episode.title} down`, shortLabel: "Down", icon: "moveDown", disabled: pending || index === displayedQueue.length - 1, onAction: () => void reorder(episode, index + 2) },
                ]}
                testId={`queue-episode-${episode.id}`}
              />
            )}
          </SortableQueueItem>
        );
      }} />
    </div>
  );
}

function EpisodeSection({ label, empty, episodes, remainingSeconds, render, wrap }: { label: string; empty: string; episodes: Episode[]; remainingSeconds: number; render: (episode: Episode, index: number) => ReactNode; wrap?: (rows: ReactNode) => ReactNode }) {
  const rows = <div className="episode-list">{episodes.map(render)}</div>;
  const remaining = remainingSeconds > 0 && (
    <span className="section-time-left">
      <span className="visually-hidden">, </span>
      <svg aria-hidden="true" fill="none" focusable="false" height="14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="14"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
      {formatSpan(remainingSeconds)} left
    </span>
  );
  return <section aria-label={label} className="list-section episode-section"><div className="section-heading"><h2 className="section-title">{label}{remaining}</h2></div>{episodes.length === 0 ? <div className="empty-state" role="status">{empty}</div> : wrap ? wrap(rows) : rows}</section>;
}

/** Listening time still ahead in a list: each unfinished episode's duration less its saved position. */
function timeLeft(episodes: Episode[]) {
  return episodes.reduce((sum, episode) => episode.completed ? sum : sum + Math.max(episode.durationSeconds - episode.positionSeconds, 0), 0);
}

/** An Up Next row that moves with dnd-kit: drag its grip handle, or focus it and use Space and the arrow keys. */
function SortableQueueItem({ episode, disabled, children }: { episode: Episode; disabled: boolean; children: (handle: ReactNode) => ReactNode }) {
  // dnd-kit marks a disabled handle aria-disabled and ignores it. It is never HTML-disabled, because
  // that would drop keyboard focus from the handle while a dropped move is saved.
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: episode.id, disabled });
  const handle = (
    <button
      {...attributes}
      {...listeners}
      aria-label={`Reorder ${episode.title}`}
      className="queue-drag-handle"
      ref={setActivatorNodeRef}
      title="Drag to reorder; Space or Enter picks up, arrow keys move, Escape cancels"
      type="button"
    >
      <svg aria-hidden="true" focusable="false" height="18" viewBox="0 0 24 24" width="18">
        {[6, 12, 18].flatMap((y) => [9, 15].map((x) => <circle cx={x} cy={y} fill="currentColor" key={`${x}-${y}`} r="1.7" />))}
      </svg>
    </button>
  );
  return (
    <div className={isDragging ? "queue-item is-dragging" : "queue-item"} ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}>
      {children(handle)}
    </div>
  );
}

function orderedByIds(episodes: Episode[], ids: number[]) {
  const byId = new Map(episodes.map((episode) => [episode.id, episode]));
  const ordered = ids.flatMap((id) => byId.get(id) ?? []);
  // Anything the server added meanwhile stays visible at the end.
  return [...ordered, ...episodes.filter((episode) => !ids.includes(episode.id))];
}

function absoluteQueuePosition(all: Episode[], visible: Episode[], episodeId: number, visibleTarget: number, activeId?: number) {
  const moving = visible.find((episode) => episode.id === episodeId);
  if (!moving) return undefined;
  const reordered = visible.filter((episode) => episode.id !== episodeId);
  reordered.splice(visibleTarget - 1, 0, moving);
  const visibleIterator = reordered[Symbol.iterator]();
  const merged = all.map((episode) => episode.id === activeId ? episode : visibleIterator.next().value as Episode);
  const index = merged.findIndex((episode) => episode?.id === episodeId);
  return index >= 0 ? index + 1 : undefined;
}
