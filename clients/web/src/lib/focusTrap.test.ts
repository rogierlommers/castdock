import { afterEach, describe, expect, it } from "vitest";

import { trapTabKey } from "./focusTrap";

function dialogWith(html: string) {
  document.body.innerHTML = `<button id="behind">Behind</button><div id="dialog">${html}</div>`;
  return document.getElementById("dialog")!;
}

function tab(dialog: HTMLElement, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true });
  trapTabKey(event, dialog);
  return event;
}

describe("trapTabKey", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("wraps between the first and last control", () => {
    const dialog = dialogWith('<button id="first">First</button><a href="https://example.com" id="last">Last</a>');
    document.getElementById("last")!.focus();
    expect(tab(dialog).defaultPrevented).toBe(true);
    expect(document.getElementById("first")).toHaveFocus();
    expect(tab(dialog, true).defaultPrevented).toBe(true);
    expect(document.getElementById("last")).toHaveFocus();
  });

  it("leaves Tab alone between controls inside the dialog", () => {
    const dialog = dialogWith('<button id="first">First</button><button>Middle</button><button>Last</button>');
    document.getElementById("first")!.focus();
    expect(tab(dialog).defaultPrevented).toBe(false);
  });

  it("brings focus back in when it sits behind the dialog", () => {
    const dialog = dialogWith('<button id="first">First</button><button id="last">Last</button>');
    document.getElementById("behind")!.focus();
    tab(dialog);
    expect(document.getElementById("first")).toHaveFocus();
    (document.activeElement as HTMLElement).blur();
    tab(dialog, true);
    expect(document.getElementById("last")).toHaveFocus();
  });

  it("does not treat a disabled control as the last stop", () => {
    const dialog = dialogWith('<button id="first">First</button><button id="enabled">Enabled</button><button disabled>Pending</button>');
    document.getElementById("enabled")!.focus();
    expect(tab(dialog).defaultPrevented).toBe(true);
    expect(document.getElementById("first")).toHaveFocus();
  });

  it("holds focus when the dialog has nothing to focus", () => {
    const dialog = dialogWith("<p>Nothing here</p>");
    expect(tab(dialog).defaultPrevented).toBe(true);
  });
});
