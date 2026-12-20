import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { components } from "../api/generated";
import { PlayerProvider, usePlayer } from "./PlayerProvider";
import { PlayerChrome } from "./PlayerSurface";

type Episode = components["schemas"]["Episode"];

const episode: Episode = {
  id: 7,
  feedId: 3,
  podcastTitle: "Syntax",
  title: "Persistent players",
  description: "Notes",
  durationSeconds: 120,
  enclosureUrl: "https://media.example/7.mp3",
  enclosureType: "audio/mpeg",
  state: "queued",
  positionSeconds: 35,
  playedDuration: 35,
  completed: false,
  playbackSpeed: 1.5,
};
const nextEpisode: Episode = {
  ...episode,
  id: 8,
  title: "The next episode",
  enclosureUrl: "https://media.example/8.mp3",
  positionSeconds: 4,
};
const newestEpisode: Episode = {
  ...episode,
  id: 9,
  title: "The newest episode",
  enclosureUrl: "https://media.example/9.mp3",
  positionSeconds: 0,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function Harness() {
  const player = usePlayer();
  return (
    <>
      <button onClick={() => void player.loadEpisode(episode.id)}>Load</button>
      <button onClick={() => void player.loadEpisode(nextEpisode.id)}>Load next</button>
      <button onClick={() => void player.loadEpisode(nextEpisode.id, true)}>Play next</button>
      <button onClick={() => void player.loadEpisode(newestEpisode.id, true)}>Play newest</button>
      <button onClick={() => void player.togglePlayback()}>Toggle</button>
      <button onClick={() => player.seekBy(15)}>Seek</button>
      <button onClick={() => void player.setPlaybackRate(2)}>Speed</button>
      <button onClick={() => void player.setPlaybackRate(2.5)}>Speed 2.5</button>
      <button onClick={() => void player.markPlayed()}>Mark current played</button>
      <button onClick={player.stop}>Stop</button>
      <output>{player.episode?.title ?? "none"}</output>
      <output aria-label="player error">{player.rateError || player.error}</output>
      <output aria-label="rate">{player.playbackRate}</output>
    </>
  );
}

function renderPlayer() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(["home"], { inbox: [], upNext: [] });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlayerProvider><Harness /></PlayerProvider>
    </QueryClientProvider>,
  );
}

function renderUnseededPlayer() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><PlayerProvider><Harness /></PlayerProvider></QueryClientProvider>);
}

function renderPlayerChrome() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(["home"], { inbox: [], upNext: [] });
  return render(<QueryClientProvider client={queryClient}><MemoryRouter><PlayerProvider><LoadWithoutEpisode /></PlayerProvider></MemoryRouter></QueryClientProvider>);
}

