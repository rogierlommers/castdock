import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { formatRelativeTime } from "../../lib/formatters";
import { LibraryEpisodeList, MutationStatus } from "../library/library";

type History = components["schemas"]["History"];

export function HistoryPage() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState("");
  const history = useQuery({ queryKey: ["history"], queryFn: () => apiRequest<History>("/api/history") });

  return (
    <div className="history-page">
      <header className="page-heading">
        <p className="eyebrow">Your listening activity</p>
        <h1 id="history-heading" tabIndex={-1}>Play History</h1>
        <p>The 20 episodes you played most recently.</p>
        <button className="control secondary-button" disabled={history.isFetching} onClick={() => void history.refetch()} type="button">Refresh history</button>
      </header>
      <MutationStatus value={status} />
      {history.isPending && <section className="list-section" role="status">Loading play history…</section>}
      {history.isError && <section className="list-section"><p role="alert">We couldn’t load play history.</p><button className="control button" onClick={() => void history.refetch()} type="button">Try again</button></section>}
      {history.data && (
        <section aria-label="Recently played episodes" className="list-section">
          <LibraryEpisodeList
            emptyDetail="Episodes appear here after playback progress has been saved."
            emptyTitle="No play history yet"
            episodeSupplement={(episode) => episode.playbackUpdatedAt ? <span className="playback-timestamp">Played {formatRelativeTime(episode.playbackUpdatedAt)}</span> : null}
            episodes={history.data.items}
            incompleteLabel="In progress"
            queryClient={queryClient}
            setStatus={setStatus}
          />
        </section>
      )}
    </div>
  );
}
