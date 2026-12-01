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
const home = { inbox: [makeEpisode(1)], upNext: [makeEpisode(2, "queued", 1), makeEpisode(3, "queued", 2)] };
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

  it("queues at top with one transactional placement request, and refetches authoritative home", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(home))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValue(json(home));
    vi.stubGlobal("fetch", fetchMock);
    renderListen();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Episode 1, show actions" }));
    await user.click(screen.getByRole("button", { name: "To top of queue" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/1/queue", expect.objectContaining({ body: JSON.stringify({ targetPosition: 1 }) })));
    expect(fetchMock).not.toHaveBeenCalledWith("/api/queue/reorder", expect.anything());
    await waitFor(() => expect(fetchMock.mock.calls.filter(([path]) => path === "/api/home")).toHaveLength(2));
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
    expect(within(upNext).getByRole("button", { name: "Move Episode 2 up" })).toBeDisabled();
    await user.click(within(upNext).getByRole("button", { name: "Move Episode 2 down" }));

    expect(await screen.findByRole("status", { name: "Queue update" })).toHaveTextContent("Episode 2 moved to position 2");
    expect(fetchMock).toHaveBeenCalledWith("/api/queue/reorder", expect.objectContaining({ body: JSON.stringify({ episodeId: 2, targetPosition: 2 }) }));
  });

  it("reorders with pointer drag using the dropped absolute target", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(home)).mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValue(json(home)));
    renderListen();
    const first = await screen.findByTestId("queue-episode-2");
    const second = screen.getByTestId("queue-episode-3");
    const transfer = { data: "", setData(_type: string, value: string) { this.data = value; }, getData() { return this.data; } };
    fireEvent.dragStart(first, { dataTransfer: transfer });
    fireEvent.drop(second, { dataTransfer: transfer });
    expect(await screen.findByRole("status", { name: "Queue update" })).toHaveTextContent("position 2");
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
});
