import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";

import { formatDuration, formatPlayTimeLeft } from "../lib/formatters";
import { ActionButton } from "../components/EpisodeRow";
import { ShowNotes } from "../components/ShowNotes";
import { PLAYBACK_RATES } from "./playbackRates";
import {
  type Chapter,
  currentChapterIndex,
  listedChapters,
  nextChapterStart,
  previousChapterStart,
  safeChapterLink,
  useEpisodeChapters,
} from "./chapters";
import { usePlayer } from "./PlayerProvider";

export function PlayerChrome() {
  const player = usePlayer();
  if (!player.episode) {
    return player.error ? <p className="player-global-error form-error" role="alert">{player.error}</p> : null;
  }
  const episode = player.episode;
  const timeLeft = formatPlayTimeLeft(player.duration, player.currentTime, player.playbackRate);
  return (
    <>
      <section className="mini-player" aria-label="Now playing">
        <button aria-label="Open full player" className="mini-player-open" onClick={player.openExpanded} ref={player.miniPlayerRef} type="button">
          <span><strong>{episode.title}</strong><span>{episode.podcastTitle}</span></span>
          <progress aria-label="Playback progress" max={Math.max(player.duration, 1)} value={Math.min(player.currentTime, Math.max(player.duration, 1))} />
        </button>
        <button aria-label={player.isPlaying ? "Pause" : "Play"} className="control icon-control" onClick={() => void player.togglePlayback()} type="button">{player.isPlaying ? "❚❚" : "▶"}</button>
        {player.error && <p className="mini-player-error form-error" role="alert">{player.error}</p>}
      </section>
      {player.isExpanded && <ExpandedPlayer />}
    </>
  );
}

