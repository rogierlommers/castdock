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
    // Escape closed only the artwork; the show notes overlay stays open behind it.
    expect(screen.getByRole("dialog", { name: "Show notes for Row episode" })).toBeInTheDocument();
    expect(screen.getByText("Safe notes")).toBeInTheDocument();

    await user.click(artworkButton);
    await user.click(screen.getByRole("img", { name: "Artwork for Row episode" }));
    expect(screen.queryByRole("dialog", { name: /^Artwork for/ })).not.toBeInTheDocument();
  });

  it("opens the show notes in an overlay that traps focus and closes with Escape, the close button or the backdrop", async () => {
    const withLink = { ...episode("https://media.example/art.jpg"), descriptionHtml: '<p>Safe notes <a href="https://example.com/more">More</a></p>' } as Episode;
    render(<EpisodeRow actions={[]} episode={withLink} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Row episode, show actions" }));
    const notes = screen.getByRole("button", { name: "Show notes" });
    expect(notes).toHaveAttribute("aria-haspopup", "dialog");
    expect(notes).not.toHaveAttribute("aria-expanded");
    await user.click(notes);

    const dialog = screen.getByRole("dialog", { name: "Show notes for Row episode" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByRole("heading", { name: "Row episode" })).toBeInTheDocument();
    expect(within(dialog).getByText("Row Show")).toBeInTheDocument();
    const close = within(dialog).getByRole("button", { name: "Close show notes" });
    expect(close).toHaveFocus();
    // Tab moves through the artwork, close button and the notes' links, and wraps inside the overlay.
    const link = within(dialog).getByRole("link", { name: "More" });
    await user.tab();
    expect(link).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole("button", { name: "Show artwork full screen" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(link).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(notes).toHaveFocus());

    await user.click(notes);
    await user.click(screen.getByText("Safe notes"));
    expect(screen.getByRole("dialog", { name: "Show notes for Row episode" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close show notes" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(notes);
    await user.click(document.querySelector(".notes-backdrop")!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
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
