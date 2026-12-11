import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { refreshLibraryQueries } from "./library";

export type OPMLImport = components["schemas"]["OPMLImport"];
export type OPMLImportStatus = components["schemas"]["OPMLImportStatus"];

export const importQueryKey = ["library-import"] as const;
const importPollMilliseconds = 1000;
const importFeedsRefreshMilliseconds = 3000;

/**
 * Observes the server-owned background OPML import. While it runs, the status is polled and the
 * subscription list is refreshed (throttled) so new cards fill in; when it settles, every Library
 * query is refreshed once.
 */
export function useOPMLImport() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: importQueryKey,
    queryFn: ({ signal }) => apiRequest<OPMLImportStatus>("/api/library/import", { signal }),
    refetchInterval: (query) => query.state.data?.job?.state === "running" ? importPollMilliseconds : false,
  });
  const job = status.data?.job;

  const feedsRefreshedAt = useRef({ processed: -1, at: 0 });
  useEffect(() => {
    if (job?.state !== "running") return;
    const last = feedsRefreshedAt.current;
    if (job.processed === last.processed || Date.now() - last.at < importFeedsRefreshMilliseconds) return;
    feedsRefreshedAt.current = { processed: job.processed, at: Date.now() };
    void queryClient.invalidateQueries({ queryKey: ["feeds"] });
  }, [job, queryClient]);

  const observedState = useRef<{ id: string; state: OPMLImport["state"] } | undefined>(undefined);
  useEffect(() => {
    const previous = observedState.current;
    observedState.current = job ? { id: job.id, state: job.state } : undefined;
    if (job && previous?.id === job.id && previous.state === "running" && job.state !== "running") void refreshLibraryQueries(queryClient);
  }, [job, queryClient]);

  return { job, running: job?.state === "running" };
}
