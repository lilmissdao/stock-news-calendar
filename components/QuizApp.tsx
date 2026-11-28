"use client";

import { useEffect, useMemo, useRef, useState } from "react";

/**
 * Direction Quiz: a random TQQQ session from the past year. Decks: daily turning points and big trend days, unpredictable
 * (choppy and inside) days, or both. The chart shows the day up to "now" with the levels a trader marks (prior day's
 * close/high/low, pre-market high/low, VWAP). For any of the next 5, 15 and 30 minutes the player calls Higher, Flat or
 * Lower, then reveals. Every call is saved with its setup, so the report card can show where the calls go wrong and drill
 * those moments until they click. The date shows once the day is over.
 */

type Ohlc = [number, number, number, number];
type QuizDay = {
  date: string;
  symbol: string;
  kinds: string[];
  start: number;
  bars: Ohlc[];
  vol?: number[];
  pre?: [number, number] | null;
  before: Ohlc[];
  day: Ohlc;
  after: Ohlc[];
};
type QuizIndex = { symbol: string; days: { date: string; kinds: string[] }[] };
type Timeframe = "1m" | "5m";
type Call = "up" | "flat" | "down";
type Tally = { answered: number; correct: number };
type Setup = {
  trend: "rising" | "falling" | "flat";
  prior: "above" | "below";
  vwap: "above" | "below" | "none";
  range: "above" | "inside" | "below" | "forming";
  extreme: "high" | "low" | "between";
  time: "open" | "morning" | "midday" | "afternoon";
  kind: string;
};
type Dim = keyof Setup;
/** The chart right before a next-candle guess. */
type CandleContext = {
  /** Color of the last candle: up = green, down = red, flat = doji. */
  prev: Call;
  /** The last candle's body was at least 1.5× the average of the 10 before it. */
  big: boolean;
  /** How many candles in a row (ending with the last one) had the same color. */
  streak: number;
  /** A wick at least twice the body: selling at the top (upper) or buying at the bottom (lower). */
  wick: "upper" | "lower" | "none";
  vwap: "above" | "below" | "at" | "none";
  /** Where the last candle's body sat against the one before it (newer guesses only). */
  move?: Call;
  /** The guess against the last move: the same way, the other way, or level. */
  style: "with" | "against" | "flat";
  /** Minutes per candle (1 or 5). */
  per: number;
  /** Minutes after 9:30 the guessed candle starts. */
  minute: number;
};
type CallRecord = {
  date: string;
  minute: number;
  horizon: number;
  call: Call;
  actual: Call;
  right: boolean;
  setup: Setup;
  reason?: string;
  /** "candle" for a next-candle guess, with what the chart looked like right before it. */
  kind?: "candle";
  ctx?: CandleContext;
  /** Notes saved later, e.g. an explanation pasted from a chat. */
  note?: string;
  /** The session (one sitting with one quiz day) and when the call was made. */
  session?: string;
  at?: string;
  /** What price did between the call and its time, in words. */
  whatHappened?: string;
};
type DayEntry = {
  date: string;
  kinds: string[];
  answered: number;
  correct: number;
  at: string;
  session?: string;
  deck?: Deck;
  timeframe?: Timeframe;
  started?: string;
  completed?: boolean;
  lastMinute?: number;
};
type Stats = {
  v: 1;
  answered: number;
  correct: number;
  flat: number;
  byTimeframe: Record<Timeframe, Tally>;
  byHorizon: Record<string, Tally>;
  byCall?: Partial<Record<Call, Tally>>;
  calls?: CallRecord[];
  days: DayEntry[];
};
type Result = {
  horizon: number;
  call: Call;
  to: number;
  change: number;
  pct: number;
  actual: Call;
  right: boolean;
  why: string[];
  reason: string;
  /** Next-candle guesses: what the chart looked like right before the guess. */
  ctx?: CandleContext;
  /** The trend line's prices at the call and at `to`, and its change. */
  line: [number, number];
  trend: number;
};
type Reveal = { from: number; to: number; results: Result[]; skipped: boolean; clue: string };
type Bands = { up: number[]; down: number[] };
type StartMode = "open" | "random" | "first30";
type Deck = "patterns" | "choppy" | "mix";
type Deal = "any" | "drill" | "missed";
type Drill = { dim: Dim; value: string };
type Level = { key: string; name: string; label: string; code: string; price: number; cls: string };

const STATS_KEY = "snc-quiz:v1";
const PREFS_KEY = "snc-quiz-prefs:v1";
const HORIZONS = [5, 15, 30, 60, 120];
/** The trend line has to move more than ±0.15% over the call for Higher or Lower; less is Flat. */
const FLAT = 0.0015;
/** A candle whose body is within ±0.03% of its open is a doji. */
const DOJI = 0.0003;
/** Next candle: Higher or Lower when its body's middle sits more than ±0.03% from the last body's middle; otherwise Flat (level). */
const LEVEL = 0.0003;

/**
 * The overall trend from the call to `to`: a straight line of best fit through the price at the call and every 1-minute
 * close after it, so a single candle or a last-minute wiggle doesn't decide the answer. Returns the line's prices at the
 * start and end, and its change as a share of the price at the call.
 */
function trendLine(day: QuizDay, from: number, to: number): { line: [number, number]; change: number } {
  const ys = [day.bars[from - 1][3]];
  for (let minute = from; minute < to; minute += 1) ys.push(day.bars[minute][3]);
  const n = ys.length;
  const xMean = (n - 1) / 2;
  const yMean = ys.reduce((sum, value) => sum + value, 0) / n;
  let num = 0;
  let den = 0;
  ys.forEach((value, x) => {
    num += (x - xMean) * (value - yMean);
    den += (x - xMean) ** 2;
  });
  const slope = den ? num / den : 0;
  const line: [number, number] = [yMean - slope * xMean, yMean + slope * xMean];
  return { line, change: (line[1] - line[0]) / ys[0] };
}

/** How much of the day is shown before the first call. */
const WARMUP = 15;
const SKIP = 15;
/** "9:30–10:30 only": the first call at 9:35 (after the opening 5-minute candle), the last one before 10:30. */
const FIRST_START = 5;
const FIRST_END = 60;
const SESSION = 390;
const CALLS: { call: Call; label: string; cls: string }[] = [
  { call: "up", label: "▲ Higher", cls: "qz-pick-up" },
  { call: "flat", label: "— Flat", cls: "qz-pick-flat" },
  { call: "down", label: "▼ Lower", cls: "qz-pick-down" },
];
const CALL_WORD: Record<Call, string> = { up: "Higher", flat: "Flat", down: "Lower" };
const UNPREDICTABLE = new Set(["Choppy day", "Inside day"]);
const DECKS: { deck: Deck; label: string }[] = [
  { deck: "patterns", label: "Turnarounds & trends" },
  { deck: "choppy", label: "Unpredictable days" },
  { deck: "mix", label: "Mix" },
];
/** A setup needs this many calls before the report card judges it. */
const MIN_SAMPLE = 5;
/** In a drill, this share right over the last 10 calls of the spot counts as "got the hang of it". */
const MASTERY = 0.6;

const DIMS: { dim: Dim; label: string; values: Record<string, string> }[] = [
  { dim: "trend", label: "Last 15 minutes", values: { rising: "Rising for 15 min", falling: "Falling for 15 min", flat: "Flat for 15 min" } },
  { dim: "prior", label: "Against the prior close", values: { above: "Above the prior close", below: "Below the prior close" } },
  { dim: "vwap", label: "Against VWAP", values: { above: "Above VWAP", below: "Below VWAP", none: "No VWAP" } },
  {
    dim: "range",
    label: "Against the 9:30–9:35 range",
    values: { above: "Above the opening range", inside: "Inside the opening range", below: "Below the opening range", forming: "Opening range still forming" },
  },
  { dim: "extreme", label: "Day’s high and low", values: { high: "At the day’s high", low: "At the day’s low", between: "Between the day’s high and low" } },
  { dim: "time", label: "Time of day", values: { open: "The open (9:30–10:00)", morning: "Morning (10:00–11:30)", midday: "Midday (11:30–2:00)", afternoon: "Afternoon (2:00–4:00)" } },
  {
    dim: "kind",
    label: "Type of day",
    values: {
      "Swing low": "Swing-low days",
      "Swing high": "Swing-high days",
      "Big up day": "Big up days",
      "Big down day": "Big down days",
      "Choppy day": "Choppy days",
      "Inside day": "Inside days",
    },
  },
];

function spotName(dim: Dim, value: string): string {
  return DIMS.find((entry) => entry.dim === dim)?.values[value] ?? value;
}

function emptyStats(): Stats {
  return {
    v: 1,
    answered: 0,
    correct: 0,
    flat: 0,
    byTimeframe: { "1m": { answered: 0, correct: 0 }, "5m": { answered: 0, correct: 0 } },
    byHorizon: {},
    byCall: {},
    calls: [],
    days: [],
  };
}

function loadStats(): Stats {
  try {
    const parsed = JSON.parse(localStorage.getItem(STATS_KEY) ?? "null") as Stats | null;
    if (parsed && parsed.v === 1 && Array.isArray(parsed.days)) return { ...emptyStats(), ...parsed };
  } catch {
    /* ignore */
  }
  return emptyStats();
}

function saveStats(stats: Stats) {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    /* ignore */
  }
}

function bump(tally: Tally | undefined, hit: number): Tally {
  return { answered: (tally?.answered ?? 0) + 1, correct: (tally?.correct ?? 0) + hit };
}

function clock(minute: number): string {
  const total = 9 * 60 + 30 + minute;
  const hour = Math.floor(total / 60);
  const mins = total % 60;
  return `${hour > 12 ? hour - 12 : hour}:${String(mins).padStart(2, "0")}`;
}

/** "5m", "1h": a horizon on a tag. */
function short(horizon: number): string {
  if (horizon < 60) return `${horizon}m`;
  const rest = horizon % 60;
  return `${Math.floor(horizon / 60)}h${rest ? `${rest}m` : ""}`;
}

/** "5 min", "1 hr": a horizon in a sentence. */
function long(horizon: number): string {
  if (horizon < 60) return `${horizon} min`;
  const rest = horizon % 60;
  return `${Math.floor(horizon / 60)} hr${rest ? ` ${rest} min` : ""}`;
}

function pct(rate: number): string {
  if (!Number.isFinite(rate)) return "—";
  return `${(rate * 100).toFixed(0)}%`;
}

function signedPct(rate: number): string {
  const text = `${Math.abs(rate * 100).toFixed(2)}%`;
  return rate > 0 ? `+${text}` : rate < 0 ? `-${text}` : text;
}

function signedCents(value: number): string {
  const text = `$${Math.abs(value).toFixed(2)}`;
  return value > 0 ? `+${text}` : value < 0 ? `-${text}` : text;
}

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

function cents(value: number): string {
  return `${Math.round(Math.abs(value) * 100)}¢`;
}

function prettyDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

/** 5-minute candles from 1-minute bars (the last one may be partial). */
function aggregate(bars: Ohlc[], size: number): Ohlc[] {
  const out: Ohlc[] = [];
  for (let i = 0; i < bars.length; i += size) {
    const slice = bars.slice(i, i + size);
    out.push([slice[0][0], Math.max(...slice.map((b) => b[1])), Math.min(...slice.map((b) => b[2])), slice[slice.length - 1][3]]);
  }
  return out;
}

/** VWAP through each minute of the regular session (typical price weighted by volume), or null without volume. */
function vwapSeries(day: QuizDay): number[] | null {
  if (!day.vol || day.vol.length < day.bars.length) return null;
  const out: number[] = [];
  let pv = 0;
  let volume = 0;
  day.bars.forEach((bar, i) => {
    const v = day.vol![i] ?? 0;
    pv += ((bar[1] + bar[2] + bar[3]) / 3) * v;
    volume += v;
    out.push(volume > 0 ? pv / volume : bar[3]);
  });
  return out;
}

/**
 * VWAP ±1 standard deviation through each minute: how far typical prices have spread around VWAP, weighted by volume.
 * The same bands TradingView's VWAP draws with its default multiplier of 1.
 */
function vwapBands(day: QuizDay): Bands | null {
  if (!day.vol || day.vol.length < day.bars.length) return null;
  const up: number[] = [];
  const down: number[] = [];
  let pv = 0;
  let pv2 = 0;
  let volume = 0;
  day.bars.forEach((bar, i) => {
    const v = day.vol![i] ?? 0;
    const typical = (bar[1] + bar[2] + bar[3]) / 3;
    pv += typical * v;
    pv2 += typical * typical * v;
    volume += v;
    const mean = volume > 0 ? pv / volume : bar[3];
    const sd = volume > 0 ? Math.sqrt(Math.max(0, pv2 / volume - mean * mean)) : 0;
    up.push(mean + sd);
    down.push(mean - sd);
  });
  return { up, down };
}

/** The fixed levels a trader marks before the open. */
function fixedLevels(day: QuizDay): Level[] {
  const prior = day.before[day.before.length - 1];
  const levels: Level[] = [
    { key: "pc", name: "the prior close", label: "Prior close", code: "PC", price: prior[3], cls: "qz-lv-close" },
    { key: "ph", name: "the prior day’s high", label: "Prior high", code: "PDH", price: prior[1], cls: "qz-lv-prior" },
    { key: "pl", name: "the prior day’s low", label: "Prior low", code: "PDL", price: prior[2], cls: "qz-lv-prior" },
  ];
  if (day.pre) {
    levels.push({ key: "mh", name: "the pre-market high", label: "Pre-mkt high", code: "PMH", price: day.pre[0], cls: "qz-lv-pre" });
    levels.push({ key: "ml", name: "the pre-market low", label: "Pre-mkt low", code: "PML", price: day.pre[1], cls: "qz-lv-pre" });
  }
  return levels;
}

