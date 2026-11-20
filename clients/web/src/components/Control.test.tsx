import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { IconButton } from "./Control";

describe("IconButton", () => {
  it("exposes its accessible name and activates from the keyboard", async () => {
    const onClick = vi.fn();
    render(
      <IconButton label="Play" onClick={onClick}>
        <span aria-hidden="true">▶</span>
      </IconButton>,
    );

    const button = screen.getByRole("button", { name: "Play" });
    button.focus();
    await userEvent.keyboard("{Enter}");

    expect(button).toHaveFocus();
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("keeps disabled controls named and inoperable", async () => {
    const onClick = vi.fn();
    render(
      <IconButton label="Move up" disabled onClick={onClick}>
        ↑
      </IconButton>,
    );

    const button = screen.getByRole("button", { name: "Move up" });
    await userEvent.click(button);

    expect(button).toBeDisabled();
    expect(onClick).not.toHaveBeenCalled();
  });
});
