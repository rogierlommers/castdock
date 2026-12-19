import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { Episode } from "../player/PlayerProvider";
import { EpisodeRow } from "./EpisodeRow";

const episode = (imageUrl?: string): Episode => ({
  id: 1,
  feedId: 2,
  podcastTitle: "Row Show",
  title: "Row episode",
  description: "Plain notes",
  descriptionHtml: "<p>Safe notes</p>",
  publishedAt: "2026-11-18T12:00:00Z",
  durationSeconds: 600,
  enclosureUrl: "https://media.example/1.mp3",
  enclosureType: "audio/mpeg",
  state: "inbox",
  positionSeconds: 0,
  completed: false,
  imageUrl,
} as Episode);

describe("EpisodeRow", () => {
  it("opens the artwork full screen from the show notes and closes it with a click or Escape", async () => {
    const withArtwork = episode("https://media.example/art.jpg");
    render(<EpisodeRow actions={[]} episode={withArtwork} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Row episode, show actions" }));
    expect(screen.queryByRole("button", { name: "Show artwork full screen" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show notes" }));

    const artworkButton = screen.getByRole("button", { name: "Show artwork full screen" });
    await user.click(artworkButton);
    const viewer = screen.getByRole("dialog", { name: "Artwork for Row episode" });
    expect(within(viewer).getByRole("img", { name: "Artwork for Row episode" })).toHaveAttribute("src", withArtwork.imageUrl);
    expect(within(viewer).getByRole("button", { name: "Close artwork" })).toHaveFocus();
    await user.tab();
    expect(within(viewer).getByRole("button", { name: "Close artwork" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: /^Artwork for/ })).not.toBeInTheDocument();
    await waitFor(() => expect(artworkButton).toHaveFocus());
    expect(screen.getByText("Safe notes")).toBeInTheDocument();

    await user.click(artworkButton);
    await user.click(screen.getByRole("img", { name: "Artwork for Row episode" }));
    expect(screen.queryByRole("dialog", { name: /^Artwork for/ })).not.toBeInTheDocument();
  });

  it("shows no artwork button in the show notes when the episode has no artwork", async () => {
    render(<EpisodeRow actions={[]} episode={episode()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Row episode, show actions" }));
    await user.click(screen.getByRole("button", { name: "Show notes" }));
    expect(screen.getByText("Safe notes")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show artwork full screen" })).not.toBeInTheDocument();
  });
});
