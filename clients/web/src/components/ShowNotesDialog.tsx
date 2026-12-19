import { type MouseEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { Episode } from "../player/PlayerProvider";
import { ArtworkViewer } from "./ArtworkViewer";
import { ShowNotes } from "./ShowNotes";

type NotesEpisode = Pick<Episode, "title" | "podcastTitle" | "imageUrl" | "description" | "descriptionHtml">;

/**
 * An episode's show notes in an overlay, like the iOS show notes sheet: artwork that opens full
 * screen, the titles, and the sanitized notes in a scrolling body. Escape, the close button or a
 * click on the backdrop closes it, and focus returns to the control that opened it. It renders into
 * document.body above the full player, and handles Escape and Tab in the capture phase so the full
 * player's own handlers never see them; while the artwork viewer is open it leaves the keys to it.
 */
export function ShowNotesDialog({ episode, onClose }: { episode: NotesEpisode; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [artworkOpen, setArtworkOpen] = useState(false);
  const artworkOpenRef = useRef(false);
  artworkOpenRef.current = artworkOpen;
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (artworkOpenRef.current) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCloseRef.current(); return; }
      if (event.key !== "Tab") return;
      event.stopPropagation();
      const items = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>("button, a[href]") ?? []);
      if (items.length === 0) { event.preventDefault(); return; }
      const first = items[0]; const last = items.at(-1)!;
      const active = document.activeElement;
      if (!dialogRef.current?.contains(active)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", keydown, true);
    return () => { document.removeEventListener("keydown", keydown, true); queueMicrotask(() => opener?.focus()); };
  }, []);
  // React bubbles clicks through portals, so only a click on the backdrop itself closes the notes.
  const closeFromBackdrop = (event: MouseEvent) => { if (event.target === event.currentTarget) onClose(); };
  return createPortal(
    <div className="notes-backdrop" onClick={closeFromBackdrop}>
      <div aria-label={`Show notes for ${episode.title}`} aria-modal="true" className="notes-dialog" ref={dialogRef} role="dialog">
        <header className="notes-dialog-header">
          {episode.imageUrl
            ? <button aria-haspopup="dialog" aria-label="Show artwork full screen" className="episode-notes-artwork" onClick={() => setArtworkOpen(true)} type="button"><img alt="" src={episode.imageUrl} /></button>
            : <span aria-hidden="true" className="artwork-placeholder">⌁</span>}
          <div className="notes-dialog-titles">
            <h2>{episode.title}</h2>
            <p className="secondary-text">{episode.podcastTitle}</p>
          </div>
          <button aria-label="Close show notes" className="notes-dialog-close" onClick={onClose} ref={closeRef} type="button"><span aria-hidden="true">×</span></button>
        </header>
        <div className="notes-dialog-body">
          <ShowNotes fallback={episode.description} html={episode.descriptionHtml} />
        </div>
      </div>
      {artworkOpen && episode.imageUrl && <ArtworkViewer onClose={() => setArtworkOpen(false)} src={episode.imageUrl} title={episode.title} />}
    </div>,
    document.body,
  );
}
