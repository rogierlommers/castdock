import { describe, expect, it } from "vitest";

import {
  type Chapter,
  currentChapterIndex,
  listedChapters,
  nextChapterStart,
  previousChapterStart,
  safeChapterLink,
} from "./chapters";

const chapters: Chapter[] = [
  { startSeconds: 10, title: "Intro", hidden: false },
  { startSeconds: 100, title: "Interview", hidden: false },
  { startSeconds: 300, title: "Outro", hidden: false },
];

describe("chapter navigation", () => {
  it("lists only table-of-contents chapters", () => {
    expect(listedChapters({ status: "fetched", chapters: [...chapters, { startSeconds: 200, title: "Ad", hidden: true }] })).toEqual(chapters);
    expect(listedChapters(undefined)).toEqual([]);
  });

  it("finds the current chapter, counting a start just ahead as reached", () => {
    expect(currentChapterIndex(chapters, 5)).toBe(-1);
    expect(currentChapterIndex(chapters, 10)).toBe(0);
    expect(currentChapterIndex(chapters, 99.6)).toBe(1);
    expect(currentChapterIndex(chapters, 1_000)).toBe(2);
    expect(currentChapterIndex([], 50)).toBe(-1);
  });

  it("restarts the current chapter after a few seconds, otherwise goes back one", () => {
    expect(previousChapterStart(chapters, 150)).toBe(100);
    expect(previousChapterStart(chapters, 102)).toBe(10);
    expect(previousChapterStart(chapters, 11)).toBe(10);
    expect(previousChapterStart(chapters, 5)).toBe(0);
    expect(previousChapterStart([], 5)).toBeUndefined();
  });

  it("finds the next chapter until the last one", () => {
    expect(nextChapterStart(chapters, 0)).toBe(10);
    expect(nextChapterStart(chapters, 150)).toBe(300);
    expect(nextChapterStart(chapters, 350)).toBeUndefined();
  });

  it("only renders http(s) links", () => {
    expect(safeChapterLink("https://atp.fm/gift")).toBe("https://atp.fm/gift");
    expect(safeChapterLink("javascript:alert(1)")).toBeUndefined();
    expect(safeChapterLink("not a url")).toBeUndefined();
    expect(safeChapterLink(undefined)).toBeUndefined();
  });
});
