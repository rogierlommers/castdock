import { useQuery } from "@tanstack/react-query";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { LibraryChaptersSection, LibraryCountsSection, LibraryTriviaSection } from "../system/StatisticsSection";

type System = components["schemas"]["System"];

/** Library counts, trivia, and chapter sources and audio formats; all come from the system snapshot shared with the System page. */
export function StatisticsPage() {
  const system = useQuery({ queryKey: ["system"], queryFn: () => apiRequest<System>("/api/system") });
  return (
    <div className="library-content">
      <h1 className="visually-hidden" id="library-heading" tabIndex={-1}>Statistics</h1>
      {system.isPending && <section className="list-section" role="status">Loading statistics…</section>}
      {system.isError && <section className="list-section"><p role="alert">We couldn’t load library statistics.</p><Button onClick={() => void system.refetch()} type="button">Try again</Button></section>}
      {system.data && <><LibraryCountsSection statistics={system.data.statistics} /><LibraryTriviaSection statistics={system.data.statistics} /><LibraryChaptersSection statistics={system.data.statistics} /></>}
    </div>
  );
}
