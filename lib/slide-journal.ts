/**
 * Slide game journal: per-day notes, a yes/no checklist of trading habits, and marks drawn on the chart that put a
 * % (and rough $) on what each habit cost or gained. Summed up for any set of days (a week, a month, all).
 */

/** In the order a trade happens. Kept to a few words so they can be ticked at a glance. */
export const CHECKS = [
  { id: "tf", label: "Checked 5m & 15m", short: "5m/15m", hint: "Looked at the 5-min and 15-min candles for the trend before getting in, not just the 1-min" },
  { id: "skip", label: "Skipped when unsure", short: "Skip", hint: "No trade when I wasn't confident in the setup" },
  { id: "wait", label: "Waited for setup", short: "Setup", hint: "Didn't jump in before it confirmed" },
  { id: "ride", label: "Let candle close", short: "Candle", hint: "Didn't react mid-candle or panic in & out" },
  { id: "stop", label: "Cut losers fast", short: "Cut", hint: "Stop set, out quickly when it reversed" },
  { id: "target", label: "Took target", short: "Target", hint: "Sold at the plan, not greedy" },
  { id: "patience", label: "No revenge", short: "Revenge", hint: "No forced trade after a loss" },
  { id: "next", label: "Kept going for next setup", short: "Next", hint: "Didn't quit early and leave money on the table; kept watching for a better pattern or opportunity" },
  { id: "limit", label: "Stopped at max daily loss", short: "Max loss", hint: "Quit trading for the day once my losses hit my max daily loss (Yes if I never hit it)" },
] as const;
export type CheckId = (typeof CHECKS)[number]["id"];
/** Older habits folded into the merged ones. */
const MERGED: Record<string, string> = { nopanic: "ride", reversal: "stop" };
const KNOWN = new Set<string>(CHECKS.map((c) => c.id));
export const checkLabel = (id: string) => CHECKS.find((c) => c.id === id)?.label ?? "Pick a cause";
export const checkShort = (id: string) => CHECKS.find((c) => c.id === id)?.short ?? "?";

/** A measured spot on the chart: from where you acted to where you should have, and whether it cost or gained. */
/**
 * `flip`: the result went against the answer: followed the habit and it still cost (e.g. a stop hit right before a
 * reversal), or broke it and got lucky.
 */
/** `same`: linked by hand to another mark as the same move. `solo`: never merged with an overlapping mark. */
export type JournalMark = { id: string; item: string; sym: "TQQQ" | "SQQQ"; t1: number; p1: number; t2: number; p2: number; effect: "cost" | "gain"; flip?: boolean; same?: string; solo?: boolean };
export type Journal = { notes: string; checks: Partial<Record<string, "yes" | "no">>; marks: JournalMark[] };
export const emptyJournal = (): Journal => ({ notes: "", checks: {}, marks: [] });

/**
 * Brings a journal saved with older habits up to the current ones: merged habits take a "no" if any of them was a
 * "no"; marks on merged habits move over; marks on removed habits wait for a new habit (item ""). A mark's sign
 * follows its habit's Yes / No.
 */
export function normalizeJournal(j: Journal): Journal {
  const checks: Journal["checks"] = {};
  for (const [id, v] of Object.entries(j.checks)) {
    const to = MERGED[id] ?? id;
    if (!KNOWN.has(to) || !v) continue;
    checks[to] = checks[to] === "no" || v === "no" ? "no" : "yes";
  }
  const marks = j.marks.map((m) => {
    const to = MERGED[m.item] ?? m.item;
    const item = KNOWN.has(to) ? to : "";
    // The sign follows the habit's answer: followed it (Yes) = what it saved, broke it (No) = what it cost.
    const answer = checks[item];
    const followed = answer === "yes" ? "gain" : answer === "no" ? "cost" : null;
    const effect = followed === null ? m.effect : m.flip ? (followed === "gain" ? "cost" : "gain") : followed;
    return item === m.item && effect === m.effect ? m : { ...m, item, effect };
  });
  return { ...j, checks, marks };
}

/** Size of a mark as a percent of the starting price, always positive; `effect` gives the sign. */
export const markPct = (m: JournalMark) => Math.abs(m.p2 / m.p1 - 1) * 100;
/**
 * Marks that cover the same move (linked by hand, or on the same chart with the same sign, overlapping in time and
 * over most of the smaller one's price range) are one move: it counts once, at the biggest of their sizes, split evenly between them.
 * Returns each mark's signed share (%) and the habits it shares with.
 */
