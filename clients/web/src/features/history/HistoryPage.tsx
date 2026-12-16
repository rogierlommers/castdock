import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatRelativeTime } from "../../lib/formatters";
import { LibraryEpisodeList, MutationStatus } from "../library/library";
import { ListeningTimeTiles } from "../system/StatisticsSection";

type History = components["schemas"]["History"];
type System = components["schemas"]["System"];

export function HistoryPage() {
  const [status, setStatus] = useState("");
  const history = useQuery({ queryKey: ["history"], queryFn: ({ signal }) => apiRequest<History>("/api/history", { signal }) });
  // Listening totals come from the system snapshot shared with the System and Library pages; without it the tiles stay hidden.
  const system = useQuery({ queryKey: ["system"], queryFn: () => apiRequest<System>("/api/system"), retry: false });
  const listening = system.data?.statistics?.listening;

  return (
    <div className="history-page">
      <header className="page-heading history-heading">
        <div>
          <p className="eyebrow">Your listening activity</p>
          <h1 id="history-heading" tabIndex={-1}>Play History</h1>
        </div>
        <button className="control secondary-button" disabled={history.isFetching} onClick={() => { void history.refetch(); void system.refetch(); }} type="button">Refresh history</button>
      </header>
      {listening && <section aria-label="Listening totals" className="history-totals"><ListeningTimeTiles listening={listening} /></section>}
      <MutationStatus value={status} />
      {history.isPending && <section className="list-section" role="status">Loading play history…</section>}
      {history.isError && <section className="list-section"><p role="alert">We couldn’t load play history.</p><Button onClick={() => void history.refetch()} type="button">Try again</Button></section>}
      {history.data && (
        <section aria-label="Recently played episodes" className="list-section">
          <LibraryEpisodeList
            emptyDetail="Episodes appear here after playback progress has been saved."
            emptyTitle="No play history yet"
            episodeSupplement={(episode) => episode.playbackUpdatedAt ? <span className="playback-timestamp">Played {formatRelativeTime(episode.playbackUpdatedAt)}</span> : null}
            episodes={history.data.items}
            incompleteLabel="In progress"
            setStatus={setStatus}
          />
        </section>
      )}
    </div>
  );
}
