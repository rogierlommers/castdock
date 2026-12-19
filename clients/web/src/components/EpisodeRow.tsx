import { useState, type ReactNode } from "react";

import { ActionIcon, type ActionIconName } from "./ActionIcon";
import { ArtworkViewer } from "./ArtworkViewer";

import type { Episode } from "../player/PlayerProvider";
import { formatDate, formatPlayTimeLeft } from "../lib/formatters";
import { ShowNotes } from "./ShowNotes";

export interface EpisodeAction {
  /** The accessible name; it must contain the visible shortLabel. */
  label: string;
  /** The compact caption shown under the icon; defaults to label. */
  shortLabel?: string;
  icon: ActionIconName;
  onAction: () => void;
  disabled?: boolean;
  /** The primary action, filled with the accent color like the iOS app. */
  prominent?: boolean;
  /** For a tile that shows or hides a section: whether that section is open. */
  expanded?: boolean;
}

export function EpisodeRow({
  episode,
  actions,
  movement,
  handle,
  testId,
  showStatus = false,
  supplemental,
  incompleteLabel = "Unplayed",
  showReleaseDate = false,
}: {
  episode: Episode;
  actions: EpisodeAction[];
  /** Queue moves, shown after the primary action while the row is expanded. */
  movement?: EpisodeAction[];
  /** A control shown before the summary, such as Up Next's drag handle; on wide screens the expanded actions indent past it to line up with the text. */
  handle?: ReactNode;
  testId?: string;
  showStatus?: boolean;
  supplemental?: ReactNode;
  incompleteLabel?: string;
  /** Shows the publisher's release date under the show title, as Listen's Inbox and Up Next do. */
  showReleaseDate?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [notesVisible, setNotesVisible] = useState(false);
  const [artworkOpen, setArtworkOpen] = useState(false);
  const timeLeft = formatPlayTimeLeft(episode.durationSeconds, episode.positionSeconds, episode.playbackSpeed);
  const progress = episode.durationSeconds > 0 ? Math.min(100, episode.positionSeconds / episode.durationSeconds * 100) : 0;
  return (
    <article className={handle ? "episode-row has-handle" : "episode-row"} data-testid={testId}>
      <div className="episode-row-header">
      {handle}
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
          {showReleaseDate && episode.publishedAt && <span className="episode-time">Released: <time dateTime={episode.publishedAt}>{formatDate(episode.publishedAt)}</time></span>}
          {showStatus && <span className="episode-statuses"><span className="state-badge">{episode.state}</span><span className={`state-badge${episode.completed ? " played" : ""}`}>{episode.completed ? "Played" : incompleteLabel}</span>{episode.publishedAt && <span className="secondary-text">{formatDate(episode.publishedAt)}</span>}</span>}
          {supplemental}
          {timeLeft && <span className="episode-time">Play time left: {timeLeft}</span>}
          {episode.positionSeconds > 0 && !episode.completed && <progress aria-label={`${episode.title} progress`} max="100" value={progress} />}
        </span>
        <span aria-hidden="true">{expanded ? "⌃" : "⌄"}</span>
      </button>
      </div>
      {expanded && (
        <div className="episode-details">
          <div className="episode-actions" role="group" aria-label={`Actions for ${episode.title}`}>
            {[...actions.slice(0, 1), ...(movement ?? []), ...actions.slice(1)].map((action) => <ActionButton action={action} key={action.label} />)}
            <ActionButton action={{
              label: notesVisible ? "Hide show notes" : "Show notes",
              shortLabel: "Notes",
              icon: "notes",
              onAction: () => setNotesVisible((value) => !value),
            }} />
          </div>
          {/* Like the iOS show notes sheet, the notes start with artwork that opens full screen. */}
          {notesVisible && episode.imageUrl && (
            <button aria-haspopup="dialog" aria-label="Show artwork full screen" className="episode-notes-artwork" onClick={() => setArtworkOpen(true)} type="button">
              <img alt="" src={episode.imageUrl} />
            </button>
          )}
          {notesVisible && <ShowNotes fallback={episode.description} html={episode.descriptionHtml} />}
          {artworkOpen && episode.imageUrl && <ArtworkViewer onClose={() => setArtworkOpen(false)} src={episode.imageUrl} title={episode.title} />}
        </div>
      )}
    </article>
  );
}

/** One iOS-style action tile: an icon over a compact caption, named by the action's full label. */
export function ActionButton({ action }: { action: EpisodeAction }) {
  const caption = action.shortLabel ?? action.label;
  return (
    <button
      aria-expanded={action.expanded}
      aria-label={caption === action.label ? undefined : action.label}
      className={`episode-action${action.prominent ? " prominent" : ""}`}
      disabled={action.disabled}
      onClick={action.onAction}
      title={caption === action.label ? undefined : action.label}
      type="button"
    >
      <ActionIcon name={action.icon} />
      <span>{caption}</span>
    </button>
  );
}
