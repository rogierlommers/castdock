import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { components } from "../../api/generated";
import { LibraryRoutes } from "../library/LibraryRoutes";
import { DiscoverPage } from "./DiscoverPage";

vi.mock("../../player/PlayerProvider", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../player/PlayerProvider")>();
  return { ...original, usePlayer: () => ({ episode: undefined, stop: vi.fn() }) };
});

type DiscoveryInfo = components["schemas"]["DiscoveryInfo"];
type DirectoryPodcast = components["schemas"]["DirectoryPodcast"];
type SavedPodcast = components["schemas"]["SavedPodcast"];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const apple: DiscoveryInfo = { enabled: true, provider: "Apple", capabilities: { search: true, trending: true, categories: false, countryFilter: true, languageFilter: false } };
const podcastIndex: DiscoveryInfo = { enabled: true, provider: "Podcast Index", capabilities: { search: true, trending: true, categories: true, countryFilter: false, languageFilter: true } };

const podcast = (title: string, overrides: Partial<DirectoryPodcast> = {}): DirectoryPodcast => ({
  title,
  author: `${title} Host`,
  feedUrl: `https://${title.toLowerCase().replace(/\s+/g, "-")}.example/feed`,
  artworkUrl: "https://cdn.example/art.jpg",
  description: `About ${title}`,
  categories: ["Technology"],
  episodeCount: 42,
  lastUpdated: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  subscribed: false,
  ...overrides,
});

const savedPodcast = (id: number, title: string, overrides: Partial<SavedPodcast> = {}): SavedPodcast => ({
  id,
  title,
  author: `${title} Host`,
  feedUrl: `https://${title.toLowerCase().replace(/\s+/g, "-")}.example/feed`,
  artworkUrl: "https://cdn.example/art.jpg",
  description: `About ${title}`,
  savedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  ...overrides,
});

const createdFeed = (id: number, url: string, title: string) => ({ outcome: "created", feed: { id, url, title, description: "", episodeCount: 1, playbackSpeed: 1, createdAt: "2026-12-15T00:00:00Z", updatedAt: "2026-12-15T00:00:00Z" } });

function renderDiscover(path = "/discover") {
  cleanup();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path="/discover/*" element={<DiscoverPage />} /><Route path="/library/*" element={<LibraryRoutes />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

/** Routes fetches by path; anything unexpected fails the test. */
function stubFetch(handler: (path: string, options?: RequestInit) => Response | undefined) {
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = String(input);
    requests.push(options?.method ? `${options.method} ${path}` : path);
    const response = handler(path, options);
    if (!response) throw new Error(`Unexpected request ${path}`);
    return response;
  }));
  return requests;
}

