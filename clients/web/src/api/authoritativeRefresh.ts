import type { QueryClient } from "@tanstack/react-query";

const refreshTails = new WeakMap<QueryClient, Promise<void>>();

export function coordinateAuthoritativeRefresh<T>(queryClient: QueryClient, task: () => Promise<T>): Promise<T> {
  const previous = refreshTails.get(queryClient) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(task);
  const tail = result.then(() => undefined, () => undefined);
  refreshTails.set(queryClient, tail);
  void tail.then(() => {
    if (refreshTails.get(queryClient) === tail) refreshTails.delete(queryClient);
  });
  return result;
}
