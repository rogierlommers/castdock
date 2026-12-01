import { describe, expect, it } from "vitest";

import {
  formatBytes,
  formatDate,
  formatDuration,
  formatPlayTimeLeft,
  formatRelativeTime,
} from "./formatters";

describe("formatDate", () => {
  it("formats valid dates with explicit locale and timezone", () => {
    expect(formatDate("2026-11-20T23:30:00Z", "en-US", "UTC")).toBe("Nov 20, 2026");
  });

  it.each([undefined, "", "not-a-date"])("handles unknown date %j", (value) => {
    expect(formatDate(value)).toBe("Unknown date");
  });
});

describe("formatRelativeTime", () => {
  const now = new Date("2026-11-20T12:00:00Z");

  it("formats recent and older past timestamps", () => {
    expect(formatRelativeTime("2026-11-20T11:59:45Z", now, "en")).toBe("15 seconds ago");
    expect(formatRelativeTime("2026-11-20T11:00:00Z", now, "en")).toBe("1 hour ago");
    expect(formatRelativeTime("2026-11-17T12:00:00Z", now, "en")).toBe("3 days ago");
  });

  it("returns an honest fallback for missing or invalid timestamps", () => {
    expect(formatRelativeTime(undefined, now, "en")).toBe("Unknown time");
    expect(formatRelativeTime("not-a-date", now, "en")).toBe("Unknown time");
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0:00"],
    [59, "0:59"],
    [60, "1:00"],
    [3_661, "1:01:01"],
  ])("formats %s seconds", (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });

  it.each([undefined, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "handles unknown duration %s",
    (value) => {
      expect(formatDuration(value)).toBe("Unknown duration");
    },
  );
});

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1_023, "1,023 B"],
    [1_024, "1 KB"],
    [1_536, "1.5 KB"],
    [1_048_576, "1 MB"],
  ])("formats %s bytes", (bytes, expected) => {
    expect(formatBytes(bytes, "en-US")).toBe(expected);
  });

  it.each([undefined, -1, Number.NaN])("handles unknown byte count %s", (value) => {
    expect(formatBytes(value)).toBe("Unknown size");
  });
});

describe("formatPlayTimeLeft", () => {
  it("accounts for playback rate and rounds up partial seconds", () => {
    expect(formatPlayTimeLeft(121, 60, 2)).toBe("0:31");
  });

  it("clamps progress at the episode duration", () => {
    expect(formatPlayTimeLeft(60, 90, 1)).toBe("0:00");
  });

  it.each([
    [undefined, 0, 1],
    [0, 0, 1],
    [60, Number.NaN, 1],
    [60, 0, 0],
  ])("returns null for invalid values", (duration, position, rate) => {
    expect(formatPlayTimeLeft(duration, position, rate)).toBeNull();
  });
});
