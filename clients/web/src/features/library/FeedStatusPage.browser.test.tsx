import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import "../../styles/index.css";
import { LibraryRoutes } from "./LibraryRoutes";

const feed = (id: number, title: string, extra: Record<string, unknown> = {}) => ({
  id, url: `https://feeds.example-publisher.com/podcasts/${id}/a-rather-long-feed-path.xml`, title, description: "", episodeCount: 1234, playbackSpeed: 1.25,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-12-15T00:00:00Z", lastChecked: "2026-12-15T10:00:00Z", lastSuccess: "2026-12-15T10:00:00Z", lastEpisodePublished: "2026-12-10T00:00:00Z",
  ...extra,
});
const feeds = [
  feed(1, "A Very Long Podcast Title That Keeps Going Well Past The Column Width"),
  feed(2, "Broken", { lastError: "this address returned an html document instead of a feed, which is a fairly long error message" }),
  feed(3, "Short"),
];

describe.each([320, 375, 768, 1024, 1440])("feed status table at %ipx", (width) => {
  let root: Root | undefined;
  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    root = undefined;
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("fits its container without sideways scrolling and keeps the refresh buttons visible", async () => {
    await page.viewport(width, 900);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: feeds, page: 1, hasPrevious: false, hasNext: false })));
    const host = document.createElement("main");
    host.className = "content";
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root?.render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={["/library/feed-status"]}><Routes><Route path="/library/*" element={<LibraryRoutes />} /></Routes></MemoryRouter></QueryClientProvider>));

    const wrapper = await vi.waitUntil(() => document.querySelector<HTMLElement>(".feed-status-table-wrapper") ?? undefined);
    expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth);
    const box = wrapper.getBoundingClientRect();
    const buttons = Array.from(wrapper.querySelectorAll<HTMLElement>(".refresh-button"));
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      const rect = button.getBoundingClientRect();
      expect(rect.right).toBeLessThanOrEqual(box.right + 0.5);
      expect(rect.width).toBeGreaterThanOrEqual(44);
    }
    // The status is always visible: in its own column or, on phones, under the podcast name.
    const visibleStatus = Array.from(wrapper.querySelectorAll<HTMLElement>(".status-pill-failed")).filter((pill) => pill.getClientRects().length > 0);
    expect(visibleStatus).toHaveLength(1);
    const clipped = (el: Element) => { for (let p = el.parentElement; p; p = p.parentElement) { if (["auto", "hidden", "scroll"].includes(getComputedStyle(p).overflowX)) return true; } return false; };
    const wide = Array.from(document.querySelectorAll<HTMLElement>("*")).filter((el) => el.getBoundingClientRect().right > width + 0.5 && !clipped(el)).map((el) => `${el.tagName}.${el.className} ${Math.round(el.getBoundingClientRect().right)}`).slice(0, 6);
    expect(wide).toEqual([]);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  });
});
