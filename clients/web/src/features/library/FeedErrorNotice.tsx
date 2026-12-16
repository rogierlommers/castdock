import { type ReactNode, useId } from "react";


// Explains a feed's last refresh error. The raw server message stays
// available under "Technical details"; the summary is presentation only and
// falls back to a generic line for messages it does not recognise.
export function FeedErrorNotice({ error, children }: { error: string; children?: ReactNode }) {
  const titleId = useId();
  return (
    <div className="feed-error" role="note" aria-labelledby={titleId}>
      <span aria-hidden="true" className="feed-error-icon">!</span>
      <div className="feed-error-body">
        <p className="feed-error-title" id={titleId}>Last refresh failed</p>
        <p className="feed-error-hint">{feedErrorHint(error)}</p>
        <details className="feed-error-details">
          <summary>Technical details</summary>
          <code>{error}</code>
        </details>
        {children}
      </div>
    </div>
  );
}

export function feedErrorHint(error: string): string {
  const message = error.toLowerCase();
  if (message.includes("html document")) return "This address points to a web page, not a podcast feed. Links from Apple Podcasts or a publisher's website usually aren't feeds; subscribe with the podcast's RSS address instead.";
  const status = /unexpected http status (\d{3})/.exec(message)?.[1];
  if (status === "404" || status === "410") return `The publisher's server couldn't find this feed (HTTP ${status}). It may have moved or been removed.`;
  if (status === "401" || status === "403") return `The publisher's server refused access to this feed (HTTP ${status}).`;
  if (status?.startsWith("5")) return `The publisher's server had a problem (HTTP ${status}). This is often temporary.`;
  if (status) return `The publisher's server answered with an unexpected response (HTTP ${status}).`;
  if (message.includes("exceeds configured size limit") || message.includes("exceeds configured limit")) return "The feed is larger than this server allows. Raise CASTDOCK_MAX_FEED_BYTES to accept it.";
  if (message.includes("redirects")) return "The feed address redirected too many times.";
  if (message.includes("no such host")) return "The feed's host name couldn't be found. Check the address for typos.";
  if (message.includes("timeout") || message.includes("timed out") || message.includes("deadline exceeded")) return "The publisher's server didn't respond in time. This is often temporary.";
  if (message.includes("parse feed")) return "The feed couldn't be read. It may be malformed or not a podcast feed.";
  return "CastDock will try again on the next scheduled refresh, or you can refresh now.";
}
