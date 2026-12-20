import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { components } from "../../api/generated";
import { LibraryRoutes } from "./LibraryRoutes";

const markPlayed = vi.fn(async () => true);
const loadEpisode = vi.fn(async () => undefined);
const applyConfirmedFeedRate = vi.fn();
const stop = vi.fn();
let activeEpisodeId: number | undefined;

vi.mock("../../player/PlayerProvider", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../player/PlayerProvider")>();
  return {
    ...original,
    usePlayer: () => ({ episode: activeEpisodeId === undefined ? undefined : { id: activeEpisodeId, feedId: 9 }, applyConfirmedFeedRate, loadEpisode, markPlayed, stop }),
  };
});

type Episode = components["schemas"]["Episode"];
type Feed = components["schemas"]["Feed"];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const noContent = () => new Response(null, { status: 204 });
function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}
const episode = (id: number, state: Episode["state"] = "inbox"): Episode => ({
  id,
  feedId: 9,
  podcastTitle: "The Example Show",
  title: `Episode ${id}`,
  description: "Plain fallback",
  descriptionHtml: '<p>Safe <a href="https://publisher.example/notes">notes</a><script>alert(1)</script></p>',
  publishedAt: "2026-11-19T12:00:00Z",
  durationSeconds: 120,
  enclosureUrl: `https://media.example/${id}.mp3`,
  enclosureType: "audio/mpeg",
  state,
  queuePosition: state === "queued" ? 1 : undefined,
  positionSeconds: 30,
  playedDuration: 30,
  completed: false,
  playbackSpeed: 1,
});
const feed: Feed = {
  id: 9,
  url: "https://publisher.example/feed.xml",
  title: "The Example Show",
  description: "A useful podcast.",
  siteUrl: "https://publisher.example/show",
  imageUrl: "https://publisher.example/art.jpg",
  lastError: "Publisher timed out",
  episodeCount: 2,
  playbackSpeed: 1,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-11-19T00:00:00Z",
};

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return <><div aria-label="Current location">{location.pathname}{location.search}</div><button onClick={() => void navigate("/library/feeds/10")} type="button">Open second test feed</button></>;
}

type OPMLImport = components["schemas"]["OPMLImport"];
const importJob = (overrides: Partial<OPMLImport> = {}): OPMLImport => ({
  id: "import-1",
  state: "running",
  total: 6,
  processed: 0,
  imported: 3,
  skipped: 3,
  refreshed: 0,
  failed: 0,
  canceled: 0,
  failures: [],
  failuresOmitted: 0,
  startedAt: "2026-12-11T10:00:00Z",
  ...overrides,
});

function cleanupAndRender(path = "/library") {
  cleanup();
  return renderLibrary(path);
}

function renderLibrary(path = "/library") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { queryClient, ...render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <LocationProbe />
        <Routes><Route path="/library/*" element={<LibraryRoutes />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ) };
}

