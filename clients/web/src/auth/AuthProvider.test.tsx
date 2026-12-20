import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiRequest } from "../api/client";
import {
  AuthProvider,
  registerAuthCleanup,
  useAuth,
} from "./AuthProvider";
import { SignInPage } from "../features/auth/SignInPage";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function ProtectedContent() {
  const { signIn, signOut } = useAuth();
  const queryClient = useQueryClient();

  return (
    <div>
      <p>Protected content</p>
      <button onClick={() => queryClient.setQueryData(["protected"], "private value")}>Seed query</button>
      <button onClick={() => void apiRequest("/api/home").catch(() => undefined)}>Protected request</button>
      <button onClick={() => void signIn("listener", "correct-password")}>Reauthenticate</button>
      <button onClick={() => void signOut()}>Sign out</button>
    </div>
  );
}

function TestBoundary({ children = <ProtectedContent /> }: { children?: ReactNode }) {
  return (
    <AuthProvider
      loadingFallback={<p role="status">Checking session…</p>}
      signedOutFallback={<SignInPage />}
    >
      {children}
    </AuthProvider>
  );
}

function renderAuth(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <TestBoundary />
      </QueryClientProvider>,
    ),
  };
}

describe("AuthProvider", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    { authenticationEnabled: false, authenticated: true },
    { authenticationEnabled: true, authenticated: true },
  ])("enters the app for session status %#", async (session) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(session)));

    renderAuth();

    expect(await screen.findByText("Protected content")).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Sign in" })).not.toBeInTheDocument();
  });

  it("shows startup loading and an actionable network failure", async () => {
    let rejectRequest: ((reason: Error) => void) | undefined;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => new Promise((_, reject) => {
      rejectRequest = reject;
    })));

    renderAuth();
    expect(screen.getByRole("status")).toHaveTextContent("Checking session");

    rejectRequest?.(new Error("offline"));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t check your session");
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("tells the listener to wait when sign-in attempts are being limited", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: true, authenticated: false }))
      .mockResolvedValueOnce(new Response("too many login attempts; try again later", { status: 429, headers: { "Retry-After": "6" } })));
    renderAuth();
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText("Username"), "listener");
    await user.type(screen.getByLabelText("Password"), "top-secret");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Too many sign-in attempts");
  });

  it("keeps invalid credentials only in controlled inputs and clears them after submission", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: true, authenticated: false }))
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "unauthorized", message: "Invalid username or password." } }, 401),
      );
    vi.stubGlobal("fetch", fetchMock);
    const localStorageSpy = vi.spyOn(Storage.prototype, "setItem");
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { queryClient } = renderAuth();
    const user = userEvent.setup();

    const username = await screen.findByLabelText("Username");
    const password = screen.getByLabelText("Password");
    await user.type(username, "listener");
    await user.type(password, "top-secret");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid username or password");
    expect(username).toHaveValue("");
    expect(password).toHaveValue("");
    expect(localStorageSpy).not.toHaveBeenCalled();
    expect(consoleSpy).not.toHaveBeenCalled();
    expect(window.location.href).not.toContain("listener");
    expect(window.location.href).not.toContain("top-secret");
    expect(JSON.stringify(queryClient.getQueryCache().getAll())).not.toContain("top-secret");
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/session",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ username: "listener", password: "top-secret" }),
      }),
    );
  });

  it("enters the app after a successful sign-in and clears the submitted fields", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: true, authenticated: false }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    renderAuth();
    const user = userEvent.setup();
    const username = await screen.findByLabelText("Username");
    const password = screen.getByLabelText("Password");

    await user.type(username, "listener");
    await user.type(password, "correct-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Protected content")).toBeInTheDocument();
    expect(username).toHaveValue("");
    expect(password).toHaveValue("");
  });

  it("revalidates a current 401 before clearing protected state", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: true, authenticated: true }))
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "unauthorized", message: "Sign in required." } }, 401),
      )
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: true, authenticated: false }));
    vi.stubGlobal("fetch", fetchMock);
    const cleanup = vi.fn();
    const unregister = registerAuthCleanup(cleanup);
    const { queryClient } = renderAuth();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Seed query" }));
    expect(queryClient.getQueryData(["protected"])).toBe("private value");
    await user.click(screen.getByRole("button", { name: "Protected request" }));

    expect(await screen.findByRole("form", { name: "Sign in" })).toBeInTheDocument();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    unregister();
  });

  it("fails closed when 401 revalidation returns invalid boolean fields", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: true, authenticated: true }))
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "unauthorized", message: "Sign in required." } }, 401),
      )
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: "true", authenticated: false })));
    renderAuth();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Protected request" }));

    expect(await screen.findByRole("form", { name: "Sign in" })).toBeInTheDocument();
  });

  it("ignores an old invalid revalidation after a newer successful sign-in", async () => {
    let resolveRevalidation: ((response: Response) => void) | undefined;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: true, authenticated: true }))
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "unauthorized", message: "Sign in required." } }, 401),
      )
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRevalidation = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    renderAuth();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Protected request" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await user.click(screen.getByRole("button", { name: "Reauthenticate" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    resolveRevalidation?.(jsonResponse({ authenticationEnabled: true, authenticated: false }));

    await waitFor(() => expect(screen.getByText("Protected content")).toBeInTheDocument());
    expect(screen.queryByRole("form", { name: "Sign in" })).not.toBeInTheDocument();
  });

  it("deletes the session, clears protected state, and returns to sign in", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: true, authenticated: true }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const { queryClient } = renderAuth();
    queryClient.setQueryData(["protected"], "private value");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("form", { name: "Sign in" })).toBeInTheDocument();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/session",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("clears protected state even when deleting the server session fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: true, authenticated: true }))
      .mockRejectedValueOnce(new Error("connection lost"));
    vi.stubGlobal("fetch", fetchMock);
    const cleanup = vi.fn();
    const unregister = registerAuthCleanup(cleanup);
    const { queryClient } = renderAuth();
    queryClient.setQueryData(["protected"], "private value");
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("form", { name: "Sign in" })).toBeInTheDocument();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(cleanup).toHaveBeenCalledOnce();
    unregister();
  });

  it("can retry a failed startup session check", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(jsonResponse({ authenticationEnabled: false, authenticated: true })),
    );
    renderAuth();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => expect(screen.getByText("Protected content")).toBeInTheDocument());
  });
});
