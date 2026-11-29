import type { DayLogEntry } from "./practice-daylog";
import type { FillNote } from "./practice-trade";

/**
 * The A/B/C technique test: play the same day (same tape) once per technique, tag each run, and compare.
 */
export type Technique = "A" | "B" | "C";
export const TECHNIQUE_LIST: Technique[] = ["A", "B", "C"];
export const ABTEST_KEY = "snc-practice-abtest:v1";

export const TECHNIQUES: Record<Technique, { name: string; rule: string }> = {
  A: { name: "In and out fast", rule: "Take quick moves and get out fast. Every hold under a minute." },
  B: { name: "Wait 30s into candle #1", rule: "No entry before 9:30:30, 30 seconds into the first candle." },
  C: { name: "Enter in candle #3 and ride", rule: "No entry before candle #3 (9:32). Then hold and ride the move." },
};

const TICKS_PER_MINUTE = 480;

export function parseTechnique(raw: string | null): Technique | null {
  return raw === "A" || raw === "B" || raw === "C" ? raw : null;
}

/** Seconds since 9:30:00 for a fill (older fills without a tick count from the start of their minute). */
function secondsIn(fill: FillNote): number {
  return fill.minute * 60 + Math.floor(((fill.tick ?? 0) * 60) / TICKS_PER_MINUTE);
}

/** "9:30:30" for a number of seconds after 9:30:00. */
export function marketTime(seconds: number): string {
  const total = 9 * 3600 + 30 * 60 + Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h > 12 ? h - 12 : h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Each position from the first buy until it is fully sold, in seconds (still open at the end: until the last fill). */
export function holds(fills: FillNote[]): number[] {
  const out: number[] = [];
  const open: Record<string, { shares: number; since: number }> = {};
  for (const fill of fills) {
    const at = secondsIn(fill);
    const book = (open[fill.ticker] ??= { shares: 0, since: at });
    if (fill.side === "buy") {
      if (book.shares <= 0) book.since = at;
      book.shares += fill.shares;
    } else {
      book.shares -= fill.shares;
      if (book.shares <= 0) {
        book.shares = 0;
        out.push(at - book.since);
      }
    }
  }
  return out;
}

export type RunStats = {
  entries: number;
  firstEntry: number | null;
  avgHold: number | null;
  /** Did the run follow its technique's rule? null when there is nothing to judge (no trades). */
  followed: boolean | null;
};

export function runStats(technique: Technique | undefined, fills: FillNote[]): RunStats {
  const buys = fills.filter((fill) => fill.side === "buy");
  const firstEntry = buys.length ? secondsIn(buys[0]) : null;
  const held = holds(fills);
  const avgHold = held.length ? held.reduce((sum, value) => sum + value, 0) / held.length : null;
  let followed: boolean | null = null;
  if (firstEntry !== null) {
    if (technique === "A") followed = held.length > 0 && held.every((value) => value < 60);
    if (technique === "B") followed = firstEntry >= 30;
    if (technique === "C") followed = firstEntry >= 120;
  }
  return { entries: buys.length, firstEntry, avgHold, followed };
}

export function holdText(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return s ? `${m}m ${s}s` : `${m}m`;
}

/** The technique to try next on this date: the first one with no saved run yet, otherwise the one after `current`. */
export function nextTechnique(entries: DayLogEntry[], date: string, current: Technique): Technique {
  const done = new Set(entries.filter((entry) => entry.date === date && entry.technique).map((entry) => entry.technique));
  const order = [...TECHNIQUE_LIST.slice(TECHNIQUE_LIST.indexOf(current) + 1), ...TECHNIQUE_LIST.slice(0, TECHNIQUE_LIST.indexOf(current) + 1)];
  return order.find((technique) => !done.has(technique)) ?? order[0];
}

export type TechniqueTotals = { technique: Technique; runs: number; days: number; totalPct: number; avgPct: number; totalDollars: number; bestOfDay: number; followedRuns: number };

/** Every technique across every tested date: average result, and how many days it came out on top. */
export function techniqueTotals(entries: DayLogEntry[]): TechniqueTotals[] {
  const tagged = entries.filter((entry) => entry.technique);
  const byDate = new Map<string, DayLogEntry[]>();
  for (const entry of tagged) byDate.set(entry.date, [...(byDate.get(entry.date) ?? []), entry]);
  return TECHNIQUE_LIST.map((technique) => {
    const runs = tagged.filter((entry) => entry.technique === technique);
    let bestOfDay = 0;
    for (const list of byDate.values()) {
      // Only dates where at least two techniques were tried can have a winner.
      if (new Set(list.map((entry) => entry.technique)).size < 2) continue;
      const top = list.reduce((best, entry) => (entry.pct > best.pct ? entry : best));
      if (top.technique === technique) bestOfDay += 1;
    }
    const totalPct = runs.reduce((sum, entry) => sum + entry.pct, 0);
    return {
      technique,
      runs: runs.length,
      days: new Set(runs.map((entry) => entry.date)).size,
      totalPct,
      avgPct: runs.length ? totalPct / runs.length : 0,
      totalDollars: runs.reduce((sum, entry) => sum + entry.dollars, 0),
      bestOfDay,
      followedRuns: runs.filter((entry) => runStats(technique, entry.fills).followed).length,
    };
  });
}
