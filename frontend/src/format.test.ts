import { expect, test } from "vitest";
import { blocksOf, count, gap, readRoute, toDate } from "./format";

test("dates from Git and from SQLite both parse, SQLite's as UTC", () => {
  expect(toDate("2026-03-11T10:00:00+01:00").toISOString()).toBe("2026-03-11T09:00:00.000Z");
  expect(toDate("2026-03-11 10:00:00").toISOString()).toBe("2026-03-11T10:00:00.000Z");
});

test("counts are pluralised", () => {
  expect(count(1, "commit")).toBe("1 commit");
  expect(count(0, "commit")).toBe("0 commits");
});

test("the time between two commits is put in words", () => {
  expect(gap("2026-03-11T10:00:00Z", "2026-03-11T18:00:00Z")).toBe("the same day");
  expect(gap("2026-03-01T10:00:00Z", "2026-03-04T10:00:00Z")).toBe("3 days later");
  expect(gap("2026-03-01T10:00:00Z", "2026-03-22T10:00:00Z")).toBe("3 weeks later");
  expect(gap("2025-12-09T10:00:00Z", "2026-12-10T10:00:00Z")).toBe("12 months later");
  expect(gap("2023-01-01T10:00:00Z", "2026-01-01T10:00:00Z")).toBe("3 years later");
});

test("the address bar gives the repository and tab", () => {
  expect(readRoute("#/2/history")).toEqual({ repoId: 2, tab: "history" });
  expect(readRoute("#/7")).toEqual({ repoId: 7, tab: "ask" });
  expect(readRoute("")).toEqual({ repoId: null, tab: "ask" });
});

test("an answer splits into paragraphs, list items and code", () => {
  expect(blocksOf("## Why\n\nBecause [abc1234].\n- one\n* two\n```py\nx = 1\n\ny = 2\n```\nEnd")).toEqual([
    { kind: "p", text: "Why" },
    { kind: "p", text: "Because [abc1234]." },
    { kind: "li", text: "one" },
    { kind: "li", text: "two" },
    { kind: "pre", text: "x = 1\n\ny = 2" },
    { kind: "p", text: "End" },
  ]);
  expect(blocksOf("```\nnever closed")).toEqual([{ kind: "pre", text: "never closed" }]);
});