/** Levels known at this minute: the fixed ones and, after 9:35, the opening range. */
function levelsAt(day: QuizDay, from: number): Level[] {
  const levels = fixedLevels(day);
  if (from >= 5) {
    const range = day.bars.slice(0, 5);
    levels.push({ key: "oh", name: "the 9:30–9:35 high", label: "9:30–9:35 high", code: "ORH", price: Math.max(...range.map((bar) => bar[1])), cls: "" });
    levels.push({ key: "ol", name: "the 9:30–9:35 low", label: "9:30–9:35 low", code: "ORL", price: Math.min(...range.map((bar) => bar[2])), cls: "" });
  }
  return levels;
}

function setupAt(day: QuizDay, from: number, vwap: number[] | null): Setup {
  const now = day.bars[from - 1][3];
  const earlier = from > 15 ? day.bars[from - 16][3] : day.bars[0][0];
  const move = now / earlier - 1;
  const prior = day.before[day.before.length - 1][3];
  let range: Setup["range"] = "forming";
  if (from >= 5) {
    const opening = day.bars.slice(0, 5);
    const high = Math.max(...opening.map((bar) => bar[1]));
    const low = Math.min(...opening.map((bar) => bar[2]));
    range = now > high ? "above" : now < low ? "below" : "inside";
  }
  const sofar = day.bars.slice(0, from);
  const high = Math.max(...sofar.map((bar) => bar[1]));
  const low = Math.min(...sofar.map((bar) => bar[2]));
  const level = vwap ? vwap[from - 1] : null;
  return {
    trend: Math.abs(move) <= FLAT ? "flat" : move > 0 ? "rising" : "falling",
    prior: now >= prior ? "above" : "below",
    vwap: level === null ? "none" : now >= level ? "above" : "below",
    range,
    extreme: high - now <= 0.03 ? "high" : now - low <= 0.03 ? "low" : "between",
    time: from < 30 ? "open" : from < 120 ? "morning" : from < 270 ? "midday" : "afternoon",
    kind: day.kinds[0] ?? "",
  };
}

/** What the chart showed at the moment of the call, in words. */
function describeSetup(day: QuizDay, from: number, vwap: number[] | null): string {
  const now = day.bars[from - 1][3];
  const earlier = from > 15 ? day.bars[from - 16][3] : day.bars[0][0];
  const trend = now / earlier - 1;
  const minutes = Math.min(15, from);
  const prior = day.before[day.before.length - 1][3];
  const parts = [
    Math.abs(trend) <= FLAT ? `flat over the last ${minutes} min` : `${trend > 0 ? "up" : "down"} ${signedPct(trend).replace(/^[+-]/, "")} over the last ${minutes} min`,
    `${now >= prior ? "above" : "below"} the prior close (${money(prior)})`,
  ];
  if (vwap) parts.push(`${now >= vwap[from - 1] ? "above" : "below"} VWAP (${money(vwap[from - 1])})`);
  if (from >= 5) {
    const opening = day.bars.slice(0, 5);
    const high = Math.max(...opening.map((bar) => bar[1]));
    const low = Math.min(...opening.map((bar) => bar[2]));
    parts.push(`${now > high ? "above" : now < low ? "below" : "inside"} the 9:30–9:35 range (${money(low)}–${money(high)})`);
  }
  const sofar = day.bars.slice(0, from);
  const high = Math.max(...sofar.map((bar) => bar[1]));
  const low = Math.min(...sofar.map((bar) => bar[2]));
  parts.push(
    high - now <= 0.03
      ? "right at the day’s high"
      : now - low <= 0.03
        ? "right at the day’s low"
        : high - now < now - low
          ? `${cents(high - now)} under the day’s high`
          : `${cents(now - low)} above the day’s low`,
  );
  return `At ${clock(from)}: ${parts.join(", ")}.`;
}

/** What price did between the call and its time: levels broken, tested or held, new highs or lows, or a tight range. */
function describeMove(day: QuizDay, from: number, to: number, vwap: number[] | null): string[] {
  const events: string[] = [];
  const levels = levelsAt(day, from);
  const sofar = day.bars.slice(0, from);
  let high = Math.max(...sofar.map((bar) => bar[1]));
  let low = Math.min(...sofar.map((bar) => bar[2]));
  let newHigh = false;
  let newLow = false;
  let vwapDone = false;
  const crossed = new Set<string>();
  let previous = day.bars[from - 1][3];
  for (let minute = from; minute < to; minute += 1) {
    const [, h, l, c] = day.bars[minute];
    if (!newHigh && h > high + 0.005) {
      events.push(`made a new high of the day at ${clock(minute)} (${money(h)})`);
      newHigh = true;
    }
    if (!newLow && l < low - 0.005) {
      events.push(`made a new low of the day at ${clock(minute)} (${money(l)})`);
      newLow = true;
    }
    high = Math.max(high, h);
    low = Math.min(low, l);
    if (vwap && !vwapDone) {
      const before = vwap[minute - 1];
      const after = vwap[minute];
      if (previous < before && c > after) {
        events.push(`crossed above VWAP at ${clock(minute)}`);
        vwapDone = true;
      } else if (previous > before && c < after) {
        events.push(`crossed below VWAP at ${clock(minute)}`);
        vwapDone = true;
      }
    }
    for (const level of levels) {
      if (crossed.has(level.key)) continue;
      if (previous < level.price && c > level.price) {
        events.push(`closed above ${level.name} (${money(level.price)}) at ${clock(minute)}`);
        crossed.add(level.key);
      } else if (previous > level.price && c < level.price) {
        events.push(`closed below ${level.name} (${money(level.price)}) at ${clock(minute)}`);
        crossed.add(level.key);
      } else if (previous < level.price && h >= level.price - 0.03 && c < level.price - 0.03) {
        events.push(`tested ${level.name} (${money(level.price)}) at ${clock(minute)} and was turned back`);
        crossed.add(level.key);
      } else if (previous > level.price && l <= level.price + 0.03 && c > level.price + 0.03) {
        events.push(`dipped to ${level.name} (${money(level.price)}) at ${clock(minute)} and held`);
        crossed.add(level.key);
      }
    }
    previous = c;
  }
  const window = day.bars.slice(from, to);
  const top = Math.max(...window.map((bar) => bar[1]));
  const bottom = Math.min(...window.map((bar) => bar[2]));
  const out = events.slice(0, 3);
  if (out.length === 0) out.push(`stayed in a ${cents(top - bottom)} range (${money(bottom)}–${money(top)}) without breaking a key level`);
  out.push(`finished at ${money(day.bars[to - 1][3])}`);
  return out;
}

/** Identifies a call across saves: its sitting, market day, minute and horizon. */
function recordKey(record: { session?: string; date: string; minute: number; horizon: number }): string {
  return `${record.session ?? ""}|${record.date}|${record.minute}|${record.horizon}`;
}

/** One revealed moment rebuilt from saved calls, the way the play screen showed it. */
function rebuildReveal(day: QuizDay, from: number, records: CallRecord[], vwap: number[] | null): Reveal {
  const start = day.bars[from - 1][3];
  const results: Result[] = records
    .filter((record) => from + record.horizon <= day.bars.length)
    .sort((a, b) => a.horizon - b.horizon)
    .map((record) => {
      const to = from + record.horizon;
      const change = day.bars[to - 1][3] - start;
      return {
        horizon: record.horizon,
        call: record.call,
        to,
        change,
        pct: change / start,
        actual: record.actual,
        ...(() => {
          const fit = trendLine(day, from, to);
          return { line: fit.line, trend: fit.change };
        })(),
        right: record.right,
        why: describeMove(day, from, to, vwap),
        reason: record.reason ?? "",
      };
    });
  const to = from + Math.max(0, ...results.map((result) => result.horizon));
  return { from, to, results, skipped: false, clue: describeSetup(day, from, vwap) };
}

/** The candle made of the minutes [end - per, end), or null before 9:30. */
function candleBefore(day: QuizDay, end: number, per: number): Ohlc | null {
  const start = end - per;
  if (start < 0) return null;
  const slice = day.bars.slice(start, end);
  return [slice[0][0], Math.max(...slice.map((bar) => bar[1])), Math.min(...slice.map((bar) => bar[2])), slice[slice.length - 1][3]];
}

/** Where `next`'s body sits against `prev`'s: compares the middles of the two bodies. */
function stepOf(prev: Ohlc, next: Ohlc): Call {
  const rate = (next[0] + next[3]) / (prev[0] + prev[3]) - 1;
  return rate > LEVEL ? "up" : rate < -LEVEL ? "down" : "flat";
}

function colorOf(candle: Ohlc): Call {
  const rate = candle[3] / candle[0] - 1;
  return rate > DOJI ? "up" : rate < -DOJI ? "down" : "flat";
}

function candleContext(day: QuizDay, from: number, per: number, vwap: number[] | null, call: Call): CandleContext {
  const last = candleBefore(day, from, per);
  const prev: Call = last ? colorOf(last) : "flat";
  const before = candleBefore(day, from - per, per);
  const move: Call = last && before ? stepOf(before, last) : prev;
  const body = (candle: Ohlc) => Math.abs(candle[3] - candle[0]);
  const earlier: Ohlc[] = [];
  for (let k = 1; k <= 10; k += 1) {
    const candle = candleBefore(day, from - k * per, per);
    if (candle) earlier.push(candle);
  }
  const average = earlier.length ? earlier.reduce((sum, candle) => sum + body(candle), 0) / earlier.length : 0;
  let streak = 0;
  for (let k = 0; prev !== "flat"; k += 1) {
    const candle = candleBefore(day, from - k * per, per);
    if (!candle || colorOf(candle) !== prev) break;
    streak += 1;
  }
  let wick: CandleContext["wick"] = "none";
  if (last) {
    const upper = last[1] - Math.max(last[0], last[3]);
    const lower = Math.min(last[0], last[3]) - last[2];
    const size = Math.max(body(last), last[0] * DOJI);
    if (upper >= 2 * size && upper > lower) wick = "upper";
    else if (lower >= 2 * size && lower > upper) wick = "lower";
  }
  const price = day.bars[from - 1][3];
  const level = vwap ? vwap[from - 1] : null;
  return {
    prev,
    big: !!last && average > 0 && body(last) >= 1.5 * average,
    streak,
    wick,
    vwap: level === null ? "none" : Math.abs(price / level - 1) <= 0.001 ? "at" : price > level ? "above" : "below",
    move,
    style: call === "flat" ? "flat" : call === move ? "with" : "against",
    per,
    minute: from,
  };
}

const COLOR_WORD: Record<Call, string> = { up: "green", flat: "doji", down: "red" };

/** Next-candle patterns the report card checks, each with what to do about the most common miss. */
const CANDLE_PATTERNS: {
  label: string;
  /** "setup": about the chart before the guess; "call": about the guess itself. */
  on: "setup" | "call";
  test: (ctx: CandleContext, call: Call) => boolean;
  tip: (said: Call, was: Call) => string;
}[] = [
  {
    label: "Calling the same way as the last move",
    on: "call",
    test: (ctx) => ctx.style === "with",
    tip: () => "You bet the next body would step the same way and it turned. After a run, look for a stretch from VWAP, a big candle or a wick before betting on another step.",
  },
  {
    label: "Calling a turn (the other way)",
    on: "call",
    test: (ctx) => ctx.style === "against",
    tip: () => "You called a turn and the bodies kept stepping the same way. Wait for a long wick or a stall before calling the turn.",
  },
  {
    label: "Calling Flat (level)",
    on: "call",
    test: (_, call) => call === "flat",
    tip: () => "Level bodies are uncommon. Pick a side unless the last few candles are tiny and overlapping.",
  },
  {
    label: "After a green candle",
    on: "setup",
    test: (ctx) => ctx.prev === "up",
    tip: (said, was) => (said === "up" ? "The next body didn’t step up. Check whether the green ran into a level or VWAP band." : `It went ${CALL_WORD[was].toLowerCase()}. Above VWAP, bodies after a green candle often keep stepping up.`),
  },
  {
    label: "After a red candle",
    on: "setup",
    test: (ctx) => ctx.prev === "down",
    tip: (said, was) => (said === "down" ? "The next body didn’t step down. Check whether the red was dipping into support or VWAP." : `It went ${CALL_WORD[was].toLowerCase()}. Below VWAP, bodies after a red candle often keep stepping down.`),
  },
  {
    label: "After a big candle",
    on: "setup",
    test: (ctx) => ctx.big,
    tip: (said, was) =>
      said !== "flat" && was !== "flat" && said !== was
        ? "Big candles often pause or give some back, but when they come with volume they can keep running. Look at the volume bar."
        : "After a big candle, expect the next one to be smaller and less certain.",
  },
  {
    label: "After 3+ candles the same color",
    on: "setup",
    test: (ctx) => ctx.streak >= 3,
    tip: () => "Streaks end eventually, but not on schedule. Look for the first sign of a stall (a wick or a small candle) instead of guessing when.",
  },
  {
    label: "After a long upper wick",
    on: "setup",
    test: (ctx) => ctx.wick === "upper",
    tip: (said) => (said === "up" ? "A long upper wick is selling at the high. Respect it: the next body often sits lower." : "The wick didn’t stop buyers this time. Check whether price was still above VWAP."),
  },
  {
    label: "After a long lower wick",
    on: "setup",
    test: (ctx) => ctx.wick === "lower",
    tip: (said) => (said === "down" ? "A long lower wick is buying at the low. Respect it: the next body often sits higher." : "The wick didn’t stop sellers this time. Check whether price was still below VWAP."),
  },
  {
    label: "Right at VWAP",
    on: "setup",
    test: (ctx) => ctx.vwap === "at",
    tip: () => "At VWAP, price is deciding between a bounce and a break. Lean with the side it has spent the most time on.",
  },
  {
    label: "Above VWAP",
    on: "setup",
    test: (ctx) => ctx.vwap === "above",
    tip: (said) => (said === "down" ? "Above VWAP, buyers are in control. Red guesses here need a clear rejection." : "Even above VWAP, candles pull back. Watch for stretch to the upper band."),
  },
  {
    label: "Below VWAP",
    on: "setup",
    test: (ctx) => ctx.vwap === "below",
    tip: (said) => (said === "up" ? "Below VWAP, sellers are in control. Green guesses here need a clear bounce." : "Even below VWAP, candles bounce. Watch for stretch to the lower band."),
  },
  {
    label: "The first 15 minutes (9:30–9:45)",
    on: "setup",
    test: (ctx) => ctx.minute < 15,
    tip: () => "The open is the noisiest part of the day. Lean on the opening range and VWAP rather than single candles.",
  },
];

