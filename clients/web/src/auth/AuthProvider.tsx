import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
    setState("signed-out");
  }, [clearProtectedState]);

  const checkSession = useCallback(async (signal?: AbortSignal) => {
    setState("checking");
    try {
      const session = await apiRequest<SessionStatus>("/api/session", { signal });
      if (
        typeof session.authenticationEnabled !== "boolean" ||
        typeof session.authenticated !== "boolean"
      ) {
        throw new Error("The session response is invalid.");
      }
      setState(!session.authenticationEnabled || session.authenticated ? "authenticated" : "signed-out");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      setState("error");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void checkSession(controller.signal);
    return () => controller.abort();
  }, [checkSession]);

  useEffect(() => onUnauthorized(loseAuthorization), [loseAuthorization]);

  const signIn = useCallback(async (username: string, password: string) => {
    await apiRequest<void>("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    setState("authenticated");
  }, []);

  const signOut = useCallback(async () => {
    await apiRequest<void>("/api/session", { method: "DELETE" });
    loseAuthorization();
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

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (value === null) {
    throw new Error("useAuth must be used within AuthProvider.");
  }
  return value;
}
