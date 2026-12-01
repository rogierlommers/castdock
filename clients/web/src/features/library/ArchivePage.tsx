import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { apiRequest } from "../../api/client";
import { Button } from "../../components/Control";
import { type EpisodePage, LibraryEpisodeList, MutationStatus, Pagination, usePageParameter } from "./library";

export function ArchivePage() {
  const page = usePageParameter();
  const [searchParams] = useSearchParams();
  const query = searchParams.get("q")?.trim() ?? "";
  const navigate = useNavigate();
  const [status, setStatus] = useState("");
  const archive = useQuery({
    queryKey: ["archive", query, page],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      params.set("page", String(page));
      return apiRequest<EpisodePage>(`/api/episodes/archive?${params.toString()}` as "/api/episodes/archive", { signal });
    },
  });

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextQuery = String(new FormData(event.currentTarget).get("q") ?? "").trim();
    const params = new URLSearchParams();
    if (nextQuery) params.set("q", nextQuery);
    params.set("page", "1");
    void navigate(`/library/archive?${params.toString()}`);
  }

  return (
    <div className="library-content">
      <header><p className="eyebrow">Processed episodes</p><h1 id="library-heading" tabIndex={-1}>Archive</h1><p>Browse history and bring anything back into Up Next.</p></header>
      <MutationStatus value={status} />
      <form className="list-section library-form search-form" onSubmit={search}><label className="field" htmlFor="archive-search">Search archived episodes<input defaultValue={query} id="archive-search" key={query} name="q" placeholder="Episode or podcast title" type="search" /></label><Button type="submit">Search</Button></form>
      {archive.isPending && <section className="list-section" role="status">Loading archived episodes…</section>}
      {archive.isError && <section className="list-section"><p role="alert">We couldn’t load archived episodes.</p><Button onClick={() => void archive.refetch()} type="button">Try again</Button></section>}
      {archive.data && <section aria-label="Archived episodes" className="list-section"><LibraryEpisodeList archiveEnabled={false} emptyDetail={query ? "Try another search." : "Processed and historical episodes will appear here."} emptyTitle="No archived episodes found" episodes={archive.data.items} setStatus={setStatus} /><Pagination basePath="/library/archive" hasNext={archive.data.hasNext} hasPrevious={archive.data.hasPrevious} page={page} query={query} /></section>}
    </div>
  );
}
