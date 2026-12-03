import type { Ohlc, PracticeDay } from "./practice-market";

export type MinuteBar = {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** Real recorded path inside the minute when available: the open, then the price at the end of each of the 60 seconds. */
  p?: number[];
};
export type Timeframe = "1m" | "5m" | "15m" | "30m" | "1D";

const FRAME_MINUTES: Record<Timeframe, number> = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1D": 390 };
/** One sub-tick per real second at 1x. A 1-minute candle takes 60 seconds to reach its close. */
export const SUBTICKS = 480;
/** The most minutes a practice day can have: 9:30 AM to 4:00 PM ET. Half days are shorter (their bars end at 1:00 PM). */
export const SESSION_MINUTES = 390;

type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: Rng): number {
  const u = Math.max(rng(), 1e-12);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(Math.PI * 2 * v);
}

/** Brownian bridge of 6 points, pinned at 0 on both ends. */
function bridge(rng: Rng): number[] {
  const raw = [0];
  for (let i = 1; i <= 5; i += 1) raw.push(raw[i - 1] + gaussian(rng));
  const end = raw[5];
  return raw.map((value, index) => value - (index / 5) * end);
}

function barOf(tuple: Ohlc): { o: number; h: number; l: number; c: number } {
  const [o, h, l, c] = tuple;
  return { o, h: Math.max(h, o, c), l: Math.min(l, o, c), c };
}

function shape(tuple: Ohlc, noise: number[], sign: number): number[] {
  const bar = barOf(tuple);
  const span = Math.max(bar.h - bar.l, 0);
  const points = noise.map((value, index) => bar.o + (bar.c - bar.o) * (index / 5) + sign * value * span * 0.9);
  points[0] = bar.o;
  points[5] = bar.c;
  for (let i = 1; i < 5; i += 1) points[i] = Math.min(bar.h, Math.max(bar.l, points[i]));
  let maxAt = 1;
  let minAt = 2;
  for (let i = 1; i < 5; i += 1) {
    if (points[i] > points[maxAt]) maxAt = i;
    if (points[i] < points[minAt]) minAt = i;
  }
  if (maxAt === minAt) minAt = maxAt === 1 ? 3 : 1;
  if (points[maxAt] < bar.h) points[maxAt] = bar.h;
  if (points[minAt] > bar.l) points[minAt] = bar.l;
  points[0] = bar.o;
  points[5] = bar.c;
  for (let i = 1; i < 5; i += 1) points[i] = Math.min(bar.h, Math.max(bar.l, points[i]));
  if (Math.max(...points) < bar.h) points[maxAt] = bar.h;
  if (Math.min(...points) > bar.l) points[minAt] = bar.l;
  points[0] = bar.o;
  points[5] = bar.c;
  // Two neighbouring points parked on the same extreme make a candle that opens and closes at its high or low
  // (a "T"), which real 1-minute candles almost never do. Pull the spare one back inside the range.
  for (let i = 1; i < 5; i += 1) {
    for (const extreme of [bar.h, bar.l]) {
      const touchesPrev = Math.abs(points[i - 1] - extreme) < 1e-9;
      const touchesNext = Math.abs(points[i + 1] - extreme) < 1e-9;
      if (Math.abs(points[i] - extreme) < 1e-9 && (touchesPrev || touchesNext) && i !== maxAt && i !== minAt) {
        const pull = 0.3 + 0.25 * Math.abs(noise[i] % 1);
        points[i] = extreme + (extreme === bar.h ? -1 : 1) * span * pull;
      }
    }
  }
  for (let i = 1; i < 5; i += 1) {
    if (i === maxAt || i === minAt) continue;
    for (const [j, extreme] of [[i - 1, bar.h], [i + 1, bar.h], [i - 1, bar.l], [i + 1, bar.l]] as const) {
      // An end point (the 5-minute open or close) sitting on an extreme next to a designated extreme point.
      if (Math.abs(points[j] - extreme) < 1e-9 && Math.abs(points[i] - extreme) < 1e-9) {
        points[i] = extreme + (extreme === bar.h ? -1 : 1) * span * 0.35;
      }
    }
  }
  return points;
}

/** Deterministic 0..1 value from a candle's own numbers, so wick lengths vary but replay identically. */
function wobble(open: number, close: number, index: number, salt: number): number {
  const x = Math.sin(open * 12.9898 + close * 78.233 + index * 37.719 + salt * 11.13) * 43758.5453;
  return x - Math.floor(x);
}

