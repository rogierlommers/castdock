import { afterEach, describe, expect, it, vi } from "vitest";

import {
  APIClientError,
  apiRequest,
  markEpisodePlayed,
  onUnauthorized,
} from "./client";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("apiRequest", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns a typed JSON success and uses same-origin credentials", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ authenticated: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      apiRequest<{ authenticated: boolean }>("/api/session"),
    ).resolves.toEqual({ authenticated: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/session",
      expect.objectContaining({ credentials: "same-origin", cache: "no-store" }),
    );
  });

  it("bypasses cached API data even when a caller requests caching", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ inbox: [], upNext: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await apiRequest("/api/home", { cache: "force-cache" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/home",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("returns undefined for a no-content success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

    await expect(apiRequest<void>("/api/session", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("throws a structured server error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ error: { code: "invalid_request", message: "Try again." } }, 400),
      ),
    );

    await expect(apiRequest("/api/feeds")).rejects.toMatchObject({
      name: "APIClientError",
      status: 400,
      code: "invalid_request",
      message: "Try again.",
    });
  });

  it("identifies malformed successful JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("not json", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(apiRequest("/api/home")).rejects.toEqual(
      expect.objectContaining<Partial<APIClientError>>({
        status: 200,
        code: "malformed_response",
      }),
    );
  });

  it("signals unauthorized responses centrally before rejecting", async () => {
    const listener = vi.fn();
    const unsubscribe = onUnauthorized(listener);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ error: { code: "unauthorized", message: "Sign in required." } }, 401),
      ),
    );

    await expect(apiRequest("/api/home")).rejects.toMatchObject({ status: 401 });
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("rejects cross-origin URLs before fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      apiRequest("https://example.com/api/home" as "/api/home"),
    ).rejects.toMatchObject({ code: "invalid_api_path" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("markEpisodePlayed", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const sentBody = (fetchMock: ReturnType<typeof vi.fn>) => {
    const [path, options] = fetchMock.mock.calls[0] as [string, RequestInit];
    return { path, options, body: JSON.parse(String(options.body)) as Record<string, unknown> };
  };

  it("sends this device's clock so the server can order later saves against it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T10:15:30.250Z"));
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(markEpisodePlayed(42)).resolves.toBeUndefined();

    const { path, options, body } = sentBody(fetchMock);
    expect(path).toBe("/api/episodes/42/played");
    expect(options.method).toBe("POST");
    expect(new Headers(options.headers).get("Content-Type")).toBe("application/json");
    // The server rejects unknown fields: the timestamp and nothing else, with milliseconds.
    expect(body).toEqual({ clientUpdatedAt: "2026-12-20T10:15:30.250Z" });
  });

  it("sends the moment the caller gives", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await markEpisodePlayed(7, new Date("2026-12-20T10:15:31.001Z"));

    expect(sentBody(fetchMock).body).toEqual({ clientUpdatedAt: "2026-12-20T10:15:31.001Z" });
  });

  it("still rejects when the server refuses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not found", { status: 404 })));

    await expect(markEpisodePlayed(9)).rejects.toMatchObject({ status: 404 });
  });
});
