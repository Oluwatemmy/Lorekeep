/** Dates, counts and the address bar: the small pure pieces of the interface. */

export type Tab = "ask" | "history";

/** Git gives ISO dates with a zone; SQLite gives "YYYY-MM-DD HH:MM:SS" in UTC. */
export function toDate(value: string): Date {
  return new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
}

export function day(value: string | null): string {
  return value ? toDate(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
}

export function dayShort(value: string): string {
  return toDate(value).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function month(value: string): string {
  return toDate(value).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

export function count(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}

/** How long after `earlier` the `later` commit was made, in words: "3 weeks later". */
export function gap(earlier: string, later: string): string {
  const days = Math.round((toDate(later).getTime() - toDate(earlier).getTime()) / 86_400_000);
  if (days < 1) return "the same day";
  if (days < 14) return `${count(days, "day")} later`;
  if (days < 60) return `${count(Math.round(days / 7), "week")} later`;
  if (days < 730) return `${count(Math.round(days / 30.4), "month")} later`;
  return `${count(Math.round(days / 365), "year")} later`;
}

/** The address bar remembers the open repository and tab: #/2/history */
export function readRoute(hash: string = window.location.hash): { repoId: number | null; tab: Tab } {
  const match = /^#\/(\d+)(?:\/(ask|history))?/.exec(hash);
  return { repoId: match ? Number(match[1]) : null, tab: match?.[2] === "history" ? "history" : "ask" };
}

export type Block = { kind: "p" | "li" | "pre"; text: string };

/** Split an answer into paragraphs, list items and fenced code, the only shapes the agent is asked to write. */
export function blocksOf(answer: string): Block[] {
  const blocks: Block[] = [];
  let code: string[] | null = null;
  for (const raw of answer.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      if (code) blocks.push({ kind: "pre", text: code.join("\n") });
      code = code ? null : [];
    } else if (code) code.push(raw);
    else if (/^[-*] /.test(line)) blocks.push({ kind: "li", text: line.slice(2) });
    else if (line) blocks.push({ kind: "p", text: line.replace(/^#+\s*/, "") });
  }
  if (code) blocks.push({ kind: "pre", text: code.join("\n") });
  return blocks;
}
