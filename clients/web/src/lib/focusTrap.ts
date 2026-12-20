const FOCUSABLE = "button:not([disabled]), select:not([disabled]), input:not([disabled]), a[href]";

/**
 * Keeps Tab inside a modal dialog. Call it from a keydown handler for the Tab key: it wraps from
 * the last control to the first and back, and brings focus back in when it sits outside the
 * dialog, as it does after the focused control was removed or the backdrop was clicked. Disabled
 * controls cannot take focus and are never the first or last stop.
 */
export function trapTabKey(event: KeyboardEvent, dialog: HTMLElement | null) {
  if (!dialog) return;
  const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (items.length === 0) { event.preventDefault(); return; }
  const first = items[0];
  const last = items.at(-1)!;
  const active = document.activeElement;
  if (!dialog.contains(active)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
  else if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
}
