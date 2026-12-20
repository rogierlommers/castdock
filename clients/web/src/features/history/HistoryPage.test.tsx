import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { components } from "../../api/generated";
import { HistoryPage } from "./HistoryPage";

const markPlayed = vi.fn(async () => undefined);
const loadEpisode = vi.fn(async () => undefined);
let activeEpisodeId: number | undefined;

vi.mock("../../player/PlayerProvider", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../player/PlayerProvider")>();
  return {
    ...original,
    usePlayer: () => ({
      episode: activeEpisodeId === undefined ? undefined : { id: activeEpisodeId },
      loadEpisode,
      markPlayed,
    }),
  };
});

type Episode = components["schemas"]["Episode"];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const noContent = () => new Response(null, { status: 204 });
const episode = (id: number, state: Episode["state"] = "archived"): Episode => ({
  id,
  feedId: 2,
  podcastTitle: "History Show",
  title: `History episode ${id}`,
  description: "Plain notes",
  descriptionHtml: "<p>Safe notes<script>alert(1)</script></p>",
  publishedAt: "2026-11-18T12:00:00Z",
  durationSeconds: 600,
  enclosureUrl: `https://media.example/${id}.mp3`,
  enclosureType: "audio/mpeg",
  state,
  positionSeconds: 120,
  playedDuration: 120,
  completed: false,
  playbackUpdatedAt: "2026-11-20T11:00:00Z",
  playbackSpeed: 1,
});

function renderHistory() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><HistoryPage /></QueryClientProvider>);
}

describe("HistoryPage", () => {
  beforeEach(() => vi.setSystemTime(new Date("2026-11-20T12:00:00Z")));
  afterEach(() => {
    activeEpisodeId = undefined;
    markPlayed.mockClear();
    loadEpisode.mockClear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows loading, empty, and retryable failure states", async () => {
    let response: "pending" | "empty" | "error" = "pending";
    let resolvePending!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { resolvePending = resolve; });
    vi.stubGlobal("fetch", vi.fn(() => response === "pending"
      ? pending
      : Promise.resolve(response === "empty" ? json({ items: [] }) : json({}, 500))));
    renderHistory();
    expect(screen.getByRole("status")).toHaveTextContent("Loading play history");
    response = "empty";
    resolvePending(json({ items: [] }));
    expect(await screen.findByText("No play history yet")).toBeInTheDocument();

    response = "error";
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Refresh history" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t load play history");
    response = "empty";
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No play history yet")).toBeInTheDocument();
  });

  it("shows time listened and the average episode above the history, and hides them when the snapshot fails", async () => {
    const { detailedStatistics } = await import("../system/systemFixtures");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/system"
      ? json({ statistics: detailedStatistics() })
      : json({ items: [episode(1)] })));
    const view = renderHistory();
    const totals = await screen.findByRole("region", { name: "Listening totals" });
    expect(within(totals).getByText("Time listened").nextSibling).toHaveTextContent("25 h");
    expect(within(totals).getByText("Average episode").nextSibling).toHaveTextContent("50 min");
    expect(screen.queryByText(/most recently/)).not.toBeInTheDocument();
    view.unmount();

    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/system" ? json({}, 500) : json({ items: [episode(1)] })));
    renderHistory();
    expect(await screen.findByText("History episode 1")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Listening totals" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders newest history details, relative playback time, fallback art, and sanitized notes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ items: [episode(1, "queued")] })));
    renderHistory();
    const user = userEvent.setup();
    expect(await screen.findByText(/1 hour ago/)).toBeInTheDocument();
    expect(screen.getByText("queued")).toBeInTheDocument();
    expect(screen.getByText("In progress")).toBeInTheDocument();
    expect(screen.getByText("⌁")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "History episode 1, show actions" }));
    await user.click(screen.getByRole("button", { name: "Show notes" }));
    expect(screen.getByText("Safe notes")).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByRole("button", { name: "Remove from Up Next" })).toBeInTheDocument();
  });

  it("uses the player for the active episode and direct lifecycle APIs for other episodes", async () => {
    activeEpisodeId = 1;
    const episodes = [episode(1), episode(2, "inbox")];
    let historyReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/history") { historyReads += 1; return json({ items: episodes }); }
      if (path === "/api/episodes/2/played" && options?.method === "POST") return noContent();
      if (path === "/api/episodes/2/archive" && options?.method === "POST") return noContent();
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderHistory();
    const user = userEvent.setup();
    const first = await screen.findByRole("button", { name: "History episode 1, show actions" });
    await user.click(first);
    await user.click(within(first.closest("article")!).getByRole("button", { name: "Mark as played" }));
    expect(markPlayed).toHaveBeenCalledOnce();

    const second = screen.getByRole("button", { name: "History episode 2, show actions" });
    await user.click(second);
    const secondRow = second.closest("article")!;
    await user.click(within(secondRow).getByRole("button", { name: "Mark as played" }));
    // The request carries this device's clock for the server to order later saves against.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/2/played", expect.objectContaining({
      method: "POST",
      body: expect.stringMatching(/^\{"clientUpdatedAt":"\d{4}-\d{2}-\d{2}T[\d:.]+Z"\}$/),
    })));
    await user.click(within(secondRow).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/2/archive", expect.objectContaining({ method: "POST" })));
    expect(historyReads).toBeGreaterThan(1);
  });

  it("keeps the episode visible and announces a mutation failure", async () => {
    const item = episode(3, "inbox");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/history"
      ? json({ items: [item] })
      : json({ error: { code: "save_failed", message: "The episode could not be archived." } }, 500)));
    renderHistory();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "History episode 3, show actions" }));
    await user.click(screen.getByRole("button", { name: "Archive" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be archived");
    expect(screen.getByText("History episode 3")).toBeInTheDocument();
  });
});
