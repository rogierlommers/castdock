import { useEffect, useRef, useState } from "react";

import { formatDuration, formatPlayTimeLeft } from "../lib/formatters";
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
  useEffect(() => { setArtworkOpen(false); artworkOpenRef.current = false; }, [episode?.id]);
  if (!episode) return null;
  const openArtwork = () => { artworkOpenRef.current = true; setArtworkOpen(true); };
  const closeArtwork = () => { artworkOpenRef.current = false; setArtworkOpen(false); queueMicrotask(() => artworkButtonRef.current?.focus()); };
  const timeLeft = formatPlayTimeLeft(player.duration, player.currentTime, player.playbackRate);
  const chapters = listedChapters(chaptersQuery.data);
  const currentIndex = currentChapterIndex(chapters, player.currentTime);
  const previousStart = previousChapterStart(chapters, player.currentTime);
  const nextStart = nextChapterStart(chapters, player.currentTime);
  return (
    <div className="player-backdrop">
      <div aria-label={`Now playing ${episode.title}`} aria-modal="true" className="expanded-player" ref={dialogRef} role="dialog">
        <button aria-label="Close full player" autoFocus className="control icon-control player-close" onClick={player.closeExpanded} type="button">×</button>
        {episode.imageUrl
          ? <button aria-haspopup="dialog" aria-label="Show artwork full screen" className="player-artwork-button" onClick={openArtwork} ref={artworkButtonRef} type="button"><img alt="" className="player-artwork" src={episode.imageUrl} /></button>
          : <div aria-hidden="true" className="player-artwork artwork-placeholder">⌁</div>}
        <h2>{episode.title}</h2><p className="secondary-text">{episode.podcastTitle}</p>
        {currentIndex >= 0 && (
          <p aria-live="polite" className="player-current-chapter">
            <span className="secondary-text">Chapter {currentIndex + 1} of {chapters.length}</span> {chapters[currentIndex].title || `Chapter ${currentIndex + 1}`}
          </p>
        )}
        <input aria-label="Playback position" max={Math.max(player.duration, 1)} min="0" onChange={(event) => player.seekBy(Number(event.target.value) - player.currentTime)} type="range" value={Math.min(player.currentTime, Math.max(player.duration, 1))} />
        <div className="player-times"><span>{formatDuration(player.currentTime)}</span><span>{timeLeft ? `-${timeLeft}` : ""}</span></div>
        <div className="player-controls">
          {chapters.length > 0 && <button aria-label="Previous chapter" className="control icon-control" disabled={previousStart === undefined} onClick={() => previousStart !== undefined && player.seekTo(previousStart)} type="button">⏮</button>}
          <button aria-label="Rewind 15 seconds" className="control icon-control" onClick={() => player.seekBy(-15)} type="button">−15</button>
          <button aria-label={player.isPlaying ? "Pause" : "Play"} className="control player-play" onClick={() => void player.togglePlayback()} type="button">{player.isPlaying ? "Pause" : "Play"}</button>
          <button aria-label="Forward 15 seconds" className="control icon-control" onClick={() => player.seekBy(15)} type="button">+15</button>
          {chapters.length > 0 && <button aria-label="Next chapter" className="control icon-control" disabled={nextStart === undefined} onClick={() => nextStart !== undefined && player.seekTo(nextStart)} type="button">⏭</button>}
        </div>
        <label className="field">Playback speed<select value={player.playbackRate} onChange={(event) => void player.setPlaybackRate(Number(event.target.value))}>{PLAYBACK_RATES.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}</select></label>
        <button className="control secondary-button" onClick={() => void player.markPlayed()} type="button">Mark as played</button>
        {(player.error || player.rateError) && <p className="form-error" role="alert">{player.rateError || player.error}</p>}
        {chapters.length > 0 && <ChapterList chapters={chapters} currentIndex={currentIndex} onSelect={player.seekTo} />}
        <details><summary>Show notes</summary><ShowNotes fallback={episode.description} html={episode.descriptionHtml} /></details>
        {artworkOpen && episode.imageUrl && <ArtworkViewer onClose={closeArtwork} src={episode.imageUrl} title={episode.title} />}
      </div>
    </div>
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
    <details className="player-chapters">
      <summary>Chapters ({chapters.length})</summary>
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
    </details>
  );
}
