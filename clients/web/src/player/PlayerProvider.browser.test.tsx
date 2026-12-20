import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "../app/App";
import { AuthProvider } from "../auth/AuthProvider";
import { detailedStatistics, serverInternals, trafficReport } from "../features/system/systemFixtures";

const episode = {
  id: 7, feedId: 3, podcastTitle: "Syntax", title: "Persistent players", description: "Notes",
  durationSeconds: 120, enclosureUrl: "data:audio/wav;base64,UklGRg==", enclosureType: "audio/wav",
  state: "queued", queuePosition: 1, positionSeconds: 0, playedDuration: 0, completed: false, playbackSpeed: 1.5,
};

describe("persistent player browser integration", () => {
  afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); history.replaceState({}, "", "/"); });

  it("keeps one real audio node and controller state through routes; modal preserves history and focus", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/session") return new Response(JSON.stringify({ authenticationEnabled: false, authenticated: true }));
      if (path === "/api/home") return new Response(JSON.stringify({ inbox: [], upNext: [episode] }));
      if (path === "/api/episodes/7") return new Response(JSON.stringify(episode));
      if (path.startsWith("/api/system/traffic")) return new Response(JSON.stringify(trafficReport()));
      if (path === "/api/history") return new Response(JSON.stringify({ items: [episode] }));
      if (path === "/api/system") return new Response(JSON.stringify({
        runtime: { applicationVersion: "test", goVersion: "go-test", startedAt: "2026-11-20T10:00:00Z", uptime: "2h" },
        statistics: { feedCount: 1, episodeCount: 1, inboxCount: 0, queuedCount: 1, archivedCount: 0, completedCount: 0, inProgressCount: 1, databaseBytes: 1024, ...detailedStatistics() },
        server: serverInternals(),
        networkEvents: [],
        configuration: { listenAddress: ":8080", databasePath: "/data/test.db", refreshInterval: "1h", refreshConcurrency: 1, httpTimeout: "15s", maxFeedBytes: 1024, maxOPMLBytes: 1024, maxOPMLFeeds: 10, allowPrivateFeeds: false, logLevel: "info", accessLogEnabled: false, authenticationEnabled: false, sessionTTL: "24h", discoveryProvider: "Off", hostCheckEnabled: false, allowedHosts: [] },
      }));
      return new Response(JSON.stringify({}));
    }));
    const host = document.createElement("div");
    document.body.append(host);
    createRoot(host).render(<QueryClientProvider client={new QueryClient()}><BrowserRouter><AuthProvider loadingFallback={<p>Loading</p>} signedOutFallback={<p>Signed out</p>}><App /></AuthProvider></BrowserRouter></QueryClientProvider>);

    // The first row waits for the session and home requests and the first render of the whole app, which can take
    // longer than waitUntil's one-second default on a cold CI runner.
    const playNow = await vi.waitUntil(
      () => document.querySelector<HTMLButtonElement>('[aria-label="Persistent players, show actions"]'),
      { timeout: 5_000 },
    );
    playNow.click();
    (await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('button[aria-label="Play now"]'))).click();
    const mini = await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('[aria-label="Open full player"]'));
    const audio = await vi.waitUntil(() => document.querySelector<HTMLAudioElement>("audio[data-testid=castdock-audio]"));
    audio.currentTime = 21;
    audio.playbackRate = 1.5;
    const playSpy = vi.spyOn(audio, "play").mockResolvedValue();
    await audio.play();
    audio.dispatchEvent(new Event("play"));
    await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('[aria-label="Pause"]'));

    // pushState updates location at once, but React Router renders the route as a transition. Wait for the shell's
    // route-change effect (title and heading focus) so a late commit cannot move focus during the modal checks below.
    const navigate = async (path: string, title: string) => {
      (document.querySelector<HTMLAnchorElement>(`a[href="${path}"]`))!.click();
      expect(location.pathname).toBe(path);
      await vi.waitFor(() => expect(document.title).toBe(`${title} — CastDock`));
      expect(document.activeElement?.tagName).toBe("H1");
    };
    await navigate("/library", "Library");
    expect(document.querySelector("audio[data-testid=castdock-audio]")).toBe(audio);
    expect(audio.currentTime).toBe(21);
    expect(audio.playbackRate).toBe(1.5);
    expect(playSpy).toHaveBeenCalled();
    expect(document.querySelector('[aria-label="Pause"]')).not.toBeNull();

    for (const [path, title] of [["/history", "Play History"], ["/system", "System"], ["/library", "Library"]]) {
      await navigate(path, title);
      expect(document.querySelector("audio[data-testid=castdock-audio]")).toBe(audio);
      expect(audio.currentTime).toBe(21);
      expect(document.querySelector('[aria-label="Pause"]')).not.toBeNull();
    }

    const historyLength = history.length;
    mini.click();
    const dialog = await vi.waitUntil(() => document.querySelector<HTMLElement>('[role="dialog"]'));
    expect(history.length).toBe(historyLength);
    expect(location.pathname).toBe("/library");
    await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(document.activeElement).toBe(mini);
  });
});