function candles(points: number[], origin: number, minuteBase: number, high: number, low: number): MinuteBar[] {
  const bars: MinuteBar[] = [];
  for (let i = 0; i < 5; i += 1) {
    const open = points[i];
    const close = points[i + 1];
    const bodyHigh = Math.max(open, close);
    const bodyLow = Math.min(open, close);
    // Wicks reach a little past the body, scaled to the move, not most of the way to the 5-minute extremes.
    const body = bodyHigh - bodyLow;
    const unit = Math.max(body, (high - low) * 0.12);
    let top = bodyHigh + Math.min(Math.max(0, high - bodyHigh), unit * (0.2 + 1.3 * wobble(open, close, i, 1)));
    let bottom = bodyLow - Math.min(Math.max(0, bodyLow - low), unit * (0.2 + 1.3 * wobble(open, close, i, 2)));
    if (Math.abs(open - high) < 1e-8 || Math.abs(close - high) < 1e-8) top = high;
    if (Math.abs(open - low) < 1e-8 || Math.abs(close - low) < 1e-8) bottom = low;
    top = Math.min(high, Math.max(top, bodyHigh));
    bottom = Math.max(low, Math.min(bottom, bodyLow));
    bars.push({ t: origin + (minuteBase + i) * 60, o: open, h: top, l: bottom, c: close });
  }
  let hi = 0;
  let lo = 0;
  for (let i = 1; i < bars.length; i += 1) {
    if (bars[i].h > bars[hi].h) hi = i;
    if (bars[i].l < bars[lo].l) lo = i;
  }
  if (bars[hi].h < high) bars[hi].h = high;
  if (bars[lo].l > low) bars[lo].l = low;
  return bars;
}

/** Recorded per-second prices for the days being played on the real tape (date → seconds), set by the app. */
const realTape = new Map<string, { tqqq: number[]; sqqq: number[] }>();

/** Play this date's first half hour on its recorded tape (or stop, with null). */
export function setRealTape(date: string, seconds: { tqqq: number[]; sqqq: number[] } | null) {
  if (seconds) realTape.set(date, seconds);
  else realTape.delete(date);
}

export function onRealTape(date: string): boolean {
  return realTape.has(date);
}

/**
 * The session's real 1-minute bars (9:30–9:59 ET), joined so each candle opens at the previous close.
 * Older books held 5-minute bars; those are still split into 1-minute candles, with SQQQ mirroring TQQQ.
 * `seed` only matters for the 5-minute fallback.
 */
export function buildSession(day: PracticeDay, seed: number): { TQQQ: MinuteBar[]; SQQQ: MinuteBar[] } {
  if (day.tqqq.length <= SESSION_MINUTES) {
    const real = (bars: Ohlc[]) =>
      bars.slice(0, SESSION_MINUTES).map((tuple, index) => {
        const bar = barOf(tuple);
        return { t: day.start + index * 60, o: bar.o, h: Math.max(bar.h, bar.o, bar.c), l: Math.min(bar.l, bar.o, bar.c), c: bar.c };
      });
    const tBars = real(day.tqqq);
    const sBars = real(day.sqqq);
    const tape = realTape.get(day.date);
    if (tape && tBars.length && sBars.length) {
      // Real tape: 9:30–10:00 replays the recorded second-by-second prices, with candles built from them so each
      // candle matches the path inside it. The rest of the day is the real 1-minute bars, as always.
      const tRec = recordedBars(tape.tqqq, tBars[0].o, day.start);
      const sRec = recordedBars(tape.sqqq, sBars[0].o, day.start);
      return { TQQQ: joined([...tRec, ...tBars.slice(tRec.length)]), SQQQ: joined([...sRec, ...sBars.slice(sRec.length)]) };
    }
    return { TQQQ: joined(tBars), SQQQ: joined(sBars) };
  }
  const rng = mulberry32(seed);
  const tqqq: MinuteBar[] = [];
  const sqqq: MinuteBar[] = [];
  for (let i = 0; i < Math.ceil(SESSION_MINUTES / 5); i += 1) {
    const noise = bridge(rng);
    const tBar = barOf(day.tqqq[i]);
    const sBar = barOf(day.sqqq[i]);
    const tMinutes = candles(shape(day.tqqq[i], noise, 1), day.start, i * 5, tBar.h, tBar.l);
    tqqq.push(...tMinutes);
    sqqq.push(...(mirrorMinutes(tMinutes, tBar, sBar) ?? candles(shape(day.sqqq[i], noise, -1), day.start, i * 5, sBar.h, sBar.l)));
  }
  return { TQQQ: joined(tqqq), SQQQ: joined(sqqq) };
}

/**
 * SQQQ's 1-minute candles inside one real 5-minute bar, as the mirror image of TQQQ's: when TQQQ is at its 5-minute
 * high, SQQQ is at its 5-minute low, and every price in between maps linearly. The 5-minute open and close stay real.
 * Without this the two were split separately and could hit their extremes in different minutes.
 */
function mirrorMinutes(tMinutes: MinuteBar[], tBar: { o: number; h: number; l: number; c: number }, sBar: { o: number; h: number; l: number; c: number }): MinuteBar[] | null {
  const tSpan = tBar.h - tBar.l;
  const sSpan = sBar.h - sBar.l;
  if (!(tSpan > 1e-9) || !(sSpan > 1e-9)) return null;
  const map = (price: number) => Math.min(sBar.h, Math.max(sBar.l, sBar.h - ((price - tBar.l) / tSpan) * sSpan));
  const last = tMinutes.length - 1;
  return tMinutes.map((bar, index) => {
    const o = index === 0 ? sBar.o : map(bar.o);
    const c = index === last ? sBar.c : map(bar.c);
    // TQQQ's low is SQQQ's high and the other way round.
    const h = Math.max(map(bar.l), o, c);
    const l = Math.min(map(bar.h), o, c);
    return { t: bar.t, o, h, l, c };
  });
}

