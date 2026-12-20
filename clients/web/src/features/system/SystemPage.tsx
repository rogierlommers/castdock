import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Navigate, NavLink, Route, Routes } from "react-router";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatBytes, formatDate, formatRelativeTime } from "../../lib/formatters";
import { NetworkTrafficSection } from "./StatisticsSection";
import { type NetworkEventConnection, useNetworkEvents } from "./useNetworkEvents";

type System = components["schemas"]["System"];
type NetworkEvent = components["schemas"]["NetworkEvent"];

const links = [
  { to: "/system", label: "General", end: true },
  { to: "/system/network-events", label: "Network events", end: false },
  { to: "/system/traffic", label: "Network traffic", end: false },
] as const;

export function SystemPage() {
  return (
    <div className="system-page">
      <header><p className="eyebrow">Runtime overview</p><h1 id="system-heading" tabIndex={-1}>System</h1><p>Read-only application health, statistics, and effective configuration.</p></header>
      <nav aria-label="System" className="library-nav">
        {links.map((link) => <NavLink className={({ isActive }) => `library-nav-link${isActive ? " active" : ""}`} end={link.end} key={link.to} to={link.to}>{link.label}</NavLink>)}
      </nav>
      <Routes>
        <Route index element={<SystemData>{(system) => <GeneralSections system={system} />}</SystemData>} />
        <Route path="network-events" element={<NetworkEventsPage />} />
        <Route path="traffic" element={<NetworkTrafficSection />} />
        <Route path="statistics" element={<Navigate replace to="/system/traffic" />} />
        <Route path="*" element={<section className="list-section"><h2>System page not found</h2><p>The requested System page isn’t available.</p></section>} />
      </Routes>
    </div>
  );
}

function useSystem() {
  return useQuery({ queryKey: ["system"], queryFn: () => apiRequest<System>("/api/system") });
}

/** Loads the system snapshot once for a tab, with loading and retry states. */
function SystemData({ children }: { children: (system: System) => ReactNode }) {
  const system = useSystem();
  if (system.isPending) return <section className="list-section" role="status">Loading system details…</section>;
  if (system.isError) return <section className="list-section"><p role="alert">We couldn’t load system details.</p><Button onClick={() => void system.refetch()} type="button">Try again</Button></section>;
  return <>{children(system.data)}</>;
}

/** The stream opens only while this tab is shown; the system snapshot seeds it. */
function NetworkEventsPage() {
  const system = useSystem();
  const networkEvents = useNetworkEvents(system.data?.networkEvents);
  return <NetworkEvents connection={networkEvents.connection} events={networkEvents.events} ready={networkEvents.loaded} />;
}

function GeneralSections({ system }: { system: System }) {
  const runtimeRows: DefinitionRow[] = [
    ["CastDock version", system.runtime.applicationVersion],
    ["Go version", system.runtime.goVersion],
    ["Started", formatDate(system.runtime.startedAt)],
    ["Uptime", system.runtime.uptime],
    ["Database size", formatBytes(system.statistics.databaseBytes)],
    ["Latest feed scan", system.statistics.latestFeedScan ? formatRelativeTime(system.statistics.latestFeedScan) : "Never"],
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
    ["Podcast directory", system.configuration.discoveryProvider],
    ["Host check enabled", yesNo(system.configuration.hostCheckEnabled)],
    ["Allowed hosts", system.configuration.allowedHosts.length > 0 ? system.configuration.allowedHosts.join(", ") : "None"],
  ];
  return <><DefinitionSection heading="Runtime" rows={runtimeRows} /><DefinitionSection heading="Server internals" rows={serverInternalsRows(system.server)} /><DefinitionSection heading="Effective configuration" readOnly rows={configurationRows} /></>;
}

const numberFormat = new Intl.NumberFormat();
const percentFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

/** Request counts, Go runtime memory and SQLite details for the running process. */
function serverInternalsRows(server: System["server"]): DefinitionRow[] {
  const errorRate = server.requestsServed === 0 ? 0 : (server.clientErrors + server.serverErrors) / server.requestsServed;
  return [
    ["Requests served", numberFormat.format(server.requestsServed)],
    ["Errors (4xx / 5xx)", `${numberFormat.format(server.clientErrors)} / ${numberFormat.format(server.serverErrors)} (${percentFormat.format(errorRate * 100)}%)`],
    ["Goroutines", numberFormat.format(server.goroutines)],
    ["Heap in use", formatBytes(server.heapInUseBytes)],
    ["Allocated since start", formatBytes(server.totalAllocBytes)],
    ["Garbage collections", numberFormat.format(server.gcCycles)],
    ["CPUs", numberFormat.format(server.cpus)],
    ["SQLite", [server.sqliteVersion, server.journalMode?.toUpperCase()].filter(Boolean).join(" · ") || "—"],
    ["Database pages", `${numberFormat.format(server.databasePages)} × ${formatBytes(server.databasePageSize)} (${numberFormat.format(server.databaseFreePages)} free)`],
  ];
}

