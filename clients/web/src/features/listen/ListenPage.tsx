import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type DragEvent } from "react";

import { apiRequest, type APIPath } from "../../api/client";
import { Button } from "../../components/Control";
import { EpisodeRow, type EpisodeAction } from "../../components/EpisodeRow";
import { type Episode, usePlayer } from "../../player/PlayerProvider";

interface Home { inbox: Episode[]; upNext: Episode[]; currentPlaying?: Episode }
const episodePath = (id: number, suffix: string) => `/api/episodes/${id}/${suffix}` as APIPath;

export function ListenPage() {
  const queryClient = useQueryClient();
  const player = usePlayer();
  const [mutationStatus, setMutationStatus] = useState("");
  const [queueAnnouncement, setQueueAnnouncement] = useState("");
  const [draggedId, setDraggedId] = useState<number>();
  const home = useQuery({ queryKey: ["home"], queryFn: () => apiRequest<Home>("/api/home") });
  const visibleQueue = (home.data?.upNext ?? []).filter((episode) => episode.id !== player.episode?.id);

  async function refreshAuthoritative(episodeId?: number) {
    await queryClient.invalidateQueries({ queryKey: ["home"], refetchType: "none" });
    await queryClient.refetchQueries({ queryKey: ["home"], type: "active" });
    if (episodeId !== undefined) {
      await queryClient.invalidateQueries({ queryKey: ["episode", episodeId], refetchType: "none" });
      await queryClient.refetchQueries({ queryKey: ["episode", episodeId], type: "active" });
    }
  }

  async function mutate(label: string, operation: () => Promise<void>, episodeId?: number) {
    setMutationStatus(`${label}…`);
    let succeeded = false;
    try { await operation(); succeeded = true; setMutationStatus(`${label} completed.`); }
    catch { setMutationStatus(`${label} couldn’t be completed. Server state was reloaded.`); }
    try { await refreshAuthoritative(episodeId); }
    catch { setMutationStatus(`${label} finished, but the latest server state couldn’t be reloaded.`); }
    return succeeded;
  }

  async function reorder(episode: Episode, targetPosition: number) {
    if (targetPosition < 1 || targetPosition > visibleQueue.length) return;
    const absoluteTarget = absoluteQueuePosition(home.data?.upNext ?? [], visibleQueue, episode.id, targetPosition, player.episode?.id);
    if (absoluteTarget === undefined || episode.queuePosition === absoluteTarget) return;
    const succeeded = await mutate("Queue move", () => apiRequest<void>("/api/queue/reorder", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ episodeId: episode.id, targetPosition: absoluteTarget }),
    }), episode.id);
    setQueueAnnouncement(succeeded ? `${episode.title} moved to position ${absoluteTarget}.` : `${episode.title} was not moved.`);
  }

  function inboxActions(episode: Episode): EpisodeAction[] {
    return [
      { label: "Play", onAction: () => void player.loadEpisode(episode.id, true) },
      { label: "To top of queue", onAction: () => void mutate("Queue at top", async () => {
        await apiRequest<void>(episodePath(episode.id, "queue"), { method: "POST" });
        await apiRequest<void>("/api/queue/reorder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ episodeId: episode.id, targetPosition: 1 }) });
      }, episode.id) },
      { label: "To bottom of queue", onAction: () => void mutate("Queue at bottom", () => apiRequest<void>(episodePath(episode.id, "queue"), { method: "POST" }), episode.id) },
      { label: "Archive", onAction: () => void mutate("Archive", () => apiRequest<void>(episodePath(episode.id, "archive"), { method: "POST" }), episode.id) },
      {
        label: "Mark as played",
        onAction: () => {
          if (player.episode?.id === episode.id) {
            void player.markPlayed();
          } else {
            void mutate("Mark as played", () => apiRequest<void>(episodePath(episode.id, "played"), { method: "POST" }), episode.id);
          }
        },
      },
    ];
  }

  function queueActions(episode: Episode): EpisodeAction[] {
    return [
      { label: "Play now", onAction: () => void player.loadEpisode(episode.id, true) },
      { label: "Archive", onAction: () => void mutate("Archive", () => apiRequest<void>(episodePath(episode.id, "archive"), { method: "POST" }), episode.id) },
      { label: "Mark as played", onAction: () => void mutate("Mark as played", () => apiRequest<void>(episodePath(episode.id, "played"), { method: "POST" }), episode.id) },
    ];
  }

  function dropOn(event: DragEvent, targetPosition: number) {
    event.preventDefault();
    const id = draggedId ?? Number(event.dataTransfer.getData("text/plain"));
    const episode = visibleQueue.find((item) => item.id === id);
    if (episode) void reorder(episode, targetPosition);
    setDraggedId(undefined);
  }

  if (home.isPending) return <section className="list-section route-section"><h1 id="listen-heading" tabIndex={-1}>Listen</h1><p role="status">Loading Listen…</p></section>;
  if (home.isError) return <section className="list-section route-section"><h1 id="listen-heading" tabIndex={-1}>Listen</h1><p role="alert">We couldn’t load Listen. Check the connection and try again.</p><Button onClick={() => void home.refetch()} type="button">Try again</Button></section>;
  return (
    <div className="listen-page">
      <header><p className="eyebrow">CastDock</p><h1 id="listen-heading" tabIndex={-1}>Listen</h1></header>
      {mutationStatus && <p className={mutationStatus.includes("couldn’t") ? "form-error" : "secondary-text"} role={mutationStatus.includes("couldn’t") ? "alert" : "status"}>{mutationStatus}</p>}
      <p aria-label="Queue update" className="visually-hidden" role="status">{queueAnnouncement}</p>
      <EpisodeSection empty="Inbox zero" episodes={home.data?.inbox ?? []} label={`Inbox · ${home.data?.inbox.length ?? 0}`} render={(episode) => <EpisodeRow actions={inboxActions(episode)} episode={episode} key={episode.id} />} />
      <EpisodeSection empty="Nothing queued" episodes={visibleQueue} label={`Up Next · ${visibleQueue.length}`} render={(episode, index) => (
        <EpisodeRow
          actions={queueActions(episode)}
          drag={{ onDragStart: (event) => { setDraggedId(episode.id); event.dataTransfer.setData("text/plain", String(episode.id)); }, onDragOver: (event) => event.preventDefault(), onDrop: (event) => dropOn(event, index + 1) }}
          episode={episode}
          key={episode.id}
          movement={<><button aria-label={`Move ${episode.title} up`} className="control secondary-button" disabled={index === 0} onClick={() => void reorder(episode, index)} type="button">Move up</button><button aria-label={`Move ${episode.title} down`} className="control secondary-button" disabled={index === visibleQueue.length - 1} onClick={() => void reorder(episode, index + 2)} type="button">Move down</button></>}
          testId={`queue-episode-${episode.id}`}
        />
      )} />
    </div>
  );
}

function EpisodeSection({ label, empty, episodes, render }: { label: string; empty: string; episodes: Episode[]; render: (episode: Episode, index: number) => React.ReactNode }) {
  return <section aria-label={label} className="list-section episode-section"><div className="section-heading"><h2>{label}</h2></div>{episodes.length === 0 ? <div className="empty-state" role="status">{empty}</div> : <div className="episode-list">{episodes.map(render)}</div>}</section>;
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