/**
 * Each candle opens exactly where the one before it closed, so the tape flows from candle to candle.
 * Closes are kept; when the open moves, the wick stretches just enough to include it.
 */
function joined(bars: MinuteBar[]): MinuteBar[] {
  return bars.map((bar, index) => {
    if (index === 0) return bar;
    const o = bars[index - 1].c;
    return { ...bar, o, h: Math.max(bar.h, o), l: Math.min(bar.l, o) };
  });
}

/**
 * 1-minute candles built from the recorded per-second prices, so each candle matches the real path replayed inside
 * it. Each candle opens where the last one closed (the first at the real open) and closes at its 60th second.
 */
export function recordedBars(seconds: number[], open: number, start: number): MinuteBar[] {
  const bars: MinuteBar[] = [];
  let prior = open;
  for (let minute = 0; minute < SESSION_MINUTES; minute += 1) {
    const slice = seconds.slice(minute * 60, minute * 60 + 60);
    if (slice.length < 60) break;
    const p = [prior, ...slice];
    bars.push({ t: start + minute * 60, o: prior, h: Math.max(...p), l: Math.min(...p), c: slice[59], p });
    prior = slice[59];
  }
  return bars;
}

/**
 * Spread a recorded minute (open + 60 seconds) over the sub-ticks, gliding from each second's price to the next so
 * it moves smoothly; every whole second lands exactly on the recorded price, and the last tick is the close.
 */
function recordedPath(points: number[]): number[] {
  const n = SUBTICKS;
  const out = new Array<number>(n + 1);
  for (let tick = 0; tick <= n; tick += 1) {
    const at = (tick * 60) / n;
    const second = Math.min(59, Math.floor(at));
    const f = Math.min(1, at - second);
    out[tick] = points[second] + (points[second + 1] - points[second]) * f;
  }
  return out;
}

export function minuteSeed(daySeed: number, minute: number): number {
  return (daySeed + minute * 997) >>> 0;
}

export type PriceWindow = { from: number; to: number };

/** Visible price range: framed on the candles only. The prior close is never pulled in, so a gap can't squash the candles into a sliver. */
export function priceWindow(bars: { h: number; l: number; o?: number; c?: number }[]): PriceWindow | null {
  if (!bars.length) return null;
  let high = Math.max(...bars.map((bar) => Math.max(bar.h, bar.o ?? bar.h, bar.c ?? bar.h)));
  let low = Math.min(...bars.map((bar) => Math.min(bar.l, bar.o ?? bar.l, bar.c ?? bar.l)));
  if (!Number.isFinite(high) || !Number.isFinite(low)) return null;
  if (high < low) [high, low] = [low, high];
  const mid = (high + low) / 2 || Math.abs(high) || 1;
  const pad = Math.max((high - low) * 0.15, Math.abs(mid) * 0.0008, 0.02);
  return { from: low - pad, to: high + pad };
}

/** The practice chart's price axis always spans this share of the price, bottom to top (1.5%: about $1.05 at $70). */
export const PRICE_SPAN_PCT = 0.015;

/**
 * A price window 1.5% of the latest price tall: centered on the candles in view when they fit, otherwise centered on
 * the latest price so the live candle stays on screen.
 */
export function dollarWindow(low: number, high: number, last: number, scale = 1): PriceWindow {
  // `scale` stretches or squeezes the window: dragging the price axis sets it (1 is 1.5% of the price).
  const span = (Number.isFinite(last) && last > 0 ? last * PRICE_SPAN_PCT : 1) * (scale > 0 ? scale : 1);
  const half = span / 2;
  const fits = Number.isFinite(low) && Number.isFinite(high) && high - low <= span;
  let mid = fits ? (low + high) / 2 : last;
  if (!Number.isFinite(mid)) mid = last;
  // Keep the latest price inside, with a little room at the edges.
  const edge = span * 0.05;
  if (Number.isFinite(last)) mid = Math.min(last + half - edge, Math.max(last - half + edge, mid));
  return { from: mid - half, to: mid + half };
}

/** A price range widened to include the bar with a little headroom, or null when the bar already fits. */
export function growToInclude(range: PriceWindow, bar: { h: number; l: number }): PriceWindow | null {
  const low = Math.min(range.from, range.to);
  const high = Math.max(range.from, range.to);
  if (bar.l >= low && bar.h <= high) return null;
  const from = Math.min(low, bar.l);
  const to = Math.max(high, bar.h);
  const room = (to - from) * 0.08;
  return { from: bar.l < low ? from - room : from, to: bar.h > high ? to + room : to };
}

export function candleInView(range: PriceWindow, time: { from: number; to: number }, bar: { h: number; l: number; c: number }, index: number): boolean {
  const priceOk = bar.l >= range.from - 1e-6 && bar.h <= range.to + 1e-6 && bar.c >= range.from && bar.c <= range.to;
  const timeOk = index >= time.from - 1e-6 && index <= time.to + 1e-6;
  return priceOk && timeOk;
}