function ExpandedPlayer() {
  const player = usePlayer();
  const { closeExpanded, miniPlayerRef } = player;
  const dialogRef = useRef<HTMLDivElement>(null);
  const [artworkOpen, setArtworkOpen] = useState(false);
  const artworkOpenRef = useRef(false);
  const artworkButtonRef = useRef<HTMLButtonElement>(null);
  const episode = player.episode;
  const chaptersQuery = useEpisodeChapters(episode?.id);
  const navigate = useNavigate();
  const [panel, setPanel] = useState<"notes" | "chapters">();
  const [markingPlayed, setMarkingPlayed] = useState(false);
  useEffect(() => {
    const dialog = dialogRef.current;
    const focusables = () => Array.from(dialog?.querySelectorAll<HTMLElement>('button, select, a[href], input:not([disabled])') ?? []);
    focusables()[0]?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (artworkOpenRef.current) {
        // The artwork viewer has one control and closes on Escape, returning to the full player.
        if (event.key === "Escape") { event.preventDefault(); artworkOpenRef.current = false; setArtworkOpen(false); queueMicrotask(() => artworkButtonRef.current?.focus()); }
        else if (event.key === "Tab") event.preventDefault();
        return;
      }
      if (event.key === "Escape") { event.preventDefault(); closeExpanded(); return; }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]; const last = items.at(-1)!;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", keydown);
    return () => { document.removeEventListener("keydown", keydown); queueMicrotask(() => miniPlayerRef.current?.focus()); };
  }, [closeExpanded, miniPlayerRef]);
  useEffect(() => { setArtworkOpen(false); artworkOpenRef.current = false; setPanel(undefined); }, [episode?.id]);
  if (!episode) return null;
  const openArtwork = () => { artworkOpenRef.current = true; setArtworkOpen(true); };
  const closeArtwork = () => { artworkOpenRef.current = false; setArtworkOpen(false); queueMicrotask(() => artworkButtonRef.current?.focus()); };
  const timeLeft = formatPlayTimeLeft(player.duration, player.currentTime, player.playbackRate);
  const chapters = listedChapters(chaptersQuery.data);
  const currentIndex = currentChapterIndex(chapters, player.currentTime);
  const previousStart = previousChapterStart(chapters, player.currentTime);
  const nextStart = nextChapterStart(chapters, player.currentTime);
  const progressMax = Math.max(player.duration, 1);
  const progressValue = Math.min(player.currentTime, progressMax);
  const progressStyle = { "--progress": `${(progressValue / progressMax) * 100}%` } as CSSProperties;
  const togglePanel = (name: "notes" | "chapters") => setPanel((open) => open === name ? undefined : name);
  const openPodcast = () => { closeExpanded(); void navigate(`/library/feeds/${episode.feedId}`); };
  const markPlayed = async () => {
    setMarkingPlayed(true);
    try { await player.markPlayed(); } finally { setMarkingPlayed(false); }
  };
  return (
    <div className="player-backdrop">
      <div aria-label={`Now playing ${episode.title}`} aria-modal="true" className="expanded-player" ref={dialogRef} role="dialog">
        <header className="player-header">
          <span aria-hidden="true" className="eyebrow">Now playing</span>
          <button aria-label="Close full player" autoFocus className="player-close" onClick={player.closeExpanded} type="button"><PlayerIcon name="close" /></button>
        </header>
        {episode.imageUrl
          ? <button aria-haspopup="dialog" aria-label="Show artwork full screen" className="player-artwork-button" onClick={openArtwork} ref={artworkButtonRef} type="button"><img alt="" className="player-artwork" src={episode.imageUrl} /></button>
          : <div aria-hidden="true" className="player-artwork artwork-placeholder">⌁</div>}
        <div className="player-titles">
          <h2>{episode.title}</h2>
          <p className="player-podcast">{episode.podcastTitle}</p>
          {currentIndex >= 0 && (
            <p aria-live="polite" className="player-current-chapter">
              <span className="secondary-text">Chapter {currentIndex + 1} of {chapters.length}</span> {chapters[currentIndex].title || `Chapter ${currentIndex + 1}`}
            </p>
          )}
        </div>
        <div className="player-scrubber">
          <input aria-label="Playback position" className="player-progress" max={progressMax} min="0" onChange={(event) => player.seekBy(Number(event.target.value) - player.currentTime)} style={progressStyle} type="range" value={progressValue} />
          <div className="player-times"><span>{formatDuration(player.currentTime)}</span><span>{timeLeft ? `-${timeLeft}` : ""}</span></div>
        </div>
        <div className="player-controls">
          {chapters.length > 0 && <button aria-label="Previous chapter" className="player-transport" disabled={previousStart === undefined} onClick={() => previousStart !== undefined && player.seekTo(previousStart)} type="button"><PlayerIcon name="previousChapter" /></button>}
          <button aria-label="Rewind 15 seconds" className="player-transport" onClick={() => player.seekBy(-15)} type="button"><PlayerIcon name="rewind" /><span aria-hidden="true" className="player-skip-seconds">15</span></button>
          <button aria-label={player.isPlaying ? "Pause" : "Play"} className="player-play" onClick={() => void player.togglePlayback()} type="button"><PlayerIcon name={player.isPlaying ? "pause" : "play"} /></button>
          <button aria-label="Forward 15 seconds" className="player-transport" onClick={() => player.seekBy(15)} type="button"><PlayerIcon name="forward" /><span aria-hidden="true" className="player-skip-seconds">15</span></button>
          {chapters.length > 0 && <button aria-label="Next chapter" className="player-transport" disabled={nextStart === undefined} onClick={() => nextStart !== undefined && player.seekTo(nextStart)} type="button"><PlayerIcon name="nextChapter" /></button>}
        </div>
        {/* One row of iOS-style tiles, like the Now Playing action bar in the iOS app. */}
        <div aria-label="Player actions" className="episode-actions player-action-bar" role="group">
          <label className="episode-action player-speed-tile">
            <span aria-hidden="true" className="player-speed-value">{formatRate(player.playbackRate)}</span>
            <span aria-hidden="true">Speed</span>
            <select aria-label="Playback speed" value={player.playbackRate} onChange={(event) => void player.setPlaybackRate(Number(event.target.value))}>{PLAYBACK_RATES.map((rate) => <option key={rate} value={rate}>{formatRate(rate)}</option>)}</select>
          </label>
          <ActionButton action={{ label: panel === "notes" ? "Hide show notes" : "Show notes", shortLabel: "Notes", icon: "notes", expanded: panel === "notes", onAction: () => togglePanel("notes") }} />
          {chapters.length > 0 && <ActionButton action={{ label: `Chapters, ${chapters.length}`, shortLabel: "Chapters", icon: "chapters", expanded: panel === "chapters", onAction: () => togglePanel("chapters") }} />}
          <ActionButton action={{ label: `All episodes of ${episode.podcastTitle}`, shortLabel: "Podcast", icon: "podcast", onAction: openPodcast }} />
          <ActionButton action={{ label: "Mark as played", shortLabel: "Played", icon: "played", disabled: markingPlayed, onAction: () => void markPlayed() }} />
        </div>
        {(player.error || player.rateError) && <p className="form-error" role="alert">{player.rateError || player.error}</p>}
        {panel === "notes" && <section aria-label="Show notes" className="player-panel"><ShowNotes fallback={episode.description} html={episode.descriptionHtml} /></section>}
        {panel === "chapters" && chapters.length > 0 && <ChapterList chapters={chapters} currentIndex={currentIndex} onSelect={player.seekTo} />}
        {artworkOpen && episode.imageUrl && <ArtworkViewer onClose={closeArtwork} src={episode.imageUrl} title={episode.title} />}
      </div>
    </div>
  );
}

