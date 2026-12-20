import type { components, paths } from "./generated";

export type APIPath = Extract<keyof paths, `/api/${string}`>;

type UnauthorizedListener = () => void;

const unauthorizedListeners = new Set<UnauthorizedListener>();

export class APIClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "APIClientError";
    this.status = status;
    this.code = code;
  }
}

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

export async function apiRequest<T>(
  path: APIPath,
  options: RequestInit = {},
): Promise<T> {
  const requestPath = sameOriginAPIPath(path);
  const headers = new Headers(options.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  const response = await fetch(requestPath, {
    ...options,
    cache: "no-store",
    credentials: "same-origin",
    headers,
  });

  if (response.status === 401) {
    unauthorizedListeners.forEach((listener) => listener());
  }

  if (response.status === 204) {
    if (!response.ok) {
      throw new APIClientError(response.status, "http_error", response.statusText);
    }
    return undefined as T;
  }

  const responseText = await response.text();
  const responseBody = parseJSON(responseText);

  if (!response.ok) {
    const structuredError = readStructuredError(responseBody);
    throw new APIClientError(
      response.status,
      structuredError?.code ?? "http_error",
      structuredError?.message ?? `Request failed with status ${response.status}.`,
    );
  }

  if (responseBody === undefined) {
    throw new APIClientError(
      response.status,
      "malformed_response",
      "The server returned an invalid JSON response.",
    );
  }

  return responseBody as T;
}

function sameOriginAPIPath(path: string): string {
  const origin = globalThis.location?.origin ?? "http://localhost";
  const url = new URL(path, origin);
  if (url.origin !== origin || !url.pathname.startsWith("/api/")) {
    throw new APIClientError(0, "invalid_api_path", "API requests must use a same-origin /api path.");
  }
  return `${url.pathname}${url.search}`;
}

function parseJSON(value: string): unknown | undefined {
  if (value.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function readStructuredError(value: unknown): { code: string; message: string } | undefined {
  if (!isRecord(value) || !isRecord(value.error)) {
    return undefined;
  }
  const { code, message } = value.error;
  if (typeof code !== "string" || typeof message !== "string") {
    return undefined;
  }
  return { code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Marks an episode played and archived. The request carries this device's clock, which the server
 * compares later playback saves with: a save sent just before this one can then no longer undo it,
 * and a device whose clock runs behind can listen again at once. The player passes the timestamp
 * that follows its own last save; everything else uses the current time.
 */
export function markEpisodePlayed(id: number, clientUpdatedAt: Date = new Date()): Promise<void> {
  const update: components["schemas"]["PlayedUpdate"] = { clientUpdatedAt: clientUpdatedAt.toISOString() };
  return apiRequest<void>(`/api/episodes/${id}/played` as APIPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
}