/** True when the chart must call setData. A ticker switch keeps the same timestamps, so it is not an in-place update of the last bar. */
export function seriesNeedsReset(previousId: string | null, nextId: string, previous: MinuteBar[] | null, next: MinuteBar[]): boolean {
  if (previousId !== nextId || !previous || previous.length !== next.length || next.length === 0) return true;
  for (let i = 0; i < previous.length - 1; i += 1) {
    const before = previous[i];
    const after = next[i];
    if (before.t !== after.t || before.o !== after.o || before.h !== after.h || before.l !== after.l || before.c !== after.c) return true;
  }
  return previous[previous.length - 1].t !== next[next.length - 1].t;
}

/** Completed minutes in the session, plus the candle that is still forming. */
export function chartBars(minutes: MinuteBar[], cursor: number, tick: number, daySeed: number, sign: number, timeframe: Timeframe): MinuteBar[] {
  if (minutes.length === 0) return [];
  const last = Math.min(minutes.length, SESSION_MINUTES) - 1;
  const minute = Math.max(0, Math.min(cursor, last));
  const formed = Math.max(0, Math.min(tick, SUBTICKS));
  const completeThrough = formed >= SUBTICKS ? minute : minute - 1;
  const bars = minutes.slice(0, Math.max(0, completeThrough + 1));
  if (formed < SUBTICKS) {
    const bar = minutes[minute];
    bars.push(formingBar(bar, subpath(bar, minuteSeed(daySeed, minute), sign, minute === 0, minute), formed));
  }
  return aggregate(bars, timeframe, bars.length);
}

export function aggregate(minutes: MinuteBar[], timeframe: Timeframe, revealed: number): MinuteBar[] {
  const visible = minutes.slice(0, Math.max(0, revealed));
  const size = timeframe === "1D" ? Math.max(visible.length, 1) : FRAME_MINUTES[timeframe];
  const bars: MinuteBar[] = [];
  for (let i = 0; i < visible.length; i += size) {
    const slice = visible.slice(i, i + size);
    if (slice.length === 0) continue;
    bars.push({
      t: slice[0].t,
      o: slice[0].o,
      h: Math.max(...slice.map((bar) => bar.h)),
      l: Math.min(...slice.map((bar) => bar.l)),
      c: slice[slice.length - 1].c,
    });
  }
  return bars;
}

const paths = new Map<string, number[]>();

/**
 * Real-tape numbers the price path inside each candle is tuned to, measured from 23 days of TQQQ's price every second
 * from 9:30 to 10:00 (690 candles; public/practice-seconds). Each list is the 10th, 25th, 50th, 75th and 90th
 * percentile.
 */
const TAPE = {
  /** How far price travels inside a candle, as a multiple of the candle's range, by the range's size. */
  travel: {
    opening: [2.34, 2.75, 3.75, 4.73, 5.93],
    small: [3.12, 3.81, 4.68, 5.67, 6.65],
    mid: [2.79, 3.38, 4.1, 5.0, 5.93],
    big: [2.29, 2.69, 3.26, 4.03, 4.62],
  },
  /** Candle range as a percent of price splitting small / mid / big. */
  sizeCuts: [0.374, 0.572],
  /** Second of the minute the "wrong" wick prints (the one against the candle's color), and the "right" one. */
  wrongAt: [2, 5, 13, 26, 39],
  rightAt: [20, 33, 50, 57, 60],
  /** Share of candles that print the wrong wick first. */
  wrongFirst: 0.87,
  /** Travel trims so a 1-second sample of the game matches the real per-second tape (which misses sub-second moves). */
  trim: 0.6,
  openingTrim: 0.72,
  /** Slowest the price ever moves, in dollars a second, so the candle never looks frozen. */
  minSpeed: 0.006,
  /** Typical pullback inside a candle, as a share of the candle's range (never under 2¢), set by the back-and-forth dial. */
  swingShare: 0.2,
  /** First half hour: how far the price pulls back after reaching the far extreme, as a share of the candle's range
   * (10/25/50/75/90th percentiles from the recorded tape). */
  pullback: [0.02, 0.05, 0.2, 0.5, 0.7],
  /** First half hour: a little extra ground in each leg, for the odd small pause on the way. */
  /** Chop dial, 0–1: jagged ticks and uneven pace on top of the path (set with setRough). */
  rough: 0,
  /** Intent: how many times faster a push into new territory is than moving back through ground already traded. */
  impulse: 1.8,
  /** Intent: the slow creep between the surges of a push, as a share of a surge's time. */
  pause: 0.6,
  /** Intent: the share of pushes that come as a staircase (the rest are one move). */
  stairChance: 0.5,
  earlyWobble: 0.7,
};
const QUANTILE_AT = [0.1, 0.25, 0.5, 0.75, 0.9];

