import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "../app/App";
import { AuthProvider } from "../auth/AuthProvider";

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
      return new Response(JSON.stringify({}));
    }));
    const host = document.createElement("div");
    document.body.append(host);
    createRoot(host).render(<QueryClientProvider client={new QueryClient()}><BrowserRouter><AuthProvider loadingFallback={<p>Loading</p>} signedOutFallback={<p>Signed out</p>}><App /></AuthProvider></BrowserRouter></QueryClientProvider>);

    const playNow = await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('[aria-label="Persistent players, show actions"]'));
    playNow.click();
    (await vi.waitUntil(() => Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "Play now"))).click();
    const mini = await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('[aria-label="Open full player"]'));
    const audio = await vi.waitUntil(() => document.querySelector<HTMLAudioElement>("audio[data-testid=castdock-audio]"));
    audio.currentTime = 21;
    audio.playbackRate = 1.5;
    const playSpy = vi.spyOn(audio, "play").mockResolvedValue();
    await audio.play();
    audio.dispatchEvent(new Event("play"));
    await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('[aria-label="Pause"]'));

    (document.querySelector<HTMLAnchorElement>('a[href="/library"]'))!.click();
    await vi.waitFor(() => expect(location.pathname).toBe("/library"));
    expect(document.querySelector("audio[data-testid=castdock-audio]")).toBe(audio);
    expect(audio.currentTime).toBe(21);
    expect(audio.playbackRate).toBe(1.5);
    expect(playSpy).toHaveBeenCalled();
    expect(document.querySelector('[aria-label="Pause"]')).not.toBeNull();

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
