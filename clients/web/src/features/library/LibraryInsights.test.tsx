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
  configuration: { listenAddress: ":8080", databasePath: "/data/castdock.db", refreshInterval: "1h", refreshConcurrency: 3, httpTimeout: "15s", maxFeedBytes: 1048576, maxOPMLBytes: 2048, maxOPMLFeeds: 500, allowPrivateFeeds: false, logLevel: "info", accessLogEnabled: true, authenticationEnabled: true, sessionTTL: "24h", discoveryProvider: "Apple" },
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
    expect(within(nav).getAllByRole("link").map((link) => link.textContent)).toEqual(["Subscriptions", "Discover", "Recent Published", "Feed status", "Statistics", "Import/export"]);
    vi.unstubAllGlobals();
  });
});

describe("Library statistics", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("shows library counts as labelled tiles in the iOS order and the library trivia", async () => {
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
    feed({ id: 1, title: "Zeta Healthy" }),
    feed({ id: 2, title: "Beta Broken", lastError: "unexpected HTTP status 404", lastSuccess: "2026-11-01T00:00:00Z" }),
    feed({ id: 3, title: "Alpha Quiet", lastEpisodePublished: "2026-06-01T00:00:00Z" }),
    feed({ id: 4, title: "New Feed", lastChecked: undefined, lastSuccess: undefined, lastEpisodePublished: undefined, episodeCount: 0 }),
  ];

  it("lists every feed with failing feeds first, their error, and per-feed details", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ items: feeds, page: 1, hasPrevious: false, hasNext: false })));
    renderLibrary("/library/feed-status");
    const list = await screen.findByRole("list", { name: "Feed status" });
    const cards = within(list).getAllByRole("listitem");
    expect(cards.map((card) => within(card).getByRole("heading", { level: 2 }).textContent)).toEqual(["Beta Broken", "New Feed", "Alpha Quiet", "Zeta Healthy"]);
    expect(screen.getByText("4 feeds · 1 failing · 1 quiet for 90 days · 1 not checked yet")).toBeInTheDocument();

    const broken = cards[0];
    expect(within(broken).getByText("Refresh failed", { selector: ".status-pill" })).toBeInTheDocument();
    expect(within(broken).getByRole("note", { name: "Last refresh failed" })).toHaveTextContent("couldn't find this feed (HTTP 404)");
    expect(within(broken).getByText("unexpected HTTP status 404")).toBeInTheDocument();
    expect(within(broken).getByRole("link", { name: "Beta Broken" })).toHaveAttribute("href", "/library/feeds/2");
    expect(within(cards[1]).getByText("Last checked").nextSibling).toHaveTextContent("Never");
    expect(within(cards[1]).getByText("Newest episode").nextSibling).toHaveTextContent("No dated episodes");
    expect(within(cards[2]).getByText("Quiet")).toBeInTheDocument();
    expect(within(cards[3]).getByText("Healthy")).toBeInTheDocument();
    expect(within(cards[3]).getByText("Episodes").nextSibling).toHaveTextContent("10");
  });

  it("filters out healthy feeds, or to failing or quiet feeds", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn(async () => json({ items: feeds, page: 1, hasPrevious: false, hasNext: false })));
    renderLibrary("/library/feed-status");
    await screen.findByRole("list", { name: "Feed status" });
    await user.selectOptions(screen.getByLabelText("Show"), "attention");
    expect(within(screen.getByRole("list", { name: "Feed status" })).getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Beta Broken", "New Feed", "Alpha Quiet"]);
    await user.selectOptions(screen.getByLabelText("Show"), "failed");
    expect(within(screen.getByRole("list", { name: "Feed status" })).getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Beta Broken"]);
    await user.selectOptions(screen.getByLabelText("Show"), "quiet");
    expect(within(screen.getByRole("list", { name: "Feed status" })).getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Alpha Quiet"]);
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
    await user.click(await screen.findByRole("button", { name: "Refresh now" }));
    expect(await screen.findByText("Beta Broken refreshed.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Healthy")).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledWith("/api/feeds/2/refresh", expect.objectContaining({ method: "POST" }));
  });

  it("says so when no feed needs attention", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn(async () => json({ items: [feeds[0]], page: 1, hasPrevious: false, hasNext: false })));
    renderLibrary("/library/feed-status");
    await screen.findByRole("list", { name: "Feed status" });
    await user.selectOptions(screen.getByLabelText("Show"), "attention");
    expect(screen.getByText("Every feed refreshed successfully and is still publishing.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Feed status" })).not.toBeInTheDocument();
  });

  it("points to Subscriptions when there are no feeds", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ items: [], page: 1, hasPrevious: false, hasNext: false })));
    renderLibrary("/library/feed-status");
    expect(await screen.findByRole("link", { name: "Add a podcast" })).toHaveAttribute("href", "/library");
  });
});
