import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useNavigate, MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../auth/AuthProvider";
import { SignInPage } from "../features/auth/SignInPage";
import { App } from "./App";

const destinations = ["Listen", "Library", "Play History", "Discover", "System"];

function BackControl() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Test browser Back</button>;
}

function renderApp(initialEntries = ["/"]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        <AuthProvider
          loadingFallback={<p role="status">Checking session…</p>}
          signedOutFallback={<SignInPage />}
        >
          <BackControl />
          <App />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("adaptive application shell", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    // jsdom keeps the title between tests; a stale one must not satisfy a title assertion.
    document.title = "";
  });

  it("exposes equivalent desktop and mobile primary navigation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ authenticationEnabled: false, authenticated: true }))),
    );
    renderApp();

    const desktop = await screen.findByRole("navigation", { name: "Sidebar" });
    const mobile = screen.getByRole("navigation", { name: "Tabs" });
    expect(within(desktop).getAllByRole("link").map((link) => link.textContent)).toEqual(destinations);
    expect(within(mobile).getAllByRole("link").map((link) => link.textContent)).toEqual(destinations);
  });

  it("provides a skip link that moves focus to the named main landmark", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ authenticationEnabled: false, authenticated: true }))),
    );
    renderApp();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("link", { name: "Skip to content" }));

    const main = screen.getByRole("main", { name: "Listen" });
    expect(main).toHaveFocus();
  });

  it("updates the title and focuses route headings after link navigation and Back", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ authenticationEnabled: false, authenticated: true }))),
    );
    renderApp();
    const user = userEvent.setup();
    const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });

    await user.click(within(sidebar).getByRole("link", { name: "Library" }));
    const libraryHeading = screen.getByRole("heading", { level: 1, name: "Library" });
    expect(document.title).toBe("Library — CastDock");
    expect(libraryHeading).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Test browser Back" }));
    const listenHeading = screen.getByRole("heading", { level: 1, name: "Listen" });
    expect(document.title).toBe("Listen — CastDock");
    expect(listenHeading).toHaveFocus();
  });

  it("does not steal focus when the authenticated shell first loads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ authenticationEnabled: false, authenticated: true }))),
    );
    renderApp();

    const heading = await screen.findByRole("heading", { level: 1, name: "Listen" });
    expect(heading).not.toHaveFocus();
  });

  it("renders an accessible not-found state for an unknown route", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ authenticationEnabled: false, authenticated: true }))),
    );
    renderApp(["/missing"]);

    expect(await screen.findByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Return to Listen" })).toHaveAttribute("href", "/");
    // The shell sets the title in an effect, which React may run a task after the
    // heading is in the document: unlike a click, this first render is not flushed.
    await waitFor(() => expect(document.title).toBe("Page not found — CastDock"));
  });

  it("keeps refresh status across routes without a loaded episode and removes it on sign-out", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      if (options?.method === "DELETE") return new Response(null, { status: 204 });
      if (String(input) === "/api/session") return Response.json({ authenticationEnabled: false, authenticated: true });
      if (String(input) === "/api/home") return Response.json({ inbox: [], upNext: [] });
      return Response.json({ items: [] });
    }));
    renderApp();
    const user = userEvent.setup();
    const footer = await screen.findByRole("contentinfo", { name: "Library refresh status" });
    await within(footer).findByText("Last refreshed:");
    const timestamp = footer.querySelector("time")?.dateTime;
    expect(screen.queryByRole("region", { name: "Now playing" })).toBeNull();

    const sidebar = screen.getByRole("navigation", { name: "Sidebar" });
    await user.click(within(sidebar).getByRole("link", { name: "Library" }));
    expect(screen.getByRole("contentinfo", { name: "Library refresh status" })).toBe(footer);
    expect(footer.querySelector("time")?.dateTime).toBe(timestamp);

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("contentinfo", { name: "Library refresh status" })).toBeNull();
  });
});