function formatRate(rate: number) {
  return `${rate}×`;
}

type PlayerIconName = "close" | "play" | "pause" | "rewind" | "forward" | "previousChapter" | "nextChapter";

/** Transport glyphs on a 24×24 grid in the current text color, after the SF Symbols the iOS player uses. */
function PlayerIcon({ name }: { name: PlayerIconName }) {
  const filled = name === "play" || name === "pause" || name === "previousChapter" || name === "nextChapter";
  const paths: Record<PlayerIconName, string> = {
    close: "M6 9l6 6 6-6",
    play: "M8 4.8v14.4c0 .8.9 1.3 1.6.8l11-7.2c.6-.4.6-1.2 0-1.6l-11-7.2C8.9 3.5 8 4 8 4.8z",
    pause: "M6.5 4h3.5v16H6.5zM14 4h3.5v16H14z",
    rewind: "M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 3.5v3.7h3.7",
    forward: "M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 3.5v3.7h-3.7",
    previousChapter: "M5 5h2.5v14H5zM19 5.6v12.8c0 .8-.9 1.2-1.5.7L9.3 12.8c-.5-.4-.5-1.2 0-1.6l8.2-6.3c.6-.5 1.5-.1 1.5.7z",
    nextChapter: "M16.5 5H19v14h-2.5zM5 5.6v12.8c0 .8.9 1.2 1.5.7l8.2-6.3c.5-.4.5-1.2 0-1.6L6.5 4.9C5.9 4.4 5 4.8 5 5.6z",
  };
  return (
    <svg aria-hidden="true" className="player-icon" fill={filled ? "currentColor" : "none"} focusable="false" stroke={filled ? "none" : "currentColor"} strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24">
      <path d={paths[name]} />
    </svg>
  );
}

function ArtworkViewer({ onClose, src, title }: { onClose: () => void; src: string; title: string }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  // Any click closes it, like tapping a photo viewer; the close button is there for keyboard and screen-reader users.
  return (
    <div aria-label={`Artwork for ${title}`} aria-modal="true" className="artwork-viewer" onClick={onClose} role="dialog">
      <img alt={`Artwork for ${title}`} src={src} />
      <button aria-label="Close artwork" className="control icon-control artwork-viewer-close" ref={closeRef} type="button">×</button>
    </div>
  );
}

function ChapterList({ chapters, currentIndex, onSelect }: { chapters: Chapter[]; currentIndex: number; onSelect: (seconds: number) => void }) {
  return (
    <section aria-label="Chapters" className="player-panel player-chapters">
      <ol className="chapter-list">
        {chapters.map((chapter, index) => {
          const link = safeChapterLink(chapter.url);
          const title = chapter.title || `Chapter ${index + 1}`;
          return (
            <li key={`${chapter.startSeconds}-${index}`}>
              <button
                aria-current={index === currentIndex ? "true" : undefined}
                aria-label={`Play from ${formatDuration(chapter.startSeconds)}: ${title}`}
                className="chapter-seek"
                onClick={() => onSelect(chapter.startSeconds)}
                type="button"
              >
                <span className="chapter-time">{formatDuration(chapter.startSeconds)}</span>
                <span className="chapter-title">{title}</span>
              </button>
              {link && <a aria-label={`Open link for ${title}`} className="chapter-link" href={link} rel="noopener noreferrer" target="_blank">↗</a>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
