import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { components } from "../../api/generated";
import { PlayerProvider, usePlayer } from "../../player/PlayerProvider";
import { FeedPage } from "./FeedPage";

type Episode = components["schemas"]["Episode"];
type Feed = components["schemas"]["Feed"];

const activeEpisode: Episode = {
  id: 7, feedId: 9, podcastTitle: "The Example Show", title: "Episode 7", description: "Notes",
  durationSeconds: 120, enclosureUrl: "https://media.example/7.mp3", enclosureType: "audio/mpeg",
  state: "queued", queuePosition: 1, positionSeconds: 10, playedDuration: 10, completed: false, playbackSpeed: 1,
};
const feed: Feed = {
  id: 9, url: "https://publisher.example/feed.xml", title: "The Example Show", description: "A show",
  episodeCount: 1, playbackSpeed: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const noContent = () => new Response(null, { status: 204 });

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

function PlayerProbe() {
  const player = usePlayer();
  const navigate = useNavigate();
  return <>
    <button onClick={() => void player.loadEpisode(7)}>Load player</button>
    <button onClick={() => void player.setPlaybackRate(1.5)}>Player speed 1.5</button>
    <button onClick={() => void player.setPlaybackRate(2)}>Player speed 2</button>
    <button onClick={() => void navigate("/library/feeds/10")}>Open feed 10</button>
    <output aria-label="active player rate">{player.playbackRate}</output>
  </>;
}

function renderIntegrated(path = "/library/feeds/9") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(["home"], { inbox: [], upNext: [] });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <PlayerProvider>
          <PlayerProbe />
          <Routes><Route path="/library/feeds/:id" element={<FeedPage />} /></Routes>
        </PlayerProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("FeedPage and PlayerProvider playback speed integration", () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("applies a confirmed FeedPage speed to the active player immediately", async () => {
    let serverSpeed = 1;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7") return json({ ...activeEpisode, playbackSpeed: serverSpeed });
      if (path === "/api/feeds/9?page=1") return json({ feed: { ...feed, playbackSpeed: serverSpeed }, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/9/playback-options" && options?.method === "POST") {
        serverSpeed = (JSON.parse(String(options.body)) as { playbackSpeed: number }).playbackSpeed;
        return noContent();
      }
      if (path === "/api/home") return json({ inbox: [], upNext: [] });
      throw new Error(`Unexpected request ${path}`);
    }));
    renderIntegrated();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Load player" }));
    await user.selectOptions(await screen.findByLabelText("Playback speed"), "1.5");

    await waitFor(() => expect(screen.getByLabelText("active player rate")).toHaveTextContent("1.5"));
    expect((screen.getByTestId("castdock-audio") as HTMLAudioElement).playbackRate).toBe(1.5);
  });

  it("refreshes FeedPage when the player confirms a speed", async () => {
    let serverSpeed = 1;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7") return json({ ...activeEpisode, playbackSpeed: serverSpeed });
      if (path === "/api/feeds/9?page=1") return json({ feed: { ...feed, playbackSpeed: serverSpeed }, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/9/playback-options" && options?.method === "POST") {
        serverSpeed = (JSON.parse(String(options.body)) as { playbackSpeed: number }).playbackSpeed;
        return noContent();
      }
      if (path === "/api/home") return json({ inbox: [], upNext: [] });
      throw new Error(`Unexpected request ${path}`);
    }));
    renderIntegrated();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Load player" }));
    const feedSpeed = await screen.findByLabelText("Playback speed");
    await user.click(screen.getByRole("button", { name: "Player speed 2" }));

    await waitFor(() => expect(feedSpeed).toHaveValue("2"));
    expect(screen.getByLabelText("active player rate")).toHaveTextContent("2");
  });

  it("does not apply a stale failed FeedPage write across feeds", async () => {
    const oldWrite = deferredResponse();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/episodes/7") return json(activeEpisode);
      if (path === "/api/feeds/9?page=1") return json({ feed, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/10?page=1") return json({ feed: { ...feed, id: 10, title: "Other Show", playbackSpeed: 2 }, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/9/playback-options") return oldWrite.promise;
      throw new Error(`Unexpected request ${path}`);
    }));
    renderIntegrated();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Load player" }));
    await user.selectOptions(await screen.findByLabelText("Playback speed"), "1.5");
    await user.click(screen.getByRole("button", { name: "Open feed 10" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Other Show" })).toBeInTheDocument();

    oldWrite.resolve(json({ error: { code: "failed", message: "Nope" } }, 500));
    await act(async () => Promise.resolve());
    expect(screen.getByLabelText("Playback speed")).toHaveValue("2");
    expect(screen.getByLabelText("active player rate")).toHaveTextContent("1");
  });

  it("applies an old page confirmation to its active feed without changing the new feed page", async () => {
    const oldWrite = deferredResponse();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/episodes/7") return json(activeEpisode);
      if (path === "/api/feeds/9?page=1") return json({ feed, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/10?page=1") return json({ feed: { ...feed, id: 10, title: "Other Show", playbackSpeed: 2 }, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/9/playback-options") return oldWrite.promise;
      throw new Error(`Unexpected request ${path}`);
    }));
    renderIntegrated();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Load player" }));
    await user.selectOptions(await screen.findByLabelText("Playback speed"), "1.5");
    await user.click(screen.getByRole("button", { name: "Open feed 10" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Other Show" })).toBeInTheDocument();

    oldWrite.resolve(noContent());
    await waitFor(() => expect(screen.getByLabelText("active player rate")).toHaveTextContent("1.5"));

    expect((screen.getByTestId("castdock-audio") as HTMLAudioElement).playbackRate).toBe(1.5);
    expect(screen.getByLabelText("Playback speed")).toHaveValue("2");
    expect(screen.queryByText("Playback speed saved at 1.5×.")).not.toBeInTheDocument();
  });

  it("replays a FeedPage-confirmed rate after an older player write settles", async () => {
    const oldPlayerWrite = deferredResponse();
    const writes: number[] = [];
    let serverSpeed = 1;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/7") return json({ ...activeEpisode, playbackSpeed: serverSpeed });
      if (path === "/api/feeds/9?page=1") return json({ feed: { ...feed, playbackSpeed: serverSpeed }, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/9/playback-options" && options?.method === "POST") {
        const rate = (JSON.parse(String(options.body)) as { playbackSpeed: number }).playbackSpeed;
        writes.push(rate);
        if (rate === 1.5) return oldPlayerWrite.promise.then((response) => {
          serverSpeed = rate;
          return response;
        });
        serverSpeed = rate;
        return noContent();
      }
      if (path === "/api/home") return json({ inbox: [], upNext: [] });
      throw new Error(`Unexpected request ${path}`);
    }));
    renderIntegrated();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Load player" }));
    await user.click(screen.getByRole("button", { name: "Player speed 1.5" }));
    expect(writes).toEqual([1.5]);

    await user.selectOptions(await screen.findByLabelText("Playback speed"), "2");
    await waitFor(() => expect(writes).toEqual([1.5, 2]));
    oldPlayerWrite.resolve(noContent());
    await waitFor(() => expect(writes).toEqual([1.5, 2, 2]));

    expect(writes.at(-1)).toBe(2);
    expect(serverSpeed).toBe(2);
    expect(screen.getByLabelText("active player rate")).toHaveTextContent("2");
  });
});
