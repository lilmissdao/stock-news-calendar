/**
 * Slide game account: one balance that carries over from day to day, played in weeks of 5 random real days (any
 * order, any skipped) and months of 4 weeks.
 */

import type { Journal } from "./slide-journal";
import type { Action } from "./slide";

export const START_BALANCE = 30000;
export const DAYS_PER_WEEK = 5;
export const WEEKS_PER_MONTH = 4;

export type DaySlot = {
  date: string;
  status: "new" | "playing" | "done" | "skipped";
  /** Account balance when the day started and ended (done days only). */
  startBalance?: number;
  endBalance?: number;
  pl?: number;
  pct?: number;
  trades?: number;
  finishedAt?: number;
  /** Notes, checklist and chart marks for the day. */
  journal?: Journal;
  /** What was played, kept so a finished day can be reviewed on its chart. */
  actions?: Action[];
};
export type Week = { n: number; days: DaySlot[]; startBalance: number; dealtAt: number };
export type Career = { start: number; balance: number; weeks: Week[] };

export const newCareer = (): Career => ({ start: START_BALANCE, balance: START_BALANCE, weeks: [] });

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Deals the next week: 5 random days not played or dealt before (reusing old ones only when none are left). */
export function dealWeek(career: Career, dates: string[], rng: () => number = Math.random): Career {
  const used = new Set(career.weeks.flatMap((w) => w.days.map((d) => d.date)));
  const fresh = dates.filter((d) => !used.has(d));
  const pool = fresh.length >= DAYS_PER_WEEK ? fresh : [...fresh, ...dates.filter((d) => used.has(d))];
  const pick: string[] = [];
  const left = [...pool];
  while (pick.length < DAYS_PER_WEEK && left.length) pick.push(left.splice(Math.floor(rng() * left.length), 1)[0]);
  const week: Week = { n: career.weeks.length + 1, days: pick.map((date) => ({ date, status: "new" })), startBalance: career.balance, dealtAt: Date.now() };
  return { ...career, weeks: [...career.weeks, week] };
}

export const currentWeek = (career: Career): Week | null => career.weeks[career.weeks.length - 1] ?? null;
export const weekDone = (week: Week) => week.days.every((d) => d.status === "done" || d.status === "skipped");
export const playing = (career: Career): { week: number; slot: number } | null => {
  const w = career.weeks.length - 1;
  const slot = w >= 0 ? career.weeks[w].days.findIndex((d) => d.status === "playing") : -1;
  return slot >= 0 ? { week: w, slot } : null;
};

function setSlot(career: Career, week: number, slot: number, fn: (d: DaySlot) => DaySlot): Career {
  return { ...career, weeks: career.weeks.map((w, i) => (i !== week ? w : { ...w, days: w.days.map((d, j) => (j === slot ? fn(d) : d)) })) };
}
/** Swaps one unfinished day for another random day not dealt before (falls back to any other day). */
export function swapDay(career: Career, week: number, slot: number, dates: string[], rng: () => number = Math.random): Career {
  const used = new Set(career.weeks.flatMap((w) => w.days.map((d) => d.date)));
  const current = career.weeks[week]?.days[slot]?.date;
  const thisWeek = new Set(career.weeks[week]?.days.map((d) => d.date));
  const fresh = dates.filter((d) => !used.has(d));
  const pool = fresh.length ? fresh : dates.filter((d) => d !== current && !thisWeek.has(d));
  if (!pool.length) return career;
  const date = pool[Math.floor(rng() * pool.length)];
  return setSlot(career, week, slot, () => ({ date, status: "new" }));
}
export const startDay = (career: Career, week: number, slot: number): Career => setSlot(career, week, slot, (d) => ({ ...d, status: "playing", startBalance: career.balance }));
export const skipDay = (career: Career, week: number, slot: number): Career => setSlot(career, week, slot, (d) => ({ date: d.date, status: "skipped", finishedAt: Date.now() }));
export const setJournal = (career: Career, week: number, slot: number, journal: Journal): Career => setSlot(career, week, slot, (d) => ({ ...d, journal }));
export function finishDay(career: Career, week: number, slot: number, endBalance: number, trades: number, actions?: Action[]): Career {
  const next = setSlot(career, week, slot, (d) => {
    const start = d.startBalance ?? career.balance;
    return { ...d, actions, status: "done", startBalance: start, endBalance: r2(endBalance), pl: r2(endBalance - start), pct: (endBalance / start - 1) * 100, trades, finishedAt: Date.now() };
  });
  return { ...next, balance: r2(endBalance) };
}

export type Summary = {
  label: string;
  startBalance: number;
  endBalance: number;
  pl: number;
  pct: number;
  played: number;
  skipped: number;
  wins: number;
  goalDays: number;
  trades: number;
  best: DaySlot | null;
  worst: DaySlot | null;
  avgPct: number;
};

function summarize(label: string, weeks: Week[]): Summary {
  const days = weeks.flatMap((w) => w.days);
  const done = days.filter((d) => d.status === "done");
  const startBalance = weeks[0]?.startBalance ?? START_BALANCE;
  const endBalance = done.length ? (done.slice().sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0)).pop()?.endBalance ?? startBalance) : startBalance;
  const byPct = done.slice().sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0));
  return {
    label,
    startBalance,
    endBalance,
    pl: r2(endBalance - startBalance),
    pct: (endBalance / startBalance - 1) * 100,
    played: done.length,
    skipped: days.filter((d) => d.status === "skipped").length,
    wins: done.filter((d) => (d.pl ?? 0) > 0).length,
    goalDays: done.filter((d) => (d.pct ?? 0) >= 1).length,
    trades: done.reduce((acc, d) => acc + (d.trades ?? 0), 0),
    best: byPct[byPct.length - 1] ?? null,
    worst: byPct[0] ?? null,
    avgPct: done.length ? done.reduce((acc, d) => acc + (d.pct ?? 0), 0) / done.length : 0,
  };
}

export const weekSummary = (week: Week): Summary => summarize(`Week ${week.n}`, [week]);

/** Months of 4 weeks; the last one may still be in progress. */
export function monthSummaries(career: Career): (Summary & { month: number; complete: boolean; weeks: number[] })[] {
  const out: (Summary & { month: number; complete: boolean; weeks: number[] })[] = [];
  for (let i = 0; i < career.weeks.length; i += WEEKS_PER_MONTH) {
    const weeks = career.weeks.slice(i, i + WEEKS_PER_MONTH);
    const month = i / WEEKS_PER_MONTH + 1;
    const complete = weeks.length === WEEKS_PER_MONTH && weeks.every(weekDone);
    out.push({ ...summarize(`Month ${month}`, weeks), month, complete, weeks: weeks.map((w) => w.n) });
  }
  return out;
}
