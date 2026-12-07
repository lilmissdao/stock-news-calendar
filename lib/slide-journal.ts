/**
 * Slide game journal: per-day notes, a yes/no checklist of trading habits, and marks drawn on the chart that put a
 * % (and rough $) on what each habit cost or gained. Summed up for any set of days (a week, a month, all).
 */

/** In the order a trade happens. Kept to a few words so they can be ticked at a glance. */
export const CHECKS = [
  { id: "skip", label: "Skipped when unsure", short: "Skip", hint: "No trade when I wasn't confident in the setup" },
  { id: "wait", label: "Waited for setup", short: "Setup", hint: "Didn't jump in before it confirmed" },
  { id: "ride", label: "Let candle close", short: "Candle", hint: "Didn't react mid-candle or panic in & out" },
  { id: "stop", label: "Cut losers fast", short: "Cut", hint: "Stop set, out quickly when it reversed" },
  { id: "target", label: "Took target", short: "Target", hint: "Sold at the plan, not greedy" },
  { id: "patience", label: "No revenge", short: "Revenge", hint: "No forced trade after a loss" },
  { id: "limit", label: "Under daily limit", short: "Limit", hint: "Stopped at the day's loss limit" },
] as const;
export type CheckId = (typeof CHECKS)[number]["id"];
/** Older habits folded into the merged ones. */
const MERGED: Record<string, string> = { nopanic: "ride", reversal: "stop" };
const KNOWN = new Set<string>(CHECKS.map((c) => c.id));
export const checkLabel = (id: string) => CHECKS.find((c) => c.id === id)?.label ?? "Pick a cause";
export const checkShort = (id: string) => CHECKS.find((c) => c.id === id)?.short ?? "?";

/** A measured spot on the chart: from where you acted to where you should have, and whether it cost or gained. */
export type JournalMark = { id: string; item: string; sym: "TQQQ" | "SQQQ"; t1: number; p1: number; t2: number; p2: number; effect: "cost" | "gain" };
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
    const effect = answer === "yes" ? "gain" : answer === "no" ? "cost" : m.effect;
    return item === m.item && effect === m.effect ? m : { ...m, item, effect };
  });
  return { ...j, checks, marks };
}

/** Size of a mark as a percent of the starting price, always positive; `effect` gives the sign. */
export const markPct = (m: JournalMark) => Math.abs(m.p2 / m.p1 - 1) * 100;
/** Signed: gains positive, costs negative. */
export const markSigned = (m: JournalMark) => (m.effect === "gain" ? 1 : -1) * markPct(m);

export type JournalDay = { journal?: Journal; startBalance?: number; date: string; pl?: number };
export type CheckRow = { id: string; label: string; yes: number; no: number; followed: number | null; cost: number; gain: number; costUsd: number; gainUsd: number; marks: number };

/**
 * Totals for each habit over some days. Every mark has one main cause, so nothing is counted twice. Dollar amounts are rough: the mark's % times the day's starting balance, so
 * what it would be with the whole account in the trade.
 */
export function journalReport(days: JournalDay[]): { rows: CheckRow[]; journaled: number; netPct: number; netUsd: number } {
  const rows: CheckRow[] = CHECKS.map((c) => ({ id: c.id, label: c.label, yes: 0, no: 0, followed: null, cost: 0, gain: 0, costUsd: 0, gainUsd: 0, marks: 0 }));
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
    for (const m of j.marks) {
      const pct = markPct(m);
      const usd = (pct / 100) * (day.startBalance ?? 0);
      // Each mark counts once in the total, whether or not it has a cause yet.
      netPct += m.effect === "gain" ? pct : -pct;
      netUsd += m.effect === "gain" ? usd : -usd;
      const row = rows.find((r) => r.id === m.item);
      if (!row) continue;
      row.marks += 1;
      if (m.effect === "gain") {
        row.gain += pct;
        row.gainUsd += usd;
      } else {
        row.cost += pct;
        row.costUsd += usd;
      }
    }
  }
  for (const row of rows) row.followed = row.yes + row.no ? (row.yes / (row.yes + row.no)) * 100 : null;
  return { rows, journaled, netPct, netUsd };
}
