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

describe.each([320, 375, 1280])("authenticated shell at %ipx", (width) => {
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

  it("keeps subscription cards and search inside the layout and lays out Import/export separately", async () => {
    await page.viewport(width, width === 320 ? 568 : 900);
    const longURL = "https://rss.beehiiv.com/podcasts/019d2587-e790-7b44-bb7a-6eebcaae225c-0611459-sounds-feed-with-a-very-long-path.xml";
    const brokenURL = "https://broken.example/feed.xml";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/session") return Response.json({ authenticationEnabled: false, authenticated: true });
      if (path === "/api/home") return Response.json({ inbox: [], upNext: [] });
      if (path === "/api/feeds") return Response.json({ items: [
        { ...feed, title: "AnExtremelyLongPodcastTitleWithoutAnySpacesThatWouldOtherwiseOverflowItsCard and more words after it to wrap", lastSuccess: "2026-12-10T10:00:00Z" },
        { ...feed, id: 4, title: "", url: longURL },
        { ...feed, id: 5, title: "", url: brokenURL, lastError: "unexpected status 500" },
      ], page: 1, hasPrevious: false, hasNext: false });
      return Response.json({});
    }));
    history.replaceState({}, "", "/library");
    const host = document.createElement("div");
    document.body.append(host);
    queryClient = new QueryClient();
    root = createRoot(host);
    await act(async () => root?.render(<QueryClientProvider client={queryClient!}><BrowserRouter><AuthProvider loadingFallback={<p>Loading</p>} signedOutFallback={<p>Signed out</p>}><App /></AuthProvider></BrowserRouter></QueryClientProvider>));

    const cards = await vi.waitUntil(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".feed-card")];
      return found.length === 3 ? found : undefined;
    });
    const grid = document.querySelector<HTMLElement>(".feed-grid")!.getBoundingClientRect();
    for (const card of cards) {
      const bounds = card.getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(grid.left - 1);
      expect(bounds.right).toBeLessThanOrEqual(grid.right + 1);
      for (const text of card.querySelectorAll<HTMLElement>(".feed-card-text > *")) {
        const textBounds = text.getBoundingClientRect();
        expect(textBounds.right).toBeLessThanOrEqual(bounds.right + 1);
        if (getComputedStyle(text).textOverflow === "ellipsis") continue;
        expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth + 1);
      }
    }
    // Cards follow the chosen sort, so find the pending ones by what they show rather than by position.
    const shownURL = (card: HTMLElement) => card.querySelector(".feed-card-url")?.textContent;
    const pendingCard = cards.find((card) => shownURL(card) === longURL)!;
    const failedCard = cards.find((card) => shownURL(card) === brokenURL)!;
    const truncatedURL = pendingCard.querySelector<HTMLElement>(".feed-card-url")!;
    expect(getComputedStyle(truncatedURL).textOverflow).toBe("ellipsis");
    expect(truncatedURL.getBoundingClientRect().right).toBeLessThanOrEqual(pendingCard.getBoundingClientRect().right);
    expect(pendingCard.textContent).toMatch(/Waiting for first refresh/);
    expect(failedCard.textContent).toMatch(/First fetch failed/);

    const search = document.querySelector<HTMLElement>("#library-search")!;
    expectAccessibleTarget(search);
    expect(search.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    const sort = document.querySelector<HTMLElement>("#library-sort")!;
    expectAccessibleTarget(sort);
    expect(sort.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);

    const importExportLink = [...document.querySelectorAll<HTMLElement>(".library-nav-link")].find((link) => link.textContent === "Import/export")!;
    await act(async () => importExportLink.click());
    const [importCard, exportCard] = await vi.waitUntil(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".opml-action")];
      return found.length === 2 ? found : undefined;
    });
    const importBounds = importCard.getBoundingClientRect();
    const exportBounds = exportCard.getBoundingClientRect();
    if (width === 1280) expect(Math.abs(exportBounds.top - importBounds.top)).toBeLessThanOrEqual(1);
    else expect(exportBounds.top).toBeGreaterThanOrEqual(importBounds.bottom);
    expect(importBounds.right).toBeLessThanOrEqual(window.innerWidth);
    expect(exportBounds.right).toBeLessThanOrEqual(window.innerWidth);
    expectAccessibleTarget([...importCard.querySelectorAll<HTMLElement>("button")].find((button) => button.textContent === "Choose OPML file…")!);
    expectAccessibleTarget(exportCard.querySelector<HTMLElement>("a[download]")!);
  });

  it("keeps Discover tiles, filters and subscribe buttons inside the layout", async () => {
    await page.viewport(width, width === 320 ? 568 : 900);
    const directoryPodcast = (index: number, title: string) => ({
      title, author: "A host with a fairly long name", feedUrl: `https://show${index}.example/feed`,
      artworkUrl: "data:image/gif;base64,R0lGODlhAQABAAAAACw=", description: "A description long enough to need clamping. ".repeat(12),
      categories: index === 1 ? ["Society & Culture"] : [], episodeCount: 12, subscribed: index === 2,
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/session") return Response.json({ authenticationEnabled: false, authenticated: true });
      if (path === "/api/home") return Response.json({ inbox: [], upNext: [] });
      if (path === "/api/discover") return Response.json({ enabled: true, provider: "Apple", capabilities: { search: true, trending: true, categories: false, countryFilter: true, languageFilter: false } });
      if (path === "/api/discover/trending") return Response.json({ items: [
        directoryPodcast(1, "AnExtremelyLongPodcastTitleWithoutAnySpacesThatWouldOtherwiseOverflowItsTile and more"),
        directoryPodcast(2, "Already subscribed"),
      ] });
      return Response.json({});
    }));
    history.replaceState({}, "", "/discover");
    const host = document.createElement("div");
    document.body.append(host);
    queryClient = new QueryClient();
    root = createRoot(host);
    await act(async () => root?.render(<QueryClientProvider client={queryClient!}><BrowserRouter><AuthProvider loadingFallback={<p>Loading</p>} signedOutFallback={<p>Signed out</p>}><App /></AuthProvider></BrowserRouter></QueryClientProvider>));

    const tiles = await vi.waitUntil(() => {
      const found = [...document.querySelectorAll<HTMLElement>(".discover-tile")];
      return found.length === 2 ? found : undefined;
    });
    for (const tile of tiles) {
      const bounds = tile.getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
      for (const text of tile.querySelectorAll<HTMLElement>(".discover-tile-text > *")) {
        expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(bounds.right + 1);
      }
    }
    const description = tiles[0].querySelector<HTMLElement>(".discover-tile-description")!;
    expect(description.scrollHeight).toBeGreaterThan(description.clientHeight);
    // Subscribe and Details look compact but keep a 44px touch target through a pseudo-element.
    for (const button of [tiles[0].querySelector<HTMLElement>(".discover-subscribe")!, tiles[0].querySelector<HTMLElement>(".discover-details-toggle")!]) {
      button.scrollIntoView({ block: "center" });
      const bounds = button.getBoundingClientRect();
      expect(bounds.height).toBeLessThan(44);
      expect(bounds.right).toBeLessThanOrEqual(tiles[0].getBoundingClientRect().right);
      const centerX = bounds.left + bounds.width / 2;
      const centerY = bounds.top + bounds.height / 2;
      for (const y of [centerY - 21, centerY + 21]) expect(button.contains(document.elementFromPoint(centerX, y))).toBe(true);
    }
    // The Save for later bookmark is a 32px circle whose pseudo-element reaches 44px in both directions.
    const save = tiles[0].querySelector<HTMLElement>(".discover-save")!;
    save.scrollIntoView({ block: "center" });
    const saveBounds = save.getBoundingClientRect();
    expect(saveBounds.width).toBeLessThan(44);
    expect(saveBounds.height).toBeLessThan(44);
    // With a category chip beside them the actions still end inside the tile's padding: the chip gives way.
    expect(tiles[0].querySelector(".discover-category")).not.toBeNull();
    expect(tiles[0].querySelector<HTMLElement>(".discover-tile-footer")!.getBoundingClientRect().right).toBeLessThanOrEqual(tiles[0].getBoundingClientRect().right - 8);
    expect(saveBounds.right).toBeLessThanOrEqual(tiles[0].querySelector<HTMLElement>(".discover-subscribe")!.getBoundingClientRect().left);
    expect(saveBounds.left).toBeGreaterThanOrEqual(tiles[0].querySelector<HTMLElement>(".discover-details-toggle")!.getBoundingClientRect().right);
    const saveX = saveBounds.left + saveBounds.width / 2;
    const saveY = saveBounds.top + saveBounds.height / 2;
    for (const [x, y] of [[saveX - 21, saveY], [saveX + 21, saveY], [saveX, saveY - 21], [saveX, saveY + 21]]) expect(save.contains(document.elementFromPoint(x, y))).toBe(true);
    expect(tiles[1].querySelector(".discover-subscribe")).toBeNull();
    expect(tiles[1].querySelector(".discover-save")).toBeNull();
    for (const selector of ["#discover-search", "#discover-country"]) {
      const control = document.querySelector<HTMLElement>(selector)!;
      expectAccessibleTarget(control);
      expect(control.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);

    // Details open as a dialog that fits the viewport (a bottom sheet on phones) and scrolls inside itself.
    await act(async () => tiles[0].querySelector<HTMLElement>(".discover-details-toggle")!.click());
    const dialog = await vi.waitUntil(() => document.querySelector<HTMLElement>(".discover-dialog") ?? undefined);
    await vi.waitUntil(() => dialog.querySelector(".discover-dialog-description"));
    for (const animation of document.getAnimations()) animation.finish();
    const dialogBounds = dialog.getBoundingClientRect();
    expect(dialogBounds.left).toBeGreaterThanOrEqual(0);
    expect(dialogBounds.right).toBeLessThanOrEqual(window.innerWidth);
    expect(dialogBounds.top).toBeGreaterThanOrEqual(0);
    expect(dialogBounds.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
    if (width < 640) expect(Math.abs(dialogBounds.bottom - window.innerHeight)).toBeLessThanOrEqual(1);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    expectAccessibleTarget(dialog.querySelector<HTMLElement>(".discover-dialog-close")!);
    // Subscribe and the captioned Save for later toggle sit beside each other, or wrap, inside the dialog.
    for (const control of dialog.querySelectorAll<HTMLElement>(".discover-dialog-actions > *")) {
      expect(control.getBoundingClientRect().right).toBeLessThanOrEqual(dialogBounds.right);
    }
    expect(dialog.querySelector<HTMLElement>(".discover-dialog-actions .discover-save")!.textContent).toBe("Save for later");
    const heading = dialog.querySelector<HTMLElement>("h2")!;
    expect(heading.getBoundingClientRect().right).toBeLessThanOrEqual(dialog.querySelector<HTMLElement>(".discover-dialog-close")!.getBoundingClientRect().left + 1);
    await act(async () => dialog.querySelector<HTMLElement>(".discover-dialog-close")!.click());
    expect(document.querySelector(".discover-dialog")).toBeNull();
  });

  it("keeps responsive navigation, episode actions, subscription form, and player controls operable", async () => {
    expect(document.querySelector("[data-testid=castdock-audio]")).toBeNull();
    await page.viewport(width, width === 320 ? 568 : 900);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/session") return Response.json({ authenticationEnabled: false, authenticated: true });
      if (path === "/api/home") return Response.json({ inbox: [episode], upNext: [] });
      if (path === "/api/episodes/7") return Response.json(episode);
      if (path === "/api/episodes/7/chapters") return Response.json({ status: "fetched", source: "json", chapters: [{ startSeconds: 0, title: "Intro", hidden: false }, { startSeconds: 60, title: "Main", hidden: false }] });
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
    const mobile = width <= 375;
    expect(visible(sidebar)).toBe(width === 1280);
    expect(visible(tabs)).toBe(mobile);
    const footer = await vi.waitUntil(() => document.querySelector<HTMLElement>('[aria-label="Library refresh status"] time')?.closest("footer"));
    const expectFooterVisible = () => {
      const bounds = footer.getBoundingClientRect();
      expect(visible(footer)).toBe(true);
      expect(bounds.top).toBeGreaterThanOrEqual(0);
      expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
      expect(footer.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2))).toBe(true);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    };
    expectFooterVisible();
    if (mobile) expect(tabs!.getBoundingClientRect().bottom).toBeLessThanOrEqual(footer.getBoundingClientRect().top);
    window.scrollTo(0, document.documentElement.scrollHeight);
    expectFooterVisible();
    window.scrollTo(0, 0);
    const primaryNav = mobile ? tabs! : sidebar;
    const libraryLink = primaryNav.querySelector<HTMLAnchorElement>('a[href="/library"]')!;
    expectAccessibleTarget(libraryLink);

    const summary = await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('[aria-label="Responsive episode, show actions"]'));
    summary.click();
    const play = await vi.waitUntil(() => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "Play"));
    play.click();
    const openPlayer = await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('[aria-label="Open full player"]'));
    expectAccessibleTarget(openPlayer);
    expectFooterVisible();
    expect(openPlayer.closest(".mini-player")!.getBoundingClientRect().bottom).toBeLessThanOrEqual((mobile ? tabs! : footer).getBoundingClientRect().top);
    openPlayer.click();
    const dialog = await vi.waitUntil(() => document.querySelector<HTMLElement>('[role="dialog"]'));
    expectFooterVisible();
    expect(dialog.getBoundingClientRect().bottom).toBeLessThanOrEqual(footer.getBoundingClientRect().top);
    for (const label of ["Close full player", "Rewind 15 seconds", "Play", "Forward 15 seconds", "Playback position"]) {
      const control = dialog.querySelector<HTMLElement>(`[aria-label="${label}"]`);
      expect(visible(control)).toBe(true);
      if (control instanceof HTMLButtonElement) expectAccessibleTarget(control);
    }
    // The player's five action tiles share one row inside the full player, each at least 44 px wide.
    await vi.waitUntil(() => dialog.querySelector('[aria-label="Chapters, 2"]'));
    const playerBar = dialog.querySelector<HTMLElement>('[aria-label="Player actions"]')!;
    const playerTiles = Array.from(playerBar.children) as HTMLElement[];
    expect(playerTiles.map((tile) => Array.from(tile.querySelectorAll("span")).at(-1)?.textContent)).toEqual(["Speed", "Notes", "Chapters", "Podcast", "Played"]);
    for (const tile of playerTiles) expectAccessibleTarget(tile);
    expect(new Set(playerTiles.map((tile) => tile.getBoundingClientRect().top)).size).toBe(1);
    expect(playerBar.getBoundingClientRect().right).toBeLessThanOrEqual(dialog.getBoundingClientRect().right);
    // With chapters the transport row holds five controls, and the full player must not scroll sideways.
    for (const label of ["Previous chapter", "Next chapter"]) expectAccessibleTarget(dialog.querySelector<HTMLElement>(`[aria-label="${label}"]`)!);
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    dialog.querySelector<HTMLButtonElement>('[aria-label="Close full player"]')!.click();

    const queue = await vi.waitUntil(() => document.querySelector<HTMLButtonElement>('button[aria-label="Play Last"]'));
    const actionBar = queue.closest<HTMLElement>(".episode-actions")!;
    for (const action of Array.from(actionBar.querySelectorAll<HTMLButtonElement>("button"))) expectAccessibleTarget(action);
    // All actions share one row, inside the viewport.
    expect(new Set(Array.from(actionBar.children).map((action) => action.getBoundingClientRect().top)).size).toBe(1);
    expect(actionBar.getBoundingClientRect().right).toBeLessThanOrEqual(document.documentElement.clientWidth);
    queue.click();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/7/queue", expect.objectContaining({ method: "POST" })));

    libraryLink.click();
    await vi.waitFor(() => expect(location.pathname).toBe("/library"));
    expectFooterVisible();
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
