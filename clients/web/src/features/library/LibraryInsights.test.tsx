import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { components } from "../../api/generated";
import { detailedStatistics, serverInternals } from "../system/systemFixtures";
import { LibraryRoutes } from "./LibraryRoutes";

vi.mock("../../player/PlayerProvider", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../player/PlayerProvider")>();
  return { ...original, usePlayer: () => ({ episode: undefined, applyConfirmedFeedRate: vi.fn(), loadEpisode: vi.fn(), markPlayed: vi.fn(), stop: vi.fn() }) };
});

type Feed = components["schemas"]["Feed"];
type System = components["schemas"]["System"];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const system = (): System => ({
  runtime: { applicationVersion: "1.2.3", goVersion: "go1.26", startedAt: "2026-11-20T10:00:00Z", uptime: "2h0m0s" },
  statistics: { feedCount: 3, episodeCount: 12345, inboxCount: 4, queuedCount: 5, archivedCount: 31, completedCount: 20, inProgressCount: 2, databaseBytes: 1536, latestFeedScan: "2026-11-20T11:30:00Z", ...detailedStatistics() },
  server: serverInternals(),
  networkEvents: [],
  configuration: { listenAddress: ":8080", databasePath: "/data/castdock.db", refreshInterval: "1h", refreshConcurrency: 3, httpTimeout: "15s", maxFeedBytes: 1048576, maxOPMLBytes: 2048, maxOPMLFeeds: 500, allowPrivateFeeds: false, logLevel: "info", accessLogEnabled: true, authenticationEnabled: true, sessionTTL: "24h", discoveryProvider: "Apple", hostCheckEnabled: false, allowedHosts: [] },
});

const feed = (overrides: Partial<Feed>): Feed => ({
  id: 1, url: "https://example.com/feed.xml", title: "Show", description: "", episodeCount: 10, playbackSpeed: 1,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-12-15T00:00:00Z", lastChecked: "2026-12-15T10:00:00Z", lastSuccess: "2026-12-15T10:00:00Z", lastEpisodePublished: "2026-12-10T00:00:00Z",
  ...overrides,
});

function renderLibrary(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}><Routes><Route path="/library/*" element={<LibraryRoutes />} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Library tabs", () => {
  it("lists Feed status and Statistics between Recent Published and Import/export", () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ items: [], page: 1, hasPrevious: false, hasNext: false })));
    renderLibrary("/library/import-export");
    const nav = screen.getByRole("navigation", { name: "Library" });
    expect(within(nav).getAllByRole("link").map((link) => link.textContent)).toEqual(["Podcasts", "Recent Published", "Feed status", "Statistics", "Import/export"]);
    vi.unstubAllGlobals();
  });
});

