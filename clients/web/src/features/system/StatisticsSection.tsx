import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatBytes, formatDate, formatSpan } from "../../lib/formatters";

type System = components["schemas"]["System"];
type Statistics = System["statistics"];
type ServerInternals = System["server"];
type EpisodeHighlight = components["schemas"]["EpisodeHighlight"];
type Traffic = components["schemas"]["SystemTraffic"];
type TrafficRange = Traffic["range"];

type StatisticTone = "orange" | "purple" | "blue" | "indigo" | "teal" | "brown" | "green";
type StatisticIconName = "subscriptions" | "episodes" | "inbox" | "upNext" | "inProgress" | "archived" | "completed" | "listened" | "average";
interface StatisticTile { label: string; value: number; icon: StatisticIconName; tone: StatisticTone }

const numberFormat = new Intl.NumberFormat();
const decimalFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

/** Listening and library facts, network traffic, and server internals. */
export function StatisticsSection({ statistics, server }: { statistics: Statistics; server: ServerInternals }) {
  return (
    <section aria-labelledby="statistics-heading" className="system-section statistics-section">
      <div className="section-heading"><h2 id="statistics-heading">Statistics</h2></div>
      <div className="statistic-groups">
        <ListeningGroup statistics={statistics} />
      </div>
      <TrafficGroup />
      <div className="statistic-groups">
        <ChaptersAndFormatsGroup statistics={statistics} />
        <ServerInternalsGroup server={server} />
      </div>
    </section>
  );
}

/** Library counts as tinted tiles, like the iOS System screen: rows of two, three and two, so no tile is left alone on a row. */
export function LibraryCountsSection({ statistics }: { statistics: Statistics }) {
  return (
    <section aria-labelledby="library-counts-heading" className="system-section statistics-section">
      <div className="section-heading"><h2 id="library-counts-heading">Library</h2></div>
      <StatisticTiles statistics={statistics} />
    </section>
  );
}

/** Time listened and the average episode length as two tinted tiles, shown above Play History. */
export function ListeningTimeTiles({ listening }: { listening: Statistics["listening"] }) {
  return (
    <TileList className="statistic-tiles statistic-tiles-pair" tiles={[
      { label: "Time listened", value: formatSpan(listening.listenedSeconds), icon: "listened", tone: "green" },
      { label: "Average episode", value: formatSpan(listening.averageEpisodeSeconds), icon: "average", tone: "purple" },
    ]} />
  );
}

function StatisticTiles({ statistics }: { statistics: Statistics }) {
  const tiles: StatisticTile[] = [
    { label: "Subscriptions", value: statistics.feedCount, icon: "subscriptions", tone: "orange" },
    { label: "Episodes", value: statistics.episodeCount, icon: "episodes", tone: "purple" },
    { label: "Inbox", value: statistics.inboxCount, icon: "inbox", tone: "blue" },
    { label: "Up Next", value: statistics.queuedCount, icon: "upNext", tone: "indigo" },
    { label: "In progress", value: statistics.inProgressCount, icon: "inProgress", tone: "teal" },
    { label: "Archived", value: statistics.archivedCount, icon: "archived", tone: "brown" },
    { label: "Completed", value: statistics.completedCount, icon: "completed", tone: "green" },
  ];
  return <TileList className="statistic-tiles" tiles={tiles.map((tile) => ({ ...tile, value: numberFormat.format(tile.value) }))} />;
}

function TileList({ className, tiles }: { className: string; tiles: (Omit<StatisticTile, "value"> & { value: string })[] }) {
  return (
    <dl className={className}>
      {tiles.map((tile) => (
        <div className={`statistic-tile statistic-${tile.tone}`} key={tile.label}>
          <StatisticIcon name={tile.icon} />
          <dt>{tile.label}</dt>
          <dd>{tile.value}</dd>
        </div>
      ))}
    </dl>
  );
}

type FactRow = readonly [label: string, value: ReactNode];

function StatisticGroup({ heading, children }: { heading: string; children: ReactNode }) {
  const id = `${useId()}-heading`;
  return <section aria-labelledby={id} className="statistic-group"><h3 id={id}>{heading}</h3>{children}</section>;
}

