import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { apiRequest, onUnauthorized } from "../api/client";
import type { components } from "../api/generated";
import { Button } from "../components/Control";

type SessionStatus = components["schemas"]["SessionStatus"];
type AuthCleanup = () => void;

const authCleanupHandlers = new Set<AuthCleanup>();

export function registerAuthCleanup(cleanup: AuthCleanup): () => void {
  authCleanupHandlers.add(cleanup);
  return () => authCleanupHandlers.delete(cleanup);
}

interface AuthContextValue {
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  loseAuthorization: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

type AuthState = "checking" | "authenticated" | "signed-out" | "error";

interface AuthProviderProps {
  children: ReactNode;
  loadingFallback: ReactNode;
  signedOutFallback: ReactNode;
}

export function AuthProvider({
  children,
  loadingFallback,
  signedOutFallback,
}: AuthProviderProps) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<AuthState>("checking");
  const stateRef = useRef<AuthState>("checking");
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const unauthorizedValidationRef = useRef<Promise<void> | null>(null);

  const transitionTo = useCallback((nextState: AuthState) => {
    generationRef.current += 1;
    stateRef.current = nextState;
    if (mountedRef.current) setState(nextState);
  }, []);

  const clearProtectedState = useCallback(() => {
    for (const cleanup of authCleanupHandlers) {
      try {
        cleanup();
      } catch {
        // One integration must not prevent the remaining protected state from being cleared.
      }
    }
    void queryClient.cancelQueries();
    queryClient.clear();
  }, [queryClient]);

  const loseAuthorization = useCallback(() => {
    clearProtectedState();
    transitionTo("signed-out");
  }, [clearProtectedState, transitionTo]);

  const checkSession = useCallback(async (signal?: AbortSignal) => {
    transitionTo("checking");
    const generation = generationRef.current;
    try {
      const session = await apiRequest<SessionStatus>("/api/session", { signal });
      if (!isSessionStatus(session)) {
        throw new Error("The session response is invalid.");
      }
      if (generation !== generationRef.current) return;
      transitionTo(!session.authenticationEnabled || session.authenticated ? "authenticated" : "signed-out");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      if (generation === generationRef.current) transitionTo("error");
    }
  }, [transitionTo]);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    void checkSession(controller.signal);
    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, [checkSession]);

  const revalidateUnauthorized = useCallback(() => {
    if (stateRef.current !== "authenticated" || unauthorizedValidationRef.current !== null) return;
    const generation = generationRef.current;
    const validation = apiRequest<SessionStatus>("/api/session")
      .then((session) => {
        if (generation !== generationRef.current || !mountedRef.current) return;
        if (!isSessionStatus(session) || (session.authenticationEnabled && !session.authenticated)) {
          loseAuthorization();
        }
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (generation === generationRef.current && mountedRef.current) loseAuthorization();
      })
      .finally(() => {
        if (unauthorizedValidationRef.current === validation) unauthorizedValidationRef.current = null;
      });
    unauthorizedValidationRef.current = validation;
  }, [loseAuthorization]);

  useEffect(() => onUnauthorized(revalidateUnauthorized), [revalidateUnauthorized]);

  const signIn = useCallback(async (username: string, password: string) => {
    generationRef.current += 1;
    const generation = generationRef.current;
    await apiRequest<void>("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (generation === generationRef.current) transitionTo("authenticated");
  }, [transitionTo]);

  const signOut = useCallback(async () => {
    loseAuthorization();
    try {
      await apiRequest<void>("/api/session", { method: "DELETE" });
    } catch {
      // Local sign-out is authoritative; server revocation remains best effort when offline.
    }
  }, [loseAuthorization]);

  const value = useMemo(() => ({ loseAuthorization, signIn, signOut }), [loseAuthorization, signIn, signOut]);

  return (
    <AuthContext.Provider value={value}>
      {state === "checking" && loadingFallback}
      {state === "error" && (
        <main className="centered-state" id="main-content">
          <section className="state-card" aria-labelledby="session-error-heading">
            <h1 id="session-error-heading">Connection problem</h1>
            <p role="alert">We couldn’t check your session. Check the connection and try again.</p>
            <Button type="button" onClick={() => void checkSession()}>
              Try again
            </Button>
          </section>
        </main>
      )}
      {state === "signed-out" && signedOutFallback}
      {state === "authenticated" && children}
    </AuthContext.Provider>
  );
}

function isSessionStatus(value: unknown): value is SessionStatus {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.authenticationEnabled === "boolean"
    && typeof candidate.authenticated === "boolean";
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (value === null) {
    throw new Error("useAuth must be used within AuthProvider.");
  }
  return value;
}