/**
 * The back-and-forth dial (0–100): how often the price turns around inside each simulated candle. 0 is smooth,
 * 50 the default, 75 matches the recorded 9:30–10:00 tape (about 12 reversals of 2¢ or more a candle) and 100 goes
 * past it. Settings in between are interpolated. Recorded (Real tape) minutes don't use it.
 */
const CHOP_STOPS = [
  // 0: no added movement at all. The price goes straight to the candle's real opposite wick, straight to its far
  // extreme and straight to its close, at an even pace: one direction at a time, no pullbacks or wobble.
  { at: 0, trim: 0, swingShare: 0.12, earlyWobble: 0, minSpeed: 0, pullback: 0 },
  // Everything above 0 is back and forth added on top, growing with the dial.
  { at: 25, trim: 0.3, swingShare: 0.12, earlyWobble: 0.25, minSpeed: 0.016, pullback: 0.5 },
  { at: 50, trim: 0.6, swingShare: 0.18, earlyWobble: 0.7, minSpeed: 0.016, pullback: 1 },
  { at: 75, trim: 1.2, swingShare: 0.24, earlyWobble: 1.8, minSpeed: 0.008, pullback: 1 },
  // 100: extreme, big swings up and down again and again.
  { at: 100, trim: 3.2, swingShare: 0.34, earlyWobble: 5.5, minSpeed: 0.016, pullback: 1.2 },
];
const PULLBACK_BASE = [0.02, 0.05, 0.2, 0.5, 0.7];
let chopLevel = 50;

export function setChop(level: number) {
  const value = Math.max(0, Math.min(100, Number.isFinite(level) ? level : 50));
  const hi = CHOP_STOPS.findIndex((stop) => stop.at >= value);
  const b = CHOP_STOPS[Math.max(1, hi)];
  const a = CHOP_STOPS[Math.max(0, Math.max(1, hi) - 1)];
  const f = (value - a.at) / (b.at - a.at);
  const mix = (x: number, y: number) => x + (y - x) * f;
  TAPE.trim = mix(a.trim, b.trim);
  TAPE.swingShare = mix(a.swingShare, b.swingShare);
  TAPE.earlyWobble = mix(a.earlyWobble, b.earlyWobble);
  TAPE.minSpeed = mix(a.minSpeed, b.minSpeed);
  TAPE.pullback = PULLBACK_BASE.map((q) => q * mix(a.pullback, b.pullback));
  chopLevel = value;
}

setChop(50);

export function chopNow(): number {
  return chopLevel;
}

/** The chop dial (0–100): how jagged and uneven the movement is up close (0 glides smoothly). */
let roughLevel = 0;
export function setRough(level: number) {
  roughLevel = Math.max(0, Math.min(100, Number.isFinite(level) ? level : 0));
  TAPE.rough = roughLevel / 100;
}
export function roughNow(): number {
  return roughLevel;
}

/** A standard normal draw. */
function gaussTick(rng: () => number): number {
  return Math.sqrt(-2 * Math.log(Math.max(1e-12, rng()))) * Math.cos(2 * Math.PI * rng());
}

/** A draw from a distribution given by its 10/25/50/75/90th percentiles (straight lines between, flat beyond). */
function fromQuantiles(values: number[], u: number): number {
  if (u <= QUANTILE_AT[0]) return values[0] - (values[1] - values[0]) * ((QUANTILE_AT[0] - u) / (QUANTILE_AT[1] - QUANTILE_AT[0])) * 0.5;
  for (let i = 1; i < QUANTILE_AT.length; i += 1) {
    if (u <= QUANTILE_AT[i]) return values[i - 1] + ((values[i] - values[i - 1]) * (u - QUANTILE_AT[i - 1])) / (QUANTILE_AT[i] - QUANTILE_AT[i - 1]);
  }
  const last = values.length - 1;
  return values[last] + (values[last] - values[last - 1]) * ((u - QUANTILE_AT[last]) / (1 - QUANTILE_AT[last])) * 0.5;
}

/** A standard normal draw. */
function gauss(rng: () => number): number {
  return Math.sqrt(-2 * Math.log(Math.max(1e-12, rng()))) * Math.cos(2 * Math.PI * rng());
}

/**
 * One minute of price: like the real tape it usually prints the wick against the candle's color first, then the
 * other, then settles at the close, and covers about as much ground as real TQQQ candles of the same size. It moves
 * at a steady pace with a few pullbacks rather than jittering. The candle keeps its real open, high, low and close.
 */