describe("Library statistics", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("shows library counts as labelled tiles in the iOS order, the library trivia, and chapters and formats", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(system())));
    renderLibrary("/library/statistics");
    expect(screen.getByRole("heading", { level: 1, name: "Statistics" })).toBeInTheDocument();
    const section = await screen.findByRole("region", { name: "Library" });
    const tiles = Array.from(section.querySelectorAll<HTMLElement>(".statistic-tile"));
    expect(tiles.map((tile) => [tile.querySelector("dt")!.textContent, tile.querySelector("dd")!.textContent])).toEqual([
      ["Subscriptions", "3"],
      ["Episodes", new Intl.NumberFormat().format(12345)],
      ["Inbox", "4"],
      ["Up Next", "5"],
      ["In progress", "2"],
      ["Archived", "31"],
      ["Completed", "20"],
    ]);
    expect(within(section).getByText("Subscriptions").closest(".statistic-tile")).toHaveClass("statistic-orange");
    for (const icon of Array.from(section.querySelectorAll(".statistic-icon"))) expect(icon).toHaveAttribute("aria-hidden", "true");
    const trivia = screen.getByRole("region", { name: "Library trivia" });
    expect(within(trivia).getByText("Pilot")).toBeInTheDocument();
    expect(within(trivia).getByText("Busy Show")).toBeInTheDocument();
    expect(within(trivia).getByText("Published last 30 days").nextSibling).toHaveTextContent("12 (2.8 a week)");
    const chapters = screen.getByRole("region", { name: "Chapters and formats" });
    expect(within(within(chapters).getByRole("region", { name: "Chapter sources" })).getByText("Podlove (inline)").nextSibling).toHaveTextContent("3");
    expect(within(within(chapters).getByRole("region", { name: "Audio formats" })).getByText("audio/mpeg")).toBeInTheDocument();
  });

  it("offers a retry when the statistics cannot load", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: { code: "internal", message: "boom" } }, 500)));
    renderLibrary("/library/statistics");
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn’t load library statistics.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("Feed status", () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-16T12:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const feeds = [
    feed({ id: 1, title: "Zeta Healthy", episodeCount: 50 }),
    feed({ id: 2, title: "Beta Broken", url: "https://broken.example/feed.xml", lastError: "unexpected HTTP status 404", lastSuccess: "2026-11-01T00:00:00Z" }),
    feed({ id: 3, title: "Alpha Quiet", lastEpisodePublished: "2026-06-01T00:00:00Z", episodeCount: 5 }),
    feed({ id: 4, title: "", url: "https://new.example/rss", lastChecked: undefined, lastSuccess: undefined, lastEpisodePublished: undefined, episodeCount: 0 }),
  ];
  const listFeeds = (items: Feed[]) => vi.fn(async () => json({ items, page: 1, hasPrevious: false, hasNext: false }));
  const table = () => screen.getByRole("table", { name: "Feed status" });
  const podcastNames = () => within(table()).getAllByRole("rowheader").map((cell) => cell.querySelector(".feed-status-title")!.textContent);
  const chip = (name: RegExp) => screen.getByRole("button", { name });

  it("lists every feed in one table, failing feeds first, with their error under the row", async () => {
    vi.stubGlobal("fetch", listFeeds(feeds));
    renderLibrary("/library/feed-status");
    await screen.findByRole("table", { name: "Feed status" });
    expect(podcastNames()).toEqual(["Beta Broken", "new.example", "Alpha Quiet", "Zeta Healthy"]);
    expect(within(table()).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Podcast", "Status", "Last checked", "Last success", "Newest episode", "Episodes", "Speed", "Subscribed", "Refresh"]);
    expect(within(table()).getByRole("columnheader", { name: "Status" })).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getByText("4 feeds")).toBeInTheDocument();

    const broken = within(table()).getByRole("row", { name: /Beta Broken/ });
    expect(within(broken).getByRole("link", { name: /Beta Broken/ })).toHaveAttribute("href", "/library/feeds/2");
    expect(within(broken).getByText("broken.example/feed.xml")).toBeInTheDocument();
    expect(within(broken).getAllByText("Refresh failed")[0]).toBeInTheDocument();
    expect(screen.getByRole("note", { name: "Last refresh failed" })).toHaveTextContent("couldn't find this feed (HTTP 404)");
    expect(screen.getByText("unexpected HTTP status 404")).toBeInTheDocument();

    const unchecked = within(table()).getByRole("row", { name: /new\.example/ });
    expect(within(unchecked).getAllByText("Never")).toHaveLength(2);
    expect(within(unchecked).getByText("No dated episodes")).toBeInTheDocument();
    expect(within(within(table()).getByRole("row", { name: /Alpha Quiet/ })).getAllByText("Quiet")[0]).toBeInTheDocument();
    expect(within(within(table()).getByRole("row", { name: /Zeta Healthy/ })).getAllByText("Healthy")[0]).toBeInTheDocument();
  });

  it("sorts by a column header and reverses on a second click", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", listFeeds(feeds));
    renderLibrary("/library/feed-status");
    await screen.findByRole("table", { name: "Feed status" });
    await user.click(screen.getByRole("button", { name: "Podcast" }));
    expect(podcastNames()).toEqual(["Alpha Quiet", "Beta Broken", "new.example", "Zeta Healthy"]);
    expect(screen.getByRole("columnheader", { name: "Podcast" })).toHaveAttribute("aria-sort", "ascending");
    await user.click(screen.getByRole("button", { name: "Podcast" }));
    expect(podcastNames()).toEqual(["Zeta Healthy", "new.example", "Beta Broken", "Alpha Quiet"]);
    await user.click(screen.getByRole("button", { name: "Episodes" }));
    expect(podcastNames()).toEqual(["Zeta Healthy", "Beta Broken", "Alpha Quiet", "new.example"]);
    await user.click(screen.getByRole("button", { name: "Newest episode" }));
    expect(podcastNames().at(-1)).toBe("new.example");
  });

  it("searches by podcast name or feed address on the client, and filters with chips that count matches", async () => {
    const user = userEvent.setup();
    const fetchMock = listFeeds(feeds);
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary("/library/feed-status");
    await screen.findByRole("table", { name: "Feed status" });
    expect(chip(/^Needs attention/)).toHaveTextContent("3");

    await user.click(chip(/^Needs attention/));
    expect(chip(/^Needs attention/)).toHaveAttribute("aria-pressed", "true");
    expect(podcastNames()).toEqual(["Beta Broken", "new.example", "Alpha Quiet"]);
    await user.click(chip(/^Quiet for 90 days/));
    expect(podcastNames()).toEqual(["Alpha Quiet"]);
    await user.click(chip(/^All feeds/));

    const search = screen.getByRole("searchbox", { name: "Search feeds" });
    await user.type(search, "broken.example");
    expect(podcastNames()).toEqual(["Beta Broken"]);
    expect(screen.getByText("Showing 1 of 4 feeds")).toBeInTheDocument();
    expect(chip(/^Refresh failed/)).toHaveTextContent("1");
    await user.clear(search);
    await user.type(search, "zeta HEALTHY");
    expect(podcastNames()).toEqual(["Zeta Healthy"]);
    await user.type(search, " nothing");
    expect(screen.getByText("No feeds match “zeta HEALTHY nothing”.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(podcastNames()).toHaveLength(4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says so when no feed needs attention", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", listFeeds([feeds[0]]));
    renderLibrary("/library/feed-status");
    await screen.findByRole("table", { name: "Feed status" });
    await user.click(chip(/^Needs attention/));
    expect(screen.getByText("Every feed refreshed successfully and is still publishing.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("refreshes one feed and reloads the list", async () => {
    const user = userEvent.setup();
    let failing = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/feeds/2/refresh" && init?.method === "POST") { failing = false; return json({ refreshed: true }); }
      return json({ items: [feed({ id: 2, title: "Beta Broken", lastError: failing ? "unexpected HTTP status 503" : undefined })], page: 1, hasPrevious: false, hasNext: false });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary("/library/feed-status");
    await user.click(await screen.findByRole("button", { name: "Refresh Beta Broken" }));
    expect(await screen.findByText("Beta Broken refreshed.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("note", { name: "Last refresh failed" })).not.toBeInTheDocument());
    expect(within(table()).getAllByText("Healthy")[0]).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/feeds/2/refresh", expect.objectContaining({ method: "POST" }));
  });

  it("points to Podcasts when there are no feeds", async () => {
    vi.stubGlobal("fetch", listFeeds([]));
    renderLibrary("/library/feed-status");
    expect(await screen.findByRole("link", { name: "Add a podcast" })).toHaveAttribute("href", "/library");
  });
});
