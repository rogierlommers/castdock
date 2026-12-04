import { focusManager, onlineManager, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { createQueryClient } from "./queryClient";

describe("query freshness", () => {
  it.each(["focus", "reconnect"] as const)("refetches all observed data after %s and fetches inactive data when reopened", async (event) => {
    const client = createQueryClient();
    const home = vi.fn().mockResolvedValueOnce({ inbox: ["old"] }).mockResolvedValue({ inbox: ["new"] });
    const feeds = vi.fn().mockResolvedValue([]);
    const history = vi.fn().mockResolvedValue([]);
    const observers = [
      new QueryObserver(client, { queryKey: ["home"], queryFn: home }),
      new QueryObserver(client, { queryKey: ["feeds"], queryFn: feeds }),
    ];
    client.mount();
    const unsubscribe = observers.map((observer) => observer.subscribe(() => undefined));
    try {
      await vi.waitFor(() => {
        expect(home).toHaveBeenCalledTimes(1);
        expect(feeds).toHaveBeenCalledTimes(1);
        expect(client.isFetching()).toBe(0);
      });
      await client.fetchQuery({ queryKey: ["history"], queryFn: history });

      if (event === "focus") {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      } else {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      }

      await vi.waitFor(() => {
        expect(home).toHaveBeenCalledTimes(2);
        expect(feeds).toHaveBeenCalledTimes(2);
        expect(client.getQueryData(["home"])).toEqual({ inbox: ["new"] });
      });
      expect(history).toHaveBeenCalledTimes(1);
      const historyObserver = new QueryObserver(client, { queryKey: ["history"], queryFn: history });
      unsubscribe.push(historyObserver.subscribe(() => undefined));
      await vi.waitFor(() => expect(history).toHaveBeenCalledTimes(2));
    } finally {
      unsubscribe.forEach((stop) => stop());
      client.unmount();
      client.clear();
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
    }
  });
});
