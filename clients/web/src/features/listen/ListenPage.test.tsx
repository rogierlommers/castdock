import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { components } from "../../api/generated";
import { PlayerProvider } from "../../player/PlayerProvider";
import { PlayerChrome } from "../../player/PlayerSurface";
import { ListenPage } from "./ListenPage";

type Episode = components["schemas"]["Episode"];
const makeEpisode = (id: number, state: Episode["state"] = "inbox", queuePosition?: number): Episode => ({
  id, feedId: 2, podcastTitle: "Podcast", title: `Episode ${id}`, description: "Notes",
  durationSeconds: 100, enclosureUrl: `https://media.example/${id}.mp3`, enclosureType: "audio/mpeg",
  state, queuePosition, positionSeconds: 10, playedDuration: 10, completed: false, playbackSpeed: 1,
});
const home = { inbox: [makeEpisode(1), makeEpisode(4)], upNext: [makeEpisode(2, "queued", 1), makeEpisode(3, "queued", 2)] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

function renderListen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { queryClient, ...render(<QueryClientProvider client={queryClient}><PlayerProvider><ListenPage /></PlayerProvider></QueryClientProvider>) };
}

describe("ListenPage", () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("renders loading, counts, empty lists, and actionable load errors", async () => {
    let resolve!: (value: Response) => void;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => new Promise<Response>((done) => { resolve = done; })));
    const view = renderListen();
    expect(screen.getByRole("status")).toHaveTextContent("Loading Listen");
    resolve(json({ inbox: [], upNext: [] }));
    expect(await screen.findByText("Inbox zero")).toBeInTheDocument();
    expect(screen.getByText("Nothing queued")).toBeInTheDocument();
    view.unmount();

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    renderListen();
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t load Listen");
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("shows the time left in Inbox and Up Next after each count, leaving finished episodes and empty lists out", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({
      inbox: [{ ...makeEpisode(1), durationSeconds: 3_600, positionSeconds: 600 }, { ...makeEpisode(4), durationSeconds: 1_800, positionSeconds: 0 }, { ...makeEpisode(5), durationSeconds: 900, completed: true }],
      upNext: [],
    })));
    renderListen();
    const inbox = await screen.findByRole("region", { name: "Inbox · 3" });
    expect(within(inbox).getByRole("heading", { level: 2 })).toHaveTextContent("Inbox · 3, 1 h 20 min left");
    const upNext = screen.getByRole("region", { name: "Up Next · 0" });
    expect(within(upNext).getByRole("heading", { level: 2 }).textContent).toBe("Up Next · 0");
  });

  it("shows each Inbox and Up Next episode's release date under its show title", async () => {
    const published = (episode: Episode, publishedAt?: string): Episode => ({ ...episode, publishedAt });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({
      inbox: [published(makeEpisode(1), "2026-11-20T08:00:00Z"), makeEpisode(4)],
      upNext: [published(makeEpisode(2, "queued", 1), "2026-10-03T08:00:00Z")],
    })));
    renderListen();
    const inboxRow = (await screen.findByText("Episode 1")).closest("button")!;
    const copy = Array.from(inboxRow.querySelector(".episode-copy")!.children).map((child) => child.textContent);
    expect(copy.indexOf(`Released: ${new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(new Date("2026-11-20T08:00:00Z"))}`)).toBe(copy.indexOf("Podcast") + 1);
    expect(within(inboxRow).getByText(/Released:/)).toHaveClass("episode-time");
    expect(within(screen.getByText("Episode 2").closest("button")!).getByText(/Released:/)).toBeInTheDocument();
    expect(within(screen.getByText("Episode 4").closest("button")!).queryByText(/Released:/)).not.toBeInTheDocument();
  });

  it("queues at top with one transactional placement request, and refetches authoritative home", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(home))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValue(json(home));
    vi.stubGlobal("fetch", fetchMock);
    renderListen();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Episode 1, show actions" }));
    await user.click(screen.getByRole("button", { name: "Play Next" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/1/queue", expect.objectContaining({ body: JSON.stringify({ targetPosition: 1 }) })));
    expect(fetchMock).not.toHaveBeenCalledWith("/api/queue/reorder", expect.anything());
    await waitFor(() => expect(fetchMock.mock.calls.filter(([path]) => path === "/api/home")).toHaveLength(2));
  });

  it("locks every lifecycle action for an episode until its authoritative refresh completes", async () => {
    const queue = deferredResponse();
    const refresh = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/home" && fetchMock.mock.calls.filter(([called]) => called === "/api/home").length === 1) return json(home);
      if (path === "/api/episodes/1/queue") return queue.promise;
      if (path === "/api/home") return refresh.promise;
      throw new Error(`Unexpected request ${path} ${options?.method ?? "GET"}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderListen();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Episode 1, show actions" }));
    await user.click(screen.getByRole("button", { name: "Play Next" }));
    expect(screen.getByRole("button", { name: "Archive" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Archive" }));
    expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/1/archive")).toBe(false);

    queue.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([path]) => path === "/api/home")).toHaveLength(2));
    expect(screen.getByRole("button", { name: "Archive" })).toBeDisabled();
    refresh.resolve(json(home));
    await waitFor(() => expect(screen.getByRole("button", { name: "Archive" })).toBeEnabled());
  });

  it("replaces a pre-mutation background Home request with a post-mutation authoritative fetch", async () => {
    const background = deferredResponse();
    const authoritative = deferredResponse();
    let backgroundAborted = false;
    let homeReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/home") {
        homeReads += 1;
        if (homeReads === 1) return json(home);
        if (homeReads === 2) {
          return new Promise<Response>((resolve, reject) => {
            options?.signal?.addEventListener("abort", () => {
              backgroundAborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            }, { once: true });
            void background.promise.then(resolve, reject);
          });
        }
        return authoritative.promise;
      }
      if (path === "/api/episodes/1/archive") return new Response(null, { status: 204 });
      throw new Error(`Unexpected request ${path}`);
    }));
    const { queryClient } = renderListen();
    const user = userEvent.setup();
    const summary = await screen.findByRole("button", { name: "Episode 1, show actions" });
    const backgroundRefetch = queryClient.refetchQueries({ queryKey: ["home"], type: "active" });
    await waitFor(() => expect(homeReads).toBe(2));

    await user.click(summary);
    const archive = within(summary.closest("article")!).getByRole("button", { name: "Archive" });
    await user.click(archive);
    await waitFor(() => expect(homeReads).toBe(3));
    expect(backgroundAborted).toBe(true);
    expect(archive).toBeDisabled();

    authoritative.resolve(json(home));
    await backgroundRefetch;
    await waitFor(() => expect(archive).toBeEnabled());
    expect(homeReads).toBe(3);
  });

  it("serializes overlapping authoritative refreshes without releasing either episode early", async () => {
    const firstMutation = deferredResponse();
    const secondMutation = deferredResponse();
    const firstRefresh = deferredResponse();
    const secondRefresh = deferredResponse();
    let homeReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/home") {
        homeReads += 1;
        if (homeReads === 1) return json(home);
        return homeReads === 2 ? firstRefresh.promise : secondRefresh.promise;
      }
      if (path === "/api/episodes/1/archive") return firstMutation.promise;
      if (path === "/api/episodes/4/archive") return secondMutation.promise;
      throw new Error(`Unexpected request ${path}`);
    }));
    renderListen();
    const user = userEvent.setup();
    const firstSummary = await screen.findByRole("button", { name: "Episode 1, show actions" });
    const secondSummary = screen.getByRole("button", { name: "Episode 4, show actions" });
    await user.click(firstSummary);
    await user.click(secondSummary);
    const firstArchive = within(firstSummary.closest("article")!).getByRole("button", { name: "Archive" });
    const secondArchive = within(secondSummary.closest("article")!).getByRole("button", { name: "Archive" });
    await user.click(firstArchive);
    await user.click(secondArchive);

    firstMutation.resolve(new Response(null, { status: 204 }));
    secondMutation.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(homeReads).toBe(2));
    expect(firstArchive).toBeDisabled();
    expect(secondArchive).toBeDisabled();

    firstRefresh.resolve(json(home));
    await waitFor(() => expect(firstArchive).toBeEnabled());
    expect(homeReads).toBe(3);
    expect(secondArchive).toBeDisabled();

    secondRefresh.resolve(json(home));
    await waitFor(() => expect(secondArchive).toBeEnabled());
    expect(homeReads).toBe(3);
  });

  it("queues an active-player mark refresh behind a pending episode mutation refresh", async () => {
    Object.defineProperty(HTMLMediaElement.prototype, "duration", { configurable: true, writable: true, value: 100 });
    Object.defineProperty(HTMLMediaElement.prototype, "paused", { configurable: true, writable: true, value: true });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    const archive = deferredResponse();
    const firstRefresh = deferredResponse();
    const playerRefresh = deferredResponse();
    let homeReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/home") {
        homeReads += 1;
        if (homeReads === 1) return json(home);
        return homeReads === 2 ? firstRefresh.promise : playerRefresh.promise;
      }
      if (path === "/api/episodes/4" && options?.method !== "POST") return json(home.inbox[1]);
      if (path === "/api/episodes/1/archive") return archive.promise;
      if (path === "/api/episodes/4/played") return new Response(null, { status: 204 });
      throw new Error(`Unexpected request ${path}`);
    }));
    renderListen();
    const user = userEvent.setup();
    const activeSummary = await screen.findByRole("button", { name: "Episode 4, show actions" });
    await user.click(activeSummary);
    await user.click(within(activeSummary.closest("article")!).getByRole("button", { name: "Play" }));
    await waitFor(() => expect(screen.getByTestId("castdock-audio")).toHaveAttribute("src", home.inbox[1].enclosureUrl));

    const firstSummary = screen.getByRole("button", { name: "Episode 1, show actions" });
    await user.click(firstSummary);
    const firstArchive = within(firstSummary.closest("article")!).getByRole("button", { name: "Archive" });
    await user.click(firstArchive);
    archive.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(homeReads).toBe(2));

    const markPlayed = within(activeSummary.closest("article")!).getByRole("button", { name: "Mark as played" });
    await user.click(markPlayed);
    await waitFor(() => expect(markPlayed).toBeDisabled());
    expect(firstArchive).toBeDisabled();
    expect(homeReads).toBe(2);

    firstRefresh.resolve(json(home));
    await waitFor(() => expect(firstArchive).toBeEnabled());
    expect(homeReads).toBe(3);
    expect(markPlayed).toBeDisabled();

    playerRefresh.resolve(json(home));
    await waitFor(() => expect(markPlayed).toBeEnabled());
    expect(screen.getByTestId("castdock-audio")).not.toHaveAttribute("src");
    expect(homeReads).toBe(3);
  });

  it("reports a failed mark-as-played of the loaded episode in the banner, not as completed", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/home") return json(home);
      // The request fails and the episode is confirmed as still unplayed.
      if (path === "/api/episodes/4/played") return json({ error: { code: "failed", message: "Nope" } }, 500);
      if (path === "/api/episodes/4" && options?.method !== "POST") return json(home.inbox[1]);
      return json({});
    }));
    renderListen();
    const user = userEvent.setup();
    const summary = await screen.findByRole("button", { name: "Episode 4, show actions" });
    await user.click(summary);
    const row = summary.closest("article")!;
    await user.click(within(row).getByRole("button", { name: "Play" }));
    await waitFor(() => expect(screen.getByTestId("castdock-audio")).toHaveAttribute("src", home.inbox[1].enclosureUrl));

    await user.click(within(row).getByRole("button", { name: "Mark as played" }));
    await waitFor(() => expect(screen.getByText(/^Mark as played couldn’t be completed/)).toBeInTheDocument());
    expect(screen.queryByText("Mark as played completed.")).not.toBeInTheDocument();
    expect(screen.getByTestId("castdock-audio")).toHaveAttribute("src", home.inbox[1].enclosureUrl);
  });

  it("refetches after mutation failure and announces it", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(home))
      .mockResolvedValueOnce(json({ error: { code: "failed", message: "Nope" } }, 500))
      .mockResolvedValue(json(home));
    vi.stubGlobal("fetch", fetchMock);
    renderListen();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Episode 1, show actions" }));
    await user.click(screen.getByRole("button", { name: "Archive" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t be completed");
    await waitFor(() => expect(fetchMock.mock.calls.filter(([path]) => path === "/api/home")).toHaveLength(2));
  });

  it("supports keyboard queue moves, boundaries, and absolute-position announcements", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(home)).mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValue(json(home));
    vi.stubGlobal("fetch", fetchMock);
    renderListen();
    const user = userEvent.setup();
    const upNext = await screen.findByRole("region", { name: "Up Next · 2" });
    expect(within(upNext).queryByRole("button", { name: "Move Episode 2 down" })).not.toBeInTheDocument();
    await user.click(within(upNext).getByRole("button", { name: "Episode 2, show actions" }));
    expect(within(upNext).getByRole("button", { name: "Move Episode 2 up" })).toBeDisabled();
    await user.click(within(upNext).getByRole("button", { name: "Move Episode 2 down" }));

    expect(await screen.findByRole("status", { name: "Queue update" })).toHaveTextContent("Episode 2 moved to position 2");
    expect(fetchMock).toHaveBeenCalledWith("/api/queue/reorder", expect.objectContaining({ body: JSON.stringify({ episodeId: 2, targetPosition: 2 }) }));
  });

  it("shows expanded actions as one labelled row with the primary action first", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(home)));
    renderListen();
    const user = userEvent.setup();
    const row = await screen.findByTestId("queue-episode-2");
    await user.click(within(row).getByRole("button", { name: "Episode 2, show actions" }));

    const group = within(row).getByRole("group", { name: "Actions for Episode 2" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Play", "Up", "Down", "Archive", "Played", "Notes"]);
    expect(buttons[0]).toHaveAccessibleName("Play now");
    expect(buttons[0]).toHaveClass("prominent");
    expect(within(group).getByRole("button", { name: "Mark as played" })).toHaveAttribute("title", "Mark as played");
    const notes = within(group).getByRole("button", { name: "Show notes" });
    expect(notes).toHaveTextContent("Notes");
    await user.click(notes);
    expect(screen.getByRole("dialog", { name: /^Show notes for / })).toBeInTheDocument();
  });

  it("leaves out queue moves when Up Next holds a single episode", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ inbox: [], upNext: [makeEpisode(2, "queued", 1)] })));
    renderListen();
    const user = userEvent.setup();
    const row = await screen.findByTestId("queue-episode-2");
    await user.click(within(row).getByRole("button", { name: "Episode 2, show actions" }));

    expect(within(row).getByRole("button", { name: "Play now" })).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /^Move Episode 2/ })).not.toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Reorder Episode 2" })).toHaveAttribute("aria-disabled", "true");
  });

  it("gives each Up Next row a sortable reorder handle", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(home)));
    renderListen();
    const row = await screen.findByTestId("queue-episode-2");
    const handle = within(row).getByRole("button", { name: "Reorder Episode 2" });
    expect(handle).toBeEnabled();
    expect(handle).toHaveAttribute("aria-roledescription", "sortable");
  });

  it("locks queue actions, movement, and dragging until a reorder refresh completes", async () => {
    const reorder = deferredResponse();
    const refresh = deferredResponse();
    let homeReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/home") return ++homeReads === 1 ? json(home) : refresh.promise;
      if (path === "/api/queue/reorder") return reorder.promise;
      throw new Error(`Unexpected request ${path}`);
    }));
    renderListen();
    const user = userEvent.setup();
    const row = await screen.findByTestId("queue-episode-2");
    await user.click(within(row).getByRole("button", { name: "Episode 2, show actions" }));
    await user.click(within(row).getByRole("button", { name: "Move Episode 2 down" }));

    expect(within(row).getByRole("button", { name: "Move Episode 2 down" })).toBeDisabled();
    expect(within(row).getByRole("button", { name: "Reorder Episode 2" })).toHaveAttribute("aria-disabled", "true");
    expect(within(row).getByRole("button", { name: "Archive" })).toBeDisabled();

    reorder.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(homeReads).toBe(2));
    expect(within(row).getByRole("button", { name: "Move Episode 2 down" })).toBeDisabled();
    refresh.resolve(json(home));
    await waitFor(() => expect(within(row).getByRole("button", { name: "Move Episode 2 down" })).toBeEnabled());
    expect(within(row).getByRole("button", { name: "Reorder Episode 2" })).toHaveAttribute("aria-disabled", "false");
  });

  it("marks the active Inbox player through player ownership and emits no later incomplete sync", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.defineProperty(HTMLMediaElement.prototype, "duration", { configurable: true, writable: true, value: 100 });
    Object.defineProperty(HTMLMediaElement.prototype, "paused", { configurable: true, writable: true, value: true });
    Object.defineProperty(HTMLMediaElement.prototype, "ended", { configurable: true, writable: true, value: false });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, "paused", { configurable: true, value: false });
      this.dispatchEvent(new Event("play"));
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, "paused", { configurable: true, value: true });
      this.dispatchEvent(new Event("pause"));
    });
    const played = deferredResponse();
    let markedPlayed = false;
    const playbackUpdates: Array<{ completed: boolean }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/home") return json(markedPlayed ? { inbox: [], upNext: [] } : home);
      if (path === "/api/episodes/1" && options?.method !== "POST") return json(home.inbox[0]);
      if (path === "/api/episodes/1/playback") {
        playbackUpdates.push(JSON.parse(String(options?.body)) as { completed: boolean });
        return json({});
      }
      if (path === "/api/episodes/1/played") return played.promise;
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><PlayerProvider><ListenPage /><PlayerChrome /></PlayerProvider></QueryClientProvider>);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    await user.click(await screen.findByRole("button", { name: "Episode 1, show actions" }));
    await user.click(screen.getByRole("button", { name: "Play" }));
    expect(await screen.findByRole("region", { name: "Now playing" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mark as played" }));
    markedPlayed = true;
    played.resolve(new Response(null, { status: 204 }));

    await waitFor(() => expect(screen.queryByRole("region", { name: "Now playing" })).not.toBeInTheDocument());
    const updatesAfterCompletion = playbackUpdates.length;
    await act(async () => vi.advanceTimersByTime(6_000));

    expect(playbackUpdates).toHaveLength(updatesAfterCompletion);
    expect(playbackUpdates.every((update) => update.completed === false)).toBe(true);
    expect((screen.getByTestId("castdock-audio") as HTMLAudioElement).getAttribute("src")).toBeNull();
  });

  it("sends this device's clock when marking Inbox and Up Next episodes played", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/home") return json(home);
      if (path.endsWith("/played")) return new Response(null, { status: 204 });
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderListen();
    const user = userEvent.setup();

    for (const id of [1, 2]) {
      const summary = await screen.findByRole("button", { name: `Episode ${id}, show actions` });
      await user.click(summary);
      const before = Date.now();
      await user.click(within(summary.closest("article")!).getByRole("button", { name: "Mark as played" }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`/api/episodes/${id}/played`, expect.objectContaining({ method: "POST" })));
      const [, options] = fetchMock.mock.calls.find(([called]) => called === `/api/episodes/${id}/played`) as unknown as [string, RequestInit];
      const sent = JSON.parse(String(options.body)) as Record<string, string>;
      expect(Object.keys(sent)).toEqual(["clientUpdatedAt"]);
      expect(Date.parse(sent.clientUpdatedAt)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(sent.clientUpdatedAt)).toBeLessThanOrEqual(Date.now());
      // Each row unlocks again once its refresh has been applied.
      await waitFor(() => expect(within(summary.closest("article")!).getByRole("button", { name: "Mark as played" })).toBeEnabled());
    }
  });
});
