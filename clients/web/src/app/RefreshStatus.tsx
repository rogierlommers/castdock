import { usePlayer } from "../player/PlayerProvider";

export function RefreshStatus() {
  const { lastRefreshAt, refreshFailed } = usePlayer();
  const refreshedAt = lastRefreshAt > 0 ? new Date(lastRefreshAt) : undefined;

  return (
    <footer className={`refresh-status${refreshFailed ? " refresh-status-error" : ""}`} aria-label="Library refresh status">
      {refreshFailed ? (
        <span role="status">Last refresh failed. Check your connection.</span>
      ) : refreshedAt ? (
        <span>Last refreshed: <time dateTime={refreshedAt.toISOString()}>{refreshedAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}</time></span>
      ) : (
        <span>Not refreshed yet</span>
      )}
    </footer>
  );
}
