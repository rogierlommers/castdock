import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ShowNotes } from "./ShowNotes";

describe("ShowNotes", () => {
  it("removes active content, unsafe links, event handlers, and publisher images", () => {
    const { container } = render(<ShowNotes
      html={'<p onclick="bad()">Text <a href="javascript:bad()">bad</a> <a href="https://example.com">safe</a></p><script>bad()</script><img src="https://example.com/tracker.png">'}
      fallback="Fallback"
    />);

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[onclick]")).toBeNull();
    expect(screen.getByRole("link", { name: "safe" })).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("bad")).not.toHaveAttribute("href");
  });

  it("renders an honest empty state", () => {
    render(<ShowNotes fallback="" />);
    expect(screen.getByText("No show notes available.")).toBeInTheDocument();
  });
});
