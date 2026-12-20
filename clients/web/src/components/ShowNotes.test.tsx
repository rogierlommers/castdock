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

  it("keeps text formatting and drops everything that loads or plays by itself", () => {
    const { container } = render(<ShowNotes
      html={[
        '<h2 id="top" class="notes-backdrop">Links</h2>',
        '<ul><li><strong>Bold</strong> and <em>emphasis</em></li></ul>',
        '<blockquote>Quoted</blockquote><pre><code>code</code></pre>',
        '<audio autoplay src="https://example.com/ad.mp3"></audio>',
        '<video poster="https://example.com/p.png" src="https://example.com/v.mp4" autoplay></video>',
        '<svg><image href="https://example.com/t.svg"></image></svg>',
        '<picture><source srcset="https://example.com/t.png"></picture>',
        '<table background="https://example.com/t.png"><tr><td colspan="2" style="color:red" data-x="1">Cell</td></tr></table>',
      ].join("")}
      fallback="Fallback"
    />);

    for (const selector of ["audio", "video", "svg", "image", "picture", "source", "[background]", "[style]", "[class]", "[id]", "[data-x]", "[src]", "[srcset]", "[poster]"]) {
      expect(container.querySelector(`.show-notes ${selector}`), selector).toBeNull();
    }
    expect(screen.getByRole("heading", { name: "Links" })).toBeInTheDocument();
    expect(container.querySelector("strong")).toHaveTextContent("Bold");
    expect(container.querySelector("blockquote")).toHaveTextContent("Quoted");
    expect(container.querySelector("pre code")).toHaveTextContent("code");
    expect(container.querySelector("td")).toHaveAttribute("colspan", "2");
  });

  it("renders an honest empty state", () => {
    render(<ShowNotes fallback="" />);
    expect(screen.getByText("No show notes available.")).toBeInTheDocument();
  });
});