function LoadWithoutEpisode() {
  const player = usePlayer();
  return <><button onClick={() => void player.loadEpisode(99)}>Load unavailable episode</button><PlayerChrome /></>;
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("PlayerProvider", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.defineProperty(HTMLMediaElement.prototype, "duration", { configurable: true, writable: true, value: 120 });
    Object.defineProperty(HTMLMediaElement.prototype, "paused", { configurable: true, writable: true, value: true });
    Object.defineProperty(HTMLMediaElement.prototype, "ended", { configurable: true, writable: true, value: false });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, "paused", { configurable: true, value: false });
      this.dispatchEvent(new Event("play"));
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
      Object.defineProperty(this, "paused", { configurable: true, value: true });
      this.dispatchEvent(new Event("pause"));
    });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "mediaSession");
  });

  it("loads canonical detail and resumes saved position, feed speed, without autoplay", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(episode)));
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));

    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));

    expect(await screen.findByText(episode.title)).toBeInTheDocument();
    expect(audio.src).toBe(episode.enclosureUrl);
    expect(audio.currentTime).toBe(35);
    expect(audio.playbackRate).toBe(1.5);
    expect(audio.play).not.toHaveBeenCalled();
  });

  it("restores current-playing from Home through canonical detail without autoplay", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ inbox: [], upNext: [episode], currentPlaying: episode }))
      .mockResolvedValueOnce(json(episode));
    vi.stubGlobal("fetch", fetchMock);
    renderUnseededPlayer();

    expect(await screen.findByText(episode.title)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/episodes/7", expect.anything());
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("installs idempotent Media Session play and pause setters", async () => {
    const handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
    const setActionHandler = vi.fn((action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      if (handler) handlers.set(action, handler);
    });
    const mediaSession = { metadata: null, setActionHandler };
    Object.defineProperty(navigator, "mediaSession", { configurable: true, value: mediaSession });
    vi.stubGlobal("MediaMetadata", class { constructor(readonly init: unknown) {} });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(episode)));
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));

    expect(setActionHandler.mock.calls.map(([name]) => name)).toEqual(expect.arrayContaining(["play", "pause", "seekbackward", "seekforward"]));
    expect(mediaSession.metadata).not.toBeNull();
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    vi.mocked(audio.play).mockClear();
    vi.mocked(audio.pause).mockClear();
    Object.defineProperty(audio, "paused", { configurable: true, value: true });

    handlers.get("play")?.({ action: "play" } as MediaSessionActionDetails);
    handlers.get("play")?.({ action: "play" } as MediaSessionActionDetails);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(audio.pause).not.toHaveBeenCalled();

    handlers.get("pause")?.({ action: "pause" } as MediaSessionActionDetails);
    handlers.get("pause")?.({ action: "pause" } as MediaSessionActionDetails);
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(audio.play).toHaveBeenCalledTimes(1);
  });

  it("syncs current ISO payload on playback events, every five seconds, seek, and pagehide", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(episode)).mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));

    await user.click(screen.getByRole("button", { name: "Toggle" }));
    await act(async () => vi.advanceTimersByTime(5_000));
    await user.click(screen.getByRole("button", { name: "Seek" }));
    act(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
    for (const [, options] of fetchMock.mock.calls.slice(1)) {
      const update = JSON.parse(String((options as RequestInit).body)) as { clientUpdatedAt: string };
      expect(Number.isNaN(Date.parse(update.clientUpdatedAt))).toBe(false);
    }
  });

  it("saves the stored position, not the element's zero, until the resume position is applied", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(episode)).mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    expect(await screen.findByText(episode.title)).toBeInTheDocument();
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    const savedPositions = () => fetchMock.mock.calls.slice(1)
      .map(([, options]) => (JSON.parse(String((options as RequestInit).body)) as { position: number }).position);

    // Browsers fire `play` before `loadedmetadata`, while the element still reports position 0.
    await user.click(screen.getByRole("button", { name: "Toggle" }));
    act(() => audio.dispatchEvent(new Event("timeupdate")));
    act(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(savedPositions()).toEqual([35, 35]);

    act(() => audio.dispatchEvent(new Event("loadedmetadata")));
    audio.currentTime = 50;
    act(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    expect(savedPositions()).toEqual([35, 35, 50]);
  });

  it("saves nothing when the stored position is restored, and saves a seek once", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(episode)).mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;

    // A browser answers the resume seek with `seeked`; nobody moved the position, so nothing is sent.
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));
    act(() => audio.dispatchEvent(new Event("seeked")));
    await act(async () => vi.advanceTimersByTime(100));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The Seek control saves its position at once; the `seeked` event that follows adds no second save.
    await user.click(screen.getByRole("button", { name: "Seek" }));
    act(() => audio.dispatchEvent(new Event("seeked")));
    await act(async () => vi.advanceTimersByTime(100));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toMatchObject({ position: 50, playing: false });

    // A seek from anywhere else is still saved.
    audio.currentTime = 80;
    act(() => audio.dispatchEvent(new Event("seeked")));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(JSON.parse(String((fetchMock.mock.calls[2][1] as RequestInit).body))).toMatchObject({ position: 80 });
  });

  describe("a paused episode that another client changed", () => {
    function serverWith(read: (options?: RequestInit) => Response | Promise<Response>) {
      const saves: { position: number; playing: boolean }[] = [];
      let reads = 0;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
        const path = String(input);
        if (path === "/api/episodes/7/playback") {
          saves.push(JSON.parse(String(options?.body)) as { position: number; playing: boolean });
          return json({});
        }
        if (path === "/api/episodes/7") {
          reads += 1;
          return reads === 1 ? json(episode) : read(options);
        }
        return json({});
      });
      vi.stubGlobal("fetch", fetchMock);
      return { saves, reads: () => reads };
    }

    async function loadPausedAndWait() {
      renderPlayer();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(screen.getByRole("button", { name: "Load" }));
      const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
      act(() => audio.dispatchEvent(new Event("loadedmetadata")));
      expect(audio.currentTime).toBe(35);
      await act(async () => vi.advanceTimersByTime(11_000));
      return { audio, user };
    }

    it("adopts the newer position when the tab gets focus, without saving", async () => {
      const server = serverWith(() => json({ ...episode, positionSeconds: 90, playbackUpdatedAt: new Date().toISOString() }));
      const { audio } = await loadPausedAndWait();

      act(() => window.dispatchEvent(new Event("focus")));
      await waitFor(() => expect(audio.currentTime).toBe(90));
      act(() => audio.dispatchEvent(new Event("seeked")));
      await act(async () => vi.advanceTimersByTime(100));
      expect(server.saves).toEqual([]);

      // A second focus right away does not ask again.
      act(() => window.dispatchEvent(new Event("focus")));
      await act(async () => vi.advanceTimersByTime(100));
      expect(server.reads()).toBe(2);
    });

    it("resumes from the newer position when Play is pressed, and saves only that", async () => {
      const canonical = deferredResponse();
      const server = serverWith(() => canonical.promise);
      const { audio, user } = await loadPausedAndWait();

      await user.click(screen.getByRole("button", { name: "Toggle" }));
      expect(audio.play).toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTime(100));
      expect(server.saves).toEqual([]);

      canonical.resolve(json({ ...episode, positionSeconds: 90, playbackUpdatedAt: new Date().toISOString() }));
      await waitFor(() => expect(server.saves).toEqual([expect.objectContaining({ position: 90, playing: true })]));
      expect(audio.currentTime).toBe(90);
    });

    it("saves the local position when the server cannot be asked in time", async () => {
      // The request hangs until the player gives up on it.
      const server = serverWith((options) => new Promise<Response>((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }));
      const { user } = await loadPausedAndWait();

      await user.click(screen.getByRole("button", { name: "Toggle" }));
      await act(async () => vi.advanceTimersByTime(100));
      expect(server.saves).toEqual([]);
      await act(async () => vi.advanceTimersByTime(3_000));
      await waitFor(() => expect(server.saves).toEqual([expect.objectContaining({ position: 35, playing: true })]));
    });

    it("keeps a position the listener chose while the server was being asked", async () => {
      const canonical = deferredResponse();
      const server = serverWith(() => canonical.promise);
      const { audio, user } = await loadPausedAndWait();

      act(() => window.dispatchEvent(new Event("focus")));
      await user.click(screen.getByRole("button", { name: "Seek" }));
      canonical.resolve(json({ ...episode, positionSeconds: 90, playbackUpdatedAt: new Date().toISOString() }));
      await waitFor(() => expect(server.saves).toEqual([expect.objectContaining({ position: 50, playing: false })]));
      expect(audio.currentTime).toBe(50);
    });

    it.each([
      ["finished", () => json({ ...episode, state: "archived", completed: true, positionSeconds: 120 })],
      ["removed", () => json({ error: { code: "not_found", message: "Gone" } }, 404)],
    ] as const)("stops when the episode was %s elsewhere", async (_name, read) => {
      const server = serverWith(read);
      await loadPausedAndWait();

      act(() => window.dispatchEvent(new Event("focus")));
      await waitFor(() => expect(screen.getByText("none")).toBeInTheDocument());
      expect(server.saves).toEqual([]);
    });
  });

  it("sends unsaved local progress again instead of taking an older server position", async () => {
    let saveFails = true;
    const saves: { position: number }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7/playback") {
        if (saveFails) throw new Error("offline");
        saves.push(JSON.parse(String(options?.body)) as { position: number });
        return json({});
      }
      // The server still holds the position from before this tab went offline.
      if (path === "/api/episodes/7") return json({ ...episode, playbackUpdatedAt: "2020-01-01T00:00:00Z" });
      return json({});
    }));
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));
    audio.currentTime = 70;
    act(() => audio.dispatchEvent(new Event("seeked")));
    expect(await screen.findByLabelText("player error")).toHaveTextContent("could not be saved");

    saveFails = false;
    await act(async () => vi.advanceTimersByTime(11_000));
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(saves).toEqual([expect.objectContaining({ position: 70 })]));
    expect(audio.currentTime).toBe(70);
  });

  it("does not let a Home answer replace an episode the listener is still loading", async () => {
    const home = deferredResponse();
    const chosen = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/home") return home.promise;
      if (path === "/api/episodes/8") return chosen.promise;
      if (path === "/api/episodes/7") return json(episode);
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderUnseededPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Play next" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/8", expect.anything()));

    // Another client is playing episode 7; that must not cancel the selection in flight.
    await act(async () => { home.resolve(json({ inbox: [], upNext: [], currentPlaying: episode })); await Promise.resolve(); });
    await act(async () => vi.advanceTimersByTime(100));
    chosen.resolve(json(nextEpisode));

    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/episodes/7", expect.anything());
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  });

  it("saves an outgoing episode at its stored position when it is replaced before its media loaded", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") return json({});
      return json(url.endsWith(`/${nextEpisode.id}`) ? nextEpisode : episode);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    expect(await screen.findByText(episode.title)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Play next" }));
    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();

    const outgoingSave = fetchMock.mock.calls.find(([input, init]) =>
      init?.method === "POST" && String(input).endsWith(`/api/episodes/${episode.id}/playback`));
    expect(outgoingSave).toBeDefined();
    expect(JSON.parse(String(outgoingSave?.[1]?.body))).toMatchObject({ position: 35, playing: false });
  });

  it("keeps the five-second save cadence while frequent time updates rerender playback state", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(episode)).mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));
    await user.click(screen.getByRole("button", { name: "Toggle" }));
    const savesAfterPlay = fetchMock.mock.calls.length;

    for (let second = 1; second <= 6; second += 1) {
      audio.currentTime = 35 + second;
      act(() => audio.dispatchEvent(new Event("timeupdate")));
      await act(async () => vi.advanceTimersByTime(1_000));
    }

    expect(fetchMock.mock.calls.length).toBeGreaterThan(savesAfterPlay);
    expect(fetchMock.mock.calls.filter(([path]) => path === "/api/episodes/7/playback").length).toBeGreaterThanOrEqual(2);
  });

  it("saves the outgoing episode as paused before requesting and loading a different episode", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json(nextEpisode));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));
    audio.currentTime = 44;
    Object.defineProperty(audio, "paused", { configurable: true, value: false });

    await user.click(screen.getByRole("button", { name: "Load next" }));

    const outgoingSaveIndex = fetchMock.mock.calls.findIndex(([path]) => path === "/api/episodes/7/playback");
    const nextLoadIndex = fetchMock.mock.calls.findIndex(([path]) => path === "/api/episodes/8");
    expect(outgoingSaveIndex).toBeGreaterThan(0);
    expect(nextLoadIndex).toBeGreaterThan(outgoingSaveIndex);
    const update = JSON.parse(String((fetchMock.mock.calls[outgoingSaveIndex][1] as RequestInit).body));
    expect(update).toMatchObject({ position: 44, playing: false, completed: false });
    expect(audio.src).toBe(nextEpisode.enclosureUrl);
  });

  it("pauses immediately, retains the outgoing source, and waits for a delayed final save before canonical fetch", async () => {
    const outgoingSave = deferredResponse();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockImplementationOnce(() => outgoingSave.promise)
      .mockResolvedValueOnce(json(nextEpisode));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));
    audio.currentTime = 47;
    Object.defineProperty(audio, "paused", { configurable: true, value: false });
    vi.mocked(audio.pause).mockClear();

    await user.click(screen.getByRole("button", { name: "Load next" }));

    expect(audio.pause).toHaveBeenCalledOnce();
    expect(audio.src).toBe(episode.enclosureUrl);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/api/episodes/7", "/api/episodes/7/playback"]);
    const outgoingUpdate = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    expect(outgoingUpdate).toMatchObject({ position: 47, playing: false });

    outgoingSave.resolve(json({}));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/8", expect.anything()));
    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();
  });

  it("recovers from canonical failure, surfaces the error, resumes sync, and permits retry", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({}))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json(nextEpisode))
      .mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    queryClient.setQueryData(["home"], { inbox: [], upNext: [] });
    render(<QueryClientProvider client={queryClient}><MemoryRouter><PlayerProvider><Harness /><PlayerChrome /></PlayerProvider></MemoryRouter></QueryClientProvider>);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "paused", { configurable: true, value: false });

    await user.click(screen.getByRole("button", { name: "Load next" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t be loaded");
    expect(audio.src).toBe(episode.enclosureUrl);
    expect(audio.paused).toBe(true);

    await user.click(screen.getByRole("button", { name: "Toggle" }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([path]) => path === "/api/episodes/7/playback")).toHaveLength(2));
    expect(JSON.parse(String((fetchMock.mock.calls[3][1] as RequestInit).body))).toMatchObject({ playing: true });

    await user.click(screen.getByRole("button", { name: "Load next" }));
    expect(await screen.findAllByText(nextEpisode.title)).not.toHaveLength(0);
    expect(audio.src).toBe(nextEpisode.enclosureUrl);
  });

  it("applies and autoplays only the newest selection when older canonical detail resolves later", async () => {
    const olderCanonical = deferredResponse();
    const newestCanonical = deferredResponse();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({}))
      .mockImplementationOnce(() => olderCanonical.promise)
      .mockResolvedValueOnce(json({}))
      .mockImplementationOnce(() => newestCanonical.promise)
      .mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "paused", { configurable: true, value: false });
    vi.mocked(audio.play).mockClear();

    await user.click(screen.getByRole("button", { name: "Play next" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/8")).toBe(true));
    await user.click(screen.getByRole("button", { name: "Play newest" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/9")).toBe(true));

    newestCanonical.resolve(json(newestEpisode));
    expect(await screen.findByText(newestEpisode.title)).toBeInTheDocument();
    expect(audio.src).toBe(newestEpisode.enclosureUrl);
    expect(audio.play).toHaveBeenCalledTimes(1);

    olderCanonical.resolve(json(nextEpisode));
    await act(async () => Promise.resolve());
    expect(screen.queryByText(nextEpisode.title)).not.toBeInTheDocument();
    expect(audio.src).toBe(newestEpisode.enclosureUrl);
    expect(audio.play).toHaveBeenCalledTimes(1);
  });

  it("ignores an older selection error after a newer selection succeeds", async () => {
    let rejectOlder!: (reason: Error) => void;
    const olderCanonical = new Promise<Response>((_resolve, reject) => { rejectOlder = reject; });
    const newestCanonical = deferredResponse();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({}))
      .mockImplementationOnce(() => olderCanonical)
      .mockResolvedValueOnce(json({}))
      .mockImplementationOnce(() => newestCanonical.promise)
      .mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(screen.getByRole("button", { name: "Play next" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/8")).toBe(true));
    await user.click(screen.getByRole("button", { name: "Play newest" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/9")).toBe(true));

    newestCanonical.resolve(json(newestEpisode));
    expect(await screen.findByText(newestEpisode.title)).toBeInTheDocument();
    rejectOlder(new Error("older failed"));
    await act(async () => Promise.resolve());

    expect(screen.getByLabelText("player error")).toBeEmptyDOMElement();
    expect(screen.getByTestId("castdock-audio")).toHaveAttribute("src", newestEpisode.enclosureUrl);
  });

  it("blocks a switch when final persistence fails, retains old media, and retries successfully", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({ error: { code: "save_failed", message: "save failed" } }, 500))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json(nextEpisode));
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    queryClient.setQueryData(["home"], { inbox: [], upNext: [] });
    render(<QueryClientProvider client={queryClient}><MemoryRouter><PlayerProvider><Harness /><PlayerChrome /></PlayerProvider></MemoryRouter></QueryClientProvider>);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    audio.currentTime = 61;
    Object.defineProperty(audio, "paused", { configurable: true, value: false });

    await user.click(screen.getByRole("button", { name: "Load next" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("could not be saved");
    expect(screen.getByRole("alert")).not.toHaveTextContent("will retry");
    expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/8")).toBe(false);
    expect(audio.src).toBe(episode.enclosureUrl);
    expect(audio.paused).toBe(true);

    await user.click(screen.getByRole("button", { name: "Load next" }));
    expect(await screen.findAllByText(nextEpisode.title)).not.toHaveLength(0);
    expect(audio.src).toBe(nextEpisode.enclosureUrl);
    expect(fetchMock.mock.calls.filter(([path]) => path === "/api/episodes/7/playback")).toHaveLength(2);
  });

  it("switches episodes when the outgoing episode no longer exists on the server", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      // The outgoing episode's subscription was removed on another client.
      if (init?.method === "POST") return new Response("404 page not found", { status: 404 });
      return json(String(input).endsWith(`/${nextEpisode.id}`) ? nextEpisode : episode);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    expect(await screen.findByText(episode.title)).toBeInTheDocument();
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));

    await user.click(screen.getByRole("button", { name: "Load next" }));

    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();
    expect(audio.src).toBe(nextEpisode.enclosureUrl);
    expect(screen.getByLabelText("player error")).toHaveTextContent("");
  });

  it("ignores a stale autoplay rejection after a newer selection is active", async () => {
    let rejectOlderPlay!: (reason: Error) => void;
    const olderPlay = new Promise<void>((_resolve, reject) => { rejectOlderPlay = reject; });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json(nextEpisode))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json(newestEpisode))
      .mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    vi.mocked(audio.play).mockImplementationOnce(() => olderPlay);

    await user.click(screen.getByRole("button", { name: "Play next" }));
    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Play newest" }));
    expect(await screen.findByText(newestEpisode.title)).toBeInTheDocument();

    rejectOlderPlay(new Error("older autoplay blocked"));
    await act(async () => Promise.resolve());

    expect(screen.getByLabelText("player error")).toBeEmptyDOMElement();
    expect(audio.src).toBe(newestEpisode.enclosureUrl);
  });

  it("serializes rapid rate changes and rolls the latest failure back to the last confirmed rate", async () => {
    const firstRate = deferredResponse();
    const secondRate = deferredResponse();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockImplementationOnce(() => firstRate.promise)
      .mockImplementationOnce(() => secondRate.promise)
      .mockResolvedValue(json({ inbox: [], upNext: [] }));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));

    await user.click(screen.getByRole("button", { name: "Speed" }));
    await user.click(screen.getByRole("button", { name: "Speed 2.5" }));
    expect(fetchMock.mock.calls.filter(([path]) => path === "/api/feeds/3/playback-options")).toHaveLength(1);
    expect(screen.getByLabelText("rate")).toHaveTextContent("2.5");

    firstRate.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([path]) => path === "/api/feeds/3/playback-options")).toHaveLength(2));
    secondRate.resolve(json({ error: { code: "failed", message: "Nope" } }, 500));

    expect(await screen.findByLabelText("rate")).toHaveTextContent("2");
    expect(screen.getByLabelText("player error")).toHaveTextContent("Playback speed could not be saved");
    expect((screen.getByTestId("castdock-audio") as HTMLAudioElement).playbackRate).toBe(2);
  });

  it("ignores a delayed old-episode rate failure after switching episodes", async () => {
    const oldRate = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/feeds/3/playback-options") return oldRate.promise;
      if (path === "/api/episodes/7/playback") return json({});
      if (path === "/api/episodes/8") return json(nextEpisode);
      if (path === "/api/home") return json({ inbox: [], upNext: [] });
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(screen.getByRole("button", { name: "Speed" }));
    await user.click(screen.getByRole("button", { name: "Load next" }));
    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();

    oldRate.resolve(json({ error: { code: "failed", message: "Nope" } }, 500));
    await act(async () => Promise.resolve());

    expect(screen.getByLabelText("rate")).toHaveTextContent("1.5");
    expect(screen.getByLabelText("player error")).toBeEmptyDOMElement();
    expect((screen.getByTestId("castdock-audio") as HTMLAudioElement).playbackRate).toBe(1.5);
  });

  it.each(["success", "failure"] as const)("does not let delayed ordinary save %s alter a newer episode error", async (outcome) => {
    const oldSave = deferredResponse();
    const next = outcome === "success" ? { ...nextEpisode, enclosureUrl: "" } : nextEpisode;
    let playbackCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") {
        playbackCalls += 1;
        return playbackCalls === 1 ? oldSave.promise : json({});
      }
      if (path === "/api/episodes/8") return json(next);
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(screen.getByRole("button", { name: "Toggle" }));
    await user.click(screen.getByRole("button", { name: "Load next" }));
    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();

    oldSave.resolve(outcome === "success" ? json({}) : json({ error: { code: "failed", message: "Nope" } }, 500));
    await act(async () => Promise.resolve());

    if (outcome === "success") expect(screen.getByLabelText("player error")).toHaveTextContent("playable audio URL");
    else expect(screen.getByLabelText("player error")).toBeEmptyDOMElement();
  });

  it.each(["success", "failure"] as const)("does not let delayed mark-played %s alter a newer episode", async (outcome) => {
    const markPlayed = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/played") return markPlayed.promise;
      if (path === "/api/episodes/7/playback") return json({});
      if (path === "/api/episodes/8") return json(nextEpisode);
      if (path === "/api/home") return json({ inbox: [], upNext: [nextEpisode] });
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "paused", { configurable: true, value: false });
    vi.mocked(audio.pause).mockClear();

    await user.click(screen.getByRole("button", { name: "Mark current played" }));
    expect(audio.pause).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Load next" }));
    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();

    markPlayed.resolve(outcome === "success"
      ? new Response(null, { status: 204 })
      : json({ error: { code: "failed", message: "Nope" } }, 500));
    await act(async () => Promise.resolve());

    expect(screen.getByText(nextEpisode.title)).toBeInTheDocument();
    expect(audio.src).toBe(nextEpisode.enclosureUrl);
    expect(screen.getByLabelText("player error")).toBeEmptyDOMElement();
  });

  it("stamps mark-played after this player's saves, even when the clock steps back", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/played") return new Response(null, { status: 204 });
      if (path === "/api/home") return json({ inbox: [], upNext: [] });
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    // The server orders saves and "mark as played" by these timestamps.
    const stamps = (suffix: string) => (fetchMock.mock.calls as [RequestInfo | URL, RequestInit?][])
      .filter(([input]) => String(input) === `/api/episodes/7${suffix}`)
      .map(([, options]) => Date.parse((JSON.parse(String(options?.body)) as { clientUpdatedAt: string }).clientUpdatedAt));
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));
    await user.click(screen.getByRole("button", { name: "Toggle" }));
    await waitFor(() => expect(stamps("/playback").length).toBeGreaterThan(0));

    // The device's clock is corrected backwards between the last save and the action.
    vi.setSystemTime(Date.now() - 60_000);
    await user.click(screen.getByRole("button", { name: "Mark current played" }));

    await waitFor(() => expect(stamps("/played")).toHaveLength(1));
    expect(stamps("/played")[0]).toBeGreaterThan(Math.max(...stamps("/playback")));
  });

  it("lists chapters in the full player and seeks to them", async () => {
    const chapterResponse = {
      status: "fetched",
      source: "id3",
      chapters: [
        { startSeconds: 0, endSeconds: 30, title: "The horror", hidden: false },
        { startSeconds: 30, title: "Sponsor", hidden: true },
        { startSeconds: 60, title: "ATP gift memberships!", url: "https://atp.fm/gift", hidden: false },
        { startSeconds: 90, title: "Unsafe link", url: "javascript:alert(1)", hidden: false },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith("/chapters")) return json(chapterResponse);
      if (path.endsWith("/playback")) return json({});
      return json(episode);
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    queryClient.setQueryData(["home"], { inbox: [], upNext: [] });
    render(<QueryClientProvider client={queryClient}><MemoryRouter><PlayerProvider><Harness /><PlayerChrome /></PlayerProvider></MemoryRouter></QueryClientProvider>);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    await user.click(screen.getByRole("button", { name: "Load" }));
    await screen.findByRole("region", { name: "Now playing" });
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/chapters"))).toBe(false);
    await user.click(screen.getByRole("button", { name: "Open full player" }));

    const chaptersTile = await screen.findByRole("button", { name: "Chapters, 3" });
    expect(chaptersTile).toHaveTextContent("Chapters");
    expect(chaptersTile).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Chapters" })).not.toBeInTheDocument();
    await user.click(chaptersTile);
    expect(chaptersTile).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "Chapters" })).toBeInTheDocument();
    expect(screen.queryByText("Sponsor")).not.toBeInTheDocument();
    // The episode resumes at 35 seconds: inside the first listed chapter.
    expect(screen.getByText("Chapter 1 of 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play from 0:00: The horror" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("link", { name: "Open link for ATP gift memberships!" })).toHaveAttribute("href", "https://atp.fm/gift");
    expect(screen.queryByRole("link", { name: "Open link for Unsafe link" })).not.toBeInTheDocument();

    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    await user.click(screen.getByRole("button", { name: "Play from 1:00: ATP gift memberships!" }));
    expect(audio.currentTime).toBe(60);
    expect(screen.getByText("Chapter 2 of 3")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/playback"))).toBe(true);

    await user.click(screen.getByRole("button", { name: "Next chapter" }));
    expect(audio.currentTime).toBe(90);
    expect(screen.getByRole("button", { name: "Next chapter" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Previous chapter" }));
    expect(audio.currentTime).toBe(60);
    await user.click(screen.getByRole("button", { name: "Previous chapter" }));
    expect(audio.currentTime).toBe(0);
  });

  it("opens the artwork full screen and closes it with a click or Escape", async () => {
    const withArtwork = { ...episode, imageUrl: "https://media.example/art.jpg" };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith("/chapters") ? json({ status: "none", chapters: [] }) : json(withArtwork)));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    queryClient.setQueryData(["home"], { inbox: [], upNext: [] });
    render(<QueryClientProvider client={queryClient}><MemoryRouter><PlayerProvider><Harness /><PlayerChrome /></PlayerProvider></MemoryRouter></QueryClientProvider>);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(await screen.findByRole("button", { name: "Open full player" }));
    const artworkButton = screen.getByRole("button", { name: "Show artwork full screen" });
    await user.click(artworkButton);

    const viewer = screen.getByRole("dialog", { name: `Artwork for ${withArtwork.title}` });
    expect(within(viewer).getByRole("img", { name: `Artwork for ${withArtwork.title}` })).toHaveAttribute("src", withArtwork.imageUrl);
    expect(within(viewer).getByRole("button", { name: "Close artwork" })).toHaveFocus();
    await user.keyboard("{Tab}");
    expect(within(viewer).getByRole("button", { name: "Close artwork" })).toHaveFocus();

    // Escape closes only the artwork, leaving the full player open.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: /^Artwork for/ })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: `Now playing ${withArtwork.title}` })).toBeInTheDocument();
    await waitFor(() => expect(artworkButton).toHaveFocus());

    await user.click(artworkButton);
    await user.click(screen.getByRole("img", { name: `Artwork for ${withArtwork.title}` }));
    expect(screen.queryByRole("dialog", { name: /^Artwork for/ })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: `Now playing ${withArtwork.title}` })).toBeInTheDocument();
  });

  it("shows no chapter controls when an episode has none", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith("/chapters") ? json({ status: "none", chapters: [] }) : json(episode)));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    queryClient.setQueryData(["home"], { inbox: [], upNext: [] });
    render(<QueryClientProvider client={queryClient}><MemoryRouter><PlayerProvider><Harness /><PlayerChrome /></PlayerProvider></MemoryRouter></QueryClientProvider>);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(await screen.findByRole("button", { name: "Open full player" }));
    await waitFor(() => expect(queryClient.getQueryData(["chapters", episode.id])).toBeDefined());

    expect(screen.queryByRole("button", { name: "Next chapter" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Chapters/ })).not.toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Player actions" })).getAllByRole("button").map((tile) => tile.textContent)).toEqual(["Notes", "Podcast", "Played"]);
  });

  it("shows the full player's actions as one row of tiles", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith("/chapters")) return json({ status: "none", chapters: [] });
      if (path === "/api/episodes/7/played") return new Response(null, { status: 204 });
      if (path === "/api/home") return json({ inbox: [], upNext: [] });
      if (path === "/api/episodes/7") return json(episode);
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    queryClient.setQueryData(["home"], { inbox: [], upNext: [] });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <PlayerProvider>
            <Harness />
            <Routes><Route path="/" element={<p>Home route</p>} /><Route path="/library/feeds/:id" element={<p>Feed route</p>} /></Routes>
            <PlayerChrome />
          </PlayerProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(await screen.findByRole("button", { name: "Open full player" }));
    const bar = screen.getByRole("group", { name: "Player actions" });

    // The speed tile shows the feed's rate and opens a native menu; its name contains the visible caption.
    const speed = within(bar).getByRole("combobox", { name: "Playback speed" });
    expect(speed).toHaveValue("1.5");
    expect(speed.closest("label")).toHaveTextContent("1.5×Speed");
    await user.selectOptions(speed, "2");
    expect(await screen.findByLabelText("rate")).toHaveTextContent("2");

    // Notes opens the show notes in an overlay above the full player; Escape closes only the overlay.
    const notes = within(bar).getByRole("button", { name: "Show notes" });
    expect(notes).toHaveTextContent("Notes");
    expect(notes).toHaveAttribute("aria-haspopup", "dialog");
    await user.click(notes);
    const notesDialog = screen.getByRole("dialog", { name: /^Show notes for / });
    expect(within(notesDialog).getByText("Notes")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: /^Show notes for / })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: /^Now playing / })).toBeInTheDocument();
    await waitFor(() => expect(notes).toHaveFocus());

    // Podcast closes the full player and opens the feed page; playback keeps going in the mini player.
    // Like every tile, its accessible name contains the visible caption.
    const podcast = within(bar).getByRole("button", { name: "Podcast: all episodes of Syntax" });
    expect(podcast).toHaveTextContent("Podcast");
    await user.click(podcast);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Feed route")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Now playing" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open full player" }));
    const played = screen.getByRole("button", { name: "Mark as played" });
    expect(played).toHaveTextContent("Played");
    await user.click(played);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/7/played", expect.objectContaining({ method: "POST" })));
  });

  it("shows an accessible canonical-load error when no episode is active", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    renderPlayerChrome();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    await user.click(screen.getByRole("button", { name: "Load unavailable episode" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t be loaded");
    expect(screen.queryByRole("region", { name: "Now playing" })).not.toBeInTheDocument();
  });

  it("stops and clears outgoing audio before selecting an episode with no enclosure", async () => {
    const missingEnclosure = { ...nextEpisode, enclosureUrl: "" };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json(missingEnclosure));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));
    audio.currentTime = 52;
    Object.defineProperty(audio, "paused", { configurable: true, value: false });
    vi.mocked(audio.pause).mockClear();

    await user.click(screen.getByRole("button", { name: "Load next" }));

    expect(audio.pause).toHaveBeenCalled();
    expect(audio.getAttribute("src")).toBeNull();
    expect(screen.getByLabelText("player error")).toHaveTextContent("playable audio URL");
    expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/8/playback")).toBe(false);
    const outgoingUpdate = fetchMock.mock.calls.find(([path]) => path === "/api/episodes/7/playback");
    expect(outgoingUpdate).toBeDefined();
    expect(JSON.parse(String((outgoingUpdate?.[1] as RequestInit).body))).toMatchObject({ position: 52, playing: false });
  });

  it("rolls back a rejected playback rate and reports the failure", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({ error: { code: "failed", message: "Nope" } }, 500)));
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(screen.getByRole("button", { name: "Speed" }));

    expect(await screen.findByLabelText("rate")).toHaveTextContent("1.5");
    expect(screen.getByLabelText("player error")).toHaveTextContent("Playback speed could not be saved");
  });

  it("loads and autoplays the server-returned next episode after completion", async () => {
    const next = { ...episode, id: 8, title: "Next", positionSeconds: 0 };
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({ nextEpisodeUrl: "/episodes/8" }))
      .mockResolvedValueOnce(json({ inbox: [], upNext: [next] }))
      .mockResolvedValueOnce(json(next))
      .mockResolvedValue(json({})));
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));

    expect(await screen.findByText("Next")).toBeInTheDocument();
    expect(audio.play).toHaveBeenCalled();
  });

  it("does not let delayed completion replace a newer selected episode", async () => {
    const completion = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") return completion.promise;
      if (path === "/api/episodes/8") return json(nextEpisode);
      if (path === "/api/episodes/9") return json(newestEpisode);
      if (path === "/api/home") return json({ inbox: [], upNext: [nextEpisode] });
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/7/playback")).toBe(true));

    await user.click(screen.getByRole("button", { name: "Load next" }));
    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();
    completion.resolve(json({ nextEpisodeUrl: "/episodes/9" }));
    await act(async () => Promise.resolve());

    expect(screen.getByText(nextEpisode.title)).toBeInTheDocument();
    expect(audio.src).toBe(nextEpisode.enclosureUrl);
    expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/9")).toBe(false);
  });

  it("ignores delayed stale completion failure after another episode is active", async () => {
    const completion = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") return completion.promise;
      if (path === "/api/episodes/8") return json(nextEpisode);
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));
    await user.click(screen.getByRole("button", { name: "Load next" }));
    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();

    completion.resolve(json({ error: { code: "failed", message: "Nope" } }, 500));
    await act(async () => Promise.resolve());

    expect(screen.getByLabelText("player error")).toBeEmptyDOMElement();
    expect(audio.src).toBe(nextEpisode.enclosureUrl);
  });

  it("stops and clears the current completed player when the authoritative queue is empty", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({ inbox: [], upNext: [] }));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });

    act(() => audio.dispatchEvent(new Event("ended")));

    await waitFor(() => expect(screen.getByText("none")).toBeInTheDocument());
    expect(audio.getAttribute("src")).toBeNull();
  });

  it("does not use Home fallback when the first completion attempt succeeds without a next URL", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") return json({});
      if (path === "/api/home") return json({ inbox: [], upNext: [nextEpisode] });
      if (path === "/api/episodes/8") return json(nextEpisode);
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });

    act(() => audio.dispatchEvent(new Event("ended")));

    expect(await screen.findByText("none")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/8")).toBe(false);
  });

  it("preserves the current player and retry error when completion persistence fails", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(json(episode))
      .mockResolvedValueOnce(json({ error: { code: "failed", message: "Nope" } }, 500)));
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });

    act(() => audio.dispatchEvent(new Event("ended")));

    expect(await screen.findByLabelText("player error")).toHaveTextContent("Retrying");
    expect(screen.getByText(episode.title)).toBeInTheDocument();
    expect(audio.src).toBe(episode.enclosureUrl);
  });

  it("retries a transient completion failure and advances exactly once", async () => {
    let completionCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") {
        completionCalls += 1;
        return completionCalls === 1
          ? json({ error: { code: "failed", message: "Nope" } }, 500)
          : json({ nextEpisodeUrl: "/episodes/8" });
      }
      if (path === "/api/episodes/8") return json(nextEpisode);
      if (path === "/api/home") return json({ inbox: [], upNext: [nextEpisode] });
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => {
      audio.dispatchEvent(new Event("ended"));
      audio.dispatchEvent(new Event("ended"));
    });

    expect(await screen.findByLabelText("player error")).toHaveTextContent("Retrying in 1 second");
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();
    expect(completionCalls).toBe(2);
    expect(audio.play).toHaveBeenCalledTimes(1);
  });

  it("uses authoritative Up Next when a completion retry succeeds after response loss", async () => {
    let completionCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") {
        completionCalls += 1;
        return completionCalls === 1
          ? json({ error: { code: "response_lost", message: "Response lost" } }, 500)
          : json({});
      }
      if (path === "/api/home") return json({ inbox: [], upNext: [nextEpisode] });
      if (path === "/api/episodes/8") return json(nextEpisode);
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));

    expect(await screen.findByLabelText("player error")).toHaveTextContent("Retrying in 1 second");
    await act(async () => vi.advanceTimersByTime(1_000));

    expect(await screen.findByText(nextEpisode.title)).toBeInTheDocument();
    expect(completionCalls).toBe(2);
    expect(audio.play).toHaveBeenCalledTimes(1);
  });

  it("stops when a completion retry succeeds after response loss and authoritative Up Next is empty", async () => {
    let completionCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") {
        completionCalls += 1;
        return completionCalls === 1
          ? json({ error: { code: "response_lost", message: "Response lost" } }, 500)
          : json({});
      }
      if (path === "/api/home") return json({ inbox: [], upNext: [] });
      return json({});
    }));
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));

    expect(await screen.findByLabelText("player error")).toHaveTextContent("Retrying in 1 second");
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(await screen.findByText("none")).toBeInTheDocument();
    expect(completionCalls).toBe(2);
  });

  it("does not finish a completion decision after unmount during authoritative refresh", async () => {
    const homeRefresh = deferredResponse();
    const mediaSession = { metadata: null as MediaMetadata | null, setActionHandler: vi.fn() };
    Object.defineProperty(navigator, "mediaSession", { configurable: true, value: mediaSession });
    vi.stubGlobal("MediaMetadata", class { constructor(readonly init: unknown) {} });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") return json({});
      if (path === "/api/home") return homeRefresh.promise;
      if (path === "/api/episodes/8") return json(nextEpisode);
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path === "/api/home")).toBe(true));
    expect(mediaSession.metadata).not.toBeNull();

    view.unmount();
    homeRefresh.resolve(json({ inbox: [], upNext: [nextEpisode] }));
    await act(async () => Promise.resolve());

    expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/8")).toBe(false);
    expect(mediaSession.metadata).not.toBeNull();
  });

  it("caps automatic completion retries after the bounded backoff", async () => {
    let completionCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") {
        completionCalls += 1;
        return json({ error: { code: "failed", message: "Nope" } }, 500);
      }
      return json({});
    }));
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));

    expect(await screen.findByLabelText("player error")).toHaveTextContent("Retrying in 1 second");
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000]) {
      await act(async () => vi.advanceTimersByTime(delay));
    }
    expect(completionCalls).toBe(6);
    expect(screen.getByLabelText("player error")).toHaveTextContent("Automatic retries stopped");
    await act(async () => vi.advanceTimersByTime(32_000));
    expect(completionCalls).toBe(6);
  });

  it("gives the player back after completion retries stop, and completes when it ends again", async () => {
    let serverReachable = false;
    const saves: { completed: boolean; playing: boolean }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") {
        if (!serverReachable) return json({ error: { code: "failed", message: "Nope" } }, 500);
        saves.push(JSON.parse(String(options?.body)) as { completed: boolean; playing: boolean });
        return json({});
      }
      if (path === "/api/home") return json({ inbox: [], upNext: [] });
      return json({});
    }));
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    act(() => audio.dispatchEvent(new Event("loadedmetadata")));
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));
    expect(await screen.findByLabelText("player error")).toHaveTextContent("Retrying in 1 second");
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000]) {
      await act(async () => vi.advanceTimersByTime(delay));
    }
    expect(screen.getByLabelText("player error")).toHaveTextContent("Automatic retries stopped");

    // The listener plays it again: progress is saved, and the next end completes the episode.
    serverReachable = true;
    Object.defineProperty(audio, "ended", { configurable: true, value: false });
    await user.click(screen.getByRole("button", { name: "Toggle" }));
    await waitFor(() => expect(saves).toContainEqual(expect.objectContaining({ completed: false, playing: true })));
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));
    await waitFor(() => expect(saves).toContainEqual(expect.objectContaining({ completed: true, playing: false })));
    await waitFor(() => expect(screen.getByText("none")).toBeInTheDocument());
  });

  it.each(["switch", "stop"] as const)("cancels completion retries on %s", async (action) => {
    let completionCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") return json(episode);
      if (path === "/api/episodes/7/playback") {
        completionCalls += 1;
        return json({ error: { code: "failed", message: "Nope" } }, 500);
      }
      if (path === "/api/episodes/8") return json(nextEpisode);
      return json({});
    }));
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    const audio = screen.getByTestId("castdock-audio") as HTMLAudioElement;
    Object.defineProperty(audio, "ended", { configurable: true, value: true });
    act(() => audio.dispatchEvent(new Event("ended")));
    expect(await screen.findByLabelText("player error")).toHaveTextContent("Retrying");
    await user.click(screen.getByRole("button", { name: action === "switch" ? "Load next" : "Stop" }));
    await act(async () => vi.advanceTimersByTime(32_000));
    expect(completionCalls).toBe(1);
  });

  it("reconciles a lost mark-played response as success when canonical detail is completed", async () => {
    let episodeReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") {
        episodeReads += 1;
        return json(episodeReads === 1 ? episode : { ...episode, completed: true });
      }
      if (path === "/api/episodes/7/played") throw new Error("response lost");
      if (path === "/api/home") return json({ inbox: [], upNext: [] });
      return json({});
    }));
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(screen.getByRole("button", { name: "Mark current played" }));
    expect(await screen.findByText("none")).toBeInTheDocument();
  });

  it("keeps sync suppressed when mark-played reconciliation is unknown", async () => {
    let episodeReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") {
        episodeReads += 1;
        if (episodeReads > 1) throw new Error("offline");
        return json(episode);
      }
      if (path === "/api/episodes/7/played") throw new Error("response lost");
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(screen.getByRole("button", { name: "Mark current played" }));
    expect(await screen.findByLabelText("player error")).toHaveTextContent("couldn’t confirm");
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(fetchMock.mock.calls.filter(([path]) => path === "/api/episodes/7/playback")).toHaveLength(0);
  });

  it("restores playback sync when mark-played reconciliation confirms the episode is incomplete", async () => {
    let episodeReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7" && options?.method !== "POST") {
        episodeReads += 1;
        return json(episode);
      }
      if (path === "/api/episodes/7/played") throw new Error("response lost");
      if (path === "/api/episodes/7/playback") return json({});
      if (path === "/api/home") return json({ inbox: [], upNext: [episode] });
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await user.click(screen.getByRole("button", { name: "Mark current played" }));
    expect(await screen.findByLabelText("player error")).toHaveTextContent("couldn’t be completed");
    expect(episodeReads).toBe(2);

    await user.click(screen.getByRole("button", { name: "Toggle" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => path === "/api/episodes/7/playback")).toBe(true));
  });

  it("uses strictly increasing client timestamps for saves in the same clock tick", async () => {
    const frozenNow = Date.parse("2026-11-20T12:00:00.000Z");
    vi.setSystemTime(new Date(frozenNow));
    const fetchMock = vi.fn().mockResolvedValueOnce(json(episode)).mockResolvedValue(json({}));
    vi.stubGlobal("fetch", fetchMock);
    renderPlayer();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Load" }));
    vi.spyOn(Date, "now").mockReturnValue(frozenNow);
    await user.click(screen.getByRole("button", { name: "Toggle" }));
    await user.click(screen.getByRole("button", { name: "Toggle" }));

    const timestamps = fetchMock.mock.calls
      .filter(([path]) => path === "/api/episodes/7/playback")
      .map(([, options]) => JSON.parse(String((options as RequestInit).body)).clientUpdatedAt as string);
    expect(timestamps).toHaveLength(2);
    expect(timestamps).toEqual([
      new Date(frozenNow).toISOString(),
      new Date(frozenNow + 1).toISOString(),
    ]);
  });

  it("reports missing enclosures and media failures without trying to play", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ ...episode, enclosureUrl: "" })));
    renderPlayer();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Load" }));
    expect(await screen.findByLabelText("player error")).toHaveTextContent("playable audio URL");

    const audio = screen.getByTestId("castdock-audio");
    act(() => audio.dispatchEvent(new Event("error")));
    expect(screen.getByLabelText("player error")).toHaveTextContent("couldn’t play");
  });
});
