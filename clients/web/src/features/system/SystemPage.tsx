import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatBytes, formatDate, formatRelativeTime } from "../../lib/formatters";
import { type NetworkEventConnection, useNetworkEvents } from "./useNetworkEvents";

type System = components["schemas"]["System"];
type NetworkEvent = components["schemas"]["NetworkEvent"];

export function SystemPage() {
  const system = useQuery({ queryKey: ["system"], queryFn: () => apiRequest<System>("/api/system") });
  const networkEvents = useNetworkEvents(system.data?.networkEvents);

  return (
    <div className="system-page">
      <header><p className="eyebrow">Runtime overview</p><h1 id="system-heading" tabIndex={-1}>System</h1><p>Read-only application health, library statistics, and effective configuration.</p></header>
      {system.isPending && <section className="list-section" role="status">Loading system details…</section>}
      {system.isError && <section className="list-section"><p role="alert">We couldn’t load system details.</p><Button onClick={() => void system.refetch()} type="button">Try again</Button></section>}
      {system.data && <SystemDetails system={system.data} />}
      <NetworkEvents connection={networkEvents.connection} events={networkEvents.events} ready={networkEvents.loaded} />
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
  ];
  return <><DefinitionSection heading="Runtime" rows={runtimeRows} /><StatisticsSection statistics={system.statistics} /><DefinitionSection heading="Effective configuration" readOnly rows={configurationRows} /></>;
}

type Statistics = System["statistics"];
type StatisticTone = "orange" | "purple" | "blue" | "indigo" | "teal" | "brown" | "green";
type StatisticIconName = "subscriptions" | "episodes" | "inbox" | "upNext" | "inProgress" | "archived" | "completed";
interface StatisticTile { label: string; value: number; icon: StatisticIconName; tone: StatisticTone }

const numberFormat = new Intl.NumberFormat();

/** Library counts as tinted tiles, like the iOS System screen: rows of two, three and two, so no tile is left alone on a row. */
function StatisticsSection({ statistics }: { statistics: Statistics }) {
  const tiles: StatisticTile[] = [
    { label: "Subscriptions", value: statistics.feedCount, icon: "subscriptions", tone: "orange" },
    { label: "Episodes", value: statistics.episodeCount, icon: "episodes", tone: "purple" },
    { label: "Inbox", value: statistics.inboxCount, icon: "inbox", tone: "blue" },
    { label: "Up Next", value: statistics.queuedCount, icon: "upNext", tone: "indigo" },
    { label: "In progress", value: statistics.inProgressCount, icon: "inProgress", tone: "teal" },
    { label: "Archived", value: statistics.archivedCount, icon: "archived", tone: "brown" },
    { label: "Completed", value: statistics.completedCount, icon: "completed", tone: "green" },
  ];
  return (
    <section aria-labelledby="library-statistics-heading" className="system-section">
      <div className="section-heading"><h2 id="library-statistics-heading">Library statistics</h2></div>
      <dl className="statistic-tiles">
        {tiles.map((tile) => (
          <div className={`statistic-tile statistic-${tile.tone}`} key={tile.label}>
            <StatisticIcon name={tile.icon} />
            <dt>{tile.label}</dt>
            <dd>{numberFormat.format(tile.value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Line icons on a 24×24 grid, after the SF Symbols the iOS statistics tiles use. */
const statisticIconPaths: Record<StatisticIconName, string> = {
  subscriptions: "M4 9.5h16v10.5H4zM6 6.5h12M8 3.5h8",
  episodes: "M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2",
  inbox: "M3.5 13.5h5l1.5 2.5h4l1.5-2.5h5M5.5 5h13l2 8.5V19h-17v-5.5z",
  upNext: "M4 6h16M10 12h10M10 18h10M4 10.5l3.5 3-3.5 3",
  inProgress: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM10 8.5v7l5.5-3.5z",
  archived: "M3.5 5h17v4h-17zM5 9v10h14V9M10 13h4",
  completed: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8 12.2l2.7 2.7L16.2 9.4",
};

function StatisticIcon({ name }: { name: StatisticIconName }) {
  return (
    <svg aria-hidden="true" className="statistic-icon" fill="none" focusable="false" height="20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width="20">
      <path d={statisticIconPaths[name]} />
    </svg>
  );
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
