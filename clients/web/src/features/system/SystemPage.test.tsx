import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { components } from "../../api/generated";
import { SystemPage } from "./SystemPage";
import { detailedStatistics, serverInternals, withTraffic } from "./systemFixtures";

const loseAuthorization = vi.fn();
let authCleanup: (() => void) | undefined;
vi.mock("../../auth/AuthProvider", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../auth/AuthProvider")>();
  return {
    ...original,
    registerAuthCleanup: (cleanup: () => void) => { authCleanup = cleanup; return () => { if (authCleanup === cleanup) authCleanup = undefined; }; },
    useAuth: () => ({ loseAuthorization, signIn: vi.fn(), signOut: vi.fn() }),
  };
});

type NetworkEvent = components["schemas"]["NetworkEvent"];
type System = components["schemas"]["System"];
const json = (body: unknown) => new Response(JSON.stringify(body));
const event = (occurredAt: string, description: string): NetworkEvent => ({ occurredAt, client: "web", description, method: "GET", path: "/api/system", status: 200 });
const system = (networkEvents: NetworkEvent[] = []): System => ({
  runtime: { applicationVersion: "1.2.3", goVersion: "go1.26", startedAt: "2026-11-20T10:00:00Z", uptime: "2h0m0s" },
  statistics: { feedCount: 3, episodeCount: 40, inboxCount: 4, queuedCount: 5, archivedCount: 31, completedCount: 20, inProgressCount: 2, databaseBytes: 1536, latestFeedScan: "2026-11-20T11:30:00Z", ...detailedStatistics() },
  server: serverInternals(),
  networkEvents,
  configuration: { listenAddress: ":8080", databasePath: "/data/castdock.db", refreshInterval: "1h", refreshConcurrency: 3, httpTimeout: "15s", maxFeedBytes: 1048576, maxOPMLBytes: 2048, maxOPMLFeeds: 500, allowPrivateFeeds: false, logLevel: "info", accessLogEnabled: true, authenticationEnabled: true, sessionTTL: "24h", discoveryProvider: "Apple", hostCheckEnabled: false, allowedHosts: [] },
});

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) { FakeEventSource.instances.push(this); }
  addEventListener(name: string, listener: EventListener) {
    const listeners = this.listeners.get(name) ?? new Set();
    listeners.add(listener as (event: MessageEvent) => void);
    this.listeners.set(name, listeners);
  }
  emit(name: string, data: unknown) {
    for (const listener of this.listeners.get(name) ?? []) listener(new MessageEvent(name, { data: JSON.stringify(data) }));
  }
}

/** Renders the System page at one of its tabs; most tests here exercise the network-events tab. */
function renderSystem(path = "/system/network-events") {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}><Routes><Route path="/system/*" element={<SystemPage />} /></Routes></MemoryRouter></QueryClientProvider>);
}

