import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatBytes, formatDate, formatRelativeTime } from "../../lib/formatters";
import { type NetworkEventConnection, useNetworkEvents } from "./useNetworkEvents";

type System = components["schemas"]["System"];

export function SystemPage() {
  const system = useQuery({ queryKey: ["system"], queryFn: () => apiRequest<System>("/api/system") });
  const networkEvents = useNetworkEvents(system.data?.networkEvents);

  return (
    <div className="system-page">
      <header><p className="eyebrow">Runtime overview</p><h1 id="system-heading" tabIndex={-1}>System</h1><p>Read-only application health, library statistics, and effective configuration.</p></header>
      {system.isPending && <section className="list-section" role="status">Loading system details…</section>}
      {system.isError && <section className="list-section"><p role="alert">We couldn’t load system details.</p><Button onClick={() => void system.refetch()} type="button">Try again</Button></section>}
      {system.data && <SystemDetails system={system.data} />}
      <NetworkEvents connection={networkEvents.connection} events={networkEvents.events} />
    </div>
  );
}

function SystemDetails({ system }: { system: System }) {
  const runtimeRows: DefinitionRow[] = [
    ["CastDock version", system.runtime.applicationVersion],
    ["Go version", system.runtime.goVersion],
    ["Started", formatDate(system.runtime.startedAt)],
    ["Uptime", system.runtime.uptime],
    ["Database size", formatBytes(system.statistics.databaseBytes)],
    ["Latest feed scan", system.statistics.latestFeedScan ? formatRelativeTime(system.statistics.latestFeedScan) : "Never"],
  ];
  const statisticRows: DefinitionRow[] = [
    ["Subscriptions", system.statistics.feedCount],
    ["Total episodes", system.statistics.episodeCount],
    ["Inbox", system.statistics.inboxCount],
    ["Up Next", system.statistics.queuedCount],
    ["Archived", system.statistics.archivedCount],
    ["Completed", system.statistics.completedCount],
    ["In progress", system.statistics.inProgressCount],
  ];
  const configurationRows: DefinitionRow[] = [
    ["Listen address", system.configuration.listenAddress],
    ["Database path", system.configuration.databasePath],
    ["Refresh interval", system.configuration.refreshInterval],
    ["Refresh concurrency", system.configuration.refreshConcurrency],
    ["Feed HTTP timeout", system.configuration.httpTimeout],
    ["Maximum feed size", formatBytes(system.configuration.maxFeedBytes)],
    ["Maximum OPML size", formatBytes(system.configuration.maxOPMLBytes)],
    ["Maximum OPML feeds", system.configuration.maxOPMLFeeds],
    ["Allow private feeds", yesNo(system.configuration.allowPrivateFeeds)],
    ["Log level", system.configuration.logLevel],
    ["Access log enabled", yesNo(system.configuration.accessLogEnabled)],
    ["Authentication enabled", yesNo(system.configuration.authenticationEnabled)],
    ["Session lifetime", system.configuration.sessionTTL],
  ];
  return <><DefinitionSection heading="Runtime" rows={runtimeRows} /><DefinitionSection heading="Library statistics" rows={statisticRows} /><DefinitionSection heading="Effective configuration" readOnly rows={configurationRows} /></>;
}

type DefinitionRow = readonly [label: string, value: ReactNode];
function DefinitionSection({ heading, rows, readOnly = false }: { heading: string; rows: DefinitionRow[]; readOnly?: boolean }) {
  const id = `${heading.toLowerCase().replaceAll(" ", "-")}-heading`;
  return <section aria-labelledby={id} className="system-section"><div className="section-heading"><h2 id={id}>{heading}</h2>{readOnly && <span className="read-only-badge">Read only</span>}</div><dl className="configuration-list">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section>;
}

function NetworkEvents({ connection, events }: { connection: NetworkEventConnection; events: components["schemas"]["NetworkEvent"][] }) {
  return (
    <section aria-labelledby="network-events-heading" className="system-section">
      <div className="section-heading"><div><p className="eyebrow">Current process</p><h2 id="network-events-heading">Last network events</h2><p>Most recent client requests, newest first. Events are cleared when CastDock restarts.</p></div><span className={`read-only-badge connection-${connection}`} role="status">{connectionLabel(connection)}</span></div>
      {events.length === 0 ? <p className="empty-state">No client network events recorded since startup.</p> : <ol aria-label="Network events" className="network-event-list">{events.map((event, index) => <li key={`${event.occurredAt}-${event.method}-${event.path}-${index}`}><div className="network-event-summary"><strong>{event.description}</strong><span className="state-badge">{event.client}</span></div><p><time dateTime={event.occurredAt} title={formatDate(event.occurredAt)}>{formatRelativeTime(event.occurredAt)}</time> · <code>{event.method} {event.path}</code> · HTTP {event.status}</p></li>)}</ol>}
    </section>
  );
}

const yesNo = (value: boolean) => value ? "Yes" : "No";
const connectionLabel = (connection: NetworkEventConnection) => connection === "connecting" ? "Connecting" : connection === "live" ? "Live" : "Disconnected";
