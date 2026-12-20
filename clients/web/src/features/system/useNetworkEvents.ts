import { useEffect, useRef, useState } from "react";

import { apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { registerAuthCleanup, useAuth } from "../../auth/AuthProvider";

type NetworkEvent = components["schemas"]["NetworkEvent"];
type SessionStatus = components["schemas"]["SessionStatus"];
export type NetworkEventConnection = "connecting" | "live" | "disconnected";

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
// A server restart can outlast the backoff, so after it the stream keeps trying at this pace
// for as long as the page is open, instead of staying on "Disconnected" with stale events.
const STEADY_RETRY_DELAY_MS = 30_000;

export function useNetworkEvents(initialEvents: NetworkEvent[] | undefined) {
  const { loseAuthorization } = useAuth();
  const [events, setEvents] = useState<NetworkEvent[]>(() => newestFirst(initialEvents ?? []));
  const [connection, setConnection] = useState<NetworkEventConnection>("connecting");
  // True once events hold a real snapshot (initial or streamed), not the empty placeholder.
  const [loaded, setLoaded] = useState(initialEvents !== undefined);
  const receivedStreamSnapshot = useRef(false);

  useEffect(() => {
    if (!receivedStreamSnapshot.current && initialEvents !== undefined) {
      setEvents(newestFirst(initialEvents));
      setLoaded(true);
    }
  }, [initialEvents]);

  useEffect(() => {
    let active = true;
    let source: EventSource | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let sessionController: AbortController | undefined;
    let retryIndex = 0;
    let checkingSession = false;

    const close = () => {
      active = false;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      sessionController?.abort();
      source?.close();
      source = undefined;
    };
    const unregisterCleanup = registerAuthCleanup(close);

    const scheduleRetry = (retry: () => void) => {
      if (!active) return;
      const delay = RETRY_DELAYS_MS[retryIndex] ?? STEADY_RETRY_DELAY_MS;
      retryIndex = Math.min(retryIndex + 1, RETRY_DELAYS_MS.length);
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      retryTimer = setTimeout(retry, delay);
    };

    const validateSession = (connectImmediately: boolean) => {
      if (!active || checkingSession) return;
      checkingSession = true;
      sessionController = new AbortController();
      void apiRequest<SessionStatus>("/api/session", { signal: sessionController.signal }).then((session) => {
        if (!active) return;
        if (!isSessionStatus(session) || (session.authenticationEnabled && !session.authenticated)) {
          loseAuthorization();
          return;
        }
        if (connectImmediately) connect();
        else scheduleRetry(connect);
      }).catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (active) {
          setConnection("disconnected");
          scheduleRetry(() => validateSession(true));
        }
      }).finally(() => {
        checkingSession = false;
        sessionController = undefined;
      });
    };

    function connect() {
      if (!active) return;
      setConnection("connecting");
      const nextSource = new EventSource("/api/system/network-events/stream");
      source = nextSource;
      nextSource.onopen = () => {
        if (!active || source !== nextSource) return;
        retryIndex = 0;
        setConnection("live");
      };
      nextSource.addEventListener("network-events", (message) => {
        if (!active || source !== nextSource) return;
        const snapshot = parseSnapshot((message as MessageEvent).data);
        if (snapshot === undefined) {
          nextSource.close();
          source = undefined;
          setConnection("disconnected");
          return;
        }
        receivedStreamSnapshot.current = true;
        setEvents(newestFirst(snapshot));
        setLoaded(true);
        setConnection("live");
      });
      nextSource.onerror = () => {
        if (!active || source !== nextSource || checkingSession) return;
        nextSource.close();
        source = undefined;
        setConnection("disconnected");
        validateSession(false);
      };
    }

    connect();
    return () => {
      unregisterCleanup();
      close();
    };
  }, [loseAuthorization]);

  return { connection, events, loaded };
}

function isSessionStatus(value: unknown): value is SessionStatus {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.authenticationEnabled === "boolean"
    && typeof candidate.authenticated === "boolean";
}

function parseSnapshot(value: unknown): NetworkEvent[] | undefined {
  if (typeof value !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || !parsed.every(isNetworkEvent)) return undefined;
  return parsed;
}

function isNetworkEvent(value: unknown): value is NetworkEvent {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.occurredAt === "string"
    && !Number.isNaN(Date.parse(candidate.occurredAt))
    && typeof candidate.client === "string"
    && typeof candidate.description === "string"
    && typeof candidate.method === "string"
    && typeof candidate.path === "string"
    && typeof candidate.status === "number"
    && Number.isInteger(candidate.status);
}

function newestFirst(events: NetworkEvent[]): NetworkEvent[] {
  return [...events].sort((left, right) => Date.parse(right.occurredAt) - Date.parse(left.occurredAt));
}