describe("SystemPage", () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    authCleanup = undefined;
    loseAuthorization.mockReset();
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("renders explicit runtime, statistics, formatted values, and the complete configuration allow-list only", async () => {
    const response = system();
    (response.configuration as Record<string, unknown>).futureSecret = "must-not-render";
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn().mockResolvedValue(json(response)))));
    renderSystem("/system");
    expect(await screen.findByText("1.2.3")).toBeInTheDocument();
    expect(screen.getByText("1.5 KB")).toBeInTheDocument();
    expect(screen.getByText("Nov 20, 2026")).toBeInTheDocument();
    expect(screen.getByText("2h0m0s")).toBeInTheDocument();
    const configuration = screen.getByRole("region", { name: "Effective configuration" });
    for (const label of ["Listen address", "Database path", "Refresh interval", "Refresh concurrency", "Feed HTTP timeout", "Maximum feed size", "Maximum OPML size", "Maximum OPML feeds", "Allow private feeds", "Log level", "Access log enabled", "Authentication enabled", "Session lifetime", "Podcast directory", "Host check enabled", "Allowed hosts"]) {
      expect(within(configuration).getByText(label)).toBeInTheDocument();
    }
    expect(within(configuration).getByText("Allowed hosts").nextElementSibling).toHaveTextContent("None");
    expect(screen.queryByText("futureSecret")).not.toBeInTheDocument();
    expect(screen.queryByText("must-not-render")).not.toBeInTheDocument();
  });

  it("lists the allowed hosts and whether the Host check is on", async () => {
    const response = system();
    response.configuration.hostCheckEnabled = true;
    response.configuration.allowedHosts = ["podcasts.example.com", "castdock.example.net"];
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn().mockResolvedValue(json(response)))));
    renderSystem("/system");
    const configuration = await screen.findByRole("region", { name: "Effective configuration" });
    expect(within(configuration).getByText("Host check enabled").nextElementSibling).toHaveTextContent("Yes");
    expect(within(configuration).getByText("Allowed hosts").nextElementSibling).toHaveTextContent("podcasts.example.com, castdock.example.net");
  });

  it("splits the page into General, Network events and Network traffic tabs and streams events only on its own tab", async () => {
    vi.stubGlobal("fetch", vi.fn(withTraffic(async () => json(system()))));
    renderSystem("/system");
    const nav = screen.getByRole("navigation", { name: "System" });
    expect(within(nav).getAllByRole("link").map((link) => link.textContent)).toEqual(["General", "Network events", "Network traffic"]);
    expect(within(nav).getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("region", { name: "Runtime" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Effective configuration" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Library" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Network traffic" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Last network events" })).not.toBeInTheDocument();
    expect(FakeEventSource.instances).toHaveLength(0);

    await act(async () => within(nav).getByRole("link", { name: "Network events" }).click());
    expect(await screen.findByRole("region", { name: "Last network events" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Runtime" })).not.toBeInTheDocument();
    expect(FakeEventSource.instances).toHaveLength(1);

    await act(async () => within(nav).getByRole("link", { name: "Network traffic" }).click());
    expect(await screen.findByRole("region", { name: "Network traffic" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Last network events" })).not.toBeInTheDocument();
    expect(FakeEventSource.instances[0].close).toHaveBeenCalled();
  });

  it("renders initial and later snapshots newest-first and treats every event field as text", async () => {
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn().mockResolvedValue(json(system([
      event("2026-11-20T10:00:00Z", "older"),
      event("2026-11-20T11:00:00Z", "newer"),
    ]))))));
    renderSystem();
    const list = await screen.findByRole("list", { name: "Network events" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual([expect.stringContaining("newer"), expect.stringContaining("older")]);
    const source = FakeEventSource.instances[0];
    act(() => source.onopen?.());
    expect(screen.getByRole("status")).toHaveTextContent("Live");
    act(() => source.emit("network-events", [
      { ...event("2026-11-20T11:15:00Z", "middle"), client: "<b>web</b>", method: "<img src=x>", path: "<script>x</script>", status: 201 },
      event("2026-11-20T11:45:00Z", "latest"),
    ]));
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual([expect.stringContaining("latest"), expect.stringContaining("middle")]);
    expect(screen.getByText("<b>web</b>")).toBeInTheDocument();
    expect(screen.getByText(/<img src=x>/)).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });

  it("highlights only events that arrive after the first snapshot, then clears the highlight", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const initial = [event("2026-11-20T10:00:00Z", "older"), event("2026-11-20T11:00:00Z", "newer")];
      vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn().mockResolvedValue(json(system(initial))))));
      renderSystem();
      const list = await screen.findByRole("list", { name: "Network events" });
      const source = FakeEventSource.instances[0];
      act(() => source.emit("network-events", initial));
      expect(within(list).queryByText("New")).not.toBeInTheDocument();

      act(() => source.emit("network-events", [...initial, event("2026-11-20T11:30:00Z", "arrived")]));
      const rows = within(list).getAllByRole("listitem");
      expect(rows.map((row) => row.dataset.new)).toEqual(["true", undefined, undefined]);
      expect(within(rows[0]).getByText("New")).toBeInTheDocument();
      expect(rows[0]).toHaveTextContent("arrived");

      act(() => { vi.advanceTimersByTime(2_000); });
      act(() => source.emit("network-events", [...initial, event("2026-11-20T11:30:00Z", "arrived"), event("2026-11-20T11:31:00Z", "followed")]));
      expect(within(list).getAllByText("New")).toHaveLength(2);
      act(() => { vi.advanceTimersByTime(2_000); });
      expect(within(list).getAllByRole("listitem").map((row) => row.dataset.new)).toEqual(["true", undefined, undefined, undefined]);
      act(() => { vi.advanceTimersByTime(2_000); });
      expect(within(list).queryByText("New")).not.toBeInTheDocument();
      expect(within(list).getAllByRole("listitem").every((row) => row.dataset.new === undefined)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("labels and colours each client: Web, iOS, and others neutrally", async () => {
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn().mockResolvedValue(json(system([
      { ...event("2026-11-20T10:00:00Z", "from web"), client: "web" },
      { ...event("2026-11-20T10:01:00Z", "from ios"), client: "ios" },
      { ...event("2026-11-20T10:02:00Z", "from cli"), client: "cli" },
    ]))))));
    renderSystem();
    const list = await screen.findByRole("list", { name: "Network events" });
    const badges = [...list.querySelectorAll(".network-event-client")].map((badge) => [badge.textContent, badge.className]);
    expect(badges).toEqual([
      ["Cli", "network-event-client client-other"],
      ["iOS", "network-event-client client-ios"],
      ["Web", "network-event-client client-web"],
    ]);
  });

  it("retains the previous safe snapshot and disconnects on malformed stream data", async () => {
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn().mockResolvedValue(json(system([event("2026-11-20T11:00:00Z", "keep me")]))))));
    renderSystem();
    expect(await screen.findByText("keep me")).toBeInTheDocument();
    const source = FakeEventSource.instances[0];
    act(() => source.emit("network-events", [{ occurredAt: "bad", description: "replace me" }]));
    expect(screen.getByText("keep me")).toBeInTheDocument();
    expect(screen.queryByText("replace me")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Disconnected");
    expect(source.close).toHaveBeenCalledOnce();
  });

  it("uses central authorization loss and closes the stream when session validation fails", async () => {
    loseAuthorization.mockImplementation(() => authCleanup?.());
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/system"
      ? json(system())
      : json({ authenticationEnabled: true, authenticated: false })))));
    renderSystem();
    await screen.findByRole("region", { name: "Last network events" });
    const source = FakeEventSource.instances[0];
    await act(async () => { source.onerror?.(); await Promise.resolve(); await Promise.resolve(); });
    expect(loseAuthorization).toHaveBeenCalledOnce();
    expect(source.close).toHaveBeenCalled();
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it.each([
    ["missing fields", {}],
    ["string booleans", { authenticationEnabled: "true", authenticated: "true" }],
  ])("fails closed without reconnecting for malformed session status with %s", async (_case, session) => {
    vi.useFakeTimers();
    loseAuthorization.mockImplementation(() => authCleanup?.());
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/system"
      ? json(system())
      : json(session)))));
    renderSystem();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const source = FakeEventSource.instances[0];
    await act(async () => {
      source.onerror?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      vi.runAllTimers();
    });
    expect(loseAuthorization).toHaveBeenCalledOnce();
    expect(source.close).toHaveBeenCalled();
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("retries valid sessions with bounded exponential backoff and stops after cleanup", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/system"
      ? json(system())
      : json({ authenticationEnabled: true, authenticated: true })))));
    renderSystem();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(FakeEventSource.instances).toHaveLength(1);
    await act(async () => { FakeEventSource.instances[0].onerror?.(); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(999); });
    expect(FakeEventSource.instances).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(FakeEventSource.instances).toHaveLength(2);
    await act(async () => { FakeEventSource.instances[1].onerror?.(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(1_999); });
    expect(FakeEventSource.instances).toHaveLength(2);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(FakeEventSource.instances).toHaveLength(3);
    act(() => authCleanup?.());
    expect(FakeEventSource.instances[2].close).toHaveBeenCalled();
    await act(async () => { vi.runAllTimers(); });
    expect(FakeEventSource.instances).toHaveLength(3);
  });

  it("retries rejected session validation before reconnecting", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(system()))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(json({ authenticationEnabled: true, authenticated: true }));
    vi.stubGlobal("fetch", vi.fn(withTraffic(fetchMock)));
    renderSystem();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    await act(async () => { FakeEventSource.instances[0].onerror?.(); await Promise.resolve(); await Promise.resolve(); });
    expect(FakeEventSource.instances).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(999); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(1); await Promise.resolve(); await Promise.resolve(); });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it("slows rejected session-validation retries to a steady pace without opening a stream", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(system()))
      .mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", vi.fn(withTraffic(fetchMock)));
    renderSystem();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    await act(async () => { FakeEventSource.instances[0].onerror?.(); await Promise.resolve(); await Promise.resolve(); });
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000]) {
      await act(async () => { vi.advanceTimersByTime(delay); await Promise.resolve(); await Promise.resolve(); });
    }
    expect(fetchMock).toHaveBeenCalledTimes(7);
    await act(async () => { vi.advanceTimersByTime(29_999); await Promise.resolve(); await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledTimes(7);
    await act(async () => { vi.advanceTimersByTime(1); await Promise.resolve(); await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledTimes(8);
    await act(async () => { vi.advanceTimersByTime(30_000); await Promise.resolve(); await Promise.resolve(); });

    expect(fetchMock).toHaveBeenCalledTimes(9);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("Disconnected");
  });

  it("does not retry rejected session validation after cleanup", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(system()))
      .mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", vi.fn(withTraffic(fetchMock)));
    renderSystem();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    await act(async () => { FakeEventSource.instances[0].onerror?.(); await Promise.resolve(); await Promise.resolve(); });
    act(() => authCleanup?.());
    await act(async () => { vi.runAllTimers(); await Promise.resolve(); });

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps reconnecting at a steady pace after the backoff, until the stream is live again", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/system"
      ? json(system())
      : json({ authenticationEnabled: true, authenticated: true })))));
    renderSystem();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const delays = [1_000, 2_000, 4_000, 8_000, 16_000];
    for (const [index, delay] of delays.entries()) {
      await act(async () => {
        FakeEventSource.instances[index].onerror?.();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => { vi.advanceTimersByTime(delay); });
      expect(FakeEventSource.instances).toHaveLength(index + 2);
    }
    // A restart that outlasts the backoff: the page keeps trying every 30 seconds.
    for (const index of [5, 6]) {
      await act(async () => {
        FakeEventSource.instances[index].onerror?.();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByRole("status")).toHaveTextContent("Disconnected");
      await act(async () => { vi.advanceTimersByTime(29_999); });
      expect(FakeEventSource.instances).toHaveLength(index + 1);
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(FakeEventSource.instances).toHaveLength(index + 2);
    }
    act(() => FakeEventSource.instances[7].onopen?.());
    expect(screen.getByRole("status")).toHaveTextContent("Live");
  });

  it("closes on route exit and never reconnects afterward", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(withTraffic(vi.fn().mockResolvedValue(json(system())))));
    const rendered = renderSystem();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const source = FakeEventSource.instances[0];
    rendered.unmount();
    expect(source.close).toHaveBeenCalled();
    act(() => source.onerror?.());
    await act(async () => { vi.runAllTimers(); });
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe("SystemPage statistics", () => {
  beforeEach(() => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("shows server internals between Runtime and configuration on General, and only traffic on its own tab", async () => {
    vi.stubGlobal("fetch", vi.fn(withTraffic(async () => json(system()))));
    const view = renderSystem("/system");
    const internals = await screen.findByRole("region", { name: "Server internals" });
    expect(within(internals).getByText("Errors (4xx / 5xx)").nextSibling).toHaveTextContent("3 / 1 (2%)");
    expect(within(internals).getByText("3.50.0 · WAL")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Runtime", "Server internals", "Effective configuration"]);
    view.unmount();

    renderSystem("/system/traffic");
    const section = await screen.findByRole("region", { name: "Network traffic" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Network traffic"]);
    for (const moved of ["Server internals", "Listening", "Library trivia", "Chapters and formats"]) {
      expect(screen.queryByRole("region", { name: moved })).not.toBeInTheDocument();
    }
    expect(within(section).queryByText("Whole library")).not.toBeInTheDocument();
  });

  it("charts traffic and refetches when the range changes", async () => {
    const fetchMock = vi.fn(withTraffic(async () => json(system())));
    vi.stubGlobal("fetch", fetchMock);
    // The old Statistics address still lands on the traffic tab.
    renderSystem("/system/statistics");
    const traffic = await screen.findByRole("region", { name: "Network traffic" });
    expect(screen.getByRole("link", { name: "Network traffic" })).toHaveAttribute("aria-current", "page");
    expect(await within(traffic).findByRole("img", { name: /Traffic per hour over 24 hours/ })).toBeInTheDocument();
    const totals = traffic.querySelector<HTMLElement>(".traffic-totals")!;
    expect(within(totals).getByText("Clients").closest("div")).toHaveTextContent("2 MB");
    expect(within(totals).getByText("Internet").closest("div")).toHaveTextContent("5 MB");
    const rows = within(within(traffic).getByRole("table", { name: "Traffic by kind of request" })).getAllByRole("row");
    expect(rows[1]).toHaveTextContent("Feed refresh");
    expect(rows[1]).toHaveTextContent("Internet");
    expect(within(traffic).getByText(/By client: iOS/)).toBeInTheDocument();
    expect(within(traffic).getByRole("button", { name: "24 hours" })).toHaveAttribute("aria-pressed", "true");

    await act(async () => within(traffic).getByRole("button", { name: "7 days" }).click());
    expect(await within(traffic).findByRole("img", { name: /Traffic per 6 hours over 7 days/ })).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain("/api/system/traffic?range=7d");
  });
});