describe("LibraryRoutes", () => {
  afterEach(() => {
    activeEpisodeId = undefined;
    markPlayed.mockClear();
    loadEpisode.mockClear();
    applyConfirmedFeedRate.mockClear();
    stop.mockClear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["created", "Subscribed to The Example Show."],
    ["existing", "The Example Show is already in your library."],
    ["created_with_refresh_error", "Subscribed, but the first refresh failed."],
  ] as const)("presents the %s subscribe outcome and reloads subscriptions", async (outcome, message) => {
    let feedReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds" && options?.method === "POST") return json({ outcome, feed, refreshError: outcome === "created_with_refresh_error" ? message : undefined }, outcome === "existing" ? 200 : 201);
      if (path === "/api/feeds") { feedReads += 1; return json({ items: feedReads > 1 ? [feed] : [], page: 1, hasPrevious: false, hasNext: false }); }
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Podcast feed URL"), feed.url);
    await user.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(feedReads).toBe(2));
  });

  it("shows subscribe validation failures and full-refresh started/already-running outcomes", async () => {
    let refreshCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds") return options?.method === "POST"
        ? json({ error: { code: "invalid_feed_url", message: "Use a valid HTTP or HTTPS feed URL without credentials." } }, 400)
        : json({ items: [feed], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/refresh") return json({ started: refreshCalls++ === 0 }, 202);
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Podcast feed URL"), "https://bad.example/feed");
    await user.click(screen.getByRole("button", { name: "Subscribe" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("valid HTTP or HTTPS");
    await user.click(screen.getByRole("button", { name: "Refresh all" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Library refresh started");
    await user.click(screen.getByRole("button", { name: "Refresh all" }));
    expect(await screen.findByRole("status")).toHaveTextContent("already in progress");
  });

  it("imports on Import/export as soon as an OPML file is chosen, keeps export separate, and reports limits in the import card", async () => {
    let failImport = false;
    let posts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds") return json({ items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import" && options?.method !== "POST") return json({});
      if (path === "/api/library/import") {
        posts++;
        return failImport
          ? json({ error: { code: "opml_feed_limit_exceeded", message: "The configured limit is 500." } }, 400)
          : json(importJob({ processed: 0 }), 202);
      }
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/import-export");
    const user = userEvent.setup();
    const exportCard = await screen.findByRole("region", { name: "Back up your subscriptions" });
    expect(within(exportCard).getByRole("link", { name: "Download OPML" })).toHaveAttribute("href", "/api/library/export.opml");
    const importCard = screen.getByRole("region", { name: "Import from another app" });
    const chooser = within(importCard).getByRole("button", { name: "Choose OPML file…" });
    const picker = within(importCard).getByLabelText("OPML file");
    const pickerClick = vi.spyOn(picker, "click");
    await user.click(chooser);
    expect(pickerClick).toHaveBeenCalled();
    expect(posts).toBe(0);
    await user.upload(picker, new File(["<opml />"], "subscriptions.opml", { type: "text/x-opml" }));
    expect(await within(importCard).findByRole("progressbar", { name: "OPML import progress" })).toHaveAttribute("max", "6");
    expect(posts).toBe(1);
    expect(within(importCard).getByText("0 of 6 feeds processed")).toBeInTheDocument();
    expect(within(importCard).getByRole("button", { name: "Import in progress…" })).toBeDisabled();
    failImport = true;
    cleanupAndRender("/library/import-export");
    const retryCard = await screen.findByRole("region", { name: "Import from another app" });
    await user.upload(within(retryCard).getByLabelText("OPML file"), new File(["<opml />"], "subscriptions.opml", { type: "text/x-opml" }));
    expect(await within(retryCard).findByRole("alert")).toHaveTextContent("configured limit is 500");
  });

  it("polls import progress and summarizes failures until dismissed", async () => {
    window.localStorage.clear();
    const statuses = [
      importJob({ processed: 2 }),
      importJob({ processed: 4 }),
      importJob({ state: "completed", processed: 6, refreshed: 2, failed: 1, failures: [{ url: "https://broken.example/feed.xml", message: "unexpected status 500" }], finishedAt: "2026-12-11T10:01:00Z" }),
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/library/import") return json({ job: statuses.length > 1 ? statuses.shift() : statuses[0] });
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/import-export");
    const user = userEvent.setup();
    expect(await screen.findByText("2 of 6 feeds processed")).toBeInTheDocument();
    expect(screen.queryByText("Import finished")).not.toBeInTheDocument();
    expect(await screen.findByText("4 of 6 feeds processed", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(await screen.findByText("Import finished", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText("3 new subscriptions (2 loaded)")).toBeInTheDocument();
    expect(screen.getByText("3 already in your library")).toBeInTheDocument();
    expect(screen.getByText("1 failed")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    await user.click(screen.getByText("Show failed feeds"));
    expect(screen.getByText("https://broken.example/feed.xml")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /broken\.example/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Import finished")).not.toBeInTheDocument();
    cleanupAndRender("/library/import-export");
    expect(await screen.findByRole("link", { name: "Download OPML" })).toBeInTheDocument();
    expect(screen.queryByText("Import finished")).not.toBeInTheDocument();
  });

  it("shows unfetched subscriptions as pending cards and keeps reloading them during an import", async () => {
    let feedRequests = 0;
    const longURL = "https://rss.beehiiv.com/podcasts/019d2587-e790-7b44-bb7a-6eebcaae225c-0611459-sounds-feed-with-a-very-long-path.xml";
    let running = true;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/feeds") feedRequests++;
      if (path === "/api/feeds") return json({ items: [
        { ...feed, lastError: undefined, lastSuccess: "2026-12-10T10:00:00Z", lastChecked: "2026-12-10T10:00:00Z" },
        { ...feed, id: 10, title: "", url: longURL, imageUrl: undefined, lastError: undefined, episodeCount: 0 },
        { ...feed, id: 11, title: "", url: "https://broken.example/feed.xml", imageUrl: undefined, lastError: "unexpected status 500", episodeCount: 0 },
      ], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json(running ? { job: importJob({ processed: 1 }) } : {});
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary();
    const fetched = await screen.findByRole("link", { name: /The Example Show/ });
    expect(fetched).toHaveTextContent("2 episodes");
    expect(fetched).toHaveTextContent("Last scan:");
    const pending = screen.getByRole("link", { name: /rss\.beehiiv\.com/ });
    expect(within(pending).getByText("rss.beehiiv.com")).toBeInTheDocument();
    expect(within(pending).getByText(longURL)).toBeInTheDocument();
    expect(await within(pending).findByText("Fetching…")).toBeInTheDocument();
    expect(pending).not.toHaveTextContent("0 episodes");
    expect(pending).not.toHaveTextContent("Unknown date");
    const failed = screen.getByRole("link", { name: /broken\.example/ });
    expect(within(failed).getByText("First fetch failed")).toBeInTheDocument();
    expect(screen.getByText("1 of 6 feeds processed")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View progress" })).toHaveAttribute("href", "/library/import-export");
    await waitFor(() => expect(feedRequests).toBeGreaterThan(1));

    running = false;
    cleanupAndRender();
    expect(await screen.findByText("Waiting for first refresh")).toBeInTheDocument();
  });

  it("explains when another import is still running", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds") return json({ items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import" && options?.method === "POST") return json({ error: { code: "import_in_progress", message: "Another OPML import is still running. Wait for it to finish before importing again." } }, 409);
      if (path === "/api/library/import") return json({});
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/import-export");
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText("OPML file"), new File(["<opml />"], "subscriptions.opml", { type: "text/x-opml" }));
    expect(await screen.findByText(/Another OPML import is still running/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose OPML file…" })).toBeEnabled();
  });

  it("renders feed details safely, paginates, refreshes, and rolls speed back on failure", async () => {
    let speed = 1;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds/9?page=2") return json({ feed: { ...feed, playbackSpeed: speed }, items: [episode(2)], page: 2, hasPrevious: true, hasNext: true });
      if (path === "/api/feeds/9/refresh") return json({ error: { code: "feed_refresh_failed", message: "The subscription could not be refreshed." } }, 502);
      if (path === "/api/feeds/9/playback-options") return json({ error: { code: "save_failed", message: "Nope" } }, 500);
      throw new Error(`Unexpected request ${path} ${options?.method ?? "GET"}`);
    }));
    renderLibrary("/library/feeds/9?page=2");
    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { level: 1, name: feed.title })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Publisher site" })).toHaveAttribute("rel", "noreferrer");
    expect(screen.getByRole("note", { name: "Last refresh failed" })).toHaveTextContent(feed.lastError!);
    expect(screen.getByText("The publisher's server didn't respond in time. This is often temporary.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Newer" })).toHaveAttribute("href", "/library/feeds/9?page=1");
    expect(screen.getByRole("link", { name: "Older" })).toHaveAttribute("href", "/library/feeds/9?page=3");
    await user.click(screen.getByRole("button", { name: "Refresh feed" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be refreshed");
    const select = screen.getByLabelText("Playback speed");
    await user.selectOptions(select, "1.5");
    expect(await screen.findByRole("alert")).toHaveTextContent("previous speed was restored");
    expect(select).toHaveValue("1");
  });

  it("omits unsafe publisher links and shows the empty feed state", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ feed: { ...feed, siteUrl: "javascript:alert(1)", imageUrl: undefined, lastError: undefined, episodeCount: 0 }, items: [], page: 1, hasPrevious: false, hasNext: false })));
    renderLibrary("/library/feeds/9");
    expect(await screen.findByText("No episodes found")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Publisher site" })).not.toBeInTheDocument();
  });

  it("unsubscribes only after confirmation, stops the feed's episode, and returns to Subscriptions", async () => {
    activeEpisodeId = 1;
    let deleted = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds/9" && options?.method === "DELETE") { deleted = true; return noContent(); }
      if (path === "/api/feeds/9?page=1") return json({ feed, items: [episode(1)], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds") return json({ items: deleted ? [] : [feed], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json({});
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary("/library/feeds/9");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Unsubscribe…" }));
    expect(screen.getByText("Unsubscribe from The Example Show and delete all of its data?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Yes, unsubscribe" })).not.toBeInTheDocument();
    expect(deleted).toBe(false);

    await user.click(screen.getByRole("button", { name: "Unsubscribe…" }));
    await user.click(screen.getByRole("button", { name: "Yes, unsubscribe" }));
    expect(await screen.findByText("Unsubscribed from The Example Show.")).toBeInTheDocument();
    expect(screen.getByLabelText("Current location").textContent).toBe("/library");
    expect(fetchMock).toHaveBeenCalledWith("/api/feeds/9", expect.objectContaining({ method: "DELETE" }));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("unsubscribes from a Subscriptions tile only after confirmation and stays on Subscriptions", async () => {
    activeEpisodeId = 1;
    let deleted = false;
    const other = { ...feed, id: 10, title: "Other Show", lastSuccess: "2026-12-01T00:00:00Z" };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds/9" && options?.method === "DELETE") { deleted = true; return noContent(); }
      if (path === "/api/feeds") return json({ items: deleted ? [other] : [{ ...feed, lastSuccess: "2026-12-01T00:00:00Z" }, other], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json({});
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary();
    const user = userEvent.setup();
    const remove = await screen.findByRole("button", { name: "Unsubscribe from The Example Show" });
    await user.click(remove);
    expect(screen.getByText("Unsubscribe from The Example Show?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Yes, unsubscribe" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unsubscribe from The Example Show" })).toHaveFocus();
    expect(deleted).toBe(false);

    await user.click(screen.getByRole("button", { name: "Unsubscribe from The Example Show" }));
    await user.click(screen.getByRole("button", { name: "Yes, unsubscribe" }));
    expect(await screen.findByText("Unsubscribed from The Example Show.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unsubscribe from The Example Show" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Other Show/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Current location").textContent).toBe("/library");
    expect(screen.getByRole("heading", { name: "Library" })).toHaveFocus();
    expect(fetchMock).toHaveBeenCalledWith("/api/feeds/9", expect.objectContaining({ method: "DELETE" }));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("keeps the tile and its confirmation when unsubscribing from Subscriptions fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds/9" && options?.method === "DELETE") return json({ error: { code: "internal_error", message: "The request could not be completed." } }, 500);
      if (path === "/api/feeds") return json({ items: [feed], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json({});
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Unsubscribe from The Example Show" }));
    await user.click(screen.getByRole("button", { name: "Yes, unsubscribe" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The request could not be completed.");
    expect(screen.getByRole("button", { name: "Yes, unsubscribe" })).toBeEnabled();
    expect(stop).not.toHaveBeenCalled();
  });

  it("keeps the subscription page and player when unsubscribing fails", async () => {
    activeEpisodeId = 1;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds/9" && options?.method === "DELETE") return json({ error: { code: "internal_error", message: "The request could not be completed." } }, 500);
      if (path === "/api/feeds/9?page=1") return json({ feed, items: [], page: 1, hasPrevious: false, hasNext: false });
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/feeds/9");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Unsubscribe…" }));
    await user.click(screen.getByRole("button", { name: "Yes, unsubscribe" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The request could not be completed.");
    expect(screen.getByLabelText("Current location")).toHaveTextContent("/library/feeds/9");
    expect(screen.getByRole("button", { name: "Yes, unsubscribe" })).toBeEnabled();
    expect(stop).not.toHaveBeenCalled();
  });

  it("persists a feed speed change and keeps the selected value", async () => {
    let savedSpeed = 1;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds/9?page=1") return json({ feed: { ...feed, playbackSpeed: savedSpeed }, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/9/playback-options" && options?.method === "POST") {
        savedSpeed = (JSON.parse(String(options.body)) as { playbackSpeed: number }).playbackSpeed;
        return noContent();
      }
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary("/library/feeds/9");
    const user = userEvent.setup();
    const select = await screen.findByLabelText("Playback speed");
    await user.selectOptions(select, "1.5");
    expect(await screen.findByText("Playback speed saved at 1.5×.")).toBeInTheDocument();
    expect(select).toHaveValue("1.5");
    expect(fetchMock).toHaveBeenCalledWith("/api/feeds/9/playback-options", expect.objectContaining({ body: JSON.stringify({ playbackSpeed: 1.5 }) }));
    expect(applyConfirmedFeedRate).toHaveBeenCalledWith(9, 1.5);
  });

  it("preserves Recent pagination, renders state and sanitized notes, and uses the player for active mark-played", async () => {
    activeEpisodeId = 4;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/episodes/recent?page=2") return json({ items: [episode(4, "queued")], page: 2, hasPrevious: true, hasNext: true });
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/recent?page=2");
    const user = userEvent.setup();
    expect(await screen.findByText("queued")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Newer" })).toHaveAttribute("href", "/library/recent?page=1");
    await user.click(screen.getByRole("button", { name: "Episode 4, show actions" }));
    await user.click(screen.getByRole("button", { name: "Show notes" }));
    expect(screen.getByText("Safe")).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Mark as played" }));
    expect(markPlayed).toHaveBeenCalledOnce();
    expect(await screen.findByRole("status")).toHaveTextContent("Mark as played completed.");

    // The banner follows what the player reports, not merely that the player returned.
    markPlayed.mockResolvedValueOnce(false);
    await user.click(screen.getByRole("button", { name: "Mark as played" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Mark as played couldn’t be completed.");
  });

  it("offers lifecycle actions by state and archives an active episode without completing the player", async () => {
    activeEpisodeId = 5;
    const episodes = [episode(5, "inbox"), episode(6, "queued"), episode(7, "archived")];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/recent?page=1") return json({ items: episodes, page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/episodes/5/archive" && options?.method === "POST") return noContent();
      if (path === "/api/episodes/6/archive" && options?.method === "POST") return noContent();
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary("/library/recent");
    const user = userEvent.setup();

    const inboxSummary = await screen.findByRole("button", { name: "Episode 5, show actions" });
    await user.click(inboxSummary);
    const inboxRow = inboxSummary.closest("article")!;
    expect(within(inboxRow).getByRole("button", { name: "Add to Up Next" })).toBeInTheDocument();
    await user.click(within(inboxRow).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/5/archive", expect.objectContaining({ method: "POST" })));
    expect(markPlayed).not.toHaveBeenCalled();

    const queuedSummary = screen.getByRole("button", { name: "Episode 6, show actions" });
    await user.click(queuedSummary);
    await user.click(within(queuedSummary.closest("article")!).getByRole("button", { name: "Remove from Up Next" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/6/archive", expect.objectContaining({ method: "POST" })));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([path]) => path === "/api/episodes/recent?page=1")).toHaveLength(3));
    const archivedSummary = screen.getByRole("button", { name: "Episode 7, show actions" });
    await user.click(archivedSummary);
    expect(within(archivedSummary.closest("article")!).queryByRole("button", { name: "Archive" })).not.toBeInTheDocument();
  });

  it("releases concurrent episode locks independently after each authoritative refresh", async () => {
    const firstMutation = deferredResponse();
    const secondMutation = deferredResponse();
    const firstRefresh = deferredResponse();
    const secondRefresh = deferredResponse();
    let recentReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/episodes/recent?page=1") {
        recentReads += 1;
        if (recentReads === 1) return json({ items: [episode(5), episode(8)], page: 1, hasPrevious: false, hasNext: false });
        if (recentReads === 2) return secondRefresh.promise;
        return firstRefresh.promise;
      }
      if (path === "/api/episodes/5/archive") return firstMutation.promise;
      if (path === "/api/episodes/8/archive") return secondMutation.promise;
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/recent");
    const user = userEvent.setup();
    const firstSummary = await screen.findByRole("button", { name: "Episode 5, show actions" });
    const secondSummary = screen.getByRole("button", { name: "Episode 8, show actions" });
    await user.click(firstSummary);
    await user.click(secondSummary);
    const firstRow = firstSummary.closest("article")!;
    const secondRow = secondSummary.closest("article")!;
    await user.click(within(firstRow).getByRole("button", { name: "Archive" }));
    await user.click(within(secondRow).getByRole("button", { name: "Archive" }));
    expect(within(firstRow).getByRole("button", { name: "Archive" })).toBeDisabled();
    expect(within(secondRow).getByRole("button", { name: "Archive" })).toBeDisabled();

    secondMutation.resolve(noContent());
    await waitFor(() => expect(recentReads).toBe(2));
    expect(within(firstRow).getByRole("button", { name: "Archive" })).toBeDisabled();
    expect(within(secondRow).getByRole("button", { name: "Archive" })).toBeDisabled();
    secondRefresh.resolve(json({ items: [episode(5), episode(8)], page: 1, hasPrevious: false, hasNext: false }));
    await waitFor(() => expect(within(secondRow).getByRole("button", { name: "Archive" })).toBeEnabled());
    expect(within(firstRow).getByRole("button", { name: "Archive" })).toBeDisabled();

    firstMutation.resolve(noContent());
    await waitFor(() => expect(recentReads).toBe(3));
    expect(within(firstRow).getByRole("button", { name: "Archive" })).toBeDisabled();
    firstRefresh.resolve(json({ items: [episode(5), episode(8)], page: 1, hasPrevious: false, hasNext: false }));
    await waitFor(() => expect(within(firstRow).getByRole("button", { name: "Archive" })).toBeEnabled());
  });

  it("serializes overlapping Library refreshes so each mutation awaits a distinct response", async () => {
    const firstMutation = deferredResponse();
    const secondMutation = deferredResponse();
    const firstRefresh = deferredResponse();
    const secondRefresh = deferredResponse();
    let recentReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/episodes/recent?page=1") {
        recentReads += 1;
        if (recentReads === 1) return json({ items: [episode(5), episode(8)], page: 1, hasPrevious: false, hasNext: false });
        return recentReads === 2 ? firstRefresh.promise : secondRefresh.promise;
      }
      if (path === "/api/episodes/5/archive") return firstMutation.promise;
      if (path === "/api/episodes/8/archive") return secondMutation.promise;
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/recent");
    const user = userEvent.setup();
    const firstSummary = await screen.findByRole("button", { name: "Episode 5, show actions" });
    const secondSummary = screen.getByRole("button", { name: "Episode 8, show actions" });
    await user.click(firstSummary);
    await user.click(secondSummary);
    const firstArchive = within(firstSummary.closest("article")!).getByRole("button", { name: "Archive" });
    const secondArchive = within(secondSummary.closest("article")!).getByRole("button", { name: "Archive" });
    await user.click(firstArchive);
    await user.click(secondArchive);

    firstMutation.resolve(noContent());
    secondMutation.resolve(noContent());
    await waitFor(() => expect(recentReads).toBe(2));
    expect(firstArchive).toBeDisabled();
    expect(secondArchive).toBeDisabled();

    firstRefresh.resolve(json({ items: [episode(5), episode(8)], page: 1, hasPrevious: false, hasNext: false }));
    await waitFor(() => expect(firstArchive).toBeEnabled());
    expect(recentReads).toBe(3);
    expect(secondArchive).toBeDisabled();

    secondRefresh.resolve(json({ items: [episode(5), episode(8)], page: 1, hasPrevious: false, hasNext: false }));
    await waitFor(() => expect(secondArchive).toBeEnabled());
    expect(recentReads).toBe(3);
  });

  it("replaces a pre-mutation background Recent request with a post-mutation authoritative fetch", async () => {
    const background = deferredResponse();
    const authoritative = deferredResponse();
    let backgroundAborted = false;
    let recentReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/episodes/recent?page=1") {
        recentReads += 1;
        if (recentReads === 1) return json({ items: [episode(5)], page: 1, hasPrevious: false, hasNext: false });
        if (recentReads === 2) {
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
      if (path === "/api/episodes/5/archive") return noContent();
      throw new Error(`Unexpected request ${path}`);
    }));
    const { queryClient } = renderLibrary("/library/recent");
    const user = userEvent.setup();
    const summary = await screen.findByRole("button", { name: "Episode 5, show actions" });
    const backgroundRefetch = queryClient.refetchQueries({ queryKey: ["recent"], type: "active" });
    await waitFor(() => expect(recentReads).toBe(2));

    await user.click(summary);
    const archive = within(summary.closest("article")!).getByRole("button", { name: "Archive" });
    await user.click(archive);
    await waitFor(() => expect(recentReads).toBe(3));
    expect(backgroundAborted).toBe(true);
    expect(archive).toBeDisabled();

    authoritative.resolve(json({ items: [episode(5)], page: 1, hasPrevious: false, hasNext: false }));
    await backgroundRefetch;
    await waitFor(() => expect(archive).toBeEnabled());
    expect(recentReads).toBe(3);
  });

  it("serializes and coalesces rapid speed selections, then rolls latest failure back to the last confirmed success", async () => {
    const first = deferredResponse();
    const latest = deferredResponse();
    const writes: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds/9?page=1") return json({ feed, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/9/playback-options") {
        const rate = (JSON.parse(String(options?.body)) as { playbackSpeed: number }).playbackSpeed;
        writes.push(rate);
        return rate === 1.25 ? first.promise : latest.promise;
      }
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/feeds/9");
    const user = userEvent.setup();
    const select = await screen.findByLabelText("Playback speed");

    await user.selectOptions(select, "1.25");
    await user.selectOptions(select, "1.5");
    await user.selectOptions(select, "2");
    expect(writes).toEqual([1.25]);
    expect(select).toHaveValue("2");

    first.resolve(noContent());
    await waitFor(() => expect(writes).toEqual([1.25, 2]));
    expect(select).toHaveValue("2");
    expect(screen.getByText("Saving playback speed…")).toBeInTheDocument();

    latest.resolve(json({ error: { code: "save_failed", message: "Nope" } }, 500));
    expect(await screen.findByRole("alert")).toHaveTextContent("previous speed was restored");
    expect(select).toHaveValue("1.25");
    expect(writes).not.toContain(1.5);
  });

  it("ignores stale speed failure while a newer selection succeeds", async () => {
    const stale = deferredResponse();
    const latest = deferredResponse();
    const writes: number[] = [];
    let serverSpeed = 1;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds/9?page=1") return json({ feed: { ...feed, playbackSpeed: serverSpeed }, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/9/playback-options") {
        const rate = (JSON.parse(String(options?.body)) as { playbackSpeed: number }).playbackSpeed;
        writes.push(rate);
        if (rate === 2) latest.promise.then(() => { serverSpeed = 2; });
        return rate === 1.25 ? stale.promise : latest.promise;
      }
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/feeds/9");
    const user = userEvent.setup();
    const select = await screen.findByLabelText("Playback speed");
    await user.selectOptions(select, "1.25");
    await user.selectOptions(select, "2");

    stale.resolve(json({ error: { code: "save_failed", message: "Nope" } }, 500));
    await waitFor(() => expect(writes).toEqual([1.25, 2]));
    expect(select).toHaveValue("2");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    latest.resolve(noContent());
    expect(await screen.findByText("Playback speed saved at 2×.")).toBeInTheDocument();
    expect(select).toHaveValue("2");
  });

  it("does not let an old feed speed completion affect a newly opened feed", async () => {
    const oldFeedWrite = deferredResponse();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/feeds/9?page=1") return json({ feed, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/10?page=1") return json({ feed: { ...feed, id: 10, title: "Second Show", playbackSpeed: 2 }, items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/feeds/9/playback-options") return oldFeedWrite.promise;
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/feeds/9");
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText("Playback speed"), "1.5");
    await user.click(screen.getByRole("button", { name: "Open second test feed" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Second Show" })).toBeInTheDocument();
    expect(screen.getByLabelText("Playback speed")).toHaveValue("2");

    oldFeedWrite.resolve(noContent());
    await waitFor(() => expect(screen.getByLabelText("Playback speed")).toHaveValue("2"));
    expect(screen.queryByText("Playback speed saved at 1.5×.")).not.toBeInTheDocument();
  });

  it("sends old Archive links to Subscriptions, where search now covers archived episodes", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/feeds") return json({ items: [feed], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json({});
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary("/library/archive?q=old&page=2");
    expect(await screen.findByRole("searchbox", { name: "Search subscriptions and episodes" })).toBeInTheDocument();
    expect(screen.getByLabelText("Current location").textContent).toBe("/library");
    expect(within(screen.getByRole("navigation", { name: "Library" })).queryByRole("link", { name: "Archive" })).not.toBeInTheDocument();
  });

  it("cleans invalid page parameters and keeps equivalent keyboard-labelled controls", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("/api/episodes/recent?page=1");
      return json({ items: [episode(1)], page: 1, hasPrevious: false, hasNext: false });
    }));
    renderLibrary("/library/recent?page=banana");
    expect(await screen.findByLabelText("Current location")).toHaveTextContent("/library/recent?page=1");
    expect(screen.getByRole("navigation", { name: "Library" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Episode 1, show actions" })).toHaveClass("episode-summary");
  });

  it("filters subscriptions locally and searches episode titles through the API as you type", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const path = String(input);
      if (path === "/api/feeds") return json({ items: [feed, { ...feed, id: 10, title: "Another Podcast" }], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json({});
      if (path === "/api/episodes/search?q=Example&page=1") return json({ items: [episode(3, "archived")], page: 1, hasPrevious: false, hasNext: true });
      if (path === "/api/episodes/search?q=Example&page=2") return json({ items: [episode(4, "archived")], page: 2, hasPrevious: true, hasNext: false });
      if (path === "/api/episodes/3/queue" && options?.method === "POST") return noContent();
      if (path === "/api/episodes/search?q=zzz&page=1") return json({ items: [], page: 1, hasPrevious: false, hasNext: false });
      throw new Error(`Unexpected request ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderLibrary();
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox", { name: "Search subscriptions and episodes" });
    expect(screen.getByRole("link", { name: /Another Podcast/ })).toBeInTheDocument();

    await user.type(search, "e");
    expect(await screen.findByText("Type at least 2 characters to search episodes.")).toBeInTheDocument();
    expect(screen.getByLabelText("Current location")).toHaveTextContent("/library?q=e");
    expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith("/api/episodes/search"))).toBe(false);

    await user.clear(search);
    await user.type(search, "Example");
    await waitFor(() => expect(screen.getByLabelText("Current location")).toHaveTextContent("/library?q=Example"));
    const subscriptions = screen.getByRole("region", { name: /Subscriptions/ });
    expect(within(subscriptions).getByRole("link", { name: /The Example Show/ })).toBeInTheDocument();
    expect(within(subscriptions).queryByRole("link", { name: /Another Podcast/ })).not.toBeInTheDocument();
    const episodes = screen.getByRole("region", { name: "Episodes" });
    await user.click(await within(episodes).findByRole("button", { name: "Episode 3, show actions" }));
    await user.click(within(episodes).getByRole("button", { name: "Add to Up Next" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/episodes/3/queue", expect.objectContaining({ method: "POST" })));
    await user.click(within(episodes).getByRole("link", { name: "Older" }));
    expect(await within(episodes).findByRole("button", { name: "Episode 4, show actions" })).toBeInTheDocument();
    expect(screen.getByLabelText("Current location")).toHaveTextContent("/library?q=Example&page=2");

    await user.clear(search);
    await user.type(search, "zzz");
    expect(await screen.findByText("No subscriptions match “zzz”.")).toBeInTheDocument();
    expect(await screen.findByText("No episodes match “zzz”")).toBeInTheDocument();
    await user.clear(search);
    await waitFor(() => expect(screen.getByLabelText("Current location").textContent).toBe("/library"));
    expect(screen.getByRole("link", { name: /Another Podcast/ })).toBeInTheDocument();
  });

  it("keeps search input typed while its own debounced URL update is still committing", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/feeds") return json({ items: [feed], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json({});
      if (path.startsWith("/api/episodes/search?")) return json({ items: [], page: 1, hasPrevious: false, hasNext: false });
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary();
    const search = await screen.findByRole<HTMLInputElement>("searchbox", { name: "Search subscriptions and episodes" });
    const location = screen.getByLabelText("Current location");
    // Types the way a browser does, outside act(), so React schedules work as it would for a real keystroke.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const keystroke = (value: string) => { setValue.call(search, value); search.dispatchEvent(new Event("input", { bubbles: true })); };
    const settle = () => new Promise((done) => { setTimeout(done, 0); });
    const actEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      keystroke("Ex");
      await vi.advanceTimersByTimeAsync(0);
      // The debounce writes ?q=Ex; React Router commits that navigation as a transition, so it is still pending
      // when the next keystroke arrives in the same task.
      vi.advanceTimersByTime(250);
      keystroke("Exa");
      vi.useRealTimers();
      await waitFor(() => expect(location).toHaveTextContent("/library?q=Exa"));
      await settle();
      expect(search).toHaveValue("Exa");
      expect(location.textContent).toBe("/library?q=Exa");
    } finally {
      vi.useRealTimers();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
  });

  it("replaces the search input when the URL query changes from outside the input", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/feeds") return json({ items: [feed], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json({});
      if (path.startsWith("/api/episodes/search?")) return json({ items: [], page: 1, hasPrevious: false, hasNext: false });
      throw new Error(`Unexpected request ${path}`);
    }));
    function QueryLink() {
      const navigate = useNavigate();
      return <button onClick={() => void navigate("/library?q=Outside")} type="button">Search elsewhere</button>;
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/library?q=Example"]}>
          <LocationProbe /><QueryLink />
          <Routes><Route path="/library/*" element={<LibraryRoutes />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const search = await screen.findByRole("searchbox", { name: "Search subscriptions and episodes" });
    expect(search).toHaveValue("Example");
    await user.type(search, "s");
    await waitFor(() => expect(screen.getByLabelText("Current location")).toHaveTextContent("/library?q=Examples"));
    await user.click(screen.getByRole("button", { name: "Search elsewhere" }));
    await waitFor(() => expect(search).toHaveValue("Outside"));
    expect(screen.getByLabelText("Current location").textContent).toBe("/library?q=Outside");
  });

  it("sorts subscriptions by name, newest episode or date added and remembers the choice", async () => {
    window.localStorage.removeItem("castdock.librarySort");
    const feeds = [
      { ...feed, id: 1, title: "beta Show", lastSuccess: "2026-12-01T00:00:00Z", createdAt: "2026-03-01T00:00:00Z", lastEpisodePublished: "2026-12-10T00:00:00Z" },
      { ...feed, id: 2, title: "Alpha Show", lastSuccess: "2026-12-01T00:00:00Z", createdAt: "2026-05-01T00:00:00Z", lastEpisodePublished: "2026-11-01T00:00:00Z" },
      { ...feed, id: 3, title: "Gamma Show", lastSuccess: "2026-12-01T00:00:00Z", createdAt: "2026-06-01T00:00:00Z", lastEpisodePublished: undefined },
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/feeds") return json({ items: feeds, page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json({});
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary();
    const user = userEvent.setup();
    const sort = await screen.findByRole("combobox", { name: "Sort by" });
    const order = () => Array.from(document.querySelectorAll(".feed-card-title")).map((title) => title.textContent);
    expect(sort).toHaveValue("name");
    expect(order()).toEqual(["Alpha Show", "beta Show", "Gamma Show"]);

    await user.selectOptions(sort, "latest-episode");
    expect(order()).toEqual(["beta Show", "Alpha Show", "Gamma Show"]);

    await user.selectOptions(sort, "added");
    expect(order()).toEqual(["Gamma Show", "Alpha Show", "beta Show"]);
    expect(window.localStorage.getItem("castdock.librarySort")).toBe("added");

    cleanupAndRender();
    expect(await screen.findByRole("combobox", { name: "Sort by" })).toHaveValue("added");
    window.localStorage.removeItem("castdock.librarySort");
  });

  it("offers Import/export as its own Library section", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/feeds") return json({ items: [], page: 1, hasPrevious: false, hasNext: false });
      if (path === "/api/library/import") return json({});
      throw new Error(`Unexpected request ${path}`);
    }));
    renderLibrary();
    const user = userEvent.setup();
    expect(await screen.findByText("No subscriptions yet")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Download OPML" })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("navigation", { name: "Library" })).getByRole("link", { name: "Import/export" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Import/export" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download OPML" })).toBeInTheDocument();
  });

});