function tapePath(bar: MinuteBar, seed: number, opening: boolean, early = false): number[] {
  const n = SUBTICKS;
  const secs = 60;
  const per = n / secs;
  const low = Math.min(bar.l, bar.o, bar.c);
  const high = Math.max(bar.h, bar.o, bar.c);
  const range = high - low;
  const points = new Array<number>(n + 1).fill(bar.o);
  points[n] = bar.c;
  if (!(range > 1e-6)) return points;
  const rng = mulberry32((seed ^ 0x2545f491) >>> 0);
  const up = bar.c > bar.o || (bar.c === bar.o && high - bar.o >= bar.o - low);
  const right = up ? high : low;
  const wrong = up ? low : high;
  // When each wick prints, in whole seconds.
  let tWrong = Math.abs(bar.o - wrong) < 0.005 ? 0 : Math.max(1, Math.min(58, Math.round(fromQuantiles(TAPE.wrongAt, rng()))));
  let tRight = Math.abs(bar.c - right) < 0.005 && rng() < 0.5 ? secs : Math.max(1, Math.min(59, Math.round(fromQuantiles(TAPE.rightAt, rng()))));
  if (tWrong > 0 && tRight < secs) {
    const wrongFirst = rng() < TAPE.wrongFirst;
    if (wrongFirst !== tWrong < tRight) [tWrong, tRight] = [tRight, tWrong];
    if (tWrong === tRight) tRight = Math.min(59, tRight + 2);
  }
  const anchors = new Map<number, number>([
    [0, bar.o],
    [secs, bar.c],
  ]);
  // The wrong-side wick is reached at the same even pace as the rest of the candle (a quick jab to it read as a
  // sudden burst of speed).
  if (tWrong > 0 && !anchors.has(tWrong)) anchors.set(tWrong, wrong);
  if (!anchors.has(tRight)) anchors.set(tRight, right);
  let knots = [...anchors.entries()].sort((a, b) => a[0] - b[0]);
  // How far the price travels this minute, from real candles of the same size.
  const pctRange = (range / bar.o) * 100;
  const table = opening ? TAPE.travel.opening : pctRange < TAPE.sizeCuts[0] ? TAPE.travel.small : pctRange < TAPE.sizeCuts[1] ? TAPE.travel.mid : TAPE.travel.big;
  const target = range * fromQuantiles(table, rng()) * (opening ? TAPE.openingTrim : TAPE.trim) * (TAPE.trim > 0 ? 1 : 0);
  // Each stretch between those moments moves at a steady pace, so the candle never freezes, and pulls back only a
  // few times, a few cents each, instead of jittering every second. It covers about as much ground as real candles
  // of the same size, bouncing off the candle's high and low rather than sticking to them.
  const split = (total: number, parts: number): number[] => {
    // Mostly small pieces with the odd big one, as real pullbacks come.
    const weights = Array.from({ length: parts }, () => 0.35 + rng());
    const sum = weights.reduce((acc, value) => acc + value, 0);
    return weights.map((value) => (total * value) / sum);
  };
  let legTravel = knots.slice(0, -1).map(([t0, p0], k) => {
    const [t1, p1] = knots[k + 1];
    return Math.max(Math.abs(p1 - p0), (target * (t1 - t0)) / secs, (t1 - t0) * TAPE.minSpeed);
  });
  // The first half hour moves in clean legs, as the real tape does then: the opposite wick early, one strong push
  // to the far extreme, then a pullback (about a third of the candle typically, most of it in about one candle in
  // three) and, when the pullback goes past the close, back again to the close.
  if (early && (tWrong === 0 || tWrong < tRight)) {
    const levels = [bar.o];
    if (tWrong > 0) levels.push(wrong);
    levels.push(right);
    const pull = Math.min(range, fromQuantiles(TAPE.pullback, rng()) * range);
    if (pull > Math.abs(right - bar.c) + range * 0.1) levels.push(up ? right - pull : right + pull);
    levels.push(bar.c);
    knots = levels.map((level, i) => [i, level] as [number, number]);
    legTravel = levels.slice(0, -1).map((level, i) => Math.max(1e-4, Math.abs(levels[i + 1] - level) * (1 + TAPE.earlyWobble)));
  }
  // Decide each stretch's pullbacks first: on average the room for them over the typical size, rounded at random,
  // so a short stretch often runs straight with none (and then covers only its own distance, no extra).
  const plan = legTravel.map((travel, k) => {
    const net = Math.abs(knots[k + 1][1] - knots[k][1]);
    const room = (travel - net) / 2;
    // Pullbacks sized to the candle (a share of its range, at least 2¢), so turning the dial up adds real swings,
    // not slivers that look like bounces.
    const size = Math.max(0.02, range * TAPE.swingShare) * (0.6 + 0.8 * rng());
    // A tiny candle (a few cents tall) gets at most one, so it doesn't wobble around one spot.
    const pullbacks = room < 0.01 ? 0 : Math.min(range < 0.06 ? 1 : Infinity, Math.floor(room / 0.02), Math.floor(room / size + rng()));
    return { pullbacks, back: pullbacks ? room : 0, travel: Math.max(1e-4, pullbacks ? travel : net) };
  });
  legTravel = plan.map((leg) => leg.travel);
  // Intent, as the recorded tape shows it: the price moves in pushes. A move into new territory (beyond the candle's
  // running high or low so far) is fast; moving back through ground already traded is slower, like consolidation.
  // Time is shared out across the whole candle by that, so the order of the high and low is kept and each candle
  // still opens, closes and peaks at its real prices. Calibrated so the fastest 3 seconds run about 2.2x the typical
  // pace, as on the recorded 9:30–10:00 tape.
  const segs: { start: number; move: number; weight: number }[] = [];
  let runHi = bar.o;
  let runLo = bar.o;
  for (let k = 0; k < knots.length - 1; k += 1) {
    const p0 = knots[k][1];
    const p1 = knots[k + 1][1];
    const net = p1 - p0;
    const sign = net > 0 ? 1 : net < 0 ? -1 : rng() < 0.5 ? 1 : -1;
    const { back, pullbacks } = plan[k];
    const forward = split(Math.abs(net) + back, pullbacks + 1);
    const backward = pullbacks ? split(back, pullbacks) : [];
    const moves: number[] = [];
    forward.forEach((size, i) => {
      moves.push(sign * size);
      if (i < backward.length) moves.push(-sign * backward[i]);
    });
    let pos = p0;
    moves.forEach((move, i) => {
      // The last move of a stretch lands exactly on the stretch's end.
      const to = i === moves.length - 1 ? p1 : pos + move;
      const step = to - pos;
      const fresh = step > 0 ? Math.max(0, to - Math.max(runHi, pos)) : Math.max(0, Math.min(runLo, pos) - to);
      const old = Math.abs(step) - fresh;
      // A push runs `impulse` times as fast as moving back through traded ground (time = distance / speed).
      // Low on the Back & forth dial a candle covers little ground, so an uneven pace would leave it parked on one
      // price for seconds: there the pushes fade out and it moves at a steadier pace.
      const steady = Math.min(1, chopLevel / 25);
      const ratio = Math.sqrt(Math.max(1, 1 + (TAPE.impulse - 1) * steady));
      const weight = (old * ratio + fresh / ratio) * (0.75 + 0.5 * rng()) + 1e-9;
      // A push into new territory comes as a staircase: two or three surges with short pauses between them, so a new
      // high (or low) is often followed by a bit more instead of an instant turn.
      const stairs = fresh > 0.03 && rng() < TAPE.stairChance * steady ? 2 + Math.floor(rng() * 2) : 1;
      // Between surges the price either creeps on the same way or dips back a little, never stopping dead: a new high
      // gets some give, not a straight run.
      for (let j = 0; j < stairs; j += 1) {
        const part = step / stairs;
        const from = pos + part * j;
        if (stairs > 1) {
          // Dips are back and forth, so they grow with the Back & forth dial and never happen at 0.
          const between = rng() < 0.5 * Math.min(1, chopLevel / 50) ? -part * 0.2 : part * 0.15;
          segs.push({ start: from, move: part - between, weight: (weight / stairs) * 0.6 });
          segs.push({ start: from + part - between, move: between, weight: (weight / stairs) * TAPE.pause * (0.5 + rng()) });
        } else segs.push({ start: from, move: part, weight });
      }
      runHi = Math.max(runHi, to);
      runLo = Math.min(runLo, to);
      pos = to;
    });
  }
  const allWeight = segs.reduce((acc, seg) => acc + seg.weight, 0);
  let segment = 0;
  let segStart = 0;
  let segEnd = segs.length ? (segs[0].weight / allWeight) * n : n;
  for (let i = 1; i < n && segs.length; i += 1) {
    while (i > segEnd && segment < segs.length - 1) {
      segment += 1;
      segStart = segEnd;
      segEnd += (segs[segment].weight / allWeight) * n;
    }
    const f = Math.min(1, (i - segStart) / Math.max(1e-9, segEnd - segStart));
    let value = segs[segment].start + segs[segment].move * f;
    for (let bounce = 0; bounce < 6 && (value > high || value < low); bounce += 1) value = value > high ? 2 * high - value : 2 * low - value;
    points[i] = Math.min(high, Math.max(low, value));
  }
  // The chop dial: stepping and an uneven pace on top of the path (0 leaves it a smooth glide). The open and close
  // stay exact, the path stays inside the candle, and the real high and low are put back just below.
  const rough = TAPE.rough;
  if (rough > 0) {
    // Uneven pace: the minute plays faster in some stretches and slower in others.
    const speed: number[] = [];
    let left = 0;
    let level = 1;
    for (let t = 0; t < n; t += 1) {
      if (left <= 0) {
        left = 3 + Math.floor(rng() * 10);
        // Gentle: the pushes already vary the pace, and the two shouldn't stack into bursts.
        level = Math.max(0.3, 1 + (rng() * 2 - 1) * 0.45 * rough);
      }
      speed.push(level);
      left -= 1;
    }
    const total = speed.reduce((acc, value) => acc + value, 0);
    const warped = new Array<number>(n + 1);
    warped[0] = points[0];
    let u = 0;
    for (let t = 1; t <= n; t += 1) {
      u += (speed[t - 1] * n) / total;
      const i = Math.min(n - 1, Math.floor(u));
      const f = Math.min(1, u - i);
      warped[t] = points[i] + (points[i + 1] - points[i]) * f;
    }
    // Stepping: the price holds, then jumps to where the path has got to, at uneven moments, like a tape that
    // ticks. More chop means longer holds and bigger jumps. No noise is added, so it never jiggles in place.
    const holdChance = 0.85 * rough;
    let shown = warped[0];
    // A hold never lasts more than about a second: past that the tape reads as frozen, not steppy.
    let held = 0;
    for (let t = 1; t < n; t += 1) {
      held += 1;
      if (rng() >= holdChance || held >= 8) {
        shown = Math.round(warped[t] * 100) / 100;
        held = 0;
      }
      points[t] = Math.min(high, Math.max(low, shown));
    }
  }
  points[0] = bar.o;
  points[n] = bar.c;
  // When the open or close sits within half a cent of an extreme, that extreme wasn't placed exactly: put it on
  // the nearest in-between tick so the candle always prints its real high and low.
  const place = (target: number, better: (a: number, b: number) => boolean, skip: number) => {
    if (points.some((value) => value === target)) return -1;
    let at = -1;
    for (let t = 1; t < n; t += 1) if (t !== skip && (at < 0 || better(points[t], points[at]))) at = t;
    if (at > 0) points[at] = target;
    return at;
  };
  const hiAt = place(high, (a, b) => a > b, -1);
  place(low, (a, b) => a < b, hiAt);
  points[n] = bar.c;
  return points;
}

