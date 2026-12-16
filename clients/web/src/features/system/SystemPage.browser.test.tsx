import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { page } from "vitest/browser";

import { SystemPage } from "./SystemPage";
import "../../styles/index.css";
import { detailedStatistics, serverInternals, withTraffic } from "./systemFixtures";

vi.mock("../../auth/AuthProvider", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../auth/AuthProvider")>(),
  registerAuthCleanup: () => () => undefined,
  useAuth: () => ({ loseAuthorization: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }),
}));

const system = {
  runtime: { applicationVersion: "test", goVersion: "go-test", startedAt: "2026-11-20T10:00:00Z", uptime: "2h" },
  statistics: { feedCount: 12, episodeCount: 123456, inboxCount: 4, queuedCount: 5, archivedCount: 98765, completedCount: 4321, inProgressCount: 2, databaseBytes: 1024, ...detailedStatistics() },
  server: serverInternals(),
  networkEvents: [],
  configuration: { listenAddress: ":8080", databasePath: "/data/test.db", refreshInterval: "1h", refreshConcurrency: 1, httpTimeout: "15s", maxFeedBytes: 1024, maxOPMLBytes: 1024, maxOPMLFeeds: 10, allowPrivateFeeds: false, logLevel: "info", accessLogEnabled: false, authenticationEnabled: false, sessionTTL: "24h", discoveryProvider: "Apple" },
};

describe.each([320, 375, 1280])("library statistics tiles at %ipx", (width) => {
  let root: Root | undefined;
  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    root = undefined;
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("lays out seven tinted tiles in rows of two, three and two inside the section", async () => {
    await page.viewport(width, 800);
    vi.stubGlobal("fetch", vi.fn(withTraffic(async () => Response.json(system))));
    vi.stubGlobal("EventSource", class { close() {} addEventListener() {} });
    const host = document.createElement("main");
    host.className = "content";
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root?.render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={["/system"]}><Routes><Route path="/system/*" element={<SystemPage />} /></Routes></MemoryRouter></QueryClientProvider>));

    const tiles = await vi.waitUntil(() => {
      const found = Array.from(document.querySelectorAll<HTMLElement>(".statistic-tile"));
      return found.length === 7 ? found : undefined;
    });
    const rows = new Map<number, HTMLElement[]>();
    for (const tile of tiles) {
      const top = Math.round(tile.getBoundingClientRect().top);
      rows.set(top, [...(rows.get(top) ?? []), tile]);
    }
    expect([...rows.values()].map((row) => row.length)).toEqual([2, 3, 2]);
    const section = tiles[0].closest("section")!;
    for (const tile of tiles) {
      expect(tile.getBoundingClientRect().right).toBeLessThanOrEqual(section.getBoundingClientRect().right);
      // The value is shown in full, not cut off with an ellipsis.
      const value = tile.querySelector("dd")!;
      expect(value.scrollWidth).toBeLessThanOrEqual(value.clientWidth);
      expect(getComputedStyle(tile).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  });
});