export function markShares(marks: JournalMark[]): Map<string, { pct: number; shared: string[] }> {
  const parent = marks.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const span = (a: number, b: number) => [Math.min(a, b), Math.max(a, b)] as const;
  const overlap = (a: JournalMark, b: JournalMark) => {
    if (a.effect !== b.effect) return false;
    // Linked by hand: the same move whatever the drawing.
    if (a.same === b.id || b.same === a.id) return true;
    if (a.sym !== b.sym || a.solo || b.solo) return false;
    const [at1, at2] = span(a.t1, a.t2);
    const [bt1, bt2] = span(b.t1, b.t2);
    if (Math.min(at2, bt2) < Math.max(at1, bt1)) return false;
    const [ap1, ap2] = span(a.p1, a.p2);
    const [bp1, bp2] = span(b.p1, b.p2);
    const common = Math.min(ap2, bp2) - Math.max(ap1, bp1);
    return common > 0 && common >= 0.5 * Math.min(ap2 - ap1, bp2 - bp1);
  };
  for (let i = 0; i < marks.length; i += 1) for (let j = i + 1; j < marks.length; j += 1) if (overlap(marks[i], marks[j])) parent[find(j)] = find(i);
  const groups = new Map<number, JournalMark[]>();
  marks.forEach((m, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), m]));
  const out = new Map<string, { pct: number; shared: string[] }>();
  for (const group of groups.values()) {
    const size = Math.max(...group.map(markPct));
    for (const m of group)
      out.set(m.id, { pct: (m.effect === "gain" ? 1 : -1) * (size / group.length), shared: group.filter((x) => x.id !== m.id).map((x) => x.item) });
  }
  return out;
}

/** Signed: gains positive, costs negative. */
export const markSigned = (m: JournalMark) => (m.effect === "gain" ? 1 : -1) * markPct(m);

export type JournalDay = { journal?: Journal; startBalance?: number; date: string; pl?: number };
/** `paidUsd`: part of the cost that came while following the habit; `luckUsd`: part of the gain while breaking it. */
export type CheckRow = { id: string; label: string; yes: number; no: number; followed: number | null; cost: number; gain: number; costUsd: number; gainUsd: number; paidUsd: number; luckUsd: number; marks: number };

/**
 * Totals for each habit over some days. Every mark has one main cause, so nothing is counted twice. Dollar amounts are rough: the mark's % times the day's starting balance, so
 * what it would be with the whole account in the trade.
 */
export function journalReport(days: JournalDay[]): { rows: CheckRow[]; journaled: number; netPct: number; netUsd: number } {
  const rows: CheckRow[] = CHECKS.map((c) => ({ id: c.id, label: c.label, yes: 0, no: 0, followed: null, cost: 0, gain: 0, costUsd: 0, gainUsd: 0, paidUsd: 0, luckUsd: 0, marks: 0 }));
  let journaled = 0;
  let netPct = 0;
  let netUsd = 0;
  for (const day of days) {
    if (!day.journal) continue;
    const j = normalizeJournal(day.journal);
    if (j.notes.trim() || Object.keys(j.checks).length || j.marks.length) journaled += 1;
    for (const row of rows) {
      const v = j.checks[row.id];
      if (v === "yes") row.yes += 1;
      if (v === "no") row.no += 1;
    }
    const shares = markShares(j.marks);
    for (const m of j.marks) {
      // A move marked on two habits counts once, split between them.
      const signed = shares.get(m.id)?.pct ?? markSigned(m);
      const pct = Math.abs(signed);
      const usd = (pct / 100) * (day.startBalance ?? 0);
      netPct += signed;
      netUsd += signed >= 0 ? usd : -usd;
      const row = rows.find((r) => r.id === m.item);
      if (!row) continue;
      row.marks += 1;
      if (m.effect === "gain") {
        row.gain += pct;
        row.gainUsd += usd;
        if (m.flip) row.luckUsd += usd;
      } else {
        row.cost += pct;
        row.costUsd += usd;
        if (m.flip) row.paidUsd += usd;
      }
    }
  }
  for (const row of rows) row.followed = row.yes + row.no ? (row.yes / (row.yes + row.no)) * 100 : null;
  return { rows, journaled, netPct, netUsd };
}
