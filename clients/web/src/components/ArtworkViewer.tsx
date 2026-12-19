import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

/**
 * Episode artwork as large as the window allows, like the iOS artwork viewer. Any click or Escape
 * closes it and focus returns to the control that opened it. It renders into document.body so no
 * row or dialog stacking context can clip it, and handles its keys before any surrounding dialog.
 */
export function ArtworkViewer({ onClose, src, title }: { onClose: () => void; src: string; title: string }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    // Capture phase, so a surrounding dialog's own Escape and Tab handling never sees these keys.
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCloseRef.current(); }
      else if (event.key === "Tab") { event.preventDefault(); event.stopPropagation(); }
    };
    document.addEventListener("keydown", keydown, true);
    return () => { document.removeEventListener("keydown", keydown, true); queueMicrotask(() => opener?.focus()); };
  }, []);
  // Any click closes it, like tapping a photo viewer; the close button is there for keyboard and screen-reader users.
  return createPortal(
    <div aria-label={`Artwork for ${title}`} aria-modal="true" className="artwork-viewer" onClick={onClose} role="dialog">
      <img alt={`Artwork for ${title}`} src={src} />
      <button aria-label="Close artwork" className="control icon-control artwork-viewer-close" ref={closeRef} type="button">×</button>
    </div>,
    document.body,
  );
}
