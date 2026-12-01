import { useState, type DragEvent, type ReactNode } from "react";

import type { Episode } from "../player/PlayerProvider";
import { formatDate, formatPlayTimeLeft } from "../lib/formatters";
import { ShowNotes } from "./ShowNotes";

export interface EpisodeAction {
  label: string;
  onAction: () => void;
  disabled?: boolean;
}

export function EpisodeRow({
  episode,
  actions,
  movement,
  drag,
  testId,
  showStatus = false,
  supplemental,
  incompleteLabel = "Unplayed",
}: {
  episode: Episode;
  actions: EpisodeAction[];
  movement?: ReactNode;
  drag?: { onDragStart: (event: DragEvent) => void; onDragOver: (event: DragEvent) => void; onDrop: (event: DragEvent) => void };
  testId?: string;
  showStatus?: boolean;
  supplemental?: ReactNode;
  incompleteLabel?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [notesVisible, setNotesVisible] = useState(false);
  const timeLeft = formatPlayTimeLeft(episode.durationSeconds, episode.positionSeconds, episode.playbackSpeed);
  const progress = episode.durationSeconds > 0 ? Math.min(100, episode.positionSeconds / episode.durationSeconds * 100) : 0;
  return (
    <article className="episode-row" data-testid={testId} draggable={drag !== undefined} {...drag}>
      <button
        aria-expanded={expanded}
        aria-label={`${episode.title}, ${expanded ? "hide" : "show"} actions`}
        className="episode-summary"
        onClick={() => { setExpanded((value) => !value); if (expanded) setNotesVisible(false); }}
        type="button"
      >
        {episode.imageUrl
          ? <img alt="" className="episode-artwork" src={episode.imageUrl} />
          : <span aria-hidden="true" className="artwork-placeholder">⌁</span>}
        <span className="episode-copy">
          <strong>{episode.title}</strong>
          <span className="secondary-text">{episode.podcastTitle}</span>
          {showStatus && <span className="episode-statuses"><span className="state-badge">{episode.state}</span><span className={`state-badge${episode.completed ? " played" : ""}`}>{episode.completed ? "Played" : incompleteLabel}</span>{episode.publishedAt && <span className="secondary-text">{formatDate(episode.publishedAt)}</span>}</span>}
          {supplemental}
          {timeLeft && <span className="episode-time">Play time left: {timeLeft}</span>}
          {episode.positionSeconds > 0 && !episode.completed && <progress aria-label={`${episode.title} progress`} max="100" value={progress} />}
        </span>
        <span aria-hidden="true">{expanded ? "⌃" : "⌄"}</span>
      </button>
      {movement && <div className="episode-movement">{movement}</div>}
      {expanded && (
        <div className="episode-details">
          <div className="episode-actions">
            {actions.map((action) => <button className="control secondary-button" disabled={action.disabled} key={action.label} onClick={action.onAction} type="button">{action.label}</button>)}
            <button className="control secondary-button" onClick={() => setNotesVisible((value) => !value)} type="button">{notesVisible ? "Hide show notes" : "Show notes"}</button>
          </div>
          {notesVisible && <ShowNotes fallback={episode.description} html={episode.descriptionHtml} />}
        </div>
      )}
    </article>
  );
}
