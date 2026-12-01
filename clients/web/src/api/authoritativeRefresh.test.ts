import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { coordinateAuthoritativeRefresh } from "./authoritativeRefresh";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe("coordinateAuthoritativeRefresh", () => {
  it("serializes per QueryClient and continues after a rejected task", async () => {
    const queryClient = new QueryClient();
    const first = deferred<void>();
    const starts: string[] = [];
    const firstResult = coordinateAuthoritativeRefresh(queryClient, async () => {
      starts.push("first");
      await first.promise;
      throw new Error("refresh failed");
    });
    const secondResult = coordinateAuthoritativeRefresh(queryClient, async () => {
      starts.push("second");
      return "fresh";
    });

    await vi.waitFor(() => expect(starts).toEqual(["first"]));
    first.resolve();
    await expect(firstResult).rejects.toThrow("refresh failed");
    await expect(secondResult).resolves.toBe("fresh");
    expect(starts).toEqual(["first", "second"]);
  });
});
