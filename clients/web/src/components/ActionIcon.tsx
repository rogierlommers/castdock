export type ActionIconName =
  | "play"
  | "playNext"
  | "playLast"
  | "archive"
  | "played"
  | "notes"
  | "moveUp"
  | "moveDown"
  | "addToQueue"
  | "removeFromQueue"
  | "delete";

/** Line icons drawn on a 24×24 grid in the current text color, after the SF Symbols the iOS app uses. */
const paths: Record<ActionIconName, string> = {
  play: "M8 5.5v13l10.5-6.5L8 5.5z",
  playNext: "M4 6h16M10 12h10M10 18h10M4 10.5l3.5 3-3.5 3",
  playLast: "M4 6h16M4 12h16M10 18h10M4 15.5l3.5 3-3.5 3",
  archive: "M3.5 5h17v4h-17zM5 9v10h14V9M10 13h4",
  played: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8 12.2l2.7 2.7L16.2 9.4",
  notes: "M6 3.5h8l4 4V20.5H6zM14 3.5v4h4M9 12h6M9 15.5h6",
  moveUp: "M12 19V5M6 11l6-6 6 6",
  moveDown: "M12 5v14M6 13l6 6 6-6",
  addToQueue: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 8v8M8 12h8",
  removeFromQueue: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8 12h8",
  delete: "M4 6.5h16M9.5 6.5V4h5v2.5M6.5 6.5l1 13.5h9l1-13.5M10 10.5v6M14 10.5v6",
};

export function ActionIcon({ name }: { name: ActionIconName }) {
  const filled = name === "play";
  return (
    <svg aria-hidden="true" className="action-icon" fill={filled ? "currentColor" : "none"} focusable="false" height="20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={filled ? 1.5 : 1.8} viewBox="0 0 24 24" width="20">
      <path d={paths[name]} />
    </svg>
  );
}
