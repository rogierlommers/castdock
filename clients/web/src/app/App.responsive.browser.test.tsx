import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import { AuthProvider } from "../auth/AuthProvider";
import "../styles/index.css";

const episode = {
  id: 7, feedId: 3, podcastTitle: "Syntax", title: "Responsive episode", description: "Notes",
  durationSeconds: 120, enclosureUrl: "data:audio/wav;base64,UklGRg==", enclosureType: "audio/wav",
  state: "inbox", positionSeconds: 0, playedDuration: 0, completed: false, playbackSpeed: 1,
};
const feed = {
  id: 3, url: "https://example.com/feed.xml", title: "Syntax", description: "A show", episodeCount: 1,
  playbackSpeed: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
};

function visible(element: Element | null) {
  if (!(element instanceof HTMLElement)) return false;
  const style = getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
}

function expectAccessibleTarget(element: HTMLElement) {
  expect(visible(element)).toBe(true);
  const bounds = element.getBoundingClientRect();
  expect(bounds.width).toBeGreaterThanOrEqual(44);
  expect(bounds.height).toBeGreaterThanOrEqual(44);
}

describe.each([375, 1280])("authenticated shell at %ipx", (width) => {
  let root: Root | undefined;
  let queryClient: QueryClient | undefined;

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    queryClient?.clear();
    root = undefined;
    queryClient = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    history.replaceState({}, "", "/");
  });

  it("keeps responsive navigation, episode actions, subscription form, and player controls operable", async () => {
    expect(document.querySelector("[data-testid=castdock-audio]")).toBeNull();
    await page.viewport(width, 900);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/session") return Response.json({ authenticationEnabled: false, authenticated: true });
      if (path === "/api/home") return Response.json({ inbox: [episode], upNext: [] });
      if (path === "/api/episodes/7") return Response.json(episode);
      if (path === "/api/episodes/7/queue" && options?.method === "POST") return new Response(null, { status: 204 });
      if (path === "/api/feeds" && options?.method === "POST") return Response.json({ outcome: "existing", feed });
      if (path === "/api/feeds") return Response.json({ items: [feed], page: 1, hasPrevious: false, hasNext: false });
      return Response.json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    const host = document.createElement("div");
    document.body.append(host);
    queryClient = new QueryClient();
    root = createRoot(host);
    await act(async () => root?.render(<QueryClientProvider client={queryClient!}><BrowserRouter><AuthProvider loadingFallback={<p>Loading</p>} signedOutFallback={<p>Signed out</p>}><App /></AuthProvider></BrowserRouter></QueryClientProvider>));

    const sidebar = await vi.waitUntil(() => document.querySelector<HTMLElement>('[aria-label="Sidebar"]'));
    const tabs = document.querySelector<HTMLElement>('[aria-label="Tabs"]');
    expect(visible(sidebar)).toBe(width === 1280);
    expect(visible(tabs)).toBe(width === 375);
    const primaryNav = width === 375 ? tabs! : sidebar;
    const libraryLink = primaryNav.querySelector<HTMLAnchorElement>('a[href="/library"]')!;
    expectAccessibleTarget(libraryLink);

    const summary = await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('[aria-label="Responsive episode, show actions"]'));
    summary.click();
    const play = await vi.waitUntil(() => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "Play"));
    play.click();
    const openPlayer = await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('[aria-label="Open full player"]'));
    expectAccessibleTarget(openPlayer);
    openPlayer.click();
    const dialog = await vi.waitUntil(() => document.querySelector<HTMLElement>('[role="dialog"]'));
    for (const label of ["Close full player", "Rewind 15 seconds", "Play", "Forward 15 seconds", "Playback position"]) {
      const control = dialog.querySelector<HTMLElement>(`[aria-label="${label}"]`);
      expect(visible(control)).toBe(true);
      if (control instanceof HTMLButtonElement) expectAccessibleTarget(control);
    }
    dialog.querySelector<HTMLButtonElement>('[aria-label="Close full player"]')!.click();

    const queue = await vi.waitUntil(() => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "To bottom of queue"));
    expect(visible(queue)).toBe(true);
    queue.click();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/7/queue", expect.objectContaining({ method: "POST" })));

    libraryLink.click();
    await vi.waitFor(() => expect(location.pathname).toBe("/library"));
    const input = await vi.waitUntil(() => document.querySelector<HTMLInputElement>("#feed-url"));
    const subscribe = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "Subscribe")!;
    expect(visible(input)).toBe(true);
    expectAccessibleTarget(subscribe);
    input.value = "https://another.example/feed.xml";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.checkValidity()).toBe(true);
    subscribe.click();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/feeds", expect.objectContaining({ method: "POST" })));
  });
});