/** The chart right before a guess, in a few words. */
function contextWords(ctx: CandleContext): string {
  const last = `${ctx.big ? "big " : ""}${COLOR_WORD[ctx.prev]}${ctx.wick !== "none" ? ` with a long ${ctx.wick} wick` : ""}`;
  const parts = [`last candle ${last}`];
  if (ctx.streak >= 3) parts.push(`${ctx.streak} ${COLOR_WORD[ctx.prev]} in a row`);
  if (ctx.vwap !== "none") parts.push(ctx.vwap === "at" ? "right at VWAP" : `${ctx.vwap} VWAP`);
  return parts.join(" · ");
}

type PatternRow = { label: string; tally: Tally; said: Call | null; was: Call | null; missCount: number; misses: number; tip: string };

/** How next-candle guesses go in each pattern, weakest first. */
function candlePatterns(guesses: CallRecord[]): PatternRow[] {
  return CANDLE_PATTERNS.map((pattern) => {
    const mine = guesses.filter((record) => record.ctx && pattern.test(record.ctx, record.call));
    const wrong = mine.filter((record) => !record.right);
    const counts = new Map<string, number>();
    for (const record of wrong) counts.set(`${record.call}>${record.actual}`, (counts.get(`${record.call}>${record.actual}`) ?? 0) + 1);
    const [top, missCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
    const [said, was] = top ? (top.split(">") as [Call, Call]) : [null, null];
    return { label: pattern.label, tally: tallyOf(mine), said, was, missCount, misses: wrong.length, tip: said && was ? pattern.tip(said, was) : "" };
  })
    .filter((row) => row.tally.answered > 0)
    .sort((a, b) => a.tally.correct / a.tally.answered - b.tally.correct / b.tally.answered);
}

function inDeck(kinds: string[], deck: Deck): boolean {
  if (deck === "mix") return true;
  const unpredictable = kinds.some((kind) => UNPREDICTABLE.has(kind));
  return deck === "choppy" ? unpredictable : !unpredictable;
}

function shuffle<T>(items: T[]): T[] {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

type Bucket = { dim: Dim; value: string; tally: Tally };

/** Accuracy per setup. */
function buckets(calls: CallRecord[]): Bucket[] {
  const map = new Map<string, Bucket>();
  for (const record of calls) {
    for (const { dim } of DIMS) {
      const value = String(record.setup[dim]);
      const key = `${dim}:${value}`;
      const bucket = map.get(key) ?? { dim, value, tally: { answered: 0, correct: 0 } };
      bucket.tally = bump(bucket.tally, record.right ? 1 : 0);
      map.set(key, bucket);
    }
  }
  return [...map.values()];
}

/** Setups with enough calls that are below the overall accuracy, worst first. */
function weakSpots(calls: CallRecord[]): Bucket[] {
  const overall = calls.length ? calls.filter((record) => record.right).length / calls.length : 0;
  return buckets(calls)
    .filter((bucket) => bucket.tally.answered >= MIN_SAMPLE && bucket.value !== "none" && bucket.tally.correct / bucket.tally.answered < overall)
    .sort((a, b) => a.tally.correct / a.tally.answered - b.tally.correct / b.tally.answered || b.tally.answered - a.tally.answered);
}

/** Recent calls in one spot: how many of the last 10 were right. */
function recentInSpot(calls: CallRecord[], drill: Drill): Tally {
  const recent = calls.filter((record) => String(record.setup[drill.dim]) === drill.value).slice(-10);
  return { answered: recent.length, correct: recent.filter((record) => record.right).length };
}

export function QuizApp() {
  const [index, setIndex] = useState<QuizIndex | null>(null);
  const [day, setDay] = useState<QuizDay | null>(null);
  const [cursor, setCursor] = useState(WARMUP);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [score, setScore] = useState<Tally>({ answered: 0, correct: 0 });
  const [stats, setStats] = useState<Stats | null>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>("5m");
  const [startMode, setStartMode] = useState<StartMode>("open");
  const [deck, setDeck] = useState<Deck>("patterns");
  const [deal, setDeal] = useState<Deal>("any");
  const [drill, setDrill] = useState<Drill | null>(null);
  /** Minutes in the day on screen that match the drill's setup. */
  const [drillMinutes, setDrillMinutes] = useState<number[]>([]);
  const [showLevels, setShowLevels] = useState(true);
  const [showVwap, setShowVwap] = useState(true);
  const [tab, setTab] = useState<"play" | "report" | "history">("play");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  /** One sitting with one quiz day; starts when a day is dealt or restarted. */
  const [session, setSession] = useState("");
  /** Bar by bar: step one candle at a time and hold a call until you change it. */
  /** Bar by bar: an optional reason for the next guess. */
  const [barReason, setBarReason] = useState("");
  const [held, setHeld] = useState<{ from: number; result: Result }[]>([]);

  useEffect(() => {
    setStats(loadStats());
    try {
      const prefs = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as {
        timeframe?: Timeframe;
        startMode?: StartMode;
        deck?: Deck;
        showLevels?: boolean;
        showVwap?: boolean;
      };
      if (prefs.timeframe === "1m" || prefs.timeframe === "5m") setTimeframe(prefs.timeframe);
      if (prefs.startMode === "open" || prefs.startMode === "random" || prefs.startMode === "first30") setStartMode(prefs.startMode);
      if (prefs.deck === "patterns" || prefs.deck === "choppy" || prefs.deck === "mix") setDeck(prefs.deck);
      if (typeof prefs.showLevels === "boolean") setShowLevels(prefs.showLevels);
      if (typeof prefs.showVwap === "boolean") setShowVwap(prefs.showVwap);
    } catch {
      /* ignore */
    }
    fetch("/quiz/index.json")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((body: QuizIndex) => setIndex(body))
      .catch(() => setError("Couldn’t load the quiz days. Refresh to try again."));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ timeframe, startMode, deck, showLevels, showVwap }));
    } catch {
      /* ignore */
    }
  }, [timeframe, startMode, deck, showLevels, showVwap]);

  const vwap = useMemo(() => (day ? vwapSeries(day) : null), [day]);
  const bands = useMemo(() => (day ? vwapBands(day) : null), [day]);

  /** 9:45, or with Random time any 5-minute mark from 10:00 to 3:30, so there's always 30 minutes left to call. */
  function startAt(next: QuizDay, mode: StartMode = startMode): number {
    if (mode === "first30") return FIRST_START;
    if (mode === "open") return WARMUP;
    const slots = Math.max(1, Math.floor((next.bars.length - 30 - 30) / 5) + 1);
    return 30 + 5 * Math.floor(Math.random() * slots);
  }

  function startDay(next: QuizDay, at?: number, matches: number[] = [], mode: StartMode = startMode) {
    setSession(new Date().toISOString());
    setDay(next);
    setCursor(at ?? startAt(next, mode));
    setDrillMinutes(matches);
    setReveal(null);
    setHeld([]);
    setBarReason("");
    setScore({ answered: 0, correct: 0 });
    setError("");
  }

  /** Saves notes onto one call, found by its sitting, day, minute and horizon. */
  /** Deletes played days (by sitting) or, with "earlier", the calls from before days were tracked, and takes them out of the totals. */
  function deleteGames(sessions: string[] | "earlier") {
    setStats((current) => {
      if (!current) return current;
      const gone = (record: CallRecord) => (sessions === "earlier" ? !record.session : !!record.session && sessions.includes(record.session));
      const removed = (current.calls ?? []).filter(gone);
      const next: Stats = {
        ...current,
        answered: Math.max(0, current.answered - removed.length),
        correct: Math.max(0, current.correct - removed.filter((record) => record.right).length),
        byHorizon: { ...current.byHorizon },
        byCall: { ...(current.byCall ?? {}) },
        byTimeframe: { ...current.byTimeframe },
        calls: (current.calls ?? []).filter((record) => !gone(record)),
        days: sessions === "earlier" ? current.days : current.days.filter((entry) => !entry.session || !sessions.includes(entry.session)),
      };
      const take = (tally: Tally | undefined, hit: boolean): Tally => ({
        answered: Math.max(0, (tally?.answered ?? 0) - 1),
        correct: Math.max(0, (tally?.correct ?? 0) - (hit ? 1 : 0)),
      });
      for (const record of removed) {
        next.byHorizon[String(record.horizon)] = take(next.byHorizon[String(record.horizon)], record.right);
        next.byCall![record.call] = take(next.byCall![record.call], record.right);
        const timeframe = current.days.find((entry) => entry.session === record.session)?.timeframe;
        if (timeframe) next.byTimeframe[timeframe] = take(next.byTimeframe[timeframe], record.right);
      }
      saveStats(next);
      return next;
    });
  }

  function saveNote(key: string, text: string) {
    setStats((current) => {
      if (!current) return current;
      const next = {
        ...current,
        calls: (current.calls ?? []).map((record) => (recordKey(record) === key ? { ...record, note: text.trim() ? text : undefined } : record)),
      };
      saveStats(next);
      return next;
    });
  }

  async function fetchDay(date: string): Promise<QuizDay> {
    const response = await fetch(`/quiz/${date}.json`);
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json()) as QuizDay;
  }

  /** Deal the next day by the chosen mode: any day in the deck, a day with moments that match the drill, or a missed day. */
  async function newDay(mode: Deal = deal, focus: Drill | null = drill, chosenDeck: Deck = deck, start: StartMode = startMode) {
    if (!index || index.days.length === 0) return;
    setNotice("");
    const recent = new Set((stats?.days ?? []).slice(-20).map((entry) => entry.date));
    const pool = index.days.filter((entry) => inDeck(entry.kinds, chosenDeck));
    const fresh = pool.filter((entry) => !recent.has(entry.date) && entry.date !== day?.date);
    try {
      if (mode === "missed") {
        const missed = (stats?.days ?? []).filter((entry) => entry.answered >= 3 && entry.correct / entry.answered < 0.5).map((entry) => entry.date);
        const unique = [...new Set(missed)].filter((date) => date !== day?.date && index.days.some((entry) => entry.date === date));
        if (unique.length) {
          startDay(await fetchDay(unique[Math.floor(Math.random() * unique.length)]), undefined, [], start);
          return;
        }
        setNotice("No missed days yet (days under 50% with at least 3 calls). Dealing any day.");
      }
      if (mode === "drill" && focus) {
        // Look through up to 10 days for moments that match the setup being drilled.
        const order = shuffle(fresh.length ? fresh : pool).slice(0, 10);
        for (const entry of order) {
          const next = await fetchDay(entry.date);
          const series = vwapSeries(next);
          const matches: number[] = [];
          for (let minute = start === "first30" ? FIRST_START : WARMUP; minute + 5 <= (start === "first30" ? FIRST_END : next.bars.length); minute += 5) {
            if (String(setupAt(next, minute, series)[focus.dim]) === focus.value) matches.push(minute);
          }
          if (matches.length) {
            startDay(next, matches[0], matches, start);
            return;
          }
        }
        setNotice(`No day in this deck has “${spotName(focus.dim, focus.value)}”. Try the Mix deck. Dealing any day.`);
      }
      const choices = fresh.length ? fresh : pool.length ? pool : index.days;
      startDay(await fetchDay(choices[Math.floor(Math.random() * choices.length)].date), undefined, [], start);
    } catch {
      setError("Couldn’t load that day. Try again.");
    }
  }

  useEffect(() => {
    if (index && !day) void newDay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  const total = day?.bars.length ?? SESSION;
  const openHour = startMode === "first30";
  /** Where this sitting ends: 10:30 in "9:30–10:30 only", otherwise the close. */
  const stop = openHour ? Math.min(FIRST_END, total) : total;
  const done = !!day && cursor >= stop;
  const priceNow = day ? day.bars[Math.min(cursor, total) - 1][3] : 0;
  const calls = stats?.calls ?? [];
  // Coaching while you play: your weak next-candle patterns, and which of them the chart is in right now.
  const candleGuesses = useMemo(() => calls.filter((record) => record.kind === "candle"), [calls]);
  const patternRows = useMemo(() => candlePatterns(candleGuesses), [candleGuesses]);
  const candleRate = candleGuesses.length ? candleGuesses.filter((record) => record.right).length / candleGuesses.length : 0;
  const weakRows = patternRows.filter((row) => row.tally.answered >= MIN_SAMPLE && row.tally.correct / row.tally.answered <= candleRate);
  const nowCtx = day && !done && cursor >= 1 ? candleContext(day, cursor, timeframe === "5m" ? 5 : 1, vwap, "up") : null;
  const headsUp = nowCtx
    ? CANDLE_PATTERNS.filter((pattern) => pattern.on === "setup" && pattern.test(nowCtx, "up"))
        .map((pattern) => {
          const row = weakRows.find((item) => item.label === pattern.label);
          const mine = candleGuesses.filter((record) => record.ctx && pattern.test(record.ctx, record.call));
          const counts = (["up", "flat", "down"] as Call[]).map((call) => ({ call, count: mine.filter((record) => record.actual === call).length }));
          const usual = counts.sort((a, b) => b.count - a.count)[0];
          return row ? { row, usual, total: mine.length } : null;
        })
        .filter((item): item is NonNullable<typeof item> => !!item)
        .sort((a, b) => a.row.tally.correct / a.row.tally.answered - b.row.tally.correct / b.row.tally.answered)
        .slice(0, 2)
    : [];
  const habit = weakRows.find((row) => CANDLE_PATTERNS.find((pattern) => pattern.label === row.label)?.on === "call");
  const drillProgress = drill ? recentInSpot(calls, drill) : null;
  const mastered = !!drillProgress && drillProgress.answered >= 10 && drillProgress.correct / drillProgress.answered >= MASTERY;


  /** Grades one call held from `from` to `to` on the trend over that stretch. */
  function grade(quizDay: QuizDay, from: number, to: number, call: Call, reason: string): Result {
    const start = quizDay.bars[from - 1][3];
    const change = quizDay.bars[to - 1][3] - start;
    const fit = trendLine(quizDay, from, to);
    const actual: Call = fit.change > FLAT ? "up" : fit.change < -FLAT ? "down" : "flat";
    return {
      horizon: to - from,
      call,
      to,
      change,
      pct: change / start,
      line: fit.line,
      trend: fit.change,
      actual,
      right: call === actual,
      why: describeMove(quizDay, from, to, quizDay === day ? vwap : vwapSeries(quizDay)),
      reason: reason.trim().slice(0, 500),
    };
  }

  /** Saves graded calls made at `from` to the all-time record and this sitting's entry. */
  function record(quizDay: QuizDay, from: number, results: Result[]) {
    const setup = setupAt(quizDay, from, quizDay === day ? vwap : vwapSeries(quizDay));
    const hits = results.filter((result) => result.right).length;
    const to = Math.max(...results.map((result) => result.to));
    setScore((current) => ({ answered: current.answered + results.length, correct: current.correct + hits }));
    setStats((current) => {
      const base = current ?? emptyStats();
      const next: Stats = { ...base, byHorizon: { ...base.byHorizon }, byCall: { ...(base.byCall ?? {}) }, byTimeframe: { ...base.byTimeframe } };
      const records: CallRecord[] = [];
      for (const result of results) {
        const hit = result.right ? 1 : 0;
        next.answered += 1;
        next.correct += hit;
        next.byTimeframe[timeframe] = bump(next.byTimeframe[timeframe], hit);
        next.byHorizon[String(result.horizon)] = bump(next.byHorizon[String(result.horizon)], hit);
        next.byCall![result.call] = bump(next.byCall![result.call], hit);
        records.push({
          session,
          at: new Date().toISOString(),
          date: quizDay.date,
          minute: from,
          horizon: result.horizon,
          call: result.call,
          actual: result.actual,
          right: result.right,
          setup,
          whatHappened: `it ${result.why.join(", then ")}`,
          ...(result.ctx ? { kind: "candle" as const, ctx: result.ctx } : {}),
          ...(result.reason ? { reason: result.reason } : {}),
        });
      }
      next.calls = [...(base.calls ?? []), ...records].slice(-10000);
      // Keep this sitting's entry up to date on every call, so leaving a day early still records it.
      const now = new Date().toISOString();
      const days = [...base.days];
      const found = days.findIndex((entry) => entry.session === session);
      const entry: DayEntry =
        found >= 0
          ? days[found]
          : { date: quizDay.date, kinds: quizDay.kinds, answered: 0, correct: 0, at: now, session, deck, timeframe, started: session, completed: false };
      const updated: DayEntry = { ...entry, answered: entry.answered + results.length, correct: entry.correct + hits, at: now, lastMinute: to, timeframe };
      if (found >= 0) days[found] = updated;
      else days.push(updated);
      next.days = days.slice(-1000);
      saveStats(next);
      return next;
    });
  }


  /** Bar by bar: the next candle: one minute, or the rest of the current 5-minute candle on the 5-min chart. */
  function nextBarEnd(): number {
    return Math.min(stop, cursor + (timeframe === "5m" ? 5 - (cursor % 5) : 1));
  }

  /** Bar by bar: guess the next candle, then show it and grade where its body sits against the last one. */
  function guessBar(call: Call) {
    if (!day || done) return;
    const from = cursor;
    const to = nextBarEnd();
    if (to <= from) return;
    const per = timeframe === "5m" ? 5 : 1;
    const next = candleBefore(day, to, to - from)!;
    const last = candleBefore(day, from, per);
    // Where the new candle's body sits against the last one's (by the middle of each body).
    const lastMid = last ? (last[0] + last[3]) / 2 : next[0];
    const nextMid = (next[0] + next[3]) / 2;
    const rate = nextMid / lastMid - 1;
    const actual: Call = last ? stepOf(last, next) : colorOf(next);
    const result: Result = {
      horizon: to - from,
      call,
      to,
      change: nextMid - lastMid,
      pct: rate,
      line: [lastMid, nextMid],
      trend: rate,
      actual,
      right: call === actual,
      why: describeMove(day, from, to, vwap),
      reason: barReason.trim().slice(0, 500),
      ctx: candleContext(day, from, timeframe === "5m" ? 5 : 1, vwap, call),
    };
    setHeld((current) => [...current, { from, result }]);
    record(day, from, [result]);
    setBarReason("");
    setCursor(to);
  }

  /** Bar by bar: show the next candle without a guess. */
  function skipBar() {
    if (!day || done) return;
    setCursor(nextBarEnd());
  }

  /** Reveal everything to the close and end the day. */
  function showRest() {
    if (!day || done) return;
    setCursor(Math.max(cursor, stop));
    setReveal(null);
  }


  /** Mark this sitting as played to the close. Sittings with no calls aren't kept. */
  function finishDay() {
    if (!day) return;
    setStats((current) => {
      const base = current ?? emptyStats();
      const found = base.days.findIndex((entry) => entry.session === session);
      if (found < 0) return base;
      const days = [...base.days];
      days[found] = { ...days[found], completed: true, at: new Date().toISOString() };
      const next = { ...base, days };
      saveStats(next);
      return next;
    });
  }

  function goOn() {
    if (!day) return;
    if (done) {
      finishDay();
      void newDay();
      return;
    }
    if (deal === "drill" && drillMinutes.length) {
      // Jump to the next moment in this day that matches the drill; none left ends the day.
      const next = drillMinutes.find((minute) => minute >= cursor && minute < stop && minute + 5 <= total);
      if (next === undefined) {
        setCursor(total);
        return;
      }
      setCursor(next);
    }
    setReveal(null);
  }

  /** Play the same day again from its start. Calls already scored stay in the all-time numbers. */
  function restartDay() {
    if (!day) return;
    const drilling = deal === "drill" && drillMinutes.length > 0;
    startDay(day, drilling ? drillMinutes[0] : undefined, drilling ? drillMinutes : []);
  }

  function startDrill(next: Drill) {
    setDrill(next);
    setDeal("drill");
    setTab("play");
    // A drill on a type of day needs the deck that has it; every other setup can come from any day.
    const target: Deck = next.dim === "kind" ? (UNPREDICTABLE.has(next.value) ? "choppy" : "patterns") : "mix";
    setDeck(target);
    void newDay("drill", next, target);
  }

  function replayDate(date: string) {
    setTab("play");
    setDeal("any");
    void fetchDay(date)
      .then((next) => startDay(next))
      .catch(() => setError("Couldn’t load that day."));
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (tab !== "play" || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const key = event.key.toLowerCase();
      if (!done) {
        if (key === "arrowup" || key === "h") guessBar("up");
        else if (key === "f") guessBar("flat");
        else if (key === "arrowdown" || key === "l") guessBar("down");
        else if (key === "arrowright" || key === "s") skipBar();
        else return;
      } else if (key === "enter" || key === " " || key === "arrowright" || key === "n") {
        goOn();
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function resetStats() {
    const fresh = emptyStats();
    saveStats(fresh);
    setStats(fresh);
  }


  return (
    <div className="shell qz-shell">
      <header className="topbar">
        <div className="brand">
          <p className="kicker">For Dao</p>
          <h1>
            <a href="/">Stock News Calendar</a>
          </h1>
        </div>
        <div className="top-actions">
          <nav className="view-switch" aria-label="Views">
            <a href="/">Calendar</a>
            <a href="/simulator">Simulator</a>
            <a href="/practice">Practice</a>
            <a href="/quiz" aria-current="page">
              Quiz
            </a>
          </nav>
        </div>
      </header>
      <main className="qz-main">
        <section className="qz-head">
          <div>
            <h2>Direction quiz</h2>
            <p className="qz-note">
              A random {index?.symbol ?? "TQQQ"} day from the past year. Guess whether the next candle’s body sits higher, lower or level (Flat) with the last one,
              see it, and keep going. The date shows when the day is over.
            </p>
          </div>
          <dl className="qz-stats">
            <div>
              <dt>All-time</dt>
              <dd>{stats && stats.answered ? `${pct(stats.correct / stats.answered)} right` : "—"}</dd>
              <dd className="qz-small">{stats ? `${stats.correct} of ${stats.answered} calls` : ""}</dd>
            </div>
            <div>
              <dt>This day</dt>
              <dd>{score.answered ? `${pct(score.correct / score.answered)} right` : "—"}</dd>
              <dd className="qz-small">{`${score.correct} of ${score.answered} calls`}</dd>
            </div>
          </dl>
        </section>

        <div className="pr-toggle" role="tablist" aria-label="Quiz">
          <button type="button" role="tab" aria-selected={tab === "play"} aria-pressed={tab === "play"} onClick={() => setTab("play")}>
            Play
          </button>
          <button type="button" role="tab" aria-selected={tab === "report"} aria-pressed={tab === "report"} onClick={() => setTab("report")}>
            Report card
          </button>
          <button type="button" role="tab" aria-selected={tab === "history"} aria-pressed={tab === "history"} onClick={() => setTab("history")}>
            History
          </button>
        </div>

        {tab === "report" ? (
          <ReportCard stats={stats} onDrill={startDrill} onReplay={replayDate} onReset={resetStats} />
        ) : tab === "history" ? (
          <HistoryView
            stats={stats}
            onReplay={replayDate}
            onNote={saveNote}
            onDelete={deleteGames}
            onImport={(imported) => {
              saveStats(imported);
              setStats(imported);
            }}
          />
        ) : (
          <>
            <div className="qz-controls">
              <div className="pr-toggle" role="group" aria-label="Days to deal">
                {DECKS.map((entry) => (
                  <button
                    key={entry.deck}
                    type="button"
                    aria-pressed={deck === entry.deck}
                    onClick={() => {
                      setDeck(entry.deck);
                      void newDay(deal, drill, entry.deck);
                    }}
                  >
                    {entry.label}
                  </button>
                ))}
              </div>
              <div className="pr-toggle" role="group" aria-label="How days are picked">
                <button
                  type="button"
                  aria-pressed={deal === "any"}
                  onClick={() => {
                    setDeal("any");
                    void newDay("any");
                  }}
                >
                  Any day
                </button>
                <button
                  type="button"
                  aria-pressed={deal === "drill"}
                  onClick={() => {
                    const worst = weakSpots(calls)[0];
                    if (!worst && !drill) {
                      setNotice(`Make a few more calls first (at least ${MIN_SAMPLE} in a setup) so the report card can find a weak spot.`);
                      return;
                    }
                    startDrill(drill ?? { dim: worst.dim, value: worst.value });
                  }}
                >
                  Drill my weak spot
                </button>
                <button
                  type="button"
                  aria-pressed={deal === "missed"}
                  onClick={() => {
                    setDeal("missed");
                    void newDay("missed");
                  }}
                >
                  Days I missed
                </button>
              </div>
            </div>
            <div className="qz-controls">
              <div className="pr-toggle" role="group" aria-label="Chart timeframe">
                {(["1m", "5m"] as Timeframe[]).map((value) => (
                  <button key={value} type="button" aria-pressed={timeframe === value} onClick={() => setTimeframe(value)}>
                    {value === "1m" ? "1 min" : "5 min"}
                  </button>
                ))}
              </div>
              <div className="pr-toggle" role="group" aria-label="Start each day at">
                <button type="button" aria-pressed={startMode === "open"} onClick={() => setStartMode("open")}>
                  Start 9:45
                </button>
                <button type="button" aria-pressed={startMode === "random"} onClick={() => setStartMode("random")}>
                  Start at a random time
                </button>
                <button
                  type="button"
                  aria-pressed={startMode === "first30"}
                  onClick={() => {
                    setStartMode("first30");
                    void newDay(deal, drill, deck, "first30");
                  }}
                >
                  9:30–10:30 only
                </button>
              </div>
              <div className="pr-toggle" role="group" aria-label="Day">
                <button type="button" aria-pressed={showLevels} onClick={() => setShowLevels((current) => !current)}>
                  Levels
                </button>
                <button type="button" aria-pressed={showVwap} onClick={() => setShowVwap((current) => !current)}>
                  VWAP + bands
                </button>
                <button type="button" onClick={restartDay} disabled={!day}>
                  Restart this day
                </button>
                <button type="button" onClick={() => void newDay()} disabled={!index}>
                  New day
                </button>
              </div>
            </div>

            {deal === "drill" && drill ? (
              <div className={mastered ? "qz-drill qz-drill-done" : "qz-drill"}>
                <p>
                  <b>Drilling: {spotName(drill.dim, drill.value)}.</b> The chart jumps to moments with this setup.{" "}
                  {drillProgress && drillProgress.answered
                    ? `Last ${drillProgress.answered} calls here: ${drillProgress.correct} right (${pct(drillProgress.correct / drillProgress.answered)}).`
                    : "No calls here yet."}{" "}
                  {mastered ? "You’ve got the hang of this one." : `Goal: ${pct(MASTERY)} of your last 10.`}
                </p>
                {mastered ? (
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      const next = weakSpots(calls).find((bucket) => !(bucket.dim === drill.dim && bucket.value === drill.value));
                      if (next) startDrill({ dim: next.dim, value: next.value });
                      else setNotice("No other weak spots right now.");
                    }}
                  >
                    Drill the next weak spot
                  </button>
                ) : null}
              </div>
            ) : null}
            {notice ? <p className="qz-note">{notice}</p> : null}
            {error ? <p className="qz-error">{error}</p> : null}
            {!day ? <p className="qz-note">Loading a day…</p> : null}

            <div className="qz-board">
              <div className="qz-charts">
                {day ? (
                  <>
                    <DailyContext day={day} done={done} />
                    <IntradayChart
                      day={day}
                      cursor={cursor}
                      timeframe={timeframe}
                      ahead={0}
                      reveal={null}
                      vwap={showVwap ? vwap : null}
                      bands={showVwap ? bands : null}
                      levels={showLevels ? fixedLevels(day) : []}
                      startZoom={openHour ? 60 : undefined}
                      horizons={[]}
                      held={held}
                      compact
                    />
                    {showLevels || (showVwap && vwap) ? (
                      <p className="qz-legend">
                        {showLevels ? <span className="qz-key qz-key-close">PC prior close</span> : null}
                        {showLevels ? <span className="qz-key qz-key-prior">PDH / PDL prior day high / low</span> : null}
                        {showLevels && day.pre ? <span className="qz-key qz-key-pre">PMH / PML pre-market high / low</span> : null}
                        {showVwap && vwap ? <span className="qz-key qz-key-vwap">VWAP</span> : null}
                        {showVwap && bands ? <span className="qz-key qz-key-band">VWAP ±1σ bands</span> : null}
                      </p>
                    ) : null}
                    <div className="qz-now">
                      <strong>{clock(Math.min(cursor, total))}</strong>
                      <span>
                        {day.symbol} ${priceNow.toFixed(2)} · day {signedPct(priceNow / day.before[day.before.length - 1][3] - 1)} vs prior close
                        {vwap && showVwap ? ` · VWAP ${money(vwap[Math.min(cursor, total) - 1])}` : ""}
                        {bands && showVwap
                          ? ` (bands ${money(bands.down[Math.min(cursor, total) - 1])}–${money(bands.up[Math.min(cursor, total) - 1])})`
                          : ""}
                      </span>
                    </div>
                  </>
                ) : null}
              </div>
              <div className="qz-side">
                {day && !done ? (
                  <div className="qz-ask">
                    <p className="qz-q">
                      {clock(cursor)} · ${priceNow.toFixed(2)}
                    </p>
                    <p className="qz-note">
                      Will candle <b>#{held.length + 1}</b> (the next {timeframe === "5m" ? "5-minute" : "1-minute"} candle, {clock(cursor)}) sit higher, lower, or level with the last candle’s body? Pick one to see it.
                    </p>
                    {headsUp.length ? (
                      <div className="qz-heads">
                        <p className="qz-heads-title">Heads up: you often miss this</p>
                        {headsUp.map(({ row, usual, total }) => (
                          <p key={row.label} className="qz-why">
                            <b>{row.label}</b>: you’re {row.tally.correct}/{row.tally.answered} ({pct(row.tally.correct / row.tally.answered)}). Here the next candle was{" "}
                            {CALL_WORD[usual.call].toLowerCase()} {usual.count} of {total} times.
                          </p>
                        ))}
                      </div>
                    ) : null}
                    <div className="qz-picks" role="group" aria-label="The next candle">
                      {CALLS.map(({ call, label, cls }) => (
                        <button key={call} type="button" className={`qz-pick ${cls}`} onClick={() => guessBar(call)}>
                          {label}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="text-btn qz-skip" onClick={skipBar}>
                      Show the next candle without guessing
                    </button>
                    <button type="button" className="text-btn qz-skip" onClick={showRest}>
                      {openHour ? "Show the rest, to 10:30" : "Show the rest of the day"}
                    </button>
                    {habit ? (
                      <p className="qz-note">
                        Habit to work on: <b>{habit.label.toLowerCase()}</b>, {habit.tally.correct}/{habit.tally.answered} right. {habit.tip}
                      </p>
                    ) : null}
                    <p className="qz-keys">Keys: ↑ higher · F flat (level) · ↓ lower · → skip a candle</p>
                  </div>
                ) : null}
                {day && done ? (
                  <div className="qz-result">
                    <div className="qz-done">
                      <h3>{prettyDate(day.date)}</h3>
                      <p className="qz-note">
                        {day.kinds.join(" · ")} on the daily chart. You were {score.answered ? pct(score.correct / score.answered) : "—"} right ({score.correct} of{" "}
                        {score.answered}).
                      </p>
                      {(() => {
                        const today = candlePatterns(held.map(({ from, result }) => ({ ...result, date: day.date, minute: from, setup: setupAt(day, from, vwap) }) as unknown as CallRecord)).filter(
                          (row) => row.tally.answered >= 3,
                        );
                        const worst = today[0];
                        const focus = weakRows[0];
                        return (
                          <>
                            {worst && worst.tally.correct / worst.tally.answered < 0.5 ? (
                              <p className="qz-why">
                                Missed most today: <b>{worst.label.toLowerCase()}</b> ({worst.tally.correct}/{worst.tally.answered}).
                              </p>
                            ) : null}
                            {focus ? (
                              <p className="qz-why">
                                Work on next: <b>{focus.label.toLowerCase()}</b>, {focus.tally.correct}/{focus.tally.answered} all-time. {focus.tip}
                              </p>
                            ) : null}
                          </>
                        );
                      })()}
                    </div>
                    <button type="button" className="qz-next" onClick={goOn}>
                      Next day
                    </button>
                    <p className="qz-keys">Key: Enter or Space for the next day</p>
                  </div>
                ) : null}
                {day && held.length ? (
                  <div className="qz-result">
                    <p className="qz-q">
                      Your guesses: {held.filter((item) => item.result.right).length} of {held.length} right
                    </p>
                    {held.map(({ from, result }, i) => {
                        const key = recordKey({ session, date: day.date, minute: from, horizon: result.horizon });
                        return (
                          <div key={key} className="qz-call">
                            <p className={result.right ? "qz-line qz-line-right" : "qz-line qz-line-wrong"}>
                              {result.right ? "✓" : "✗"} <b>#{i + 1}</b> <span className="qz-small">({clock(from)})</span> · you said {CALL_WORD[result.call]}, it was {CALL_WORD[result.actual]}
                            </p>
                            {result.right ? null : (
                              <NoteBox
                                value={calls.find((item) => recordKey(item) === key)?.note ?? ""}
                                onSave={(text) => saveNote(key, text)}
                                placeholder="Where did I go wrong?"
                              />
                            )}
                          </div>
                        );
                      })}
                  </div>
                ) : null}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

/** Market days loaded for the review, kept for the page's lifetime. */
const dayCache = new Map<string, Promise<QuizDay>>();

function loadDay(date: string): Promise<QuizDay> {
  let found = dayCache.get(date);
  if (!found) {
    found = fetch(`/quiz/${date}.json`).then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.json() as Promise<QuizDay>;
    });
    found.catch(() => dayCache.delete(date));
    dayCache.set(date, found);
  }
  return found;
}

/** The record as plain text, to paste into a chat with Claude for a review. */
function resultsText(calls: CallRecord[]): string {
  const line = (label: string, tally: Tally) =>
    `- ${label}: ${tally.correct}/${tally.answered} right (${tally.answered ? pct(tally.correct / tally.answered) : "—"})`;
  const out = [
    "My TQQQ direction quiz results. I guess whether the next candle's body (1-min or 5-min) sits higher, lower or level (Flat, body middles within ±0.03%) compared with the last candle's body (guesses before this change were graded by candle color), on replayed charts with VWAP ±1σ bands, volume, prior close/high/low, pre-market high/low and the 9:30–9:35 range. Older calls were Higher/Flat/Lower minutes ahead, graded on the trend.",
    "Please tell me why I'm wrong, which habits cost me the most and what to practice. Say so when a miss looks like noise.",
    "",
    "SUMMARY",
    line("All calls", tallyOf(calls)),
    ...HORIZONS.map((horizon) => line(`${long(horizon)} ahead`, tallyOf(calls.filter((record) => record.horizon === horizon)))),
    ...(["up", "flat", "down"] as Call[]).map((call) => line(`When I said ${CALL_WORD[call]}`, tallyOf(calls.filter((record) => record.call === call)))),
    line("Turnaround & trend days", tallyOf(calls.filter((record) => !UNPREDICTABLE.has(record.setup.kind)))),
    line("Unpredictable days", tallyOf(calls.filter((record) => UNPREDICTABLE.has(record.setup.kind)))),
    line("Last 30 calls", tallyOf(calls.slice(-30))),
    "",
    "WEAKEST SETUPS",
    ...weakSpots(calls)
      .slice(0, 5)
      .map((bucket) => line(spotName(bucket.dim, bucket.value), bucket.tally)),
    "",
    "NEXT-CANDLE PATTERNS (weakest first)",
    ...candlePatterns(calls.filter((record) => record.kind === "candle")).map(
      (row) => `${line(row.label, row.tally).slice(2)}${row.said && row.was ? `; most common miss: said ${CALL_WORD[row.said]}, was ${CALL_WORD[row.was]} (${row.missCount}×)` : ""}`,
    ).map((text) => `- ${text}`),
    "",
    "RECENT MISSES (newest first)",
  ];
  for (const record of calls.filter((item) => !item.right).slice(-40).reverse()) {
    const setup = DIMS.filter(({ dim }) => dim !== "kind" && record.setup[dim] !== "none").map(({ dim }) => spotName(dim, String(record.setup[dim])).toLowerCase());
    out.push(
      `- ${record.date} ${clock(record.minute)} (${record.setup.kind}), ${record.kind === "candle" ? `next ${record.horizon}-min candle` : `${long(record.horizon)} ahead`}${record.ctx ? ` (last candle ${COLOR_WORD[record.ctx.prev]}${record.ctx.big ? ", big" : ""}${record.ctx.wick !== "none" ? `, long ${record.ctx.wick} wick` : ""}${record.ctx.streak >= 3 ? `, ${record.ctx.streak} in a row` : ""})` : ""}: said ${CALL_WORD[record.call]}, was ${CALL_WORD[record.actual]}. ` +
        `Reason: ${record.reason ? `"${record.reason}"` : "none"}. Setup: ${setup.join(", ")}.${record.whatHappened ? ` After: ${record.whatHappened}.` : ""}${record.note ? ` My notes: "${record.note}"` : ""}`,
    );
  }
  return out.join("\n");
}

function Accuracy({ tally }: { tally: Tally }) {
  const rate = tally.answered ? tally.correct / tally.answered : NaN;
  return <td className={!tally.answered ? undefined : rate > 1 / 3 ? "qz-cell-right" : "qz-cell-wrong"}>{pct(rate)}</td>;
}

function tallyOf(records: CallRecord[]): Tally {
  return { answered: records.length, correct: records.filter((record) => record.right).length };
}

function ReportCard({
  stats,
  onDrill,
  onReplay,
  onReset,
}: {
  stats: Stats | null;
  onDrill: (drill: Drill) => void;
  onReplay: (date: string) => void;
  onReset: () => void;
}) {
  const calls = stats?.calls ?? [];
  const weak = weakSpots(calls.filter((record) => record.kind !== "candle")).slice(0, 3);
  const misses = calls.filter((record) => !record.right).slice(-10).reverse();

  const [copied, setCopied] = useState("");
  const rows = weak.map((bucket) => {
    const spotMisses = calls.filter((record) => String(record.setup[bucket.dim]) === bucket.value && !record.right);
    const counts = new Map<string, number>();
    for (const record of spotMisses) counts.set(`${record.call}>${record.actual}`, (counts.get(`${record.call}>${record.actual}`) ?? 0) + 1);
    const [top, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
    const [said, was] = top.split(">") as [Call, Call];
    return { bucket, name: spotName(bucket.dim, bucket.value), spotMisses, said, was, topCount };
  });
  if (!stats || calls.length === 0) {
    return (
      <section className="qz-report">
        <h3>Report card</h3>
        <p className="qz-note">Make some calls first. Every call is saved, and this page shows how you’re doing and why you miss.</p>
      </section>
    );
  }

  const guesses = calls.filter((record) => record.kind === "candle");
  const older = calls.filter((record) => record.kind !== "candle");
  const patterns = candlePatterns(guesses);
  const guessRate = guesses.length ? guesses.filter((record) => record.right).length / guesses.length : 0;
  const weakPatterns = patterns.filter((row) => row.tally.answered >= MIN_SAMPLE && row.tally.correct / row.tally.answered <= guessRate).slice(0, 5);
  const copycat = guesses.filter((record) => record.ctx && (record.ctx.move ?? record.ctx.prev) === record.actual).length;
  const summary = [
    { label: "All calls", tally: tallyOf(calls) },
    ...(guesses.length
      ? [
          { label: "Next-candle guesses", tally: tallyOf(guesses) },
          { label: "· on 1-min candles", tally: tallyOf(guesses.filter((record) => record.ctx?.per === 1)) },
          { label: "· on 5-min candles", tally: tallyOf(guesses.filter((record) => record.ctx?.per === 5)) },
          { label: "Last 30 guesses", tally: tallyOf(guesses.slice(-30)) },
        ]
      : []),
    ...(older.length ? [{ label: "Minutes-ahead calls (old mode)", tally: tallyOf(older) }] : []),
    { label: "Turnaround & trend days", tally: tallyOf(calls.filter((record) => !UNPREDICTABLE.has(record.setup.kind))) },
    { label: "Unpredictable days", tally: tallyOf(calls.filter((record) => UNPREDICTABLE.has(record.setup.kind))) },
  ];
  const missedDays = [...new Map(stats.days.filter((entry) => entry.answered >= 3).map((entry) => [entry.date, entry])).values()]
    .sort((a, b) => a.correct / a.answered - b.correct / b.answered)
    .slice(0, 6);

  function copyForClaude() {
    const text = resultsText(calls);
    navigator.clipboard
      .writeText(text)
      .then(() => setCopied("Copied. Paste it into your chat with Claude."))
      .catch(() => setCopied(text));
  }

  return (
    <section className="qz-report">
      <h3>Report card</h3>
      <table className="qz-table qz-summary">
        <thead>
          <tr>
            <th />
            <th>Calls</th>
            <th>Right</th>
            <th>Accuracy</th>
            <th>vs random (33%)</th>
          </tr>
        </thead>
        <tbody>
          {summary.map((row) => (
            <tr key={row.label}>
              <td>{row.label}</td>
              <td>{row.tally.answered}</td>
              <td>{row.tally.correct}</td>
              <Accuracy tally={row.tally} />
              <td>{row.tally.answered ? `${row.tally.correct / row.tally.answered >= 1 / 3 ? "+" : "−"}${Math.abs(Math.round((row.tally.correct / row.tally.answered - 1 / 3) * 100))} pts` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {guesses.length ? (
        <>
          <p className="qz-note">
            Just repeating the last move would have been right {pct(copycat / guesses.length)} of the time on your {guesses.length} guesses; you were right{" "}
            {pct(guessRate)}.
          </p>
          <h4>Patterns you keep missing</h4>
          {weakPatterns.length ? (
            <div className="qz-scroll">
              <table className="qz-table qz-wide">
                <thead>
                  <tr>
                    <th>Pattern</th>
                    <th>Accuracy</th>
                    <th>Most common miss</th>
                    <th>What to do</th>
                  </tr>
                </thead>
                <tbody>
                  {weakPatterns.map((row) => (
                    <tr key={row.label}>
                      <td>
                        <b>{row.label}</b>
                      </td>
                      <td>
                        {pct(row.tally.correct / row.tally.answered)} ({row.tally.correct}/{row.tally.answered})
                      </td>
                      <td>{row.said && row.was ? `Said ${CALL_WORD[row.said]}, was ${CALL_WORD[row.was]} (${row.missCount} of ${row.misses})` : "—"}</td>
                      <td className="qz-cell-text">{row.tip}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="qz-note">Keep guessing: a pattern needs {MIN_SAMPLE} guesses before it’s judged, and none is below your overall accuracy yet.</p>
          )}
          <details className="qz-earlier">
            <summary>Every pattern</summary>
            <table className="qz-table qz-wide">
              <tbody>
                {patterns.map((row) => (
                  <tr key={row.label}>
                    <td>{row.label}</td>
                    <td>
                      {row.tally.correct}/{row.tally.answered}
                    </td>
                    <Accuracy tally={row.tally} />
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      ) : null}

      {rows.length ? (
        <>
          <h4>Where you go wrong</h4>
          <div className="qz-scroll">
            <table className="qz-table qz-wide">
              <thead>
                <tr>
                  <th>Setup</th>
                  <th>Accuracy</th>
                  <th>Most common miss</th>
                  <th>Hint</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  return (
                    <tr key={row.name}>
                      <td>
                        <b>{row.name}</b>
                      </td>
                      <td>
                        {pct(row.bucket.tally.correct / row.bucket.tally.answered)} ({row.bucket.tally.correct}/{row.bucket.tally.answered})
                      </td>
                      <td>{row.said ? `Said ${CALL_WORD[row.said]}, went ${CALL_WORD[row.was]} (${row.topCount}×)` : "—"}</td>
                      <td className="qz-cell-text">
                        {row.said ? lesson(row.bucket, row.said, row.was) : ""}
                      </td>
                      <td>
                        <button type="button" className="text-btn" onClick={() => onDrill({ dim: row.bucket.dim, value: row.bucket.value })}>
                          Drill
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {misses.length ? (
        <>
          <h4>Recent misses</h4>
          <div className="qz-scroll">
            <table className="qz-table qz-wide">
              <thead>
                <tr>
                  <th>Market day</th>
                  <th>Call</th>
                  <th>Your reason</th>
                  <th>What happened</th>
                </tr>
              </thead>
              <tbody>
                {misses.map((record, i) => (
                  <tr key={`${recordKey(record)}-${i}`}>
                    <td>
                      {prettyDate(record.date)}
                      <br />
                      <span className="qz-small">{clock(record.minute)}</span>
                    </td>
                    <td>
                      {record.kind === "candle"
                        ? `Next ${record.horizon}-min candle: said ${CALL_WORD[record.call]}, was ${CALL_WORD[record.actual]}`
                        : `${short(record.horizon)}: said ${CALL_WORD[record.call]}, was ${CALL_WORD[record.actual]}`}
                    </td>
                    <td className="qz-cell-reason">{record.reason ?? "—"}</td>
                    <td className="qz-cell-text">
                      {record.whatHappened ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {missedDays.length ? (
        <>
          <h4>Days you missed most</h4>
          <table className="qz-table qz-wide">
            <thead>
              <tr>
                <th>Market day</th>
                <th>Type</th>
                <th>Right</th>
                <th>Accuracy</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {missedDays.map((entry) => (
                <tr key={entry.date}>
                  <td>{prettyDate(entry.date)}</td>
                  <td>{entry.kinds.join(", ")}</td>
                  <td>
                    {entry.correct}/{entry.answered}
                  </td>
                  <Accuracy tally={entry} />
                  <td>
                    <button type="button" className="text-btn" onClick={() => onReplay(entry.date)}>
                      Replay
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      <div className="qz-actions">
        <button type="button" className="text-btn" onClick={copyForClaude}>
          Copy my results for Claude
        </button>
        <button type="button" className="text-btn" onClick={onReset}>
          Reset report card and accuracy
        </button>
      </div>
      {copied.startsWith("Copied") ? <p className="qz-note">{copied}</p> : copied ? <textarea className="qz-reason-box" readOnly rows={8} value={copied} /> : null}
    </section>
  );
}

function download(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function playedOn(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function playedAt(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Every sitting by market day, with accuracy over time and a backup of the whole record. Opening a sitting shows its review. */
function HistoryView({
  stats,
  onReplay,
  onImport,
  onNote,
  onDelete,
}: {
  stats: Stats | null;
  onReplay: (date: string) => void;
  onImport: (stats: Stats) => void;
  onNote: (key: string, text: string) => void;
  onDelete: (sessions: string[] | "earlier") => void;
}) {
  const [message, setMessage] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const calls = stats?.calls ?? [];
  const sessions = (stats?.days ?? []).filter((entry) => entry.session && entry.answered > 0).slice().reverse();
  const earlier = calls.filter((record) => !record.session);

  // Accuracy by the calendar day you played.
  const byDate = new Map<string, Tally>();
  for (const record of calls) {
    if (!record.at) continue;
    const key = new Date(record.at).toISOString().slice(0, 10);
    byDate.set(key, bump(byDate.get(key), record.right ? 1 : 0));
  }
  const timeline = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-30);

  function importFile(file: File) {
    void file.text().then((text) => {
      try {
        const parsed = JSON.parse(text) as Stats;
        if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.days)) throw new Error("not a record");
        if (!window.confirm("Replace the record on this device with the one in this file?")) return;
        onImport({ ...emptyStats(), ...parsed });
        setMessage("Record restored.");
      } catch {
        setMessage("That file isn’t a Direction quiz record.");
      }
    });
  }

  const backup = (
    <div className="qz-actions">
      <button type="button" className="text-btn" onClick={() => stats && download("direction-quiz-record.json", stats)} disabled={!stats}>
        Back up my record
      </button>
      <label className="text-btn qz-file">
        Restore a backup
        <input
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) importFile(file);
          }}
        />
      </label>
    </div>
  );

  const opened = open ? sessions.find((entry) => entry.session === open) : undefined;
  if (opened) {
    const mine = calls.filter((record) => record.session === opened.session);
    const props = {
      entry: opened,
      calls: mine,
      onBack: () => setOpen(null),
      onReplay,
      onNote,
      onDelete: () => {
        if (window.confirm(`Delete the game on ${prettyDate(opened.date)}? This can’t be undone.`)) {
          onDelete([opened.session!]);
          setOpen(null);
        }
      },
    };
    return mine.length && mine.every((record) => record.kind === "candle") ? <CandleReview {...props} /> : <SessionReview {...props} />;
  }

  if (!stats || (calls.length === 0 && sessions.length === 0)) {
    return (
      <section className="qz-report">
        <h3>History</h3>
        <p className="qz-note">Every day you play will be listed here. Click one to see its charts and calls again.</p>
        {backup}
        {message ? <p className="qz-note">{message}</p> : null}
      </section>
    );
  }

  const right = calls.filter((record) => record.right).length;
  const quizDays = new Set(calls.map((record) => record.date)).size;
  const maxH = 140;

  return (
    <section className="qz-report">
      <h3>History</h3>
      <table className="qz-table qz-summary">
        <tbody>
          <tr>
            <td>Calls</td>
            <td>{calls.length}</td>
          </tr>
          <tr>
            <td>Right</td>
            <td>
              {right} ({pct(right / Math.max(1, calls.length))})
            </td>
          </tr>
          <tr>
            <td>Days played</td>
            <td>
              {sessions.length} ({sessions.filter((entry) => entry.completed).length} to the close)
            </td>
          </tr>
          <tr>
            <td>Different market days</td>
            <td>{quizDays}</td>
          </tr>
        </tbody>
      </table>

      {timeline.length ? (
        <>
          <h4>Accuracy by day you practiced</h4>
          <svg
            className="qz-timeline"
            width={Math.max(300, timeline.length * 60)}
            viewBox={`0 0 ${Math.max(300, timeline.length * 60)} ${maxH + 46}`}
            role="img"
            aria-label="Accuracy for each day you practiced"
          >
            <line className="qz-grid" x1={0} x2={Math.max(300, timeline.length * 60)} y1={maxH - maxH / 3} y2={maxH - maxH / 3} />
            {timeline.map(([date, tally], i) => {
              const rate = tally.correct / tally.answered;
              const h = Math.max(2, rate * maxH);
              return (
                <g key={date}>
                  <rect className={rate >= 1 / 3 ? "qz-bar-up" : "qz-bar-down"} x={i * 60 + 12} y={maxH - h} width={36} height={h} rx={4} />
                  <text className="qz-tick" x={i * 60 + 30} y={maxH - h - 6} textAnchor="middle">
                    {pct(rate)}
                  </text>
                  <text className="qz-tick" x={i * 60 + 30} y={maxH + 20} textAnchor="middle">
                    {new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "numeric", day: "numeric" })}
                  </text>
                  <text className="qz-tick qz-tick-small" x={i * 60 + 30} y={maxH + 40} textAnchor="middle">
                    {tally.answered} calls
                  </text>
                </g>
              );
            })}
          </svg>
          <p className="qz-note">The line marks 33%, what random guessing gets.</p>
        </>
      ) : null}

      <h4>Days you played</h4>
      <div className="qz-scroll">
        <table className="qz-table qz-wide qz-played">
          <thead>
            <tr>
              <th>Market day</th>
              <th>Type</th>
              <th>Right</th>
              <th>Accuracy</th>
              <th>Played</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sessions.map((entry) => (
              <tr key={entry.session} className="qz-row-link" onClick={() => setOpen(entry.session!)}>
                <td>
                  <b>{prettyDate(entry.date)}</b>
                </td>
                <td>{entry.kinds.join(", ")}</td>
                <td>
                  {entry.correct}/{entry.answered}
                </td>
                <Accuracy tally={entry} />
                <td className="qz-small">
                  {playedAt(entry.started ?? entry.at)}
                  {entry.completed ? " · to the close" : entry.lastMinute ? ` · stopped ${clock(entry.lastMinute)}` : ""}
                </td>
                <td>
                  <span className="qz-row-actions">
                    <button type="button" className="text-btn" onClick={() => setOpen(entry.session!)}>
                      Open
                    </button>
                    <button
                      type="button"
                      className="text-btn qz-delete"
                      onClick={(event) => {
                        event.stopPropagation();
                        if (window.confirm(`Delete the game on ${prettyDate(entry.date)} (${entry.correct}/${entry.answered} right)? This can’t be undone.`))
                          onDelete([entry.session!]);
                      }}
                    >
                      Delete
                    </button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {earlier.length ? (
        <details className="qz-earlier">
          <summary>
            Earlier calls, before days were tracked: {earlier.filter((record) => record.right).length} of {earlier.length} right
          </summary>
          <CallTable calls={earlier} showDate />
          <button
            type="button"
            className="text-btn qz-delete"
            onClick={() => window.confirm(`Delete these ${earlier.length} earlier calls? This can’t be undone.`) && onDelete("earlier")}
          >
            Delete these calls
          </button>
        </details>
      ) : null}
      {sessions.length ? (
        <div className="qz-actions">
          <button
            type="button"
            className="text-btn qz-delete"
            onClick={() =>
              window.confirm(`Delete all ${sessions.length} played days and their guesses? This can’t be undone.`) &&
              onDelete(sessions.map((entry) => entry.session!))
            }
          >
            Delete all played days
          </button>
        </div>
      ) : null}
      {backup}
      <p className="qz-note">Your record lives in this browser. Back it up to keep it safe, and restore it on another device to continue there.</p>
      {message ? <p className="qz-note">{message}</p> : null}
    </section>
  );
}

/** A next-candle game again: the chart with each guess marked, and every guess in order with what you picked and your notes. */
function CandleReview({
  entry,
  calls,
  onBack,
  onReplay,
  onNote,
  onDelete,
}: {
  entry: DayEntry;
  calls: CallRecord[];
  onBack: () => void;
  onReplay: (date: string) => void;
  onNote: (key: string, text: string) => void;
  onDelete: () => void;
}) {
  const [day, setDay] = useState<QuizDay | null>(null);
  const [failed, setFailed] = useState(false);
  /** The guess picked in the list; the chart shows up to and including its candle. */
  const [picked, setPicked] = useState<number | null>(null);
  const per = calls[0]?.ctx?.per ?? (entry.timeframe === "1m" ? 1 : 5);
  const [timeframe, setTimeframe] = useState<Timeframe>(per === 1 ? "1m" : "5m");

  useEffect(() => {
    loadDay(entry.date)
      .then(setDay)
      .catch(() => setFailed(true));
  }, [entry.date]);

  const vwap = useMemo(() => (day ? vwapSeries(day) : null), [day]);
  const bands = useMemo(() => (day ? vwapBands(day) : null), [day]);
  const guesses = calls.slice().sort((a, b) => a.minute - b.minute);
  const lastEnd = Math.max(...guesses.map((record) => record.minute + record.horizon));
  const cursor = picked === null ? lastEnd : guesses[picked].minute + guesses[picked].horizon;
  const marks = guesses
    .map((record, i) => ({ record, num: i + 1 }))
    .filter(({ record }) => record.minute + record.horizon <= cursor)
    .map(({ record, num }) => ({
      num,
      from: record.minute,
      result: {
        horizon: record.horizon,
        call: record.call,
        to: record.minute + record.horizon,
        change: 0,
        pct: 0,
        actual: record.actual,
        right: record.right,
        why: [],
        reason: "",
        line: [0, 0] as [number, number],
        trend: 0,
      },
    }));
  const right = guesses.filter((record) => record.right).length;

  return (
    <section className="qz-report qz-review">
      <div className="qz-review-head">
        <button type="button" className="text-btn" onClick={onBack}>
          ← All days
        </button>
        <h3>{prettyDate(entry.date)}</h3>
        <p className="qz-note">
          {entry.kinds.join(", ")} · {right} of {guesses.length} right ({pct(right / Math.max(1, guesses.length))}) · played {playedAt(entry.started ?? entry.at)}
        </p>
      </div>
      {failed ? <p className="qz-error">Couldn’t load this day’s chart.</p> : null}
      {!day && !failed ? <p className="qz-note">Loading the day…</p> : null}
      {day ? (
        <div className="qz-board">
          <div className="qz-charts">
            <div className="qz-controls">
              <div className="pr-toggle" role="group" aria-label="Chart timeframe">
                {(["1m", "5m"] as Timeframe[]).map((value) => (
                  <button key={value} type="button" aria-pressed={timeframe === value} onClick={() => setTimeframe(value)}>
                    {value === "1m" ? "1 min" : "5 min"}
                  </button>
                ))}
              </div>
              {picked !== null ? (
                <button type="button" className="text-btn" onClick={() => setPicked(null)}>
                  Show the whole game
                </button>
              ) : null}
            </div>
            <IntradayChart
              day={day}
              cursor={Math.min(cursor, day.bars.length)}
              timeframe={timeframe}
              ahead={0}
              reveal={null}
              vwap={vwap}
              bands={bands}
              levels={fixedLevels(day)}
              horizons={[]}
              held={marks}
              compact
              startZoom={60}
            />
          </div>
          <div className="qz-side">
            <div className="qz-result">
              <p className="qz-q">
                Your guesses: {right} of {guesses.length} right
              </p>
              <p className="qz-note">Tap a guess to see the chart at that candle.</p>
              {guesses.map((record, i) => {
                const key = recordKey(record);
                return (
                  <div key={key} className={picked === i ? "qz-call qz-call-picked" : "qz-call"}>
                    <button type="button" className={`qz-line-btn ${record.right ? "qz-line qz-line-right" : "qz-line qz-line-wrong"}`} onClick={() => setPicked(i)}>
                      {record.right ? "✓" : "✗"} <b>#{i + 1}</b> <span className="qz-small">({clock(record.minute)})</span> · you said {CALL_WORD[record.call]}, it was {CALL_WORD[record.actual]}
                    </button>
                    {record.right && !record.note ? null : (
                      <NoteBox value={record.note ?? ""} onSave={(text) => onNote(key, text)} placeholder="Where did I go wrong?" />
                    )}
                  </div>
                );
              })}
            </div>
            <button type="button" className="text-btn" onClick={() => onReplay(entry.date)}>
              Play this day again
            </button>
            <button type="button" className="text-btn qz-delete" onClick={onDelete}>
              Delete this game
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** One played day again: the same charts at each call, what happened, and your reasons. */
function SessionReview({
  entry,
  calls,
  onBack,
  onReplay,
  onNote,
  onDelete,
}: {
  entry: DayEntry;
  calls: CallRecord[];
  onBack: () => void;
  onReplay: (date: string) => void;
  onNote: (key: string, text: string) => void;
  onDelete: () => void;
}) {
  const [day, setDay] = useState<QuizDay | null>(null);
  const [failed, setFailed] = useState(false);
  const [step, setStep] = useState(0);
  const [after, setAfter] = useState(true);
  const [timeframe, setTimeframe] = useState<Timeframe>(entry.timeframe ?? "5m");

  useEffect(() => {
    loadDay(entry.date)
      .then(setDay)
      .catch(() => setFailed(true));
  }, [entry.date]);

  const moments = useMemo(() => {
    const map = new Map<number, CallRecord[]>();
    for (const record of calls) map.set(record.minute, [...(map.get(record.minute) ?? []), record]);
    return [...map.entries()].map(([minute, records]) => ({ minute, records }));
  }, [calls]);
  const moment = moments[Math.min(step, moments.length - 1)];
  const vwap = useMemo(() => (day ? vwapSeries(day) : null), [day]);
  const bands = useMemo(() => (day ? vwapBands(day) : null), [day]);
  const reveal = day && moment && moment.minute <= day.bars.length ? rebuildReveal(day, moment.minute, moment.records, vwap) : null;
  const right = calls.filter((record) => record.right).length;
  const cursor = reveal ? (after ? reveal.to : reveal.from) : 0;

  return (
    <section className="qz-report qz-review">
      <div className="qz-review-head">
        <button type="button" className="text-btn" onClick={onBack}>
          ← All days
        </button>
        <h3>{prettyDate(entry.date)}</h3>
        <p className="qz-note">
          {entry.kinds.join(", ")} · {right} of {calls.length} right ({pct(right / Math.max(1, calls.length))}) · played {playedAt(entry.started ?? entry.at)}
        </p>
      </div>
      {failed ? <p className="qz-error">Couldn’t load this day’s chart.</p> : null}
      {!day && !failed ? <p className="qz-note">Loading the day…</p> : null}
      {moments.length ? (
        <div className="qz-moments" role="group" aria-label="Calls in this day">
          {moments.map((item, i) => {
            const hits = item.records.filter((record) => record.right).length;
            return (
              <button
                key={item.minute}
                type="button"
                aria-pressed={i === step}
                className={hits === item.records.length ? "qz-moment qz-moment-right" : hits === 0 ? "qz-moment qz-moment-wrong" : "qz-moment"}
                onClick={() => setStep(i)}
              >
                {clock(item.minute)} · {hits}/{item.records.length}
              </button>
            );
          })}
        </div>
      ) : null}
      {day && reveal ? (
        <>
          <div className="qz-controls">
            <div className="pr-toggle" role="group" aria-label="Show">
              <button type="button" aria-pressed={!after} onClick={() => setAfter(false)}>
                What I saw
              </button>
              <button type="button" aria-pressed={after} onClick={() => setAfter(true)}>
                What happened
              </button>
            </div>
            <div className="pr-toggle" role="group" aria-label="Chart timeframe">
              {(["1m", "5m"] as Timeframe[]).map((value) => (
                <button key={value} type="button" aria-pressed={timeframe === value} onClick={() => setTimeframe(value)}>
                  {value === "1m" ? "1 min" : "5 min"}
                </button>
              ))}
            </div>
            <div className="pr-toggle" role="group" aria-label="Step through calls">
              <button type="button" disabled={step === 0} onClick={() => setStep((current) => Math.max(0, current - 1))}>
                ← Previous call
              </button>
              <button type="button" disabled={step >= moments.length - 1} onClick={() => setStep((current) => Math.min(moments.length - 1, current + 1))}>
                Next call →
              </button>
            </div>
          </div>
          <div className="qz-board">
            <div className="qz-charts">
              <DailyContext day={day} done={false} />
              <IntradayChart
                day={day}
                cursor={cursor}
                timeframe={timeframe}
                ahead={after ? 0 : Math.max(...reveal.results.map((result) => result.horizon))}
                reveal={after ? reveal : null}
                vwap={vwap}
                bands={bands}
                levels={fixedLevels(day)}
              />
              <div className="qz-now">
                <strong>{clock(reveal.from)}</strong>
                <span>
                  {day.symbol} ${day.bars[reveal.from - 1][3].toFixed(2)} at the call
                  {vwap ? ` · VWAP ${money(vwap[reveal.from - 1])}` : ""}
                </span>
              </div>
            </div>
            <div className="qz-side">
              <div className="qz-result">
                <p className="qz-q">
                  Call {step + 1} of {moments.length}: {reveal.results.filter((result) => result.right).length} of {reveal.results.length} right
                </p>
                <p className="qz-clue">{reveal.clue}</p>
                {reveal.results.map((result) => {
                  return (
                    <div key={result.horizon} className="qz-call">
                      <p className={result.right ? "qz-line qz-line-right" : "qz-line qz-line-wrong"}>
                        <span className={`qz-tag qz-tag-${result.horizon}`}>{short(result.horizon)}</span> {result.right ? "✓" : "✗"} <b>{long(result.horizon)}</b> (
                        {clock(result.to)}): you said {CALL_WORD[result.call]}, it was {CALL_WORD[result.actual]} (trend {signedPct(result.trend)})
                      </p>
                      {result.reason ? <p className="qz-yours">Your reason: “{result.reason}”</p> : null}
                      <p className="qz-why">What happened: it {result.why.join(", then ")}.</p>
                      {(() => {
                        const record = moment.records.find((item) => item.horizon === result.horizon);
                        return record ? <NoteBox value={record.note ?? ""} onSave={(text) => onNote(recordKey(record), text)} /> : null;
                      })()}
                    </div>
                  );
                })}
              </div>
              <button type="button" className="text-btn" onClick={() => onReplay(entry.date)}>
                Play this day again
              </button>
              <button type="button" className="text-btn qz-delete" onClick={onDelete}>
                Delete this game
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

/** A saved notes box for one call: paste an explanation or write your own. Saves as you type. */
function NoteBox({ value, onSave, placeholder }: { value: string; onSave: (text: string) => void; placeholder?: string }) {
  const [text, setText] = useState(value);
  const [state, setState] = useState<"" | "saving" | "saved">("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setText(value), [value]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  function save(next: string) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    onSave(next.slice(0, 4000));
    setState("saved");
  }
  return (
    <div className="qz-notebox">
      <textarea
        className="qz-reason-box qz-note-box"
        aria-label="Why: notes for this call"
        placeholder={placeholder ?? "Why? Paste the explanation here, or write your own notes. Saves automatically."}
        value={text}
        rows={text ? Math.min(10, 2 + Math.floor(text.length / 60)) : 1}
        maxLength={4000}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          setState("saving");
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => save(next), 600);
        }}
        onBlur={() => timer.current && save(text)}
      />
      {state ? <span className="qz-small">{state === "saving" ? "Saving…" : "Saved"}</span> : null}
    </div>
  );
}

function CallTable({ calls, showDate = false }: { calls: CallRecord[]; showDate?: boolean }) {
  if (!calls.length) return <p className="qz-note">No calls saved.</p>;
  return (
    <table className="qz-table qz-calls">
      <thead>
        <tr>
          {showDate ? <th>Market day</th> : null}
          <th>Time</th>
          <th>Ahead</th>
          <th>You said</th>
          <th>It was</th>
          <th>Result</th>
          <th>Your reason</th>
        </tr>
      </thead>
      <tbody>
        {calls.map((record, i) => (
          <tr key={`${record.minute}-${record.horizon}-${i}`}>
            {showDate ? <td>{prettyDate(record.date)}</td> : null}
            <td>{clock(record.minute)}</td>
            <td>{short(record.horizon)}</td>
            <td>{CALL_WORD[record.call]}</td>
            <td>{CALL_WORD[record.actual]}</td>
            <td className={record.right ? "qz-cell-right" : "qz-cell-wrong"}>{record.right ? "✓" : "✗"}</td>
            <td className="qz-cell-reason">{record.reason ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A plain-language hint for the most common miss in a setup. */
function lesson(bucket: Bucket, said: Call, was: Call): string {
  if (said === "flat") return "You expected it to stall here, but it kept moving. Look for a level it can run to before calling Flat.";
  if (was === "flat") return "It stalled instead. Near a level or in a tight range, Flat is often the better call.";
  if (bucket.dim === "trend" && ((bucket.value === "falling" && said === "up") || (bucket.value === "rising" && said === "down")))
    return "You called a turn against the last 15 minutes, and the move kept going. Wait for a level to hold before fading a trend.";
  if (bucket.dim === "extreme" && bucket.value === "high" && said === "up") return "At the day’s high, breakouts here often failed. Wait for a close above it.";
  if (bucket.dim === "extreme" && bucket.value === "low" && said === "down") return "At the day’s low, breakdowns here often bounced. Wait for a close below it.";
  if (bucket.dim === "vwap") return "Price often snaps back toward VWAP when it gets stretched away from it.";
  return "Replay these moments and look at which level price was near when you called.";
}

const W = 1000;
/** Zoom steps: minutes of the day shown before "now" (the last is the whole day). */
const ZOOMS = [15, 30, 60, 90, 180, SESSION];

function Candles({ bars, x, y, width }: { bars: Ohlc[]; x: (i: number) => number; y: (price: number) => number; width: number }) {
  return (
    <>
      {bars.map((bar, i) => {
        const [o, h, l, c] = bar;
        const up = c >= o;
        const top = y(Math.max(o, c));
        const bottom = y(Math.min(o, c));
        const cls = up ? "qz-c-up" : "qz-c-down";
        return (
          <g key={i} className={cls}>
            <line x1={x(i)} x2={x(i)} y1={y(h)} y2={y(l)} strokeWidth={Math.max(1, width / 5)} />
            <rect x={x(i) - width / 2} y={top} width={width} height={Math.max(1, bottom - top)} />
          </g>
        );
      })}
    </>
  );
}

function IntradayChart({
  day,
  cursor,
  timeframe,
  ahead,
  reveal,
  vwap,
  bands,
  levels,
  startZoom,
  horizons = HORIZONS,
  held,
  compact = false,
}: {
  day: QuizDay;
  cursor: number;
  timeframe: Timeframe;
  ahead: number;
  reveal: Reveal | null;
  vwap: number[] | null;
  bands: Bands | null;
  levels: Level[];
  /** Start zoomed to this many minutes (both timeframes); changes reset the zoom. */
  startZoom?: number;
  /** The horizons marked ahead of "now". */
  horizons?: number[];
  /** Bar by bar: candles already guessed, marked ✓ or ✗. */
  held?: { from: number; result: Result; num?: number }[];
  /** Leave only a little room ahead of "now" (bar by bar has no calls to mark there). */
  compact?: boolean;
}) {
  // Volume gets its own strip under the candles, above the time axis.
  const axis = 44;
  const volH = day.vol ? 72 : 0;
  const H = 420 + volH;
  const top = 24;
  const bottom = axis + volH;
  const right = 96;
  const total = day.bars.length;
  const shownCount = Math.min(cursor, total);
  const shown = day.bars.slice(0, shownCount);
  // Zoom: how many minutes before "now" are on screen. The whole day is the widest.
  const [zooms, setZooms] = useState<Record<Timeframe, number>>(startZoom ? { "1m": startZoom, "5m": startZoom } : { "1m": 90, "5m": SESSION });
  useEffect(() => {
    setZooms(startZoom ? { "1m": startZoom, "5m": startZoom } : { "1m": 90, "5m": SESSION });
  }, [startZoom]);
  const zoom = zooms[timeframe];
  const level = ZOOMS.indexOf(zoom);
  const zoomTo = (next: number) => setZooms((current) => ({ ...current, [timeframe]: ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, next))] }));
  const frame = useRef<HTMLElement>(null);
  useEffect(() => {
    // A trackpad pinch (or Ctrl + scroll) over the chart zooms it instead of the page.
    const element = frame.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZooms((current) => {
        const at = ZOOMS.indexOf(current[timeframe]);
        const next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, at + (event.deltaY > 0 ? 1 : -1)))];
        return { ...current, [timeframe]: next };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [timeframe]);

  const view = useMemo(() => {
    const per = timeframe === "5m" ? 5 : 1;
    if (zoom >= SESSION) return { bars: per === 5 ? aggregate(shown, 5) : shown, slots: Math.ceil(SESSION / per), firstMinute: 0, per };
    // The last `zoom` minutes plus room for the furthest call (30 minutes).
    const first = Math.max(0, Math.floor((shown.length - zoom) / per) * per);
    // Only as much past as exists (early in the day that's a few minutes), plus a little room ahead.
    const past = Math.max(Math.min(zoom, shown.length - first), 10);
    const room = compact ? Math.max(2 * per, Math.round(past * 0.2)) : Math.max(30, ahead);
    const recent = shown.slice(first);
    return { bars: per === 5 ? aggregate(recent, 5) : recent, slots: Math.ceil((past + room) / per) + 1, firstMinute: first, per };
  }, [shown, timeframe, zoom, ahead, compact]);

  const prices = view.bars.flatMap((bar) => [bar[1], bar[2]]);
  const lowSeen = Math.min(...prices);
  const highSeen = Math.max(...prices);
  const span = highSeen - lowSeen || highSeen * 0.01;
  // Show a level only when it's reasonably near; far away it would squash the candles.
  const near = (price: number) => price >= lowSeen - span * 1.2 && price <= highSeen + span * 1.2;
  const shownLevels = levels.filter((level) => near(level.price));
  const vwapPoints = vwap ? vwap.slice(view.firstMinute, shownCount) : [];
  const upPoints = bands ? bands.up.slice(view.firstMinute, shownCount) : [];
  const downPoints = bands ? bands.down.slice(view.firstMinute, shownCount) : [];
  const vwapNear = [...vwapPoints, ...upPoints, ...downPoints].filter(near);
  let min = Math.min(lowSeen, ...shownLevels.map((level) => level.price), ...vwapNear);
  let max = Math.max(highSeen, ...shownLevels.map((level) => level.price), ...vwapNear);
  const pad = (max - min || max * 0.01) * 0.08;
  min -= pad;
  max += pad;
  const plotW = W - right;
  const step = plotW / view.slots;
  const x = (i: number) => step * (i + 0.5);
  const y = (price: number) => top + ((max - price) / (max - min)) * (H - top - bottom);
  const clampY = (price: number) => Math.min(H - bottom, Math.max(top, y(price)));
  const width = Math.max(1.5, Math.min(14, step * 0.6));
  const nowX = step * view.bars.length;
  const aheadW = Math.min(plotW - nowX, (ahead / view.per) * step);
  const ticks = Array.from({ length: 4 }, (_, i) => min + ((i + 0.5) * (max - min)) / 4);
  const timeMarks: number[] = [];
  const spanMinutes = view.slots * view.per;
  const markEvery = spanMinutes <= 60 ? 10 : spanMinutes <= 150 ? 15 : spanMinutes <= 240 ? 30 : 60;
  for (let minute = 0; minute <= SESSION; minute += markEvery) {
    const slot = (minute - view.firstMinute) / view.per;
    if (slot >= 0 && slot <= view.slots) timeMarks.push(minute);
  }
  const xAt = (minute: number) => ((minute - view.firstMinute) / view.per) * step;
  // Level tags sit on the price axis, nudged apart so they don't overlap.
  const labelled = [...shownLevels].sort((a, b) => y(a.price) - y(b.price));
  let lastLabel = -Infinity;
  const labelY = labelled.map((level) => {
    const at = Math.max(y(level.price), lastLabel + 22);
    lastLabel = at;
    return at;
  });
  const tickHidden = (tick: number) => labelY.some((at) => Math.abs(at - y(tick)) < 16);
  const line = (points: number[]) => points.map((value, i) => `${i ? "L" : "M"}${xAt(view.firstMinute + i + 0.5).toFixed(1)} ${clampY(value).toFixed(1)}`).join(" ");
  const vwapPath = line(vwapPoints);
  const upPath = line(upPoints);
  const downPath = line(downPoints);
  // The shaded zone between the bands: along the upper band, then back along the lower one.
  const bandFill =
    upPoints.length > 1
      ? `${upPath} ${downPoints
          .map((value, i) => [xAt(view.firstMinute + i + 0.5), clampY(value)] as const)
          .reverse()
          .map(([px, py]) => `L${px.toFixed(1)} ${py.toFixed(1)}`)
          .join(" ")} Z`
      : "";

  return (
    <figure className="qz-chart" ref={frame}>
      <div className="qz-zoom" role="group" aria-label="Zoom">
        <button type="button" aria-label="Zoom in" disabled={level <= 0} onClick={() => zoomTo(level - 1)}>
          +
        </button>
        <span>{zoom >= SESSION ? "Whole day" : zoom >= 60 ? `${zoom / 60} hr` : `${zoom} min`}</span>
        <button type="button" aria-label="Zoom out" disabled={level >= ZOOMS.length - 1} onClick={() => zoomTo(level + 1)}>
          −
        </button>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${day.symbol} ${timeframe === "5m" ? "5-minute" : "1-minute"} chart up to ${clock(shownCount)}`}>
        {!reveal && cursor < total && ahead > 0 ? <rect className="qz-ahead" x={nowX} y={top} width={Math.max(0, aheadW)} height={H - top - bottom} /> : null}
        {!reveal && cursor < total
          ? horizons.filter((horizon) => cursor + horizon <= total).map((horizon, i) => (
              <g key={horizon}>
                <line className={`qz-mark qz-mark-${horizon}`} x1={xAt(cursor + horizon)} x2={xAt(cursor + horizon)} y1={H - bottom - 14} y2={H - bottom} />
                <text className={`qz-marklabel qz-mark-${horizon}`} x={xAt(cursor + horizon)} y={H - bottom - 18 - (i % 2) * 18} textAnchor="middle">
                  {short(horizon)}
                </text>
              </g>
            ))
          : null}
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="qz-grid" x1={0} x2={plotW} y1={y(tick)} y2={y(tick)} />
            {tickHidden(tick) ? null : (
              <text className="qz-tick" x={plotW + 8} y={y(tick) + 5}>
                {tick.toFixed(2)}
              </text>
            )}
          </g>
        ))}
        {timeMarks.map((minute) => (
          <text key={minute} className="qz-tick" x={Math.max(0, xAt(minute))} y={H - 8} textAnchor={xAt(minute) < 40 ? "start" : "middle"}>
            {clock(minute)}
          </text>
        ))}
        {labelled.map((level) => (
          <line key={level.key} className={`qz-level ${level.cls}`} x1={0} x2={plotW} y1={y(level.price)} y2={y(level.price)} />
        ))}
        {bandFill ? <path className="qz-band-fill" d={bandFill} /> : null}
        {upPath ? <path className="qz-band" d={upPath} /> : null}
        {downPath ? <path className="qz-band" d={downPath} /> : null}
        {vwapPath ? <path className="qz-vwap" d={vwapPath} /> : null}
        {reveal ? <rect className="qz-revealed" x={xAt(reveal.from)} y={top} width={Math.max(0, xAt(reveal.to) - xAt(reveal.from))} height={H - top - bottom} /> : null}
        {reveal
          ? reveal.results.map((result) => (
              <line
                key={result.horizon}
                className={`qz-move qz-move-${result.horizon}`}
                x1={xAt(reveal.from - 0.5)}
                x2={xAt(result.to - 0.5)}
                y1={y(result.line[0])}
                y2={y(result.line[1])}
              />
            ))
          : null}
        <Candles bars={view.bars} x={x} y={y} width={width} />
        {volH
          ? (() => {
              const vols = view.bars.map((_, i) => {
                const start = view.firstMinute + i * view.per;
                return day.vol!.slice(start, Math.min(start + view.per, shownCount)).reduce((sum, value) => sum + value, 0);
              });
              const most = Math.max(1, ...vols);
              const base = H - axis - 4;
              const room = volH - 14;
              return (
                <g>
                  <line className="qz-grid" x1={0} x2={plotW} y1={base} y2={base} />
                  <text className="qz-tick qz-vol-label" x={4} y={H - bottom + 18}>
                    Volume
                  </text>
                  <text className="qz-tick qz-vol-label" x={plotW + 8} y={base - room + 10}>
                    {most >= 1e6 ? `${(most / 1e6).toFixed(1)}M` : `${Math.round(most / 1e3)}k`}
                  </text>
                  {vols.map((value, i) => {
                    const h = Math.max(1, (value / most) * room);
                    const bar = view.bars[i];
                    return (
                      <rect
                        key={i}
                        className={bar[3] >= bar[0] ? "qz-vol qz-vol-up" : "qz-vol qz-vol-down"}
                        x={x(i) - width / 2}
                        y={base - h}
                        width={width}
                        height={h}
                      />
                    );
                  })}
                </g>
              );
            })()
          : null}
        {held?.map(({ from, result, num }, i) => {
          if (from < view.firstMinute) return null;
          const top = Math.max(...day.bars.slice(from, result.to).map((bar) => bar[1]));
          const cx = xAt((from + result.to) / 2);
          return (
            <g key={`${from}-${result.to}`}>
              <text className="qz-bar-num" x={cx} y={y(top) - 24} textAnchor="middle">
                {num ?? i + 1}
              </text>
              <text className={result.right ? "qz-bar-mark qz-bar-mark-right" : "qz-bar-mark qz-bar-mark-wrong"} x={cx} y={y(top) - 8} textAnchor="middle">
                {result.right ? "✓" : "✗"}
              </text>
            </g>
          );
        })}
        {labelled.map((level, i) => (
          <g key={level.key}>
            <rect className={`qz-level-tag ${level.cls}`} x={plotW + 2} y={labelY[i] - 10} width={right - 4} height={20} rx={4} />
            <text className="qz-level-tagtext" x={plotW + 6} y={labelY[i] + 5}>
              {level.code} {level.price.toFixed(2)}
            </text>
          </g>
        ))}
        {reveal
          ? (() => {
              // Labels go right of the "now" line, past the candles, nudged apart so they don't overlap.
              const sorted = [...reveal.results].sort((a, b) => y(a.line[1]) - y(b.line[1]));
              let last = -Infinity;
              const at = new Map(
                sorted.map((result) => {
                  const spot = Math.max(y(result.line[1]) + 6, last + 22);
                  last = spot;
                  return [result.horizon, spot] as const;
                }),
              );
              return reveal.results.map((result) => (
                <g key={result.horizon}>
                  <circle className={`qz-ring qz-ring-${result.horizon}`} cx={xAt(result.to - 0.5)} cy={y(result.line[1])} r={5} />
                  <text className={`qz-taglabel qz-dot-${result.horizon}`} x={nowX + 8} y={at.get(result.horizon)}>
                    {short(result.horizon)} {result.right ? "✓" : "✗"}
                  </text>
                </g>
              ));
            })()
          : null}
        <line className="qz-nowline" x1={nowX} x2={nowX} y1={top} y2={H - bottom} />
      </svg>
    </figure>
  );
}

function DailyContext({ day, done }: { day: QuizDay; done: boolean }) {
  const H = 150;
  const bars = done ? [...day.before, day.day, ...day.after] : day.before;
  const slots = day.before.length + 1 + day.after.length;
  const prices = bars.flatMap((bar) => [bar[1], bar[2]]);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const step = W / slots;
  const x = (i: number) => step * (i + 0.5);
  const y = (price: number) => 8 + ((max - price) / (max - min || 1)) * (H - 16);
  const dayX = x(day.before.length);
  return (
    <figure className="qz-daily">
      <figcaption>Daily chart{done ? ": the quiz day is outlined, then the days after it" : " into this day (dates hidden)"}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={done ? "Daily candles before, on and after the quiz day" : "Daily candles leading into the quiz day"}>
        <rect className={done ? "qz-dayslot-done" : "qz-dayslot"} x={dayX - step / 2} y={2} width={step} height={H - 4} />
        <Candles bars={bars} x={x} y={y} width={Math.max(2, step * 0.6)} />
      </svg>
    </figure>
  );
}
