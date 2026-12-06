/**
 * Slide game journal: per-day notes, a yes/no checklist of trading habits, and marks drawn on the chart that put a
 * % (and rough $) on what each habit cost or gained. Summed up for any set of days (a week, a month, all).
 */

export const CHECKS = [
  { id: "wait", label: "Waited until sure before getting in" },
  { id: "nopanic", label: "No panic selling / jumping in & out" },
  { id: "ride", label: "Rode it & waited for the candle to close" },
  { id: "patience", label: "Patience, no revenge trade" },
  { id: "stop", label: "Set my stop right away" },
  { id: "target", label: "Took profit at my target (not greedy)" },
  { id: "size", label: "Used my planned size (50% / 100%)" },
  { id: "side", label: "Traded with the trend (right side, TQQQ vs SQQQ)" },
  { id: "chop", label: "Sat out the chop" },
  { id: "limit", label: "Stopped at my daily loss limit" },
] as const;
export type CheckId = (typeof CHECKS)[number]["id"];
export const checkLabel = (id: string) => CHECKS.find((c) => c.id === id)?.label ?? id;

/** A measured spot on the chart: from where you acted to where you should have, and whether it cost or gained. */
export type JournalMark = { id: string; item: string; sym: "TQQQ" | "SQQQ"; t1: number; p1: number; t2: number; p2: number; effect: "cost" | "gain" };
export type Journal = { notes: string; checks: Partial<Record<string, "yes" | "no">>; marks: JournalMark[] };
export const emptyJournal = (): Journal => ({ notes: "", checks: {}, marks: [] });

/** Size of a mark as a percent of the starting price, always positive; `effect` gives the sign. */
export const markPct = (m: JournalMark) => Math.abs(m.p2 / m.p1 - 1) * 100;
/** Signed: gains positive, costs negative. */
export const markSigned = (m: JournalMark) => (m.effect === "gain" ? 1 : -1) * markPct(m);

export type JournalDay = { journal?: Journal; startBalance?: number; date: string; pl?: number };
export type CheckRow = { id: string; label: string; yes: number; no: number; followed: number | null; cost: number; gain: number; costUsd: number; gainUsd: number; marks: number };

/**
 * Totals for each habit over some days. Dollar amounts are rough: the mark's % times the day's starting balance, so
 * what it would be with the whole account in the trade.
 */
export function journalReport(days: JournalDay[]): { rows: CheckRow[]; journaled: number; netPct: number; netUsd: number } {
  const rows: CheckRow[] = CHECKS.map((c) => ({ id: c.id, label: c.label, yes: 0, no: 0, followed: null, cost: 0, gain: 0, costUsd: 0, gainUsd: 0, marks: 0 }));
  let journaled = 0;
  for (const day of days) {
    const j = day.journal;
    if (!j) continue;
    if (j.notes.trim() || Object.keys(j.checks).length || j.marks.length) journaled += 1;
    for (const row of rows) {
      const v = j.checks[row.id];
      if (v === "yes") row.yes += 1;
      if (v === "no") row.no += 1;
    }
    for (const m of j.marks) {
      const row = rows.find((r) => r.id === m.item);
      if (!row) continue;
      const pct = markPct(m);
      const usd = (pct / 100) * (day.startBalance ?? 0);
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
  return {
    rows,
    journaled,
    netPct: rows.reduce((acc, r) => acc + r.gain - r.cost, 0),
    netUsd: rows.reduce((acc, r) => acc + r.gainUsd - r.costUsd, 0),
  };
}