describe("DiscoverPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("sends old Library → Discover links to the Discover area", async () => {
    stubFetch((path) => (path === "/api/discover" ? json({ enabled: false, provider: null, capabilities: { search: false, trending: false, categories: false, countryFilter: false, languageFilter: false } }) : undefined));
    renderDiscover("/library/discover");
    expect(await screen.findByRole("heading", { level: 1, name: "Discover" })).toBeInTheDocument();
    expect(await screen.findByText("Discovery is turned off")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Podcasts" })).toHaveAttribute("href", "/library");
  });

  it("is reachable from the Library navigation and shows trending shows with subscribe state", async () => {
    stubFetch((path) => {
      if (path === "/api/feeds") return json({ items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/discover") return json(apple);
      if (path === "/api/discover/trending") return json({ items: [podcast("Chart Topper"), podcast("Old Favourite", { subscribed: true, artworkUrl: "javascript:alert(1)" })] });
      return undefined;
    });
    renderDiscover();
    expect(await screen.findByRole("heading", { level: 1, name: "Discover" })).toBeInTheDocument();
    const results = await screen.findByRole("list");
    const tiles = within(results).getAllByRole("listitem");
    expect(tiles).toHaveLength(2);
    expect(within(tiles[0]).getByRole("heading", { name: "Chart Topper" })).toBeInTheDocument();
    expect(within(tiles[0]).getByText("Chart Topper Host")).toBeInTheDocument();
    expect(within(tiles[0]).getByText("42 episodes · latest 3 days ago")).toBeInTheDocument();
    expect(within(tiles[0]).getByText("About Chart Topper")).toBeInTheDocument();
    expect(within(tiles[0]).getByText("Technology")).toBeInTheDocument();
    expect(within(tiles[0]).getByRole("button", { name: "Subscribe to Chart Topper" })).toBeEnabled();
    expect(within(tiles[1]).getByText("Subscribed")).toBeInTheDocument();
    expect(within(tiles[1]).queryByRole("button", { name: /^Subscribe/ })).not.toBeInTheDocument();
    expect(tiles[1].querySelector("img")).toBeNull();
    expect(tiles[0].querySelector("img")).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(screen.getByRole("heading", { level: 2, name: /Trending/ })).toHaveTextContent("2");
  });

  it("searches after a pause, offers only the country filter for Apple, and remembers the country", async () => {
    const requests = stubFetch((path) => {
      if (path === "/api/discover") return json(apple);
      if (path.startsWith("/api/discover/trending")) return json({ items: [] });
      if (path.startsWith("/api/discover/search")) return json({ items: [podcast("Found Show")] });
      return undefined;
    });
    renderDiscover();
    const user = userEvent.setup();
    expect(await screen.findByText("Nothing trending right now")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Language" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Category" })).not.toBeInTheDocument();

    await user.selectOptions(screen.getByRole("combobox", { name: "Country" }), "nl");
    await waitFor(() => expect(requests).toContain("/api/discover/trending?country=nl"));
    expect(window.localStorage.getItem("castdock.discoverCountry")).toBe("nl");

    await user.type(screen.getByRole("searchbox", { name: "Search the podcast directory" }), "f");
    expect(screen.getByText("Type at least 2 characters to search.")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "Search the podcast directory" }), "ound show");
    expect(await screen.findByRole("heading", { level: 3, name: "Found Show" })).toBeInTheDocument();
    expect(requests.filter((request) => request.startsWith("/api/discover/search"))).toEqual(["/api/discover/search?country=nl&q=found+show"]);
    expect(screen.getByRole("heading", { level: 2, name: /Results/ })).toBeInTheDocument();

    renderDiscover();
    expect(await screen.findByRole("combobox", { name: "Country" })).toHaveValue("nl");
  });

  it("offers language and category filters for Podcast Index", async () => {
    window.localStorage.setItem("castdock.discoverCountry", "nl");
    const requests = stubFetch((path) => {
      if (path === "/api/discover") return json(podcastIndex);
      if (path === "/api/discover/categories") return json({ items: [{ id: "55", name: "News" }, { id: "102", name: "Technology" }] });
      if (path.startsWith("/api/discover/trending")) return json({ items: [podcast("Trending Pick")] });
      return undefined;
    });
    renderDiscover();
    const user = userEvent.setup();
    expect(await screen.findByText("Trending Pick")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Country" })).not.toBeInTheDocument();
    expect(requests).toContain("/api/discover/trending");
    await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "en");
    await user.selectOptions(await screen.findByRole("combobox", { name: "Category" }), "102");
    await waitFor(() => expect(requests).toContain("/api/discover/trending?lang=en&category=102"));
    expect(window.localStorage.getItem("castdock.discoverLanguage")).toBe("en");
  });

  it("subscribes from a tile and reports each outcome", async () => {
    let feedPosts = 0;
    stubFetch((path, options) => {
      if (path === "/api/discover") return json(apple);
      if (path === "/api/discover/trending") return json({ items: [podcast("Good Show"), podcast("Broken Show")] });
      if (path === "/api/feeds" && options?.method === "POST") {
        feedPosts += 1;
        const { url } = JSON.parse(String(options.body)) as { url: string };
        if (url.includes("broken")) return json({ error: { code: "subscription_failed", message: "The subscription could not be added." } }, 502);
        return json({ outcome: "created", feed: { id: 3, url, title: "Good Show", description: "", episodeCount: 1, playbackSpeed: 1, createdAt: "2026-12-15T00:00:00Z", updatedAt: "2026-12-15T00:00:00Z" } }, 201);
      }
      return undefined;
    });
    renderDiscover();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Subscribe to Good Show" }));
    expect(await screen.findByText("Subscribed to Good Show.")).toBeInTheDocument();
    const goodTile = screen.getByRole("heading", { name: "Good Show" }).closest("li")!;
    expect(within(goodTile).getByText("Subscribed")).toBeInTheDocument();
    expect(within(goodTile).queryByRole("button", { name: /^Subscribe/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Subscribe to Broken Show" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The subscription could not be added.");
    expect(screen.getByRole("button", { name: "Subscribe to Broken Show" })).toBeEnabled();
    expect(feedPosts).toBe(2);
  });

  it("opens a show's details in a dialog that loads its feed only when opened", async () => {
    let previewCalls = 0;
    let failPreview = true;
    const requests = stubFetch((path) => {
      if (path === "/api/discover") return json(apple);
      if (path === "/api/discover/trending") return json({ items: [podcast("Deep Dive")] });
      if (path.startsWith("/api/discover/preview")) {
        previewCalls += 1;
        if (failPreview) return json({ error: { code: "feed_unavailable", message: "The podcast’s feed couldn’t be loaded right now." } }, 502);
        return json({
          title: "Deep Dive", description: "A weekly show about oceans.\nNew every Monday.", siteUrl: "https://deep-dive.example", episodeCount: 120,
          lastPublished: "2026-12-14T06:00:00Z", subscribed: false,
          latestEpisodes: [{ title: "Coral reefs", publishedAt: "2026-12-14T06:00:00Z", durationSeconds: 2700 }, { title: "Undated bonus" }],
        });
      }
      return undefined;
    });
    renderDiscover();
    const user = userEvent.setup();
    const opener = await screen.findByRole("button", { name: "Show details for Deep Dive" });
    expect(opener).toHaveAttribute("aria-haspopup", "dialog");
    expect(previewCalls).toBe(0);

    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Deep Dive" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByRole("button", { name: "Close details" })).toHaveFocus();
    // The directory's own summary shows at once, before the feed answers.
    expect(within(dialog).getByText("About Deep Dive")).toBeInTheDocument();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The podcast’s feed couldn’t be loaded right now.");
    failPreview = false;
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByText(/A weekly show about oceans/)).toBeInTheDocument();
    expect(within(dialog).getByText(/^120 episodes · latest /)).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Visit website" })).toHaveAttribute("rel", "noopener noreferrer");
    expect(within(dialog).getByRole("list", { name: "Categories" })).toHaveTextContent("Technology");
    const episodes = within(within(dialog).getByRole("region", { name: "Recent episodes" })).getAllByRole("listitem");
    expect(episodes.map((item) => item.textContent)).toEqual([expect.stringMatching(/^Coral reefs.*45:00$/), "Undated bonus"]);
    expect(requests).toContain("/api/discover/preview?url=https%3A%2F%2Fdeep-dive.example%2Ffeed");

    // Tab stays inside the dialog.
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());

    await user.click(opener);
    expect(await screen.findByRole("dialog", { name: "Deep Dive" })).toHaveTextContent("A weekly show about oceans");
    await user.click(screen.getByRole("button", { name: "Close details" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(previewCalls).toBe(2);
  });

  it("subscribes from the details dialog", async () => {
    const posts: unknown[] = [];
    stubFetch((path, init) => {
      if (path === "/api/discover") return json(apple);
      if (path === "/api/discover/trending") return json({ items: [podcast("Deep Dive")] });
      if (path.startsWith("/api/discover/preview")) return json({ title: "Deep Dive", description: "Oceans.", episodeCount: 3, latestEpisodes: [], subscribed: false });
      if (path === "/api/feeds" && init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return json({ outcome: "created", feed: { id: 9, url: "https://deep-dive.example/feed", title: "Deep Dive", description: "", episodeCount: 3, playbackSpeed: 1, createdAt: "2026-12-15T00:00:00Z", updatedAt: "2026-12-15T00:00:00Z" } }, 201);
      }
      return undefined;
    });
    renderDiscover();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Show details for Deep Dive" }));
    const dialog = await screen.findByRole("dialog", { name: "Deep Dive" });
    await user.click(within(dialog).getByRole("button", { name: "Subscribe to Deep Dive" }));
    expect(await within(dialog).findByText("Subscribed")).toBeInTheDocument();
    expect(posts).toEqual([{ url: "https://deep-dive.example/feed" }]);

    // The Subscribe button that had focus is gone; focus stays in the dialog, and so does Tab.
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Close details" })).toHaveFocus());
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("explains a busy directory and lets you retry", async () => {
    let busy = true;
    stubFetch((path) => {
      if (path === "/api/discover") return json(apple);
      if (path === "/api/discover/trending") return busy
        ? json({ error: { code: "directory_unavailable", message: "The podcast directory is busy. Try again in a minute." } }, 503)
        : json({ items: [podcast("Back Again")] });
      return undefined;
    });
    renderDiscover();
    const user = userEvent.setup();
    expect(await screen.findByRole("alert")).toHaveTextContent("The podcast directory is busy. Try again in a minute.");
    busy = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Back Again")).toBeInTheDocument();
  });

  it("explains when discovery is turned off on the server", async () => {
    const requests = stubFetch((path) => {
      if (path === "/api/discover") return json({ enabled: false, capabilities: { search: false, trending: false, categories: false, countryFilter: false, languageFilter: false } });
      return undefined;
    });
    renderDiscover();
    expect(await screen.findByRole("heading", { name: "Discovery is turned off" })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(requests).toEqual(["/api/discover"]);
  });
  it("saves a show for later from its tile and takes it off the list again", async () => {
    // A small server: the saved list decides each trending answer's savedId, as CastDock does.
    const saved = new Map<string, number>([["https://kept-earlier.example/feed", 4]]);
    const bodies: unknown[] = [];
    const shows = [podcast("Maybe Later"), podcast("Kept Earlier"), podcast("Mine Already", { subscribed: true })];
    const requests = stubFetch((path, options) => {
      if (path === "/api/discover") return json(apple);
      if (path === "/api/discover/trending") return json({ items: shows.map((show) => ({ ...show, ...(saved.has(show.feedUrl) ? { savedId: saved.get(show.feedUrl) } : {}) })) });
      if (path === "/api/saved-podcasts" && options?.method === "POST") {
        const body = JSON.parse(String(options.body)) as { feedUrl: string; title: string };
        bodies.push(body);
        saved.set(body.feedUrl, 9);
        return json(savedPodcast(9, body.title, { feedUrl: body.feedUrl }), 201);
      }
      if (path === "/api/saved-podcasts/9" && options?.method === "DELETE") {
        saved.delete("https://maybe-later.example/feed");
        return new Response(null, { status: 204 });
      }
      return undefined;
    });
    renderDiscover();
    const user = userEvent.setup();

    const toggle = await screen.findByRole("button", { name: "Save for later: Maybe Later" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Save for later: Kept Earlier" })).toHaveAttribute("aria-pressed", "true");
    // A subscribed show has nothing to save for later.
    expect(screen.queryByRole("button", { name: "Save for later: Mine Already" })).not.toBeInTheDocument();

    await user.click(toggle);
    expect(await screen.findByText("Saved Maybe Later for later.")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveFocus();
    expect(bodies).toEqual([{ feedUrl: "https://maybe-later.example/feed", title: "Maybe Later", author: "Maybe Later Host", description: "About Maybe Later", artworkUrl: "https://cdn.example/art.jpg" }]);
    // Saving subscribes to nothing, and the directory answer is read again for its saved marks.
    expect(requests).not.toContain("POST /api/feeds");
    await waitFor(() => expect(requests.filter((request) => request === "/api/discover/trending")).toHaveLength(2));
    expect(toggle).toHaveAttribute("aria-pressed", "true");

    await user.click(toggle);
    expect(await screen.findByText("Removed Maybe Later from Saved for later.")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(requests).toContain("DELETE /api/saved-podcasts/9");
  });

  it("saves from the details dialog and follows a show that was subscribed to elsewhere", async () => {
    let subscribedElsewhere = false;
    stubFetch((path, options) => {
      if (path === "/api/discover") return json(apple);
      if (path === "/api/discover/trending") return json({ items: [podcast("Deep Dive", { subscribed: subscribedElsewhere })] });
      if (path.startsWith("/api/discover/preview")) return json({ title: "Deep Dive", description: "Oceans.", episodeCount: 3, latestEpisodes: [], subscribed: false });
      if (path === "/api/saved-podcasts" && options?.method === "POST") {
        if (subscribedElsewhere) return json({ error: { code: "already_subscribed", message: "This podcast is already in your library." } }, 409);
        return json(savedPodcast(2, "Deep Dive"), 201);
      }
      if (path === "/api/saved-podcasts/2" && options?.method === "DELETE") return json({ error: { code: "saved_podcast_not_found", message: "Saved podcast not found." } }, 404);
      return undefined;
    });
    renderDiscover();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Show details for Deep Dive" }));
    const dialog = await screen.findByRole("dialog", { name: "Deep Dive" });
    const toggle = within(dialog).getByRole("button", { name: "Save for later: Deep Dive" });
    expect(toggle).toHaveTextContent("Save for later");

    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "true"));
    // The tile behind the dialog shows the same state, and focus stays on the toggle.
    expect(screen.getAllByRole("button", { name: "Save for later: Deep Dive", pressed: true, hidden: true })).toHaveLength(2);
    expect(toggle).toHaveFocus();

    // Another client removed the entry meanwhile: taking it off again still succeeds.
    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "false"));
    expect(screen.getByText("Removed Deep Dive from Saved for later.")).toBeInTheDocument();

    // Another client subscribed meanwhile: the server refuses, and the show turns into Subscribed.
    subscribedElsewhere = true;
    await user.click(toggle);
    expect(await within(dialog).findByText("Subscribed")).toBeInTheDocument();
    expect(screen.getByText("This podcast is already in your library.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /^Save for later/ })).not.toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Close details" })).toHaveFocus());
  });

  it("reports a save that fails and keeps the show unsaved", async () => {
    stubFetch((path, options) => {
      if (path === "/api/discover") return json(apple);
      if (path === "/api/discover/trending") return json({ items: [podcast("One Too Many")] });
      if (path === "/api/saved-podcasts" && options?.method === "POST") return json({ error: { code: "saved_list_full", message: "The saved list has reached its limit of 500 podcasts. Remove one to save another." } }, 409);
      return undefined;
    });
    renderDiscover();
    const user = userEvent.setup();
    const toggle = await screen.findByRole("button", { name: "Save for later: One Too Many" });
    await user.click(toggle);
    expect(await screen.findByRole("alert")).toHaveTextContent("The saved list has reached its limit of 500 podcasts.");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).not.toHaveAttribute("aria-disabled", "true");
  });

  it("lists saved podcasts with details, remove and subscribe, without asking the directory", async () => {
    let items = [savedPodcast(8, "Newest Find"), savedPodcast(3, "Old Idea", { artworkUrl: "javascript:alert(1)", author: "" }), savedPodcast(2, "", { feedUrl: "https://untitled.example/rss", description: "" })];
    const posts: unknown[] = [];
    let previews = 0;
    const requests = stubFetch((path, options) => {
      if (path === "/api/saved-podcasts" && !options?.method) return json({ items });
      if (path.startsWith("/api/discover/preview")) {
        previews += 1;
        return json({ title: "Newest Find", description: "From the feed itself.", episodeCount: 7, latestEpisodes: [{ title: "Pilot" }], subscribed: false });
      }
      if (path === "/api/saved-podcasts/3" && options?.method === "DELETE") {
        items = items.filter((item) => item.id !== 3);
        return new Response(null, { status: 204 });
      }
      if (path === "/api/feeds" && options?.method === "POST") {
        const body = JSON.parse(String(options.body)) as { url: string };
        posts.push(body);
        // The server takes a subscribed show off the saved list itself.
        items = items.filter((item) => item.feedUrl !== body.url);
        return json(createdFeed(5, body.url, "Newest Find"), 201);
      }
      return undefined;
    });
    renderDiscover("/discover/saved");
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: /Saved for later/ })).toHaveTextContent("3"));
    expect(screen.getByRole("link", { name: "Saved for later" })).toHaveAttribute("aria-current", "page");
    const tiles = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(tiles.map((tile) => within(tile).getByRole("heading").textContent)).toEqual(["Newest Find", "Old Idea", "untitled.example"]);
    expect(within(tiles[0]).getByText("Newest Find Host")).toBeInTheDocument();
    expect(within(tiles[0]).getByText("Saved 2 days ago")).toBeInTheDocument();
    expect(within(tiles[0]).getByText("About Newest Find")).toBeInTheDocument();
    expect(tiles[0].querySelector("img")).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(tiles[1].querySelector("img")).toBeNull();
    expect(previews).toBe(0);

    // Details reuse the directory's dialog and read the show's own feed only when opened.
    await user.click(within(tiles[0]).getByRole("button", { name: "Show details for Newest Find" }));
    const dialog = await screen.findByRole("dialog", { name: "Newest Find" });
    expect(within(dialog).getByText("Newest Find Host")).toBeInTheDocument();
    expect(await within(dialog).findByText("From the feed itself.")).toBeInTheDocument();
    expect(previews).toBe(1);
    expect(within(dialog).getByRole("button", { name: "Subscribe to Newest Find" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Remove Newest Find from Saved for later" })).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(within(tiles[1]).getByRole("button", { name: "Remove Old Idea from Saved for later" }));
    expect(await screen.findByText("Removed Old Idea from Saved for later.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Old Idea" })).not.toBeInTheDocument();
    // The removed tile took the focused button with it; the list's heading has focus now.
    expect(screen.getByRole("heading", { level: 2, name: /Saved for later/ })).toHaveFocus();
    expect(screen.getByRole("heading", { level: 2, name: /Saved for later/ })).toHaveTextContent("2");

    await user.click(screen.getByRole("button", { name: "Subscribe to Newest Find" }));
    expect(await screen.findByText("Subscribed to Newest Find.")).toBeInTheDocument();
    expect(posts).toEqual([{ url: "https://newest-find.example/feed" }]);
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Newest Find" })).not.toBeInTheDocument());
    await waitFor(() => expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(1));
    // No directory is needed for the saved list, and nothing was deleted for the subscribed show.
    expect(requests.some((request) => request === "/api/discover" || request.startsWith("/api/discover/search") || request.startsWith("/api/discover/trending"))).toBe(false);
    expect(requests.filter((request) => request.startsWith("DELETE"))).toEqual(["DELETE /api/saved-podcasts/3"]);
  });

  it("explains an empty saved list and a list that cannot be loaded", async () => {
    let fail = true;
    stubFetch((path) => {
      if (path === "/api/saved-podcasts") return fail ? json({ error: { code: "internal_error", message: "The request could not be completed." } }, 500) : json({ items: [] });
      if (path === "/api/discover") return json(apple);
      if (path === "/api/discover/trending") return json({ items: [] });
      return undefined;
    });
    renderDiscover("/discover/saved");
    const user = userEvent.setup();
    expect(await screen.findByRole("alert")).toHaveTextContent("The request could not be completed.");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Nothing saved yet" })).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "directory" }));
    expect(await screen.findByText("Nothing trending right now")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Directory" })).toHaveAttribute("aria-current", "page");
  });

  it("keeps a failed subscribe on the saved list", async () => {
    stubFetch((path, options) => {
      if (path === "/api/saved-podcasts" && !options?.method) return json({ items: [savedPodcast(1, "Broken Show")] });
      if (path === "/api/feeds" && options?.method === "POST") return json({ error: { code: "subscription_failed", message: "The subscription could not be added." } }, 502);
      return undefined;
    });
    renderDiscover("/discover/saved");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Subscribe to Broken Show" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The subscription could not be added.");
    expect(screen.getByRole("heading", { name: "Broken Show" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Subscribe to Broken Show" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Remove Broken Show from Saved for later" })).toBeEnabled();
  });
});
