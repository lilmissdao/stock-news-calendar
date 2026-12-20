import type { MinuteBar } from "./practice-path";

/** The same four calls as the trading journal: a read of the day made before the open of trading, a trend call, a mode, and a rating after. */
export const DIFFICULTY_LEVELS = ["Easy", "Fairly easy", "Medium", "Hard", "Very hard"] as const;
export const TREND_TYPES = ["Trend up", "Trend down", "Chop", "Mixed"] as const;
export const MODES = ["With the flow", "Fluid", "Contrarian"] as const;

export type Difficulty = (typeof DIFFICULTY_LEVELS)[number];
export type TrendType = (typeof TREND_TYPES)[number];
export type Mode = (typeof MODES)[number];

export type DayCalls = {
  /** Difficulty call: how hard you expect the day to be. Locked at 10:00 AM. */
  difficulty?: Difficulty;
  /** Trend call: what kind of day it will be. Locked at 10:00 AM. */
  trend?: TrendType;
  /** Personal mode: how you are trading today. Can change any time. */
  mode?: Mode;
  /** End of day: how hard the day was. Can change any time. */
  end?: Difficulty;
};

export type CallKey = keyof DayCalls;

/** The difficulty and trend calls lock at 10:00 AM market time: this many minutes after the 9:30 open. */
export const CALL_LOCK_MINUTE = 30;

/**
 * Whether the difficulty and trend calls can still be made. They are open until the clock reaches 10:00 AM, and also
 * until you make your first move when you start the day later than that.
 */
export function callsOpen(cursor: number, started: boolean): boolean {
  return !started || cursor < CALL_LOCK_MINUTE;
}

const LOCKED: CallKey[] = ["difficulty", "trend"];

/** Set (or clear, if you press the same one again) a call. A call that has locked is left as it was. */
export function setCall(calls: DayCalls | undefined, key: CallKey, value: string, open: boolean): DayCalls | undefined {
  if (LOCKED.includes(key) && !open) return calls;
  const next: DayCalls = { ...(calls ?? {}) };
  if (next[key] === value) delete next[key];
  else (next as Record<string, string>)[key] = value;
  return Object.keys(next).length ? next : undefined;
}

/**
 * What kind of day the tape was, from the whole session: a day that moved most of its range in one direction
 * (the open-to-close move is at least half of the high-to-low range) is a trend day; one that ended near where it
 * started (a fifth of the range or less) is chop; anything in between is mixed.
 */
export function actualTrend(bars: MinuteBar[]): TrendType | null {
  if (bars.length === 0) return null;
  const open = bars[0].o;
  const close = bars[bars.length - 1].c;
  const high = Math.max(...bars.map((bar) => bar.h));
  const low = Math.min(...bars.map((bar) => bar.l));
  const range = high - low;
  if (!(range > 0) || !(open > 0)) return null;
  const move = close - open;
  const share = Math.abs(move) / range;
  if (share >= 0.5) return move > 0 ? "Trend up" : "Trend down";
  if (share <= 0.2) return "Chop";
  return "Mixed";
}

export function hasCalls(calls: DayCalls | undefined): boolean {
  return !!calls && Object.keys(calls).length > 0;
}

/** A short line for the day log: the calls that were made. */
export function describeCalls(calls: DayCalls | undefined): string {
  if (!calls) return "";
  const parts: string[] = [];
  if (calls.difficulty) parts.push(`Difficulty call: ${calls.difficulty}`);
  if (calls.trend) parts.push(`Trend call: ${calls.trend}`);
  if (calls.mode) parts.push(calls.mode);
  if (calls.end) parts.push(`End of day ${calls.end}`);
  return parts.join(" · ");
}