/**
 * Prices inside one 1-minute bar, 8 ticks a second (a recorded tape when the bar carries one, otherwise tapePath).
 * SQQQ is drawn as TQQQ's mirror in play (mirroredPath).
 */
export function subpath(bar: MinuteBar, seed: number, sign = 1, opening = false, minute = opening ? 0 : 99): number[] {
  const early = minute < 30;
  if (bar.p && bar.p.length === 61) return recordedPath(bar.p);
  // SQQQ is drawn as TQQQ's mirror (mirroredPath), so the sign only keeps the two cached apart.
  const key = `${seed >>> 0}:${sign}:${opening ? 1 : 0}:${early ? 1 : 0}:${chopLevel}:${roughLevel}:${bar.o}:${bar.h}:${bar.l}:${bar.c}`;
  const hit = paths.get(key);
  if (hit) return hit;
  const points = tapePath(bar, seed, opening, early);
  if (paths.size > 48) paths.delete(paths.keys().next().value as string);
  paths.set(key, points);
  return points;
}

/**
 * SQQQ's prices inside one minute, as the mirror image of TQQQ's path: every tick TQQQ moves, SQQQ moves the other
 * way by the same share of its price (both are 3x funds on opposite sides of the Nasdaq-100). It starts at SQQQ's real
 * open and ends at its real close: the small gap between the mirror and the real close is spread over the ticks in
 * proportion to how far TQQQ moved, and never more than 80% of a tick's mirrored move, so SQQQ can't move the same way
 * as TQQQ. Any part of the gap that doesn't fit is added evenly. Real bars sometimes disagree at the open (both funds'
 * first prints can close the minute down), which made the two drift together when each followed its own bar.
 */