function FactList({ rows }: { rows: FactRow[] }) {
  return <dl className="fact-list">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function ListeningGroup({ statistics }: { statistics: Statistics }) {
  const listening = statistics.listening;
  return (
    <StatisticGroup heading="Listening">
      <FactList rows={[
        ["Whole library", formatSpan(listening.librarySeconds)],
        ["Longest episode", listening.longestEpisode ? <Highlight episode={listening.longestEpisode} detail={formatSpan(listening.longestEpisode.durationSeconds)} /> : "—"],
      ]} />
    </StatisticGroup>
  );
}

/** Library facts: oldest and newest episodes, busiest show, publishing pace and feed health counts. */
export function LibraryTriviaSection({ statistics }: { statistics: Statistics }) {
  const trivia = statistics.trivia;
  const perWeek = trivia.episodesLast30Days / (30 / 7);
  return (
    <section aria-labelledby="library-trivia-heading" className="system-section statistics-section">
      <div className="section-heading"><h2 id="library-trivia-heading">Library trivia</h2></div>
      <FactList rows={[
        ["Oldest episode", trivia.oldestEpisode ? <Highlight episode={trivia.oldestEpisode} detail={publishedDate(trivia.oldestEpisode)} /> : "—"],
        ["Newest episode", trivia.newestEpisode ? <Highlight episode={trivia.newestEpisode} detail={publishedDate(trivia.newestEpisode)} /> : "—"],
        ["Busiest show", trivia.busiestFeed ? <span className="fact-highlight"><span>{trivia.busiestFeed.title || "Untitled show"}</span><small>{numberFormat.format(trivia.busiestFeed.episodeCount)} episodes</small></span> : "—"],
        ["Published last 30 days", `${numberFormat.format(trivia.episodesLast30Days)} (${decimalFormat.format(perWeek)} a week)`],
        ["Episodes per show", decimalFormat.format(trivia.averageEpisodesPerFeed)],
        ["Quiet for 90 days", `${numberFormat.format(trivia.staleFeedCount)} ${plural(trivia.staleFeedCount, "show")}`],
        ["Last refresh failed", `${numberFormat.format(trivia.failingFeedCount)} ${plural(trivia.failingFeedCount, "show")}`],
      ]} />
    </section>
  );
}

function Highlight({ episode, detail }: { episode: EpisodeHighlight; detail: string }) {
  return <span className="fact-highlight"><span>{episode.title || "Untitled episode"}</span><small>{episode.feedTitle || "Untitled show"} · {detail}</small></span>;
}

function ChaptersAndFormatsGroup({ statistics }: { statistics: Statistics }) {
  const chapters = statistics.chapters;
  const chapterRows: ProportionRow[] = [
    { label: "Podlove (inline)", value: chapters.podlove },
    { label: "Podcasting 2.0 JSON", value: chapters.json },
    { label: "ID3 tags", value: chapters.id3 },
    { label: "No chapters", value: chapters.none },
    { label: "Pending lookup", value: chapters.pending },
    { label: "Lookup failed", value: chapters.failed },
  ];
  return (
    <StatisticGroup heading="Chapters and formats">
      <h4 className="statistic-subheading">Chapter sources</h4>
      <ProportionList rows={chapterRows} />
      <h4 className="statistic-subheading">Audio formats</h4>
      {statistics.formats.length === 0 ? <p className="empty-state">No episodes yet.</p> : <ProportionList rows={statistics.formats.map((format) => ({ label: format.type, value: format.count }))} />}
    </StatisticGroup>
  );
}

interface ProportionRow { label: string; value: number }

/** Counts with a thin bar showing each row's share of the list's total. */
function ProportionList({ rows }: { rows: ProportionRow[] }) {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  return (
    <dl className="proportion-list">
      {rows.map((row) => {
        const share = total === 0 ? 0 : row.value / total;
        return (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{numberFormat.format(row.value)}<span className="visually-hidden"> ({Math.round(share * 100)}%)</span></dd>
            <span aria-hidden="true" className="proportion-track"><span className="proportion-fill" style={{ inlineSize: `${share * 100}%` }} /></span>
          </div>
        );
      })}
    </dl>
  );
}

function ServerInternalsGroup({ server }: { server: ServerInternals }) {
  const errorRate = server.requestsServed === 0 ? 0 : (server.clientErrors + server.serverErrors) / server.requestsServed;
  const rows: FactRow[] = [
    ["Requests served", numberFormat.format(server.requestsServed)],
    ["Errors (4xx / 5xx)", `${numberFormat.format(server.clientErrors)} / ${numberFormat.format(server.serverErrors)} (${decimalFormat.format(errorRate * 100)}%)`],
    ["Goroutines", numberFormat.format(server.goroutines)],
    ["Heap in use", formatBytes(server.heapInUseBytes)],
    ["Allocated since start", formatBytes(server.totalAllocBytes)],
    ["Garbage collections", numberFormat.format(server.gcCycles)],
    ["CPUs", numberFormat.format(server.cpus)],
    ["SQLite", [server.sqliteVersion, server.journalMode?.toUpperCase()].filter(Boolean).join(" · ") || "—"],
    ["Database pages", `${numberFormat.format(server.databasePages)} × ${formatBytes(server.databasePageSize)} (${numberFormat.format(server.databaseFreePages)} free)`],
  ];
  return <StatisticGroup heading="Server internals"><FactList rows={rows} /></StatisticGroup>;
}

const trafficRanges: { value: TrafficRange; label: string }[] = [
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];

function TrafficGroup() {
  const [range, setRange] = useState<TrafficRange>("24h");
  const traffic = useQuery({
    queryKey: ["system-traffic", range],
    queryFn: () => apiRequest<Traffic>(`/api/system/traffic?range=${range}` as "/api/system/traffic"),
    placeholderData: (previous) => previous,
  });
  return (
    <section aria-labelledby="network-traffic-heading" className="statistic-group traffic-group">
      <div className="traffic-heading">
        <div><h3 id="network-traffic-heading">Network traffic</h3><p>Message bodies sent and received, kept for 30 days.</p></div>
        <div aria-label="Traffic range" className="range-picker" role="group">
          {trafficRanges.map((option) => (
            <button aria-pressed={range === option.value} className="range-option" key={option.value} onClick={() => setRange(option.value)} type="button">{option.label}</button>
          ))}
        </div>
      </div>
      {traffic.isPending && <p className="empty-state">Loading traffic…</p>}
      {traffic.isError && <p role="alert">We couldn’t load traffic. <Button onClick={() => void traffic.refetch()} type="button">Try again</Button></p>}
      {traffic.data && <TrafficDetails traffic={traffic.data} />}
    </section>
  );
}

function TrafficDetails({ traffic }: { traffic: Traffic }) {
  const clientBytes = traffic.client.bytesIn + traffic.client.bytesOut;
  const upstreamBytes = traffic.upstream.bytesIn + traffic.upstream.bytesOut;
  return (
    <>
      <dl className="traffic-totals">
        <div className="traffic-total traffic-client"><dt><span aria-hidden="true" className="traffic-swatch" />Clients</dt><dd>{formatBytes(clientBytes)}</dd><small>{numberFormat.format(traffic.client.requests)} {plural(traffic.client.requests, "request")}</small></div>
        <div className="traffic-total traffic-upstream"><dt><span aria-hidden="true" className="traffic-swatch" />Internet</dt><dd>{formatBytes(upstreamBytes)}</dd><small>{numberFormat.format(traffic.upstream.requests)} {plural(traffic.upstream.requests, "request")}</small></div>
      </dl>
      <TrafficChart traffic={traffic} />
      {traffic.categories.length === 0 ? <p className="empty-state">No traffic recorded in this range.</p> : (
        <div className="traffic-table-wrapper">
          <table className="traffic-table">
            <caption className="visually-hidden">Traffic by kind of request</caption>
            <thead><tr><th scope="col">Request</th><th scope="col">Source</th><th scope="col">Requests</th><th scope="col">Total</th><th className="traffic-optional" scope="col">Received</th><th className="traffic-optional" scope="col">Sent</th><th className="traffic-optional" scope="col">Average</th><th className="traffic-optional" scope="col">Errors</th></tr></thead>
            <tbody>
              {traffic.categories.map((category) => (
                <tr key={`${category.direction}-${category.category}`}>
                  <th scope="row">{category.category}</th>
                  <td><span className={`traffic-source traffic-${category.direction}`}><span aria-hidden="true" className="traffic-swatch" />{category.direction === "client" ? "Client" : "Internet"}</span></td>
                  <td>{numberFormat.format(category.requests)}</td>
                  <td>{formatBytes(category.bytesIn + category.bytesOut)}</td>
                  <td className="traffic-optional">{formatBytes(category.bytesIn)}</td>
                  <td className="traffic-optional">{formatBytes(category.bytesOut)}</td>
                  <td className="traffic-optional">{formatMillis(category.averageMillis)}</td>
                  <td className="traffic-optional">{numberFormat.format(category.errors)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {traffic.clients.length > 0 && (
        <p className="traffic-clients">By client: {traffic.clients.map((client) => `${clientLabel(client.client)} ${formatBytes(client.bytesIn + client.bytesOut)}`).join(" · ")}</p>
      )}
    </>
  );
}

const DEFAULT_CHART_WIDTH = 720;
const CHART_HEIGHT = 168;
const PLOT_TOP = 8;
const PLOT_BOTTOM = 24;
const PLOT_LEFT = 56;

/** Stacked bars per bucket: client volume at the baseline, internet volume above it. */
function TrafficChart({ traffic }: { traffic: Traffic }) {
  const [active, setActive] = useState<number | undefined>(undefined);
  const [figure, CHART_WIDTH] = useElementWidth<HTMLElement>(DEFAULT_CHART_WIDTH);
  const series = traffic.series;
  const totals = series.map((point) => point.clientBytes + point.upstreamBytes);
  const max = Math.max(...totals, 0);
  const scaleMax = max === 0 ? 1 : max;
  const plotHeight = CHART_HEIGHT - PLOT_TOP - PLOT_BOTTOM;
  const plotWidth = CHART_WIDTH - PLOT_LEFT;
  const slot = plotWidth / Math.max(series.length, 1);
  const barWidth = Math.max(2, slot * 0.66);
  const y = (bytes: number) => (bytes / scaleMax) * plotHeight;
  const baseline = CHART_HEIGHT - PLOT_BOTTOM;
  const labelIndexes = series.length === 0 ? [] : CHART_WIDTH < 360 ? [0, series.length - 1] : [0, Math.floor(series.length / 2), series.length - 1];
  const point = active === undefined ? undefined : series[active];
  const summary = `Traffic per ${bucketLabel(traffic.bucketSeconds)} over ${rangeLabel(traffic.range)}. Peak ${formatBytes(max)}.`;

  return (
    <figure className="traffic-chart" onMouseLeave={() => setActive(undefined)} ref={figure}>
      <svg aria-label={summary} height={CHART_HEIGHT} role="img" viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} width={CHART_WIDTH}>
        <line className="traffic-gridline" x1={PLOT_LEFT} x2={CHART_WIDTH} y1={PLOT_TOP} y2={PLOT_TOP} />
        <line className="traffic-gridline" x1={PLOT_LEFT} x2={CHART_WIDTH} y1={PLOT_TOP + plotHeight / 2} y2={PLOT_TOP + plotHeight / 2} />
        <line className="traffic-axis" x1={PLOT_LEFT} x2={CHART_WIDTH} y1={baseline} y2={baseline} />
        <text className="traffic-axis-label" textAnchor="end" x={PLOT_LEFT - 8} y={PLOT_TOP + 4}>{formatBytes(max)}</text>
        <text className="traffic-axis-label" textAnchor="end" x={PLOT_LEFT - 8} y={PLOT_TOP + plotHeight / 2 + 4}>{formatBytes(max / 2)}</text>
        <text className="traffic-axis-label" textAnchor="end" x={PLOT_LEFT - 8} y={baseline + 4}>0</text>
        {series.map((entry, index) => {
          const x = PLOT_LEFT + index * slot + (slot - barWidth) / 2;
          const clientHeight = y(entry.clientBytes);
          const upstreamHeight = y(entry.upstreamBytes);
          const gap = clientHeight > 0 && upstreamHeight > 0 ? 2 : 0;
          return (
            <g className={active === index ? "traffic-bar traffic-bar-active" : "traffic-bar"} key={entry.start}>
              {clientHeight > 0 && <rect className="traffic-mark-client" height={clientHeight} rx={Math.min(2, barWidth / 4)} width={barWidth} x={x} y={baseline - clientHeight} />}
              {upstreamHeight > 0 && <rect className="traffic-mark-upstream" height={Math.max(upstreamHeight - gap, 1)} rx={Math.min(2, barWidth / 4)} width={barWidth} x={x} y={baseline - clientHeight - upstreamHeight} />}
              <rect className="traffic-hit" height={plotHeight + PLOT_TOP} onMouseEnter={() => setActive(index)} width={slot} x={PLOT_LEFT + index * slot} y={0} />
            </g>
          );
        })}
        {labelIndexes.map((index) => (
          <text className="traffic-axis-label" key={index} textAnchor={index === 0 ? "start" : index === series.length - 1 ? "end" : "middle"} x={index === 0 ? PLOT_LEFT : index === series.length - 1 ? CHART_WIDTH : PLOT_LEFT + index * slot + slot / 2} y={CHART_HEIGHT - 6}>{bucketTime(series[index].start, traffic.bucketSeconds)}</text>
        ))}
      </svg>
      {point && active !== undefined && (
        <div aria-hidden="true" className="traffic-tooltip" style={tooltipPosition((PLOT_LEFT + active * slot + slot / 2) / CHART_WIDTH)}>
          <strong>{bucketTime(point.start, traffic.bucketSeconds, true)}</strong>
          <span className="traffic-client"><span aria-hidden="true" className="traffic-swatch" />Clients {formatBytes(point.clientBytes)}</span>
          <span className="traffic-upstream"><span aria-hidden="true" className="traffic-swatch" />Internet {formatBytes(point.upstreamBytes)}</span>
        </div>
      )}
      <details className="traffic-data">
        <summary>Show chart data</summary>
        <table className="traffic-table">
          <thead><tr><th scope="col">From</th><th scope="col">Clients</th><th scope="col">Internet</th></tr></thead>
          <tbody>{series.map((entry) => <tr key={entry.start}><th scope="row">{bucketTime(entry.start, traffic.bucketSeconds, true)}</th><td>{formatBytes(entry.clientBytes)}</td><td>{formatBytes(entry.upstreamBytes)}</td></tr>)}</tbody>
        </table>
      </details>
    </figure>
  );
}

/** Tracks an element's width so the chart draws at its real size, keeping labels legible. */
function useElementWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const update = () => { if (element.clientWidth > 0) setWidth(Math.round(element.clientWidth)); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Keeps the tooltip inside the chart: centred on its bar, or aligned to the nearer edge. */
function tooltipPosition(fraction: number) {
  const percent = `${fraction * 100}%`;
  if (fraction > 0.8) return { insetInlineStart: percent, transform: "translate(-100%, -100%)" };
  if (fraction < 0.2) return { insetInlineStart: percent, transform: "translate(0, -100%)" };
  return { insetInlineStart: percent };
}

function bucketTime(value: string, bucketSeconds: number, long = false) {
  const date = new Date(value);
  if (bucketSeconds >= 86_400) return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(date);
  if (bucketSeconds >= 3_600 * 6 || long) return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(date);
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
}

const bucketLabel = (seconds: number) => seconds >= 86_400 ? "day" : seconds > 3_600 ? `${seconds / 3_600} hours` : "hour";
const rangeLabel = (range: TrafficRange) => trafficRanges.find((option) => option.value === range)?.label ?? range;

/** "340 ms" below a second, "52.6 s" from there on. */
const formatMillis = (milliseconds: number) => milliseconds < 1_000 ? `${numberFormat.format(milliseconds)} ms` : `${decimalFormat.format(milliseconds / 1_000)} s`;
const publishedDate = (episode: EpisodeHighlight) => episode.publishedAt ? formatDate(episode.publishedAt) : "undated";
const plural = (count: number, word: string) => count === 1 ? word : `${word}s`;
const clientLabel = (client: string) => {
  const normalized = client.toLowerCase();
  if (normalized === "ios") return "iOS";
  if (normalized === "web") return "Web";
  return client === "" ? "Unknown" : client.charAt(0).toUpperCase() + client.slice(1);
};

/** Line icons on a 24×24 grid, after the SF Symbols the iOS statistics tiles use. */
const statisticIconPaths: Record<StatisticIconName, string> = {
  subscriptions: "M4 9.5h16v10.5H4zM6 6.5h12M8 3.5h8",
  episodes: "M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2",
  inbox: "M3.5 13.5h5l1.5 2.5h4l1.5-2.5h5M5.5 5h13l2 8.5V19h-17v-5.5z",
  upNext: "M4 6h16M10 12h10M10 18h10M4 10.5l3.5 3-3.5 3",
  inProgress: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM10 8.5v7l5.5-3.5z",
  archived: "M3.5 5h17v4h-17zM5 9v10h14V9M10 13h4",
  completed: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8 12.2l2.7 2.7L16.2 9.4",
  listened: "M4 15.5V13a8 8 0 0 1 16 0v2.5M4 15h3.5v5H5.5A1.5 1.5 0 0 1 4 18.5zM20 15h-3.5v5h2a1.5 1.5 0 0 0 1.5-1.5z",
  average: "M12 7a6.75 6.75 0 1 0 0 13.5A6.75 6.75 0 0 0 12 7zM12 10.5v3.25l2.25 1.5M9.5 3.5h5M12 3.5V7M18 6.5l1.5-1.5",
};

function StatisticIcon({ name }: { name: StatisticIconName }) {
  return (
    <svg aria-hidden="true" className="statistic-icon" fill="none" focusable="false" height="20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width="20">
      <path d={statisticIconPaths[name]} />
    </svg>
  );
}
