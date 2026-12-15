import type { components } from "../../api/generated";

type System = components["schemas"]["System"];
type Traffic = components["schemas"]["SystemTraffic"];

/** Statistics beyond the tile counts, for System page tests. */
export const detailedStatistics = (): Pick<System["statistics"], "listening" | "trivia" | "chapters" | "formats"> => ({
  listening: {
    listenedSeconds: 90_000, librarySeconds: 360_000, inboxRemainingSeconds: 7_200, queueRemainingSeconds: 5_400, averageEpisodeSeconds: 3_000,
    longestEpisode: { episodeId: 9, title: "The Long One", feedTitle: "Marathon Radio", publishedAt: "2026-10-01T08:00:00Z", durationSeconds: 14_400 },
  },
  trivia: {
    oldestEpisode: { episodeId: 1, title: "Pilot", feedTitle: "Old Show", publishedAt: "2005-06-01T08:00:00Z", durationSeconds: 1_200 },
    newestEpisode: { episodeId: 40, title: "Fresh", feedTitle: "New Show", publishedAt: "2026-11-20T08:00:00Z", durationSeconds: 1_800 },
    busiestFeed: { feedId: 2, title: "Busy Show", episodeCount: 25 },
    episodesLast30Days: 12, staleFeedCount: 1, failingFeedCount: 0, averageEpisodesPerFeed: 13.3,
  },
  chapters: { podlove: 3, json: 2, id3: 1, pending: 4, none: 30, failed: 0 },
  formats: [{ type: "audio/mpeg", count: 38 }, { type: "audio/x-m4a", count: 2 }],
});

export const serverInternals = (): System["server"] => ({
  goroutines: 14, heapInUseBytes: 8 << 20, totalAllocBytes: 64 << 20, gcCycles: 7, cpus: 4,
  requestsServed: 200, clientErrors: 3, serverErrors: 1, sqliteVersion: "3.50.0", journalMode: "wal",
  databasePageSize: 4096, databasePages: 300, databaseFreePages: 2,
});

export const trafficReport = (range: Traffic["range"] = "24h"): Traffic => {
  const bucketSeconds = range === "24h" ? 3_600 : range === "7d" ? 21_600 : 86_400;
  const count = range === "24h" ? 24 : range === "7d" ? 28 : 30;
  const since = Date.parse("2026-11-19T13:00:00Z");
  return {
    range, bucketSeconds, since: new Date(since).toISOString(),
    client: { requests: 120, errors: 2, bytesIn: 4_096, bytesOut: 2 << 20, averageMillis: 12 },
    upstream: { requests: 30, errors: 1, bytesIn: 5 << 20, bytesOut: 0, averageMillis: 340 },
    series: Array.from({ length: count }, (_, index) => ({
      start: new Date(since + index * bucketSeconds * 1_000).toISOString(),
      clientBytes: index % 3 === 0 ? 100_000 : 0,
      upstreamBytes: index % 4 === 0 ? 400_000 : 0,
    })),
    categories: [
      { direction: "upstream", category: "Feed refresh", requests: 30, errors: 1, bytesIn: 5 << 20, bytesOut: 0, averageMillis: 340 },
      { direction: "client", category: "Home synchronized", requests: 100, errors: 0, bytesIn: 0, bytesOut: 2 << 20, averageMillis: 10 },
    ],
    clients: [{ client: "ios", requests: 80, errors: 0, bytesIn: 1_024, bytesOut: 1 << 20, averageMillis: 9 }],
  };
};

/** Answers traffic requests itself and passes every other request to inner. */
export function withTraffic(inner: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/system/traffic")) {
      const range = (new URL(url, "http://castdock.test").searchParams.get("range") ?? "24h") as Traffic["range"];
      return new Response(JSON.stringify(trafficReport(range)));
    }
    return inner(input, init);
  };
}
