import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { apiRequest } from "../../api/client";
import { type EpisodePage, LibraryEpisodeList, MutationStatus, Pagination, usePageParameter } from "./library";

export function RecentPage() {
  const page = usePageParameter();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState("");
  const recent = useQuery({ queryKey: ["recent", page], queryFn: () => apiRequest<EpisodePage>(`/api/episodes/recent?page=${page}` as "/api/episodes/recent") });
  return (
    <div className="library-content">
      <header><p className="eyebrow">Across your library</p><h1 id="library-heading" tabIndex={-1}>Recent Published</h1><p>Every episode, ordered from newest to oldest.</p></header>
      <MutationStatus value={status} />
      {recent.isPending && <section className="list-section" role="status">Loading recent episodes…</section>}
      {recent.isError && <section className="list-section"><p role="alert">We couldn’t load recent episodes.</p><button className="control button" onClick={() => void recent.refetch()} type="button">Try again</button></section>}
      {recent.data && <section aria-label="Recent Published episodes" className="list-section"><LibraryEpisodeList emptyDetail="Subscribe to a podcast or refresh your library." emptyTitle="No episodes yet" episodes={recent.data.items} queryClient={queryClient} setStatus={setStatus} /><Pagination basePath="/library/recent" hasNext={recent.data.hasNext} hasPrevious={recent.data.hasPrevious} page={page} /></section>}
    </div>
  );
}
