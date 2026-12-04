import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PlayerProvider } from "../player/PlayerProvider";
import { RefreshStatus } from "./RefreshStatus";

function renderStatus() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rendered = render(<QueryClientProvider client={client}><PlayerProvider><RefreshStatus /></PlayerProvider></QueryClientProvider>);
  return { client, ...rendered };
}

const home = () => Response.json({ inbox: [], upNext: [] });

describe("library refresh status", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("waits for a successful response and shows its local date/time without extra requests", async () => {
    let resolve!: (response: Response) => void;
    const fetchMock = vi.fn().mockReturnValue(new Promise<Response>((done) => { resolve = done; }));
    vi.stubGlobal("fetch", fetchMock);
    const now = new Date("2026-12-04T10:20:30Z");
    vi.spyOn(Date, "now").mockReturnValue(now.getTime());
    renderStatus();

    expect(screen.getByText("Not refreshed yet")).toBeInTheDocument();
    expect(document.querySelector("time")).toBeNull();
    await act(async () => resolve(home()));

    const status = screen.getByRole("contentinfo", { name: "Library refresh status" });
    await waitFor(() => expect(within(status).getByText("Last refreshed:")).toBeInTheDocument());
    expect(status.querySelector("time")).toHaveAttribute("datetime", now.toISOString());
    expect(status.querySelector("time")).toHaveTextContent(now.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/home", expect.objectContaining({ cache: "no-store" }));
  });

  it("shows a failed first refresh without inventing a success time", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Offline")));
    const { client } = renderStatus();

    expect(await screen.findByRole("status")).toHaveTextContent("Last refresh failed. Check your connection.");
    expect(client.getQueryState(["home"])?.dataUpdatedAt).toBe(0);
    expect(document.querySelector("time")).toBeNull();
  });

  it("preserves the successful timestamp through failure and cancellation, and advances it on recovery", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(home());
    vi.stubGlobal("fetch", fetchMock);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-04T10:00:00Z"));
    const { client } = renderStatus();
    await screen.findByText("Last refreshed:");
    const lastSuccess = client.getQueryState(["home"])!.dataUpdatedAt;

    clock.mockReturnValue(lastSuccess + 60_000);
    fetchMock.mockRejectedValueOnce(new TypeError("Offline"));
    await act(async () => { await client.refetchQueries({ queryKey: ["home"] }); });
    expect(await screen.findByRole("status")).toHaveTextContent("Last refresh failed");
    expect(client.getQueryState(["home"])?.dataUpdatedAt).toBe(lastSuccess);

    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => undefined));
    await act(async () => {
      void client.refetchQueries({ queryKey: ["home"] });
      await client.cancelQueries({ queryKey: ["home"] });
    });
    expect(client.getQueryState(["home"])?.dataUpdatedAt).toBe(lastSuccess);

    fetchMock.mockResolvedValueOnce(home());
    await act(async () => { await client.refetchQueries({ queryKey: ["home"] }); });
    await waitFor(() => expect(document.querySelector("time")).toHaveAttribute("datetime", new Date(lastSuccess + 60_000).toISOString()));
    expect(screen.queryByRole("status")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
