import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { ListenPage } from "./ListenPage";
import { type Episode, PlayerProvider } from "../../player/PlayerProvider";
import "../../styles/index.css";

const makeEpisode = (id: number, queuePosition: number): Episode => ({
  id, feedId: 2, podcastTitle: "Podcast", title: `Episode ${id}`, description: "Notes",
  durationSeconds: 100, enclosureUrl: `https://media.example/${id}.mp3`, enclosureType: "audio/mpeg",
  state: "queued", queuePosition, positionSeconds: 0, playedDuration: 0, completed: false, playbackSpeed: 1,
});
const queue = (...ids: number[]) => ({ inbox: [], upNext: ids.map((id, index) => makeEpisode(id, index + 1)) });

function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

const order = () => [...document.querySelectorAll<HTMLElement>("[data-testid^='queue-episode-']")].map((row) => Number(row.dataset.testid!.split("-").pop()));
const handle = (id: number) => document.querySelector<HTMLButtonElement>(`[aria-label='Reorder Episode ${id}']`)!;
const center = (element: Element) => {
  const bounds = element.getBoundingClientRect();
  return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
};
const pointer = (target: EventTarget, type: string, { x, y }: { x: number; y: number }) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, isPrimary: true, pointerId: 1, pointerType: "mouse" }));
const nextFrame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));

describe("Up Next reordering in a real browser", () => {
  let root: Root | undefined;
  let queryClient: QueryClient | undefined;

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    queryClient?.clear();
    root = undefined;
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  async function renderWith(reorder: ReturnType<typeof deferred>, homes: ReturnType<typeof queue>[]) {
    const requests: unknown[] = [];
    let homeReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/home") return Response.json(homes[Math.min(homeReads++, homes.length - 1)]);
      if (path === "/api/queue/reorder") { requests.push(JSON.parse(String(init?.body))); return reorder.promise; }
      return Response.json({});
    }));
    await page.viewport(900, 900);
    const host = document.createElement("div");
    document.body.append(host);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(host);
    await act(async () => root?.render(<QueryClientProvider client={queryClient!}><PlayerProvider><ListenPage /></PlayerProvider></QueryClientProvider>));
    await vi.waitUntil(() => order().length === 3);
    return requests;
  }

  it("drags a row by its handle, slides the others, and shows the dropped order while saving", async () => {
    const reorder = deferred();
    const requests = await renderWith(reorder, [queue(2, 3, 4), queue(3, 4, 2)]);
    const start = center(handle(2));
    const target = center(document.querySelector("[data-testid='queue-episode-4']")!);

    await act(async () => { pointer(handle(2), "pointerdown", start); });
    for (let step = 1; step <= 8; step += 1) {
      await act(async () => { pointer(document, "pointermove", { x: start.x, y: start.y + (target.y - start.y) * step / 8 }); await nextFrame(); });
    }
    const dragged = handle(2).closest(".queue-item")!;
    expect(dragged.classList.contains("is-dragging")).toBe(true);
    expect(getComputedStyle(handle(3).closest(".queue-item")!).transform).not.toBe("none");

    await act(async () => { pointer(document, "pointerup", target); await nextFrame(); });
    expect(requests).toEqual([{ episodeId: 2, targetPosition: 3 }]);
    // The dropped order shows while the server has not answered yet.
    await vi.waitUntil(() => order().join() === "3,4,2", { timeout: 1_000 });
    expect(handle(3).getAttribute("aria-disabled")).toBe("true");

    await act(async () => { reorder.resolve(new Response(null, { status: 204 })); });
    await vi.waitUntil(() => handle(3).getAttribute("aria-disabled") === "false");
    expect(order()).toEqual([3, 4, 2]);
  });

  it("moves a row with the keyboard: Space picks up, arrow keys move, Space drops", async () => {
    const reorder = deferred();
    const requests = await renderWith(reorder, [queue(2, 3, 4), queue(4, 2, 3)]);
    handle(4).focus();
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{ArrowUp}");
    await userEvent.keyboard("{ArrowUp}");
    await userEvent.keyboard(" ");
    await vi.waitUntil(() => requests.length === 1);
    expect(requests).toEqual([{ episodeId: 4, targetPosition: 1 }]);
    expect(order()).toEqual([4, 2, 3]);
    await act(async () => { reorder.resolve(new Response(null, { status: 204 })); });
    await vi.waitUntil(() => handle(4).getAttribute("aria-disabled") === "false");
    expect(order()).toEqual([4, 2, 3]);
    expect(document.activeElement).toBe(handle(4));
  });
});
