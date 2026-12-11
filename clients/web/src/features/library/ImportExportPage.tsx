import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ChangeEvent } from "react";

import { apiRequest } from "../../api/client";
import { Button } from "../../components/Control";
import { errorMessage, MutationStatus, refreshLibraryQueries } from "./library";
import { importQueryKey, type OPMLImport, type OPMLImportStatus, useOPMLImport } from "./opmlImport";

const dismissedImportStorageKey = "castdock.dismissedImportId";

function readDismissedImport() {
  try { return window.localStorage.getItem(dismissedImportStorageKey) ?? ""; } catch { return ""; }
}

function storeDismissedImport(id: string) {
  try { window.localStorage.setItem(dismissedImportStorageKey, id); } catch { /* Dismissal still applies for this page. */ }
}

export function ImportExportPage() {
  const queryClient = useQueryClient();
  const { job, running: importRunning } = useOPMLImport();
  const [dismissedImport, setDismissedImport] = useState(readDismissedImport);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  function dismissImport(id: string) {
    storeDismissedImport(id);
    setDismissedImport(id);
  }

  async function importOPML(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportMessage(`Uploading ${file.name}…`);
    const body = new FormData();
    body.append("opml", file);
    try {
      const accepted = await apiRequest<OPMLImport>("/api/library/import", { method: "POST", body });
      setImportMessage("");
      queryClient.setQueryData<OPMLImportStatus>(importQueryKey, { job: accepted });
      await refreshLibraryQueries(queryClient);
    } catch (error) {
      setImportMessage(errorMessage(error, "The OPML file couldn’t be imported."));
    } finally {
      input.value = "";
      setImporting(false);
    }
  }

  return (
    <div className="library-content">
      <header><p className="eyebrow">Move subscriptions</p><h1 id="library-heading" tabIndex={-1}>Import/export</h1><p>Podcast apps use OPML files to move subscriptions between each other.</p></header>
      <div className="opml-actions">
        <section aria-labelledby="opml-import-heading" className="list-section opml-action">
          <h2 id="opml-import-heading">Import from another app</h2>
          <p className="secondary-text">Choose an OPML file exported from your previous podcast app. Podcasts you already follow are skipped.</p>
          <label className="visually-hidden" htmlFor="opml-file">OPML file</label>
          <input accept=".opml,.xml,text/x-opml,application/xml,text/xml" className="visually-hidden" disabled={importing || importRunning} id="opml-file" onChange={(event) => void importOPML(event)} ref={fileInput} tabIndex={-1} type="file" />
          <Button disabled={importing || importRunning} onClick={() => fileInput.current?.click()} type="button">{importing ? "Uploading…" : importRunning ? "Import in progress…" : "Choose OPML file…"}</Button>
          <MutationStatus value={importMessage} />
          {job && (importRunning || job.id !== dismissedImport) && <ImportProgress job={job} onDismiss={() => dismissImport(job.id)} />}
        </section>
        <section aria-labelledby="opml-export-heading" className="list-section opml-action">
          <h2 id="opml-export-heading">Back up your subscriptions</h2>
          <p className="secondary-text">Download every subscription as an OPML file to keep as a backup or open in another app.</p>
          <a className="control secondary-button link-button" download href="/api/library/export.opml">Download OPML</a>
        </section>
      </div>
    </div>
  );
}

function ImportProgress({ job, onDismiss }: { job: OPMLImport; onDismiss: () => void }) {
  if (job.state === "running") {
    return (
      <div className="import-progress" role="status">
        <p><strong>Importing subscriptions</strong> <span className="secondary-text">{job.processed} of {job.total} feeds processed</span></p>
        <progress aria-label="OPML import progress" max={Math.max(job.total, 1)} value={job.processed} />
        <p className="secondary-text">You can keep using CastDock. New podcasts appear under Subscriptions as they’re fetched.</p>
      </div>
    );
  }
  const omitted = job.failuresOmitted;
  return (
    <div className="import-progress" role="status">
      <p><strong>{job.state === "canceled" ? "Import stopped before it finished" : "Import finished"}</strong></p>
      <ul className="import-summary">
        <li>{plural(job.imported, "new subscription")}{job.imported > 0 && ` (${job.refreshed} loaded)`}</li>
        <li>{job.skipped} already in your library</li>
        {job.failed > 0 && <li className="form-error">{job.failed} failed</li>}
        {job.canceled > 0 && <li>{job.canceled} not fetched yet; they load on the next scheduled refresh</li>}
      </ul>
      {job.failures.length > 0 && <details>
        <summary>Show failed feeds</summary>
        <ul className="import-failures">{job.failures.map((failure, index) => <li key={`${index}-${failure.url}`}><span className="import-failure-url">{failure.url}</span><span className="secondary-text">{failure.message}</span></li>)}</ul>
        {omitted > 0 && <p className="secondary-text">…and {omitted} more.</p>}
      </details>}
      <div><button className="control secondary-button" onClick={onDismiss} type="button">Dismiss</button></div>
    </div>
  );
}

export function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