type DefinitionRow = readonly [label: string, value: ReactNode];
function DefinitionSection({ heading, rows, readOnly = false }: { heading: string; rows: DefinitionRow[]; readOnly?: boolean }) {
  const id = `${heading.toLowerCase().replaceAll(" ", "-")}-heading`;
  return <section aria-labelledby={id} className="system-section"><div className="section-heading"><h2 id={id}>{heading}</h2>{readOnly && <span className="read-only-badge">Read only</span>}</div><dl className="configuration-list">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section>;
}

function NetworkEvents({ connection, events, ready }: { connection: NetworkEventConnection; events: NetworkEvent[]; ready: boolean }) {
  const rows = useMemo(() => withStableKeys(events), [events]);
  const fresh = useFreshKeys(rows.map((row) => row.key), ready);
  return (
    <section aria-labelledby="network-events-heading" className="system-section">
      <div className="section-heading"><div><p className="eyebrow">Current process</p><h2 id="network-events-heading">Last network events</h2><p>Most recent client requests, newest first. Events are cleared when CastDock restarts.</p></div><span className={`read-only-badge connection-${connection}`} role="status">{connectionLabel(connection)}</span></div>
      {rows.length === 0 ? <p className="empty-state">No client network events recorded since startup.</p> : (
        <ol aria-label="Network events" className="network-event-list">
          {rows.map(({ event, key }) => {
            const isNew = fresh.has(key);
            return (
              <li className={isNew ? "network-event network-event-new" : "network-event"} data-new={isNew || undefined} key={key}>
                <time className="network-event-time" dateTime={event.occurredAt} title={formatDate(event.occurredAt)}>{formatRelativeTime(event.occurredAt)}</time>
                <span className="network-event-description"><strong>{event.description}</strong>{isNew && <span className="network-event-new-badge">New</span>}</span>
                <code className="network-event-request" title={`${event.method} ${event.path}`}>{event.method} {event.path}</code>
                <span className={event.status >= 400 ? "network-event-status network-event-status-error" : "network-event-status"}><span className="visually-hidden">HTTP </span>{event.status}</span>
                <span className={`network-event-client client-${clientKind(event.client)}`}>{clientLabel(event.client)}</span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** How long a newly arrived event stays highlighted. */
const NEW_EVENT_HIGHLIGHT_MS = 4_000;

/**
 * Gives each event a key that survives newer events being prepended, so React keeps each row's DOM
 * node and its highlight. Identical events are numbered from the oldest, which never renumbers them.
 */
function withStableKeys(events: NetworkEvent[]) {
  const occurrences = new Map<string, number>();
  const keyed = new Array<{ event: NetworkEvent; key: string }>(events.length);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    const base = `${event.occurredAt}|${event.client}|${event.method}|${event.path}|${event.status}`;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    keyed[index] = { event, key: `${base}|${occurrence}` };
  }
  return keyed;
}

/**
 * Returns the keys that were not present in the previous snapshot, each for NEW_EVENT_HIGHLIGHT_MS.
 * The first loaded snapshot is the baseline, so opening the page highlights nothing.
 */
function useFreshKeys(keys: string[], ready: boolean) {
  const seen = useRef<Set<string> | undefined>(undefined);
  const [fresh, setFresh] = useState<ReadonlyMap<string, number>>(() => new Map());
  const signature = keys.join("\n");

  // Layout effect: the highlight is applied before the new rows are first painted.
  useLayoutEffect(() => {
    if (!ready) return;
    const current = signature === "" ? [] : signature.split("\n");
    const previous = seen.current;
    seen.current = new Set(current);
    if (previous === undefined) return;
    const added = current.filter((key) => !previous.has(key));
    if (added.length === 0) return;
    const expiresAt = Date.now() + NEW_EVENT_HIGHLIGHT_MS;
    setFresh((existing) => new Map([...existing, ...added.map((key) => [key, expiresAt] as const)]));
  }, [ready, signature]);

  useEffect(() => {
    if (fresh.size === 0) return;
    const nextExpiry = Math.min(...fresh.values());
    const timer = window.setTimeout(() => {
      const now = Date.now();
      setFresh((existing) => new Map([...existing].filter(([, expiresAt]) => expiresAt > now)));
    }, Math.max(0, nextExpiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [fresh]);

  return fresh;
}

/** Web and iOS get their own badge colours; any other or future client is neutral. */
const clientKind = (client: string) => {
  const normalized = client.toLowerCase();
  return normalized === "web" || normalized === "ios" ? normalized : "other";
};
const clientLabel = (client: string) => {
  const normalized = client.toLowerCase();
  if (normalized === "ios") return "iOS";
  if (normalized === "web") return "Web";
  return client === "" ? "Unknown" : client.charAt(0).toUpperCase() + client.slice(1);
};

const yesNo = (value: boolean) => value ? "Yes" : "No";
const connectionLabel = (connection: NetworkEventConnection) => connection === "connecting" ? "Connecting" : connection === "live" ? "Live" : "Disconnected";