export function mirroredPath(tPath: number[], sOpen: number, sClose: number): number[] {
  const tOpen = tPath[0];
  if (!(tOpen > 0) || !(sOpen > 0)) return tPath.map(() => sOpen);
  const k = -sOpen / tOpen;
  const steps = tPath.slice(1).map((price, i) => price - tPath[i]);
  const mirrorEnd = sOpen + k * (tPath[tPath.length - 1] - tOpen);
  const gap = sClose - mirrorEnd;
  const travel = steps.reduce((sum, d) => sum + Math.abs(d), 0);
  // Spread the gap with the moves, capped so it only ever softens a mirrored move, never reverses it.
  const perDollar = travel > 0 ? Math.max(-0.8 * Math.abs(k), Math.min(0.8 * Math.abs(k), gap / travel)) : 0;
  const leftover = (gap - perDollar * travel) / Math.max(1, steps.length);
  const out = [sOpen];
  let price = sOpen;
  for (const d of steps) {
    price += k * d + perDollar * Math.abs(d) + leftover;
    out.push(price);
  }
  out[out.length - 1] = sClose;
  return out;
}

export function formingBar(bar: MinuteBar, path: number[], tick: number): MinuteBar {
  const index = Math.max(0, Math.min(tick, path.length - 1));
  const seen = path.slice(0, index + 1);
  return { t: bar.t, o: bar.o, c: path[index], h: Math.max(...seen), l: Math.min(...seen) };
}

/** Market time with seconds, e.g. "9:31:18", for the live countdown. */
export function clockSeconds(unix: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
    .format(new Date(Math.floor(unix) * 1000))
    .replace(/^0/, "");
}

/** Every replay speed plays at this fraction of its label: 1 is real time, so 1x takes 1:00 per one-minute candle. */
export const PLAYBACK_PACE = 1;
/** Real milliseconds one candle takes at 1x. */
export const REAL_CANDLE_MS = 60_000 / PLAYBACK_PACE;

/** Real seconds left until the forming candle closes, as m:ss. */
export function secondsLeft(tick: number, speed: number): string {
  const left = Math.max(0, Math.ceil(((SUBTICKS - Math.max(0, Math.min(SUBTICKS, tick))) * (REAL_CANDLE_MS / 1000)) / speed / SUBTICKS - 1e-6));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

export function clock(unix: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(unix * 1000));
}
