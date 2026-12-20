"use client";

import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PracticeChart, type ChartCandle, type ChartMark, type FillTick, type LevelLine, type PracticeChartHandle, type TradeSpan, type VwapPoint } from "@/components/PracticeChart";
import { PracticeHistory } from "@/components/PracticeHistory";
import { MiniFiveChart } from "@/components/MiniFiveChart";
import { actualTrend, callsOpen, DIFFICULTY_LEVELS, MODES, setCall, TREND_TYPES, type CallKey, type DayCalls, type TrendType } from "@/lib/practice-calls";
import { addDayEntry, DAYLOG_KEY, deleteDayEntry, parseDayLog, updateFinishedCalls, type DayLog, type DayLogEntry } from "@/lib/practice-daylog";
import {
  equityNow,
  fastForward,
  liveQuote,
  loadGame,
  minuteLeft,
  newGame,
  nextDay,
  openBatchReview,
  sharesHeld,
  skipDay,
  sessionHoldValue,
  SPEEDS,
  sliderFromSpeed,
  speedFromSlider,
  speedLabel,
  stepMinute,
  summarizeBatch,
  tickForward,
  ticksDue,
  tickMs,
  trade,
  coerceSpeed,
  type EquityPoint,
  type GameState,
  type TradeSize,
  restartDay,
  runToExit,
  runToMinute,
  REVEAL_MIN_MINUTES,
  orderKind,
  type WorkingOrder,
  replayFinishedDay,
  type Speed,
} from "@/lib/practice-engine";
import {
  archiveCurrent,
  hasProgress,
  HISTORY_KEY,
  deleteAllHistory,
  deleteGame,
  parseExport,
  parseHistory,
  playedDates,
  rowFromGame,
  serializeExport,
  SPEED_KEY,
  type GameRow,
  type HistoryFile,
} from "@/lib/practice-history";
import { ABTEST_KEY, holdText, marketTime, nextTechnique, parseTechnique, runStats, TECHNIQUE_LIST, TECHNIQUES, techniqueTotals, type Technique } from "@/lib/practice-abtest";
import { CYCLE_KEY, drawSession, freshLeft, parseCycle, type CycleFile } from "@/lib/practice-cycle";
import type { PracticeMarket } from "@/lib/practice-market";
import { loadSeconds } from "@/lib/practice-seconds";
import { chartBars, clock, clockSeconds, onRealTape, REAL_CANDLE_MS, setRealTape, secondsLeft, SESSION_MINUTES, SUBTICKS, buildSession, type Timeframe } from "@/lib/practice-path";
import { formatCents, formatWholeDollars } from "@/lib/simulator";
import { fillCostPerShare, slippedPrice, type FillNote, type Ticker } from "@/lib/practice-trade";
import {
  ACTIVE_STRATEGY_KEY,
  type ExitPlan,
  cleanStrategy,
  clockToMinute,
  defaultStrategies,
  describe,
  describePlan,
  MANUAL_ID,
  minuteToClock,
  newStrategyId,
  parseStrategies,
  pickStrategy,
  planFor,
  serializeStrategies,
  STRATEGY_KEY,
  type Strategy,
} from "@/lib/practice-strategy";

const REALISTIC_KEY = "snc-practice-realistic";
const STORAGE_KEY = "snc-practice:v1";
const CHART_KEY = "snc-practice-chart-h";
/** Hotkey size as a percent: of the whole account for Shift+B buys (capped at the cash left), of the whole account for Shift+S sells too (capped at the shares held). */
const PRESET_KEY = "snc-practice-hotkey-pct";
const DEFAULT_PRESET = 100;

function coercePreset(raw: unknown): number {
  const value = Math.round(Number(raw));
  return Number.isFinite(value) && value >= 1 ? Math.min(value, 100) : DEFAULT_PRESET;
}

/** True when the key press is meant for a text box, so hotkeys stay out of the way. */
function typingInField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}
/** The practice days, downloaded once when the page opens (public/practice-market.json). */
let BOOK: PracticeMarket = { source: "", fetchedAt: "", tickers: ["TQQQ", "SQQQ"], session: "", days: [] };
let SESSION_DATES: string[] = [];
let bookLoad: Promise<void> | null = null;
function loadBook(): Promise<void> {
  bookLoad ??= fetch("/practice-market.json")
    .then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.json() as Promise<PracticeMarket>;
    })
    .then((book) => {
      BOOK = book;
      SESSION_DATES = book.days.map((day) => day.date);
    })
    .catch((error: unknown) => {
      bookLoad = null;
      throw error;
    });
  return bookLoad;
}
const FRAMES: Timeframe[] = ["1m", "5m", "15m", "30m", "1D"];

function pct(value: number): string {
  const text = `${Math.abs(value * 100).toFixed(2)}%`;
  return value > 0 ? `+${text}` : value < 0 ? `-${text}` : text;
}

function dollars(value: number): string {
  if (value !== 0 && Math.abs(value) < 0.5) {
    const cents = formatCents(Math.abs(value));
    return value > 0 ? `+${cents}` : `-${cents}`;
  }
  const text = formatWholeDollars(Math.abs(value));
  return value > 0 ? `+${text}` : value < 0 ? `-${text}` : text;
}

function prettyDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, (month || 1) - 1, day || 1).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

function holdLabel(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return "—";
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) return `${rounded}m`;
  return `${Math.floor(rounded / 60)}h ${rounded % 60}m`;
}

/** Buys and sells are not marked on the chart. */
const NO_MARKS: ChartMark[] = [];

/** The start-time menu steps in half hours. */
const START_STEP = 30;
const START_KEY = "snc-practice-start:v1";
/** Minutes after 9:30 that each day starts at, as picked in the menu (0 = 9:30). */
let startPref = 0;

function readStartPref(): number {
  try {
    const saved = Number(localStorage.getItem(START_KEY));
    return Number.isFinite(saved) && saved > 0 ? Math.floor(saved / START_STEP) * START_STEP : 0;
  } catch {
    return 0;
  }
}

/** The start times a day offers: every half hour from 9:30 to the last one with 30 minutes left before the close. */
function startChoices(day: (typeof BOOK.days)[number] | undefined): number[] {
  const minutes = day ? Math.min(day.tqqq.length, SESSION_MINUTES) : SESSION_MINUTES;
  const out: number[] = [];
  for (let minute = 0; minute <= minutes - START_STEP; minute += START_STEP) out.push(minute);
  return out.length ? out : [0];
}

/** Where this day starts: the picked time, or the latest half hour before it on a short (half) day. */
function startOn(day: (typeof BOOK.days)[number] | undefined, want = startPref): number {
  return startChoices(day).filter((minute) => minute <= want).pop() ?? 0;
}

function startFor(state: GameState): number {
  return startOn(bookDay(state));
}

/** "11:30 AM" for 120 minutes after the open. */
function startLabel(minute: number): string {
  const total = 9 * 60 + 30 + minute;
  const hour = Math.floor(total / 60);
  return `${hour > 12 ? hour - 12 : hour}:${String(total % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

function dayStarted(state: GameState): boolean {
  const open = state.positions.TQQQ.shares + state.positions.SQQQ.shares > 0;
  return state.cursor > startFor(state) || state.tick > 0 || state.markers.length > 0 || state.dayFees > 0 || open;
}

function sessionWindow(day: (typeof BOOK.days)[number]): { open: number; close: number; date: string } {
  // The day's close: its last real 1-minute bar (4:00 PM, or 1:00 PM on a half day).
  const closeBar = day.tqqq[Math.min(day.tqqq.length, SESSION_MINUTES) - 1];
  // Hold TQQQ buys at the time the day starts (9:30, or the later start picked in the menu).
  return { open: day.tqqq[startOn(day)][0], close: closeBar[3], date: day.date };
}

function bookDay(state: GameState) {
  return BOOK.days[state.session] ?? BOOK.days[Math.max(0, Math.min(BOOK.days.length - 1, state.batchStart))];
}

function deal(historyDates: string[], cycle: CycleFile, avoid = ""): { index: number; cycle: CycleFile } {
  const draw = drawSession(SESSION_DATES, historyDates, cycle, avoid);
  const index = SESSION_DATES.indexOf(draw.date);
  return { index: index < 0 ? 0 : index, cycle: draw.cycle };
}

function holdSoFar(state: GameState): number {
  const dates = state.batchDays.map((day) => day.date);
  const current = bookDay(state)?.date;
  if (current && !dates.includes(current)) dates.push(current);
  return holdForDates(state.batchStartEquity, dates);
}

function holdForDates(startEquity: number, dates: string[]): number {
  const windows = dates.flatMap((date) => {
    const day = BOOK.days.find((item) => item.date === date);
    return day ? [sessionWindow(day)] : [];
  });
  return sessionHoldValue(startEquity, windows);
}

function pendingDates(state: GameState): string[] {
  const dates = state.batchDays.map((day) => day.date);
  if (state.phase === "play" && dayStarted(state)) {
    const date = bookDay(state)?.date;
    if (date) dates.push(date);
  }
  return dates;
}

/** A stop or clock exit is a market order, so it pays the spread plus slippage when Realistic fills is on. A target is a limit and pays neither. */
function exitSlip(realisticOn: boolean): (minute: number) => number {
  return (minute) => fillCostPerShare(minute, realisticOn);
}

function run(state: GameState, step: typeof tickForward, realisticOn = true): GameState {
  const day = bookDay(state);
  const paths = buildSession(day, state.seeds[state.day] || 1);
  return step(state, paths.TQQQ.slice(0, SESSION_MINUTES), paths.SQQQ.slice(0, SESSION_MINUTES), day.date, holdSoFar(state), exitSlip(realisticOn));
}

function runExit(state: GameState, realisticOn: boolean): GameState {
  const day = bookDay(state);
  const paths = buildSession(day, state.seeds[state.day] || 1);
  return runToExit(state, paths.TQQQ.slice(0, SESSION_MINUTES), paths.SQQQ.slice(0, SESSION_MINUTES), day.date, holdSoFar(state), exitSlip(realisticOn));
}

function runMinute(state: GameState, minute: number, realisticOn: boolean): GameState {
  const day = bookDay(state);
  const paths = buildSession(day, state.seeds[state.day] || 1);
  return runToMinute(state, paths.TQQQ.slice(0, SESSION_MINUTES), paths.SQQQ.slice(0, SESSION_MINUTES), day.date, holdSoFar(state), minute, exitSlip(realisticOn));
}

function runForward(state: GameState, steps: number, realisticOn = true): GameState {
  const day = bookDay(state);
  const paths = buildSession(day, state.seeds[state.day] || 1);
  return fastForward(state, steps, paths.TQQQ.slice(0, SESSION_MINUTES), paths.SQQQ.slice(0, SESSION_MINUTES), day.date, holdSoFar(state), exitSlip(realisticOn));
}

type Quotes = { TQQQ: number; SQQQ: number };

/** The prices on screen right now. Captured when a key is pressed so the order fills where you saw it. */
function quotesNow(state: GameState): Quotes {
  const day = bookDay(state);
  const paths = buildSession(day, state.seeds[state.day] || 1);
  return liveQuote(state, paths.TQQQ.slice(0, SESSION_MINUTES), paths.SQQQ.slice(0, SESSION_MINUTES));
}

function applyFill(state: GameState, side: "buy" | "sell", fraction: TradeSize, ticker: Ticker, slip: number, at?: Quotes, plan?: ExitPlan): GameState {
  if (state.phase !== "play") return state;
  const day = bookDay(state);
  const quotes = at && at.TQQQ > 0 && at.SQQQ > 0 ? at : quotesNow(state);
  const quote = quotes[ticker];
  const price = slip > 0 ? slippedPrice(quote, side, slip) : quote;
  // Remember where TQQQ was on the chart at this fill, so the entry line can be drawn right there.
  return trade(state, ticker, side, fraction, price, day?.date ?? "", slip, quotes.TQQQ, plan ? { plan } : {});
}

type EntryLine = { kind: "tqqq" | "sqqq"; price: number; avg: number; short?: boolean; /** "#1 long" or "#1 short": the trade number and its direction. */ title: string };

/**
 * Where to draw each open position's average entry on the TQQQ chart: at the TQQQ chart price at the moment of
 * each buy, weighted by shares, the same way an average cost works (sells don't move it; going flat resets it).
 * So a SQQQ buy made when TQQQ was at the top of a candle draws its line at that top.
 */
/** A fill that opens or adds to a position: a buy, or a sale that sold short. The other side closes. */
function opensTrade(fill: { side: "buy" | "sell"; short?: boolean }): boolean {
  return fill.short ? fill.side === "sell" : fill.side === "buy";
}

/** What a button or order says: buying while short covers it, and selling while not long sells short. */
function sideWord(side: "buy" | "sell", ticker: Ticker, position: { shares: number; short?: boolean }): string {
  if (ticker !== "TQQQ") return side === "buy" ? "Buy" : "Sell";
  if (side === "buy") return position.short ? "Cover" : "Buy";
  return position.short ? "Short more" : position.shares > 0 ? "Sell" : "Short";
}

function entryLines(session: ReturnType<typeof buildSession>, positions: Record<Ticker, { shares: number; avgCost: number; short?: boolean }>, fills: FillNote[]): EntryLine[] {
  const lines: EntryLine[] = [];
  const { trips } = tradeTrips(fills);
  for (const ticker of ["TQQQ", "SQQQ"] as const) {
    const position = positions[ticker];
    if (!(position.shares > 0 && position.avgCost > 0)) continue;
    let held = 0;
    let level = 0;
    let known = true;
    for (const fill of fills) {
      if (fill.ticker !== ticker) continue;
      if (opensTrade(fill)) {
        if (!(fill.tqqqAt && fill.tqqqAt > 0)) known = false;
        level = held + fill.shares > 0 ? (level * held + (fill.tqqqAt ?? 0) * fill.shares) / (held + fill.shares) : 0;
        held += fill.shares;
      } else {
        held = Math.max(0, held - fill.shares);
        if (held === 0) {
          level = 0;
          known = true;
        }
      }
    }
    if (!known || !(level > 0)) level = fallbackLevel(session, ticker, position.avgCost);
    if (Number.isFinite(level) && level > 0) {
      const num = trips.filter((trip) => trip.ticker === ticker && trip.close === null).pop()?.num;
      lines.push({ kind: ticker === "TQQQ" ? "tqqq" : "sqqq", price: level, avg: position.avgCost, title: `${num ? `#${num} ` : ""}${position.short ? "short" : "long"}`, ...(position.short ? { short: true } : {}) });
    }
  }
  return lines;
}

/** For fills saved before TQQQ prices were recorded: TQQQ at its cost, SQQQ mapped through the session open. */
function fallbackLevel(session: ReturnType<typeof buildSession>, ticker: Ticker, avgCost: number): number {
  if (ticker === "TQQQ") return avgCost;
  const tOpen = session.TQQQ[0]?.o ?? 0;
  const sOpen = session.SQQQ[0]?.o ?? 0;
  return tOpen > 0 && sOpen > 0 ? tOpen * (2 - avgCost / sOpen) : 0;
}

/** The day's closing time as text: "4:00", or "1:00" on a half day. */
function sessionEnd(date: string): string {
  const day = BOOK.days.find((entry) => entry.date === date);
  const minutes = day ? Math.min(day.tqqq.length, SESSION_MINUTES) : SESSION_MINUTES;
  const total = 9 * 60 + 30 + minutes;
  const hour = Math.floor(total / 60);
  return `${hour > 12 ? hour - 12 : hour}:${String(total % 60).padStart(2, "0")}`;
}

const VWAP_KEY = "snc-practice-vwap:v1";
const REAL_TAPE_KEY = "snc-practice-realtape:v1";
const HIDE_PAD_KEY = "snc-practice-hidepad:v1";
const TRADES_KEY = "snc-practice-trades:v1";

/**
 * Buy and sell marks for the chart, one per candle and side, labeled with the trade numbers (SQQQ trades say so,
 * since the chart is TQQQ). Each mark sits on the candle the fill happened in, for the timeframe on screen.
 */
function tradeMarks(fills: FillNote[], start: number, timeframe: string): ChartMark[] {
  const per = FRAME_MINUTES[timeframe];
  if (!per || !fills.length) return [];
  const { numbers, trips } = tradeTrips(fills);
  const resultOf = (num: number) => {
    const trip = trips[num - 1];
    if (!trip || trip.close === null || !(trip.spent > 0) || !(trip.bought > 0)) return "open";
    return pct(trip.short ? 1 - trip.got / trip.sold / (trip.spent / trip.bought) : trip.got / trip.sold / (trip.spent / trip.bought) - 1);
  };
  const groups = new Map<string, { time: number; side: "buy" | "sell"; nums: number[]; labels: string[] }>();
  fills.forEach((fill, index) => {
    const time = start + Math.floor(fill.minute / per) * per * 60;
    const key = `${time}:${fill.side}`;
    const group = groups.get(key) ?? { time, side: fill.side, nums: [], labels: [] };
    // An entry reads "#1 long" or "#1 short"; the fill that closes it reads "#1 stop", "#1 target", "#1 timed exit" or "#1 exit".
    const how = opensTrade(fill) ? (fill.short ? "short" : "long") : fill.reason ? REASON_LABEL[fill.reason].replace(" hit", "") : "exit";
    const label = `${numbers[index]} ${how}${fill.ticker === "SQQQ" ? " SQQQ" : ""}`;
    if (!group.labels.includes(label)) {
      group.labels.push(label);
      group.nums.push(numbers[index]);
    }
    groups.set(key, group);
  });
  return [...groups.values()]
    .sort((a, b) => a.time - b.time || (a.side === "buy" ? -1 : 1))
    .map((group) => ({
      time: group.time,
      side: group.side,
      text: group.labels.map((label) => `#${label}`).join(" "),
      id: `trade:${group.time}:${group.side}`,
      tip: group.nums.map((num) => (group.nums.length > 1 ? `#${num} ${resultOf(num)}` : resultOf(num))).join(" · "),
    }));
}

/** Each fill as a bar on its candle: TQQQ fills at their price, SQQQ fills at where TQQQ was at that moment. */
function fillTicks(fills: FillNote[], start: number, timeframe: string): FillTick[] {
  const per = FRAME_MINUTES[timeframe];
  if (!per) return [];
  return fills
    .map((fill) => ({
      time: start + Math.floor(fill.minute / per) * per * 60,
      price: fill.ticker === "TQQQ" ? fill.price : fill.tqqqAt ?? 0,
      side: fill.side,
    }))
    .filter((tick) => tick.price > 0);
}
/**
 * Each trade as a line from its entry to where it ended: the entry price from the entry candle to the exit candle
 * (to the right edge while still open), labeled "#1 long" / "#1 short" and, once closed, "#1 stop" / "#1 target" /
 * "#1 timed exit" / "#1 exit" where it was closed. Shown whether or not the Trades button is on.
 */
function tradeSpans(fills: FillNote[], start: number, timeframe: string): TradeSpan[] {
  const per = FRAME_MINUTES[timeframe];
  if (!per || !fills.length) return [];
  const { numbers, trips } = tradeTrips(fills);
  const timeOf = (fill: FillNote) => start + Math.floor(fill.minute / per) * per * 60;
  const priceOf = (fill: FillNote) => (fill.ticker === "TQQQ" ? fill.price : fill.tqqqAt ?? 0);
  return trips.flatMap((trip) => {
    const own = fills.filter((_, index) => numbers[index] === trip.num);
    const opening = own.filter(opensTrade);
    const closing = own.filter((fill) => !opensTrade(fill));
    if (!opening.length) return [];
    const shares = opening.reduce((sum, fill) => sum + fill.shares, 0);
    const price = opening.reduce((sum, fill) => sum + priceOf(fill) * fill.shares, 0) / (shares || 1);
    if (!(price > 0)) return [];
    const short = !!opening[0].short;
    const last = trip.close !== null ? closing[closing.length - 1] : undefined;
    const how = last ? (last.reason ? REASON_LABEL[last.reason].replace(" hit", "") : "exit") : "";
    return [
      {
        from: timeOf(opening[0]),
        to: last ? timeOf(last) : null,
        price,
        label: `#${trip.num} ${short ? "short" : "long"}${trip.ticker === "SQQQ" ? " SQQQ" : ""}`,
        short,
        ...(last ? { exitPrice: priceOf(last), exitLabel: `#${trip.num} ${how}` } : {}),
      },
    ];
  });
}
const FRAME_MINUTES: Record<string, number> = { "1m": 1, "5m": 5, "15m": 15, "30m": 30 };

/** Prior close, high and low, and the pre-market high and low, for TQQQ (the chart). */
function levelLines(day: (typeof BOOK.days)[number]): LevelLine[] {
  const lines: LevelLine[] = [];
  if (day.prior) {
    lines.push({ price: day.prior.tqqq[3], title: "PC", tone: "prior" });
    lines.push({ price: day.prior.tqqq[1], title: "PDH", tone: "prior" });
    lines.push({ price: day.prior.tqqq[2], title: "PDL", tone: "prior" });
  }
  if (day.pre?.tqqq) {
    lines.push({ price: day.pre.tqqq[0], title: "PMH", tone: "pre" });
    lines.push({ price: day.pre.tqqq[1], title: "PML", tone: "pre" });
  }
  return lines;
}

/** TQQQ's VWAP through each finished minute of the day (typical price weighted by volume), or null without volume. */
function vwapByMinute(day: (typeof BOOK.days)[number]): number[] | null {
  const vol = day.vol?.tqqq;
  if (!vol || vol.length < day.tqqq.length) return null;
  const out: number[] = [];
  let pv = 0;
  let volume = 0;
  day.tqqq.forEach((bar, i) => {
    pv += ((bar[1] + bar[2] + bar[3]) / 3) * (vol[i] ?? 0);
    volume += vol[i] ?? 0;
    out.push(volume > 0 ? pv / volume : bar[3]);
  });
  return out;
}

/** One VWAP point per candle on screen, using only minutes that have finished (no peeking at the forming one). */
function vwapPoints(candles: { t: number }[], start: number, cursor: number, timeframe: string, series: number[] | null): VwapPoint[] {
  const per = FRAME_MINUTES[timeframe];
  if (!series || !per) return [];
  const points: VwapPoint[] = [];
  for (const candle of candles) {
    const first = Math.round((candle.t - start) / 60);
    const last = Math.min(first + per - 1, cursor - 1);
    if (last < 0 || last >= series.length) continue;
    points.push({ time: candle.t, value: series[last] });
  }
  return points;
}

function priorClose(index: number, ticker: Ticker): number | null {
  const own = BOOK.days[index]?.prior;
  if (own) return (ticker === "TQQQ" ? own.tqqq : own.sqqq)[3];
  if (index <= 0) return null;
  const before = BOOK.days[index - 1];
  // The prior day's real 4:00 PM close, from its daily bar; older 5-minute books ran to the close.
  const daily = ticker === "TQQQ" ? before.daily?.tqqq : before.daily?.sqqq;
  if (daily) return daily[3];
  const bars = ticker === "TQQQ" ? before.tqqq : before.sqqq;
  return bars[bars.length - 1]?.[3] ?? null;
}

function rememberSpeed(speed: Speed) {
  try {
    localStorage.setItem(SPEED_KEY, String(speed));
  } catch {
    /* Private mode can refuse storage. */
  }
}

function historyRows(game: GameState, history: HistoryFile, ending: number): GameRow[] {
  const archived = [...history.games].reverse().map((item) => rowFromGame(item));
  if (!hasProgress(game)) return archived;
  const batches = [...game.history.batches];
  if (game.phase !== "batch") {
    const days = [...game.batchDays];
    if (game.phase === "play" && dayStarted(game)) {
      const date = bookDay(game)?.date ?? "";
      days.push({
        date,
        dollars: ending - game.dayStartEquity,
        pct: game.dayStartEquity > 0 ? ending / game.dayStartEquity - 1 : 0,
        equity: ending,
        drawdown: game.dayDrawdown,
        fees: game.dayFees,
        slippage: game.daySlippage,
      });
    }
    if (days.length > 0 || game.batchTrades.length > 0) {
      const end = days.length ? days[days.length - 1].equity : ending;
      batches.push(summarizeBatch(days, game.batchTrades, game.batchStartEquity, end, game.batchFees, holdForDates(game.batchStartEquity, days.map((day) => day.date))));
    }
  }
  const current = rowFromGame(
    {
      id: "this",
      number: 0,
      playedAt: game.startedAt,
      endedAt: "",
      batches,
      endingBalance: ending,
      startBalance: game.history.equity[0]?.value || 31000,
    },
    "This game",
  );
  return [current, ...archived];
}

export function PracticeApp() {
  const [game, setGame] = useState<GameState | null>(null);
  const [history, setHistory] = useState<HistoryFile | null>(null);
  const [dayLog, setDayLog] = useState<DayLog | null>(null);
  /** The A/B/C technique test: which technique the current run is testing, or null when no test is on. */
  const [technique, setTechniqueState] = useState<Technique | null>(null);
  const techniqueRef = useRef<Technique | null>(null);
  techniqueRef.current = technique;
  const setTechnique = (next: Technique | null) => {
    setTechniqueState(next);
    try {
      if (next) localStorage.setItem(ABTEST_KEY, next);
      else localStorage.removeItem(ABTEST_KEY);
    } catch {
      /* Private mode can refuse storage. */
    }
  };
  const [theme, setTheme] = useState("light");
  const [tab, setTab] = useState<"play" | "history">("play");
  const [confirm, setConfirm] = useState(false);
  const [skipAsk, setSkipAsk] = useState(false);
  /** The day picker: open, and the session she chose while holding shares (asked to sell first). */
  const [pickOpen, setPickOpen] = useState(false);
  const [pickTarget, setPickTarget] = useState<number | null>(null);
  const [realistic, setRealistic] = useState(true);
  /** Why the last hotkey order didn't go through, shown under the ticker for a few seconds. */
  const [orderNote, setOrderNote] = useState<string | null>(null);
  /** The chart-order bar that pops up where the chart was clicked: that price and its height in the chart. */
  /** Hide the Buy/Sell 50% / 100% buttons on a computer (never on touch screens), remembered. */
  const [hidePad, setHidePad] = useState(false);
  useEffect(() => {
    try {
      setHidePad(localStorage.getItem(HIDE_PAD_KEY) === "1");
    } catch {
      /* Private mode can refuse storage. */
    }
  }, []);
  const chooseHidePad = (on: boolean) => {
    setHidePad(on);
    try {
      localStorage.setItem(HIDE_PAD_KEY, on ? "1" : "0");
    } catch {
      /* Private mode can refuse storage. */
    }
  };
  /** The chart ruler: drag to measure the price change in $ and %. */
  const [ruler, setRuler] = useState(false);
  const [ticket, setTicket] = useState<{ price: number; y: number; when: "below" | "above" } | null>(null);
  const lastOrder = useRef<{ order: WorkingOrder | undefined; fills: number }>({ order: undefined, fills: 0 });
  const [strategies, setStrategies] = useState<Strategy[]>(() => defaultStrategies());
  const [strategyId, setStrategyId] = useState(MANUAL_ID);
  const [strategiesReady, setStrategiesReady] = useState(false);
  const [editingStrategies, setEditingStrategies] = useState(false);
  /** The strategy is locked in before play. It stays locked for the rest of the day, and unlocks when a new day starts. */
  const [strategyLocked, setStrategyLocked] = useState(false);
  const lockedRef = useRef(false);
  const gameRef = useRef<GameState | null>(null);
  const realisticRef = useRef(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [cycle, setCycle] = useState<CycleFile | null>(null);
  const [chartH, setChartH] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  /** Show the VWAP line on the chart; remembered on this device. */
  const [showVwap, setShowVwap] = useState(false);
  /** Play recorded days' first half hour on the real second-by-second tape. */
  const [realTapeOn, setRealTapeOn] = useState(true);
  /** Dates that have a recording, from public/practice-seconds/index.json. */
  const [tapeDates, setTapeDates] = useState<Set<string>>(() => new Set());
  /** Bumped when a day's recording is loaded or dropped, so the candles are rebuilt. */
  const [tapeVersion, setTapeVersion] = useState(0);
  /** Show numbered buy and sell marks on the chart; remembered on this device. */
  const [showTrades, setShowTrades] = useState(true);
  useEffect(() => {
    try {
      setShowVwap(localStorage.getItem(VWAP_KEY) === "1");
      setShowTrades(localStorage.getItem(TRADES_KEY) !== "0");
    } catch {
      /* Private mode can refuse storage. */
    }
  }, []);
  const [resetArmed, setResetArmed] = useState(false);
  const [preset, setPreset] = useState(DEFAULT_PRESET);
  const hotkeys = useRef<{ act: (side: "buy" | "sell", size: TradeSize) => void; flatten: () => void; preset: number } | null>(null);
  const chartRef = useRef<PracticeChartHandle>(null);
  // The main chart's pixels-per-dollar, so the 5m box draws at the same scale. Small jitters are ignored to avoid re-renders.
  const [pxPerDollar, setPxPerDollar] = useState<number | null>(null);
  const onScale = useCallback((next: number) => {
    setPxPerDollar((current) => (current && Math.abs(next - current) / current < 0.02 ? current : next));
  }, []);
  gameRef.current = game;
  realisticRef.current = realistic;
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      setPreset(coercePreset(localStorage.getItem(PRESET_KEY) ?? DEFAULT_PRESET));
    } catch {
      /* ignore */
    }
  }, []);

  // Robinhood Legend–style hotkeys: Shift+B buy the preset % of the account, Shift+S sell the preset % of the account (or all held), Shift+Alt+F or Ctrl+Alt+F close all.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.repeat || typingInField(event.target)) return;
      const keys = hotkeys.current;
      if (!keys) return;
      const closeAll = event.code === "KeyF" && event.altKey && (event.shiftKey || event.ctrlKey);
      const plainShift = event.shiftKey && !event.altKey && !event.ctrlKey;
      if (closeAll) {
        event.preventDefault();
        keys.flatten();
      } else if (plainShift && event.code === "KeyB") {
        event.preventDefault();
        keys.act("buy", keys.preset / 100);
      } else if (plainShift && event.code === "KeyS") {
        event.preventDefault();
        keys.act("sell", keys.preset / 100);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!resetArmed) return;
    const timer = window.setTimeout(() => setResetArmed(false), 3000);
    return () => window.clearTimeout(timer);
  }, [resetArmed]);

  /** Replaying one of today's trades: the chart shows candles only up to `minute`, and Step moves it forward. */
  const [replay, setReplay] = useState<{ minute: number } | null>(null);
  /** The picked start time, in minutes after 9:30 (mirrors startPref so the menu re-renders). */
  const [startMinute, setStartMinute] = useState(0);
  // A day that hasn't been played yet sits at its start time: 9:30, or the half hour picked in the menu.
  useEffect(() => {
    if (!game || game.phase !== "play" || dayStarted(game)) return;
    const want = startFor(game);
    if (game.cursor !== want) setGame({ ...game, cursor: want, tick: 0, playing: false });
  }, [game, startMinute]);
  const [bookReady, setBookReady] = useState(false);
  const [bookError, setBookError] = useState(false);
  useEffect(() => {
    loadBook()
      .then(() => setBookReady(true))
      .catch(() => setBookError(true));
  }, []);

  useEffect(() => {
    if (!bookReady) return;
    const speed = coerceSpeed(typeof localStorage !== "undefined" ? localStorage.getItem(SPEED_KEY) : 1);
    const savedFills = localStorage.getItem(REALISTIC_KEY);
    const realisticOn = savedFills !== "0";
    setRealistic(realisticOn);
    realisticRef.current = realisticOn;
    try {
      const savedStrategies = parseStrategies(localStorage.getItem(STRATEGY_KEY));
      setStrategies(savedStrategies);
      setStrategyId(pickStrategy(savedStrategies, localStorage.getItem(ACTIVE_STRATEGY_KEY)).id);
    } catch {
      /* Private mode can refuse storage. The starter strategies stay. */
    }
    setStrategiesReady(true);
    const savedHistory = parseHistory(localStorage.getItem(HISTORY_KEY));
    setDayLog(parseDayLog(localStorage.getItem(DAYLOG_KEY)));
    setTechniqueState(parseTechnique(localStorage.getItem(ABTEST_KEY)));
    startPref = readStartPref();
    setStartMinute(startPref);
    const loaded = loadGame(localStorage.getItem(STORAGE_KEY), BOOK.days.length);
    let nextCycle = parseCycle(localStorage.getItem(CYCLE_KEY));
    let game = loaded;
    if (!game) {
      const dealt = deal(playedDates(savedHistory, null), nextCycle);
      game = newGame(BOOK.days.length, Math.random, speed, dealt.index);
      nextCycle = dealt.cycle;
    } else {
      const current = BOOK.days[game.session]?.date;
      const seen = playedDates(savedHistory, game);
      if (current && !seen.includes(current) && !nextCycle.dates.includes(current)) {
        nextCycle = { ...nextCycle, dates: [...nextCycle.dates, current] };
      }
    }
    try {
      localStorage.setItem(CYCLE_KEY, JSON.stringify(nextCycle));
    } catch {
      /* Private mode can refuse storage. */
    }
    setCycle(nextCycle);
    setGame(game);
    rememberSpeed(game.speed);
    setHistory(savedHistory);
    const stored = localStorage.getItem("snc-theme");
    const initial = stored === "dark" || stored === "light" ? stored : document.documentElement.dataset.theme || "light";
    setTheme(initial);
    document.documentElement.dataset.theme = initial;
    const savedHeight = Number(localStorage.getItem(CHART_KEY));
    if (savedHeight >= 220 && savedHeight <= 1200) setChartH(savedHeight);
  }, [bookReady]);

  useEffect(() => {
    if (!orderNote) return;
    const timer = window.setTimeout(() => setOrderNote(null), 4000);
    return () => window.clearTimeout(timer);
  }, [orderNote]);

  useEffect(() => {
    if (!cycle) return;
    try {
      localStorage.setItem(CYCLE_KEY, JSON.stringify(cycle));
    } catch {
      /* Private mode can refuse storage. */
    }
  }, [cycle]);

  useEffect(() => {
    if (!game) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(game));
    } catch {
      /* Private mode can refuse storage. The session still runs. */
    }
  }, [game]);

  useEffect(() => {
    if (!strategiesReady) return;
    try {
      localStorage.setItem(STRATEGY_KEY, serializeStrategies(strategies));
      localStorage.setItem(ACTIVE_STRATEGY_KEY, strategyId);
    } catch {
      /* ignore */
    }
  }, [strategies, strategyId, strategiesReady]);

  // A buy under a "fast-forward after entry" strategy plays on at full speed until the stop, target or exit time closes it, then pauses.
  const dayUnderway = !!game && game.phase === "play" && dayStarted(game);
  const locked = strategyLocked || dayUnderway;
  lockedRef.current = locked;
  const gameSession = game?.session;
  const gamePhase = game?.phase;
  useEffect(() => {
    // A new day, a restart, or a finished day unlocks the strategy for the next one.
    if (!dayUnderway) setStrategyLocked(false);
  }, [gameSession, gamePhase, dayUnderway]);
  const jumpDue = !!game && game.phase === "play" && (["TQQQ", "SQQQ"] as Ticker[]).some((ticker) => game.exits?.[ticker]?.jump && game.positions[ticker].shares > 0);
  /**
   * A fast-forward strategy that would run a long way (more than 20 five-minute candles) doesn't show it all at once:
   * the game waits at the entry and a slider reveals the move up to where the stop or exit really lands, so you can
   * still get out yourself on the way. A short one just plays out.
   */
  const [reveal, setReveal] = useState<{ from: number; to: number } | null>(null);
  const revealRef = useRef<{ from: number; to: number } | null>(null);
  revealRef.current = reveal;
  useEffect(() => {
    if (!jumpDue) {
      if (revealRef.current) setReveal(null);
      return;
    }
    if (revealRef.current) return;
    const current = gameRef.current;
    if (!current || current.phase !== "play") return;
    const end = runExit(current, realisticRef.current);
    if (end.phase === "play" && end.cursor - current.cursor > REVEAL_MIN_MINUTES) {
      setReveal({ from: current.cursor, to: end.cursor });
      setGame((state) => (state ? { ...state, playing: false } : state));
    } else {
      setGame((state) => (state && state.phase === "play" ? runExit(state, realisticRef.current) : state));
    }
  }, [jumpDue, game?.fills.length]);

  useEffect(() => {
    if (!dayLog) return;
    try {
      localStorage.setItem(DAYLOG_KEY, JSON.stringify(dayLog));
    } catch {
      /* ignore */
    }
  }, [dayLog]);

  // A day played to the close goes into the day log once, with its real session date.
  const finishedKey =
    game && game.phase === "day" && game.batchDays.length
      ? `${game.startedAt}|${game.batchStart}|${game.day}|${game.batchDays[game.batchDays.length - 1].date}|${game.batchDays.length}|${game.attempt ?? 0}`
      : "";
  useEffect(() => {
    if (!finishedKey || !game || !dayLog || dayLog.lastFinishedKey === finishedKey) return;
    const last = game.batchDays[game.batchDays.length - 1];
    setDayLog((log) =>
      log && log.lastFinishedKey !== finishedKey
        ? addDayEntry(
            { ...log, lastFinishedKey: finishedKey },
            {
              date: last.date,
              outcome: "finished",
              stoppedAt: `${sessionEnd(last.date)}:00`,
              startCash: game.dayStartEquity,
              endEquity: last.equity,
              dollars: last.dollars,
              pct: last.pct,
              fees: last.fees,
              slippage: last.slippage ?? 0,
              fills: game.fills,
              open: [],
              ...(techniqueRef.current ? { technique: techniqueRef.current } : {}),
              ...callsFor(game, last.date),
            },
          )
        : log,
    );
  }, [finishedKey, dayLog?.lastFinishedKey]);

  // Say when a chart order fills.
  useEffect(() => {
    const before = lastOrder.current;
    const now = { order: game?.order, fills: game?.fills.length ?? 0 };
    lastOrder.current = now;
    if (!before.order || !game || now.fills <= before.fills) return;
    const fill = game.fills[game.fills.length - 1];
    const name = `${before.order.side === "buy" ? "Buy" : "Sell"} ${before.order.kind}`;
    const what = `${fill.short ? (fill.side === "buy" ? "covered" : "sold short") : fill.side === "buy" ? "bought" : "sold"} ${fill.shares} ${fill.ticker} at ${formatCents(fill.price)}${fill.ticker === "SQQQ" && fill.tqqqAt ? ` (TQQQ ${formatCents(fill.tqqqAt)})` : ""}`;
    setOrderNote(now.order ? `${name} partly filled: ${what}. The price only touched your limit; the rest is still working.` : `${name} filled: ${what}.`);
  }, [game?.order, game?.fills.length]);

  useEffect(() => {
    if (!history) return;
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    } catch {
      /* ignore */
    }
  }, [history]);

  const pace = useRef({ playing: false, speed: 1 as Speed, phase: "play" as GameState["phase"] });
  const clockRef = useRef<{ at: number; applied: number; speed: Speed; drawn: number } | null>(null);
  pace.current = {
    playing: !!game?.playing,
    speed: game?.speed ?? 1,
    phase: game?.phase ?? "play",
  };
  useEffect(() => {
    let frame = 0;
    const pump = () => {
      const { playing, speed, phase } = pace.current;
      if (!playing || phase !== "play") {
        clockRef.current = null;
        return;
      }
      if (!clockRef.current) clockRef.current = { at: Date.now(), applied: 0, speed, drawn: 0 };
      else if (clockRef.current.speed !== speed) {
        // A new speed (a preset, or the slider mid-drag): keep the part of a tick already under way, so dragging
        // the slider never stalls the candle.
        const old = clockRef.current;
        const progress = ((Date.now() - old.at) * old.speed * SUBTICKS) / REAL_CANDLE_MS - old.applied;
        const carry = (Math.max(0, Math.min(1, progress)) * REAL_CANDLE_MS) / (speed * SUBTICKS);
        clockRef.current = { at: Date.now() - carry, applied: 0, speed, drawn: old.drawn };
      }
      const clock = clockRef.current;
      const now = Date.now();
      // Redraw at most ten times a second; any ticks in between are applied together.
      if (clock.drawn && now - clock.drawn < 100) return;
      const due = ticksDue(now - clock.at, speed);
      const add = due - clock.applied;
      if (add > 0) {
        clock.applied = due;
        clock.drawn = now;
        setGame((current) => (current && current.playing && current.phase === "play" ? runForward(current, add, realisticRef.current) : current));
      }
    };
    const loop = () => {
      pump();
      frame = window.requestAnimationFrame(loop);
    };
    frame = window.requestAnimationFrame(loop);
    const timer = window.setInterval(pump, 200);
    const wake = () => pump();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("pageshow", wake);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("pageshow", wake);
    };
  }, []);

  const tapeDate = game ? BOOK.days[game.session]?.date ?? "" : "";
  useEffect(() => {
    try {
      setRealTapeOn(localStorage.getItem(REAL_TAPE_KEY) !== "0");
    } catch {
      /* Private mode can refuse storage. */
    }
    fetch("/practice-seconds/index.json")
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { dates?: string[] } | null) => setTapeDates(new Set(body?.dates ?? [])))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!tapeDate) return;
    if (!realTapeOn || !tapeDates.has(tapeDate)) {
      if (onRealTape(tapeDate)) {
        setRealTape(tapeDate, null);
        setTapeVersion((version) => version + 1);
      }
      return;
    }
    let live = true;
    void loadSeconds(tapeDate).then((seconds) => {
      if (!live || !seconds) return;
      setRealTape(tapeDate, seconds);
      setTapeVersion((version) => version + 1);
    });
    return () => {
      live = false;
    };
  }, [tapeDate, realTapeOn, tapeDates]);
  const pathKey = game ? `${game.session}:${game.day}:${game.seeds[game.day] ?? 0}:${tapeVersion}` : "";
  const session = useMemo(() => {
    if (!game) return null;
    const day = BOOK.days[game.session];
    if (!day) return null;
    const paths = buildSession(day, game.seeds[game.day] || 1);
    return { day, TQQQ: paths.TQQQ.slice(0, SESSION_MINUTES), SQQQ: paths.SQQQ.slice(0, SESSION_MINUTES) };
  }, [pathKey]);

  if (!game || !session || !history || !dayLog) {
    return (
      <div className="shell">
        <p className="pr-loading">{bookError ? "Couldn’t load the practice days. Refresh to try again." : "Loading practice…"}</p>
      </div>
    );
  }

  const quote = liveQuote(game, session.TQQQ, session.SQQQ);
  // Play / Pause sits beside the TQQQ and SQQQ buttons, next to where orders are placed.
  const playButton = (
    <button
      type="button"
      className={game.playing ? "pr-play pr-bigplay pr-bigplay-on" : "pr-play pr-bigplay"}
      disabled={!locked && !game.playing}
      title={locked ? undefined : "Lock your strategy first"}
      onClick={() => {
        setReplay(null);
        setGame((current) => (current ? { ...current, playing: !current.playing } : current));
      }}
    >
      {game.playing ? "Pause" : "Play"}
    </button>
  );
  const revealSlider =
    reveal && jumpDue ? (
      <section className="pr-reveal" aria-label="Reveal the move">
        <label>
          <span>
            Reveal the move: <b>{clock(session.day.start + game.cursor * 60)}</b>
          </span>
          <input
            type="range"
            min={reveal.from}
            max={reveal.to}
            step={1}
            value={Math.min(Math.max(game.cursor, reveal.from), reveal.to)}
            onChange={(event) => {
              const minute = Number(event.target.value);
              if (!(minute > game.cursor)) return;
              clockRef.current = { at: Date.now(), applied: 0, speed: game.speed, drawn: 0 };
              setGame((current) => (current && current.phase === "play" ? (minute >= reveal.to ? runExit(current, realisticRef.current) : runMinute(current, minute, realisticRef.current)) : current));
            }}
          />
        </label>
        <small className="muted">Drag right to uncover the move a little at a time. Your stop or exit is still ahead. Buy or Sell any time to get out yourself. It only goes forward.</small>
      </section>
    ) : null;
  const stepButton = (
    <button
      type="button"
      className="pr-play pr-bigplay pr-bigstep"
      disabled={!locked}
      title={locked ? undefined : "Lock your strategy first"}
      onClick={() => {
        if (replay) {
          setReplay((current) => (current ? { ...current, minute: Math.min(current.minute + 1, game.cursor) } : current));
          return;
        }
        clockRef.current = { at: Date.now(), applied: 0, speed: game.speed, drawn: 0 };
        setGame((current) => (current ? run(current, stepMinute, realisticRef.current) : current));
      }}
    >
      Step
    </button>
  );
  const dayActual = game.phase === "day" ? actualTrend(session.TQQQ) : null;
  const price = quote[game.ticker];
  const value = equityNow(game, session.TQQQ, session.SQQQ);
  const position = game.positions[game.ticker];
  const other = game.ticker === "TQQQ" ? "SQQQ" : "TQQQ";
  const today = game.dayStartEquity > 0 ? value / game.dayStartEquity - 1 : 0;
  // The chart is always TQQQ; SQQQ is traded against the same tape.
  // In a replay the chart stops at the replayed minute (fully formed); otherwise it follows the live game.
  const viewCursor = replay ? Math.min(replay.minute, game.cursor) : game.cursor;
  const viewTick = replay ? SUBTICKS : game.tick;
  const candles = chartBars(session.TQQQ, viewCursor, viewTick, game.seeds[game.day] || 1, 1, game.timeframe);
  const fiveCandles = chartBars(session.TQQQ, viewCursor, viewTick, game.seeds[game.day] || 1, 1, "5m");
  const viewFills = replay ? (game.fills ?? []).filter((fill) => fill.minute <= viewCursor) : game.fills ?? [];
  const firstFill = (game.fills ?? [])[0];
  /** Rewind to 3 minutes before today's first trade, pause, and reset the chart's view to the replay. */
  const startReplay = () => {
    if (!firstFill) return;
    setGame((current) => (current ? { ...current, playing: false } : current));
    setReplay({ minute: Math.max(0, firstFill.minute - 3) });
    stageRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    window.setTimeout(() => chartRef.current?.auto(), 50);
  };
  const costLines = entryLines(session, game.positions, game.fills);
  const levels = levelLines(session.day);
  const vwapSeriesToday = vwapByMinute(session.day);
  const vwap = showVwap ? vwapPoints(candles as { t: number }[], session.day.start, replay ? viewCursor + 1 : game.cursor, game.timeframe, vwapSeriesToday) : null;
  const shown = session.TQQQ[Math.min(game.cursor, session.TQQQ.length - 1)];
  const asOf = shown ? clock(shown.t + (game.tick >= SUBTICKS ? 60 : 0)) : "";
  const liveTime = shown ? clockSeconds(shown.t + (Math.min(game.tick, SUBTICKS) * 60) / SUBTICKS) : "";
  const prior = priorClose(game.session, "TQQQ");
  const rows = historyRows(game, history, value);
  const active = game;
  const tape = session;
  const saved = history;

  function clearFill() {
    setOrderNote(null);
  }

  /** Close everything (sell longs, buy back shorts) at once, filled immediately at the prices showing when the key was pressed. */
  function flatten() {
    const snapshot = gameRef.current;
    if (!snapshot || snapshot.phase !== "play") return;
    if (snapshot.positions.TQQQ.shares <= 0 && snapshot.positions.SQQQ.shares <= 0) {
      setOrderNote("Nothing to close. You don’t hold any TQQQ.");
      return;
    }
    const at = quotesNow(snapshot);
    const slip = fillCostPerShare(snapshot.cursor, realisticRef.current);
    setOrderNote(null);
    setGame((state) =>
      state && state.phase === "play"
        ? (["TQQQ", "SQQQ"] as Ticker[]).reduce((next, ticker) => (next.positions[ticker].shares > 0 ? applyFill(next, next.positions[ticker].short ? "buy" : "sell", 1, ticker, slip, at) : next), { ...state, order: undefined } as GameState)
        : state,
    );
  }

  function choosePreset(value: number) {
    const next = coercePreset(value);
    setPreset(next);
    try {
      localStorage.setItem(PRESET_KEY, String(next));
    } catch {
      /* ignore */
    }
  }

  function act(side: "buy" | "sell", fraction: TradeSize) {
    const snapshot = gameRef.current;
    if (!snapshot || snapshot.phase !== "play") return;
    const ticker = snapshot.ticker;
    if (!lockedRef.current) {
      setOrderNote("Lock your strategy first.");
      return;
    }
    if (snapshot.order) {
      setOrderNote("You have a working order on the chart. Cancel it first to place another.");
      return;
    }
    const at = quotesNow(snapshot);
    // The strategy picked when the key is pressed is the one a buy carries.
    const held = snapshot.positions[ticker];
    const opens = side === "buy" ? !held.short : !(held.shares > 0 && !held.short);
    const plan = opens ? planFor(pickStrategy(strategies, strategyId)) : undefined;
    // Say why an order can't fill instead of silently doing nothing.
    if (side === "sell" && ticker !== "TQQQ" && held.shares <= 0) {
      setOrderNote(`You don’t hold any ${ticker}, so there’s nothing to sell.`);
      return;
    }
    if (side === "buy" && !held.short && !(at[ticker] > 0 && snapshot.cash >= at[ticker])) {
      setOrderNote(`Not enough cash to buy ${ticker}.`);
      return;
    }
    // Fill right away at the price on screen when the key was pressed, plus the 1¢ spread (and 0–2¢ slippage when realistic).
    const slip = fillCostPerShare(snapshot.cursor, realisticRef.current);
    setOrderNote(null);
    setGame((state) => (state ? applyFill(state, side, fraction, ticker, slip, at, plan) : state));
  }

  /** Make or clear a call. The difficulty and trend calls lock at 10:00 AM; after the close, the rest also goes on that day's log entry. */
  function makeCall(key: CallKey, value: string) {
    const current = gameRef.current;
    if (!current || (current.phase !== "play" && current.phase !== "day")) return;
    const open = current.phase === "play" && callsOpen(current.cursor, dayStarted(current));
    const calls = setCall(current.calls, key, value, open);
    if (calls === current.calls) return;
    setGame({ ...current, calls });
    if (current.phase === "day" && current.batchDays.length) {
      const last = current.batchDays[current.batchDays.length - 1];
      const day = BOOK.days.find((item) => item.date === last.date);
      const actual = day ? actualTrend(buildSession(day, current.seeds[current.day] || 1).TQQQ.slice(0, SESSION_MINUTES)) : null;
      setDayLog((log) => (log ? updateFinishedCalls(log, last.date, calls, actual ?? undefined) : log));
    }
  }

  hotkeys.current = { act, flatten, preset };

  /** Place a 100% limit or stop order at the clicked price, as on Robinhood Legend's chart. */
  function placeOrder(side: "buy" | "sell") {
    const snapshot = gameRef.current;
    const spot = ticket;
    setTicket(null);
    if (!snapshot || snapshot.phase !== "play" || !spot) return;
    if (!lockedRef.current) {
      setOrderNote("Lock your strategy first.");
      return;
    }
    if (snapshot.order) {
      setOrderNote("You have a working order on the chart. Cancel it first to place another.");
      return;
    }
    const ticker = snapshot.ticker;
    const at = quotesNow(snapshot);
    if (side === "buy" && !snapshot.positions[ticker].short && !(snapshot.cash >= at[ticker])) {
      setOrderNote(`Not enough cash to buy ${ticker}.`);
      return;
    }
    if (side === "sell" && ticker !== "TQQQ" && snapshot.positions[ticker].shares <= 0) {
      setOrderNote(`You don’t hold any ${ticker} to sell.`);
      return;
    }
    const trigger = Math.round(spot.price * 100) / 100;
    // The order is exactly what its button said: limit or stop as of when the bar opened, even if the price has moved since.
    const when = spot.when;
    const kind = orderKind(ticker, side, when);
    // A limit the market has already passed fills at once at the market; otherwise it joins the line at its price.
    const past = when === "below" ? at.TQQQ <= trigger : at.TQQQ >= trigger;
    const order: WorkingOrder = {
      ticker,
      side,
      kind,
      trigger,
      when,
      slip: fillCostPerShare(snapshot.cursor, realisticRef.current),
      // A buy order carries the strategy picked now, and the exits go on the position when it fills.
      ...(side === "buy" ? { plan: planFor(pickStrategy(strategies, strategyId)) } : {}),
      ...(kind === "limit" ? { queue: Math.random(), ...(past ? { marketable: true } : {}) } : {}),
    };
    setOrderNote(null);
    setGame((state) => (state && state.phase === "play" && !state.order ? { ...state, order } : state));
  }

  function cancelOrder() {
    setGame((state) => (state ? { ...state, order: undefined } : state));
    setOrderNote("Order canceled.");
  }

  function chooseSpeed(speed: Speed) {
    rememberSpeed(speed);
    setGame((current) => (current ? { ...current, speed } : current));
  }

  function askNew() {
    setGame((current) => (current ? { ...current, playing: false } : current));
    setSkipAsk(false);
    setConfirm(true);
  }

  /** Leave the day on screen for a dealt day, or for `chosen` (a session index picked from the day list). */
  function skipNow(chosen: number | null = null) {
    if (!active || !cycle) return;
    setSkipAsk(false);
    setFull(false);
    setPickOpen(false);
    setPickTarget(null);
    let dealt: { index: number; cycle: CycleFile };
    if (chosen !== null && BOOK.days[chosen]) {
      // A picked day counts as dealt this cycle, so the fresh-days count stays right.
      dealt = { index: chosen, cycle: { ...cycle, dates: [...new Set([...cycle.dates, BOOK.days[chosen].date])] } };
    } else {
      dealt = deal(playedDates(saved, active), cycle, bookDay(active)?.date ?? "");
    }
    setCycle(dealt.cycle);
    const day = bookDay(active);
    const paths = buildSession(day, active.seeds[active.day] || 1);
    setGame(
      skipDay(
        { ...active, playing: false },
        BOOK.days.length,
        dealt.index,
        paths.TQQQ.slice(0, SESSION_MINUTES),
        paths.SQQQ.slice(0, SESSION_MINUTES),
        day?.date ?? "",
        holdSoFar(active),
      ),
    );
  }

  function askSkip(chosen: number | null = null) {
    if (!active) return;
    clearFill();
    setGame((current) => (current ? { ...current, playing: false } : current));
    if (active.phase === "play" && sharesHeld(active) > 0) {
      setPickTarget(chosen);
      setSkipAsk(true);
      return;
    }
    skipNow(chosen);
  }

  function goNext() {
    if (!active || !cycle) return;
    const dealt = deal(playedDates(saved, active), cycle, bookDay(active)?.date ?? "");
    setCycle(dealt.cycle);
    setGame(nextDay(active, BOOK.days.length, dealt.index));
  }

  /**
   * Pick the time each day starts. A day with trades in it is saved to History (like Reset) and replayed from the
   * new time; an untouched day just moves its clock there.
   */
  function chooseStart(minute: number) {
    if (!game || !session || game.phase !== "play") return;
    startPref = Math.max(0, Math.floor(minute / START_STEP) * START_STEP);
    setStartMinute(startPref);
    try {
      localStorage.setItem(START_KEY, String(startPref));
    } catch {
      /* Private mode can refuse storage. */
    }
    clearFill();
    clockRef.current = null;
    setReplay(null);
    const traded = game.fills.length > 0 || game.markers.length > 0 || game.dayFees > 0 || sharesHeld(game) > 0;
    if (traded) {
      setDayLog((log) =>
        log
          ? addDayEntry(log, {
              date: session.day.date,
              outcome: "reset" as const,
              stoppedAt: liveTime,
              startCash: game.dayStartEquity,
              endEquity: value,
              dollars: value - game.dayStartEquity,
              pct: today,
              fees: game.dayFees,
              slippage: game.daySlippage,
              fills: game.fills,
              open: (["TQQQ", "SQQQ"] as const)
                .filter((ticker) => game.positions[ticker].shares > 0)
                .map((ticker) => ({ ticker, shares: game.positions[ticker].shares })),
              ...(technique ? { technique } : {}),
              ...callsFor(game, session.day.date),
            })
          : log,
      );
      setGame((current) => (current ? restartDay(current) : current));
      return;
    }
    setGame((current) => (current && current.phase === "play" ? { ...current, cursor: startFor(current), tick: 0, playing: false, order: undefined } : current));
  }

  function commitNew() {
    const ending = equityNow(active, tape.TQQQ, tape.SQQQ);
    const nextHistory = archiveCurrent(active, saved, ending, tape.day.date, holdForDates(active.batchStartEquity, pendingDates(active)));
    setHistory(nextHistory);
    const speed = coerceSpeed(localStorage.getItem(SPEED_KEY) ?? active.speed);
    const dealt = deal(playedDates(nextHistory, null), cycle ?? { v: 1, generation: 0, dates: [] }, tape.day.date);
    setCycle(dealt.cycle);
    setGame(newGame(BOOK.days.length, Math.random, speed, dealt.index));
    setConfirm(false);
    setTab("play");
    setNotice(null);
  }

  function exportHistory() {
    const blob = new Blob([serializeExport(saved, active, active.speed)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "practice-history.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function importHistory(file: File) {
    try {
      const parsed = parseExport(await file.text(), BOOK.days.length);
      if (!parsed) {
        setNotice("That file isn’t a practice history.");
        return;
      }
      setHistory(parsed.history);
      setGame((current) => {
        const base = parsed.game ?? current;
        if (!base) return current;
        const speed = parsed.speed ?? base.speed;
        rememberSpeed(speed);
        return { ...base, playing: false, speed };
      });
      setNotice("History imported.");
    } catch {
      setNotice("That file isn’t a practice history.");
    }
  }

  function removeGame(id: string) {
    if (id !== "this") {
      setHistory((current) => (current ? deleteGame(current, id) : current));
      return;
    }
    // Throw away the game in progress without saving it, and deal a fresh one.
    clearFill();
    const speed = coerceSpeed(localStorage.getItem(SPEED_KEY) ?? active.speed);
    const dealt = deal(playedDates(saved, null), cycle ?? { v: 1, generation: 0, dates: [] }, tape.day.date);
    setCycle(dealt.cycle);
    setGame(newGame(BOOK.days.length, Math.random, speed, dealt.index));
  }

  return (
    <div className="shell pr-shell">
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
            <a href="/practice" aria-current="page">
              Practice
            </a>
            <a href="/tempo">Tempo</a>
            <a href="/slide">Slide</a>
            <a href="/cheat-sheet">Cheat sheet</a>
          </nav>
          <button type="button" className="theme" aria-pressed={theme === "dark"} onClick={() => toggle(setTheme)}>
            {theme === "dark" ? "Dark mode" : "Light mode"}
          </button>
        </div>
      </header>
      <main className="pr-main">
        <div className="pr-toggle" role="tablist" aria-label="Practice">
          <button type="button" role="tab" aria-selected={tab === "play"} onClick={() => setTab("play")}>
            Trade
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "history"}
            onClick={() => {
              setTab("history");
              setGame((current) => (current ? { ...current, playing: false } : current));
            }}
          >
            History
          </button>
        </div>
        {confirm ? (
          <section className="pr-confirm">
            <h2>Start over at $31,000?</h2>
            <p className="pr-lead">Your history is kept.</p>
            <div className="pr-actions">
              <button type="button" className="text-btn" onClick={() => setConfirm(false)}>
                Keep playing
              </button>
              <button type="button" className="today-jump" onClick={commitNew}>
                New game
              </button>
            </div>
          </section>
        ) : null}
        {!confirm && tab === "history" ? (
          <PracticeHistory
            history={history}
            game={game}
            rows={rows}
            pending={game.phase === "batch" ? [] : game.batchDays}
            onExport={exportHistory}
            onImport={(file) => void importHistory(file)}
            onNewGame={askNew}
            onDelete={removeGame}
            onDeleteAll={() => {
              setHistory(deleteAllHistory());
              setDayLog((log) => (log ? { v: 1, entries: [], lastFinishedKey: log.lastFinishedKey } : log));
            }}
            dayLog={dayLog.entries}
            onDeleteDay={(id) => setDayLog((log) => (log ? deleteDayEntry(log, id) : log))}
            notice={notice}
          />
        ) : null}
        {!confirm && tab === "play" ? (
          <>
            <div className="pr-bar">
              <div className="pr-now">
                <strong className="pr-price">{formatCents(price)}</strong>
                <p className="pr-left">{game.phase === "play" ? minuteLeft(game.tick, game.speed) : `${startLabel(startOn(session.day)).replace(/ [AP]M$/, "")}–${sessionEnd(session.day.date)}`}</p>
                <p className="pr-day">
                  {game.phase === "play" ? `Day ${game.day + 1} of ${game.batchDaysTotal} · ${prettyDate(session.day.date)}` : prettyDate(session.day.date)}
                  <span>{game.phase === "play" ? asOf : `Day ${game.day + 1} of ${game.batchDaysTotal}${asOf ? ` · ${asOf}` : ""}`}</span>
                  <span>{startOn(session.day) > 0 ? `Starts ${startLabel(startOn(session.day))} · ` : ""}9:30–{sessionEnd(session.day.date)}{prior !== null ? ` · Prior ${formatCents(prior)}` : ""}</span>
                  {onRealTape(session.day.date) ? <span className="pr-realtape">Real tape 9:30–10:00 · recorded second by second</span> : null}
                </p>
              </div>
              <strong className={today >= 0 ? "up" : "down"}>
                {dollars(value - game.dayStartEquity)} {pct(today)}
              </strong>
            </div>
            {game.phase === "play" || game.phase === "day" ? (
              <div className="pr-skiprow">
                {game.phase === "play" ? (
                  <label className="pr-start">
                    Start at
                    <select value={startOn(session.day)} onChange={(event) => chooseStart(Number(event.target.value))}>
                      {startChoices(session.day).map((minute) => (
                        <option key={minute} value={minute}>
                          {startLabel(minute)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <button type="button" className="pr-skip" aria-expanded={pickOpen} onClick={() => setPickOpen((open) => !open)}>
                  Pick day
                </button>
                <button type="button" className="pr-skip" onClick={() => askSkip()}>
                  Skip day
                </button>
                {technique ? null : (
                  <button type="button" className="pr-skip" onClick={() => setTechnique("A")}>
                    A/B/C test
                  </button>
                )}
              </div>
            ) : null}
            {technique && (game.phase === "play" || game.phase === "day") ? (
              <AbTestPanel
                technique={technique}
                date={session.day.date}
                entries={dayLog.entries}
                finished={game.phase === "day"}
                started={dayStarted(game) || game.fills.length > 0}
                onPick={(next) => setTechnique(next)}
                onSaveAndReplay={() => {
                  clearFill();
                  clockRef.current = null;
                  const entry = {
                    date: session.day.date,
                    outcome: "reset" as const,
                    stoppedAt: liveTime,
                    startCash: game.dayStartEquity,
                    endEquity: value,
                    dollars: value - game.dayStartEquity,
                    pct: today,
                    fees: game.dayFees,
                    slippage: game.daySlippage,
                    fills: game.fills,
                    open: (["TQQQ", "SQQQ"] as const)
                      .filter((ticker) => game.positions[ticker].shares > 0)
                      .map((ticker) => ({ ticker, shares: game.positions[ticker].shares })),
                    technique,
                    ...callsFor(game, session.day.date),
                  };
                  const logged = addDayEntry(dayLog, entry);
                  setDayLog(logged);
                  setTechnique(nextTechnique(logged.entries, session.day.date, technique));
                  setGame((current) => (current ? restartDay(current) : current));
                }}
                onReplayFinished={() => {
                  clockRef.current = null;
                  setTechnique(nextTechnique(dayLog.entries, session.day.date, technique));
                  setGame((current) => (current ? replayFinishedDay(current) : current));
                }}
                onEnd={() => setTechnique(null)}
              />
            ) : null}
            {pickOpen && (game.phase === "play" || game.phase === "day") ? (
              <DayPicker
                current={game.session}
                played={dayLog.entries}
                recorded={tapeDates}
                onPick={(index) => {
                  if (index === game.session) {
                    setPickOpen(false);
                    return;
                  }
                  askSkip(index);
                }}
              />
            ) : null}
            {skipAsk ? (
              <section className="pr-confirm">
                <h2>{pickTarget !== null ? `Sell and play ${prettyDate(BOOK.days[pickTarget]?.date ?? "")}?` : "Sell and skip this day?"}</h2>
                <p className="pr-lead">The open position sells at the current price.</p>
                <div className="pr-actions">
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      setSkipAsk(false);
                      setPickTarget(null);
                    }}
                  >
                    Keep playing
                  </button>
                  <button type="button" className="pr-skip" onClick={() => skipNow(pickTarget)}>
                    {pickTarget !== null ? "Sell and switch" : "Sell and skip"}
                  </button>
                </div>
              </section>
            ) : null}
            {cycle && game.phase === "play" && !dayStarted(game) ? (
              <p className="pr-fresh">Fresh days left: {freshLeft(SESSION_DATES, playedDates(history, game), cycle, session.day.date)} of {BOOK.days.length}</p>
            ) : null}
            {game.phase === "play" ? (
              <div className="pr-chartbar">
                {firstFill ? (
                  <button type="button" className="pr-play pr-replaybtn" aria-pressed={!!replay} onClick={() => (replay ? setReplay(null) : startReplay())}>
                    {replay ? "Back to live" : "▶ Replay my trades"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={resetArmed ? "pr-reset pr-reset-armed" : "pr-reset"}
                  onClick={() => {
                    if (!resetArmed) {
                      setResetArmed(true);
                      return;
                    }
                    setResetArmed(false);
                    clearFill();
                    // Save this attempt before replaying the day, so it shows up in History with its date.
                    if (dayStarted(game) || game.fills.length > 0) {
                      const stopped = {
                        date: session.day.date,
                        outcome: "reset" as const,
                        stoppedAt: liveTime,
                        startCash: game.dayStartEquity,
                        endEquity: value,
                        dollars: value - game.dayStartEquity,
                        pct: today,
                        fees: game.dayFees,
                        slippage: game.daySlippage,
                        fills: game.fills,
                        open: (["TQQQ", "SQQQ"] as const)
                          .filter((ticker) => game.positions[ticker].shares > 0)
                          .map((ticker) => ({ ticker, shares: game.positions[ticker].shares })),
                        ...(technique ? { technique } : {}),
                        ...callsFor(game, session.day.date),
                      };
                      setDayLog((log) => (log ? addDayEntry(log, stopped) : log));
                    }
                    clockRef.current = null;
                    setGame((current) => (current ? restartDay(current) : current));
                  }}
                >
                  {resetArmed ? "Tap again to reset" : "Reset"}
                </button>
                <div className="pr-toggle" role="group" aria-label="Timeframe">
                  {FRAMES.map((frame) => (
                    <button key={frame} type="button" aria-pressed={game.timeframe === frame} onClick={() => setGame({ ...game, timeframe: frame })}>
                      {frame}
                    </button>
                  ))}
                </div>
                <div className="pr-toggle" role="group" aria-label="Indicators">
                  {tapeDates.has(session.day.date) ? (
                    <button
                      type="button"
                      aria-pressed={realTapeOn}
                      title="Play 9:30–10:00 on the recorded second-by-second prices"
                      onClick={() => {
                        const next = !realTapeOn;
                        setRealTapeOn(next);
                        try {
                          localStorage.setItem(REAL_TAPE_KEY, next ? "1" : "0");
                        } catch {
                          /* Private mode can refuse storage. */
                        }
                      }}
                    >
                      Real tape
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-pressed={showVwap}
                    onClick={() => {
                      const next = !showVwap;
                      setShowVwap(next);
                      try {
                        localStorage.setItem(VWAP_KEY, next ? "1" : "0");
                      } catch {
                        /* Private mode can refuse storage. */
                      }
                    }}
                  >
                    VWAP
                  </button>
                  <button
                    type="button"
                    aria-pressed={showTrades}
                    onClick={() => {
                      const next = !showTrades;
                      setShowTrades(next);
                      try {
                        localStorage.setItem(TRADES_KEY, next ? "1" : "0");
                      } catch {
                        /* Private mode can refuse storage. */
                      }
                    }}
                  >
                    Trades
                  </button>
                </div>
                <span className="pr-chartnote">
                  TQQQ chart
                  {costLines.map((line) => (
                    <span key={line.kind} className={`pr-costkey pr-costkey-${line.kind}`}>
                      {line.kind === "tqqq" ? `TQQQ ${line.short ? "short " : ""}avg ${formatCents(line.avg)}` : `SQQQ avg ${formatCents(line.avg)}`}
                    </span>
                  ))}
                </span>
              </div>
            ) : null}
            {game.phase === "play" ? (
              <>
              {replay ? (
                <div className="pr-replay" role="status">
                  <span>
                    <b>Replaying your trades</b> · chart at {clock(session.day.start + viewCursor * 60)}
                    {viewCursor >= game.cursor ? " (caught up to now)" : ""}. Press <b>Step</b> for the next candle.
                  </span>
                  <button type="button" className="text-btn" onClick={() => setReplay(null)}>
                    Back to live
                  </button>
                </div>
              ) : null}
              {full ? null : <CallsPanel calls={game.calls} open={callsOpen(game.cursor, dayUnderway)} actual={null} onSet={makeCall} />}
              <div ref={stageRef} className={full ? "pr-full" : chartH ? "pr-stage pr-stage-set" : "pr-stage"} style={!full && chartH ? { height: chartH } : undefined}>
                <span className="pr-timer" aria-hidden="true" title="Market time · real time left in this candle">
                  <span className="pr-timer-clock">{liveTime}</span>
                  <span className="pr-timer-left">{secondsLeft(game.tick, game.speed)}</span>
                </span>
                <MiniFiveChart candles={fiveCandles as ChartCandle[]} pxPerDollar={pxPerDollar} />
                <PracticeChart
                  ref={chartRef}
                  candles={candles as ChartCandle[]}
                  markers={showTrades ? tradeMarks(viewFills, session.day.start, game.timeframe) : NO_MARKS}
                  ticks={showTrades ? fillTicks(viewFills, session.day.start, game.timeframe) : []}
                  spans={tradeSpans(viewFills, session.day.start, game.timeframe)}
                  theme={theme}
                  priorClose={null}
                  costLines={costLines}
                  levels={levels}
                  vwap={vwap}
                  seriesId={replay ? `TQQQ-${game.timeframe}-replay` : `TQQQ-${game.timeframe}`}
                  fromStart={!replay && startOn(session.day) > 0}
                  onScale={onScale}
                  onPriceClick={(price, y) => {
                    if (replay || game.phase !== "play") return;
                    if (game.order) {
                      setOrderNote("You have a working order on the chart. Cancel it first to place another.");
                      return;
                    }
                    setTicket({ price, y, when: price < quote.TQQQ ? "below" : "above" });
                  }}
                  orderLine={
                    game.order
                      ? {
                          price: game.order.trigger,
                          side: game.order.side,
                          label: `${sideWord(game.order.side, game.order.ticker, game.positions[game.order.ticker])}${game.order.ticker === "SQQQ" ? " SQQQ" : ""} ${game.order.kind} 100%`,
                        }
                      : null
                  }
                  onCancelOrder={cancelOrder}
                  ruler={ruler}
                />
                {ticket && !game.order ? (
                  <OrderTicket
                    price={ticket.price}
                    y={ticket.y}
                    ticker={game.ticker}
                    below={ticket.when === "below"}
                    position={game.positions[game.ticker]}
                    onPlace={placeOrder}
                    onClose={() => setTicket(null)}
                  />
                ) : null}
                {full ? (
                  <button type="button" className="pr-skip pr-fullskip" onClick={() => askSkip()}>
                    Skip day
                  </button>
                ) : null}
                <div className="pr-chart-tools">
                  <button type="button" aria-label="Zoom in" onClick={() => chartRef.current?.zoom(0.75)}>
                    +
                  </button>
                  <button type="button" aria-label="Zoom out" onClick={() => chartRef.current?.zoom(1.35)}>
                    −
                  </button>
                  <button type="button" onClick={() => chartRef.current?.auto()}>
                    Auto
                  </button>
                  <button type="button" onClick={() => setFull((value) => !value)}>
                    {full ? "Close" : "Full"}
                  </button>
                  <button type="button" aria-pressed={ruler} title="Measure: drag on the chart to see the change in $ and % (or Shift+drag any time)" onClick={() => setRuler((on) => !on)}>
                    Ruler
                  </button>
                </div>
                {!full ? (
                  <div
                    className="pr-resize"
                    role="separator"
                    aria-label="Resize chart"
                    onPointerDown={(event) => {
                      const stage = stageRef.current;
                      if (!stage) return;
                      const startY = event.clientY;
                      const startH = stage.getBoundingClientRect().height;
                      const target = event.currentTarget;
                      target.setPointerCapture(event.pointerId);
                      const move = (pointer: PointerEvent) => {
                        const next = Math.min(Math.max(220, startH + pointer.clientY - startY), window.innerHeight * 0.92);
                        stage.style.height = `${next}px`;
                      };
                      const up = (pointer: PointerEvent) => {
                        target.releasePointerCapture(pointer.pointerId);
                        target.removeEventListener("pointermove", move);
                        const next = Math.round(stage.getBoundingClientRect().height);
                        setChartH(next);
                        try {
                          localStorage.setItem(CHART_KEY, String(next));
                        } catch {
                          /* ignore */
                        }
                      };
                      target.addEventListener("pointermove", move);
                      target.addEventListener("pointerup", up, { once: true });
                    }}
                  />
                ) : (
                  <div className="pr-fullbar">
                    <StrategyBar strategies={strategies} activeId={strategyId} onPick={setStrategyId} game={game} locked={locked} onLock={() => setStrategyLocked(true)} />
                    {revealSlider}
                    <div className="pr-tickrow">
                      {playButton}
                      {stepButton}
                    </div>
                    <p className="pr-book">
                      TQQQ {formatCents(quote.TQQQ)} · {game.positions.TQQQ.short ? `short ${game.positions.TQQQ.shares} sh` : `${game.positions.TQQQ.shares} sh`}
                    </p>
                    {game.order ? (
                      <div className="pr-working" role="status">
                        <span>
                          <b>Working:</b> {sideWord(game.order.side, game.order.ticker, game.positions[game.order.ticker])} {game.order.ticker} {game.order.kind} · 100% · when TQQQ hits {formatCents(game.order.trigger)}
{game.order.filled ? ` · ${game.order.filled} sh filled, rest working` : ""}
                        </span>
                        <button type="button" className="text-btn" onClick={cancelOrder}>
                          Cancel order
                        </button>
                      </div>
                    ) : null}
                    {orderNote ? <p className="pr-note pr-order-note" role="status">{orderNote}</p> : null}
                    <OrderPad shares={position.shares} short={!!position.short} onAct={act} hidden={hidePad} />
                    <HotkeyBar preset={preset} onPreset={choosePreset} />
                <button type="button" className="text-btn pr-padtoggle" aria-pressed={hidePad} onClick={() => chooseHidePad(!hidePad)}>
                  {hidePad ? "Show Buy/Sell buttons" : "Hide Buy/Sell buttons"}
                </button>
                  </div>
                )}
              </div>
              </>
            ) : null}
            {game.phase === "play" && !full ? (
              <>
                <div className="pr-trade">
                <StrategyBar strategies={strategies} activeId={strategyId} onPick={setStrategyId} onEdit={() => setEditingStrategies((value) => !value)} editing={editingStrategies} game={game} locked={locked} onLock={() => setStrategyLocked(true)} />
                {editingStrategies && !locked ? (
                  <StrategyEditor
                    strategies={strategies}
                    onChange={(next) => {
                      setStrategies(next);
                      if (!next.some((item) => item.id === strategyId)) setStrategyId(MANUAL_ID);
                    }}
                    onClose={() => setEditingStrategies(false)}
                  />
                ) : null}
                {revealSlider}
                <div className="pr-tickrow">
                  {playButton}
                  {stepButton}
                </div>
                <p className="pr-book">
                  TQQQ {formatCents(quote.TQQQ)} · {game.positions.TQQQ.short ? `short ${game.positions.TQQQ.shares} sh` : `${game.positions.TQQQ.shares} sh`}
                </p>
                {game.order ? (
                  <div className="pr-working" role="status">
                    <span>
                      <b>Working:</b> {sideWord(game.order.side, game.order.ticker, game.positions[game.order.ticker])} {game.order.ticker} {game.order.kind} · 100% · when TQQQ hits {formatCents(game.order.trigger)}
{game.order.filled ? ` · ${game.order.filled} sh filled, rest working` : ""}
                    </span>
                    <button type="button" className="text-btn" onClick={cancelOrder}>
                      Cancel order
                    </button>
                  </div>
                ) : null}
                {orderNote ? <p className="pr-note pr-order-note" role="status">{orderNote}</p> : null}
                <OrderPad shares={position.shares} short={!!position.short} onAct={act} hidden={hidePad} />
                <HotkeyBar preset={preset} onPreset={choosePreset} />
                <button type="button" className="text-btn pr-padtoggle" aria-pressed={hidePad} onClick={() => chooseHidePad(!hidePad)}>
                  {hidePad ? "Show Buy/Sell buttons" : "Hide Buy/Sell buttons"}
                </button>
                </div>
                <div className="pr-dock">
                  {SPEEDS.map((speed) => (
                    <button key={speed} type="button" className="text-btn" aria-pressed={Math.abs(game.speed - speed) < 0.005} onClick={() => chooseSpeed(speed)}>
                      {speed}x
                    </button>
                  ))}
                  <label className="pr-speedslider">
                    <span className="pr-sr">Speed</span>
                    <input
                      type="range"
                      min={0}
                      max={1000}
                      step={1}
                      value={sliderFromSpeed(game.speed)}
                      aria-valuetext={speedLabel(game.speed)}
                      onChange={(event) => chooseSpeed(speedFromSlider(Number(event.target.value)))}
                    />
                    <output>{speedLabel(game.speed)}</output>
                  </label>
                  <button type="button" className="text-btn" onClick={askNew}>
                    New game
                  </button>
                  <button
                    type="button"
                    className="text-btn"
                    aria-pressed={realistic}
                    onClick={() => {
                      const next = !realistic;
                      realisticRef.current = next;
                      setRealistic(next);
                      try {
                        localStorage.setItem(REALISTIC_KEY, next ? "1" : "0");
                      } catch {
                        /* ignore */
                      }
                    }}
                  >
                    Realistic fills
                  </button>
                </div>
                <p className="pr-note">1x is real time. Each 1-minute candle takes one minute, and the clock follows the chart.</p>
                <dl className="pr-stats">
                  <Stat label="Cash" value={formatWholeDollars(game.cash)} />
                  <Stat label="Value" value={formatWholeDollars(value)} />
                  <Stat label="Today" value={pct(today)} tone={today} />
                  <Stat label={position.shares ? `${position.short ? "Short " : ""}${position.shares} sh` : "Flat"} value={position.shares ? formatWholeDollars(position.avgCost) : "—"} />
                  <Stat
                    label="Open P/L"
                    value={position.shares ? `${dollars((position.short ? position.avgCost - price : price - position.avgCost) * position.shares)} ${pct(position.avgCost ? (position.short ? 1 - price / position.avgCost : price / position.avgCost - 1) : 0)}` : "—"}
                    tone={position.shares ? (position.short ? position.avgCost - price : price - position.avgCost) : 0}
                  />
                  <Stat label="Fees" value={formatCents(game.dayFees)} />
                  <Stat label="Slippage" value={formatCents(game.daySlippage)} />
                </dl>
                <TradeLog fills={game.fills ?? []} start={session.day.start} dayStart={game.dayStartEquity} />
                <MoneySummary fills={game.fills ?? []} fees={game.dayFees} />
                {game.positions[other].shares > 0 ? (
                  <p className="pr-note">
                    Also holding {game.positions[other].shares} {other} from before. SQQQ can’t be traded any more; “close all” sells it
                  </p>
                ) : null}
              </>
            ) : null}
            {game.phase === "day" ? (
              <CallsPanel calls={game.calls} open={false} actual={dayActual} onSet={makeCall} />
            ) : null}
            {game.phase === "day" ? (
              <DayReview game={game} onNext={goNext} onReview={() => setGame((current) => (current ? openBatchReview(current) : current))} />
            ) : null}
            {game.phase === "batch" ? (
              <BatchReview game={game} onNext={goNext} onReset={askNew} />
            ) : null}
            <p className="chart-note">
              {BOOK.source}. Snapshot {BOOK.fetchedAt.slice(0, 10)}. Each day runs 9:30 AM to the 4:00 PM close (1:00 PM on half days), ET. Every 1-minute candle’s close, high, and low are real; the price path inside each minute is simulated, and each candle opens at the previous close.
            </p>
            <p className="pr-stamp">
              Build {process.env.NEXT_PUBLIC_COMMIT_SHA || "local"} · {process.env.NEXT_PUBLIC_BUILD_TIME || "dev"} ·{" "}
              <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">
                Charts by TradingView
              </a>
            </p>
          </>
        ) : null}
      </main>
    </div>
  );
}

function toggle(setTheme: (theme: string) => void) {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("snc-theme", next);
  } catch {
    /* ignore */
  }
  setTheme(next);
}

function slippageText(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? formatCents(value) : "—";
}


/**
 * The bar that pops up where the chart was clicked, as on Robinhood Legend: a 100% buy, and a 100% sell when
 * holding, at that price. Below the price a buy is a limit and a sell a stop; above it the other way round (for
 * SQQQ, which moves against the TQQQ chart, the reverse).
 */
function OrderTicket({
  price,
  y,
  ticker,
  below,
  position,
  onPlace,
  onClose,
}: {
  price: number;
  y: number;
  ticker: Ticker;
  below: boolean;
  position: { shares: number; short?: boolean };
  onPlace: (side: "buy" | "sell") => void;
  onClose: () => void;
}) {
  const when = below ? "below" : "above";
  const name = (side: "buy" | "sell") => `${sideWord(side, ticker, position)}${ticker === "SQQQ" ? " SQQQ" : ""} ${orderKind(ticker, side, when)}`;
  const canSell = ticker === "TQQQ" || position.shares > 0;
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return (
    <div className="pr-ticket" style={{ top: Math.max(4, y - 18) }} role="group" aria-label={`Chart order at ${formatCents(price)}`}>
      <span className="pr-ticket-price">{formatCents(price)}</span>
      <button type="button" className="pr-ticket-buy" onClick={() => onPlace("buy")}>
        {name("buy")} 100%
      </button>
      {canSell ? (
        <button type="button" className="pr-ticket-sell" onClick={() => onPlace("sell")}>
          {name("sell")} 100%
        </button>
      ) : null}
      <button type="button" className="pr-ticket-x" aria-label="Close" onClick={onClose}>
        ×
      </button>
    </div>
  );
}

/** Tap buttons for phones: Buy or Sell 50% of the account. Buy opens a long or buys back a short; Sell opens a short or sells a long. */
function OrderPad({ onAct, hidden = false }: { shares?: number; short?: boolean; onAct: (side: "buy" | "sell", fraction: number) => void; hidden?: boolean }) {
  // Hidden only on computers (see .pr-pad-off): phones and tablets always show the buttons.
  // Always 50% of the account. Buy opens a long, or buys back a short; Sell opens a short, or sells a long.
  return (
    <div className={hidden ? "pr-pad pr-pad-off" : "pr-pad"}>
      <div>
        <button type="button" className="pr-buy" onClick={() => onAct("buy", 0.5)}>
          Buy 50%
        </button>
      </div>
      <div>
        <button type="button" className="pr-sell" onClick={() => onAct("sell", 0.5)}>
          Sell 50%
        </button>
      </div>
    </div>
  );
}

/**
 * The A/B/C technique test: pick the technique for this run, save it and replay the same day (the same tape) for
 * the next one, and compare the runs side by side, for this day and across every day tested.
 */
function AbTestPanel({
  technique,
  date,
  entries,
  finished,
  started,
  onPick,
  onSaveAndReplay,
  onReplayFinished,
  onEnd,
}: {
  technique: Technique;
  date: string;
  entries: DayLogEntry[];
  finished: boolean;
  started: boolean;
  onPick: (technique: Technique) => void;
  onSaveAndReplay: () => void;
  onReplayFinished: () => void;
  onEnd: () => void;
}) {
  const runs = entries.filter((entry) => entry.date === date && entry.technique);
  const totals = techniqueTotals(entries);
  const testedDays = new Set(entries.filter((entry) => entry.technique).map((entry) => entry.date)).size;
  const next = nextTechnique(entries, date, technique);
  const best = runs.length > 1 ? runs.reduce((top, entry) => (entry.pct > top.pct ? entry : top)) : null;
  return (
    <section className="pr-abtest" aria-label="Technique test">
      <div className="pr-abtest-head">
        <h2>Technique test · {prettyDate(date)}</h2>
        <button type="button" className="pr-skip" onClick={onEnd}>
          End test
        </button>
      </div>
      <div className="pr-toggle pr-abtest-pick" role="group" aria-label="Technique for this run">
        {TECHNIQUE_LIST.map((key) => (
          <button key={key} type="button" aria-pressed={technique === key} onClick={() => onPick(key)} disabled={finished}>
            {key} · {TECHNIQUES[key].name}
          </button>
        ))}
      </div>
      <p className="pr-abtest-rule">
        <strong>Now testing {technique}:</strong> {TECHNIQUES[technique].rule} Every run of this day plays the exact same tape.
      </p>
      <div className="pr-abtest-actions">
        {finished ? (
          <button type="button" className="pr-play" onClick={onReplayFinished}>
            Replay this day for {next}
          </button>
        ) : (
          <button type="button" className="pr-play" onClick={onSaveAndReplay} disabled={!started}>
            Save {technique} run &amp; replay day
          </button>
        )}
        <span className="pr-note">
          {finished ? `Your ${technique} run to the close is saved.` : "Saves the run at the current time (open shares counted at the last price), then restarts 9:30 for the next technique."}
        </span>
      </div>
      {runs.length ? (
        <div className="pr-tablewrap">
          <table className="pr-abtable">
            <thead>
              <tr>
                <th>Technique</th>
                <th>Result</th>
                <th>Trades</th>
                <th>First entry</th>
                <th>Avg hold</th>
                <th>Rule</th>
                <th>Stopped</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((entry) => {
                const stats = runStats(entry.technique, entry.fills);
                return (
                  <tr key={entry.id} className={best && best.id === entry.id ? "pr-abbest" : undefined}>
                    <td>
                      <strong>{entry.technique}</strong> {TECHNIQUES[entry.technique as Technique].name}
                    </td>
                    <td className={entry.dollars >= 0 ? "up" : "down"}>
                      {dollars(entry.dollars)} {pct(entry.pct)}
                    </td>
                    <td>{stats.entries}</td>
                    <td>{stats.firstEntry === null ? "—" : marketTime(stats.firstEntry)}</td>
                    <td>{holdText(stats.avgHold)}</td>
                    <td>{stats.followed === null ? "—" : stats.followed ? "✓ followed" : "✗ broke it"}</td>
                    <td>{entry.stoppedAt}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="pr-note">No runs saved for this day yet. Play it with technique {technique}, then save.</p>
      )}
      {testedDays > 0 ? (
        <>
          <h3>All test days ({testedDays})</h3>
          <div className="pr-tablewrap">
            <table className="pr-abtable">
              <thead>
                <tr>
                  <th>Technique</th>
                  <th>Runs</th>
                  <th>Avg result</th>
                  <th>Total $</th>
                  <th>Best on the day</th>
                  <th>Followed rule</th>
                </tr>
              </thead>
              <tbody>
                {totals.map((row) => (
                  <tr key={row.technique}>
                    <td>
                      <strong>{row.technique}</strong> {TECHNIQUES[row.technique].name}
                    </td>
                    <td>{row.runs}</td>
                    <td className={row.avgPct >= 0 ? "up" : "down"}>{row.runs ? pct(row.avgPct) : "—"}</td>
                    <td className={row.totalDollars >= 0 ? "up" : "down"}>{row.runs ? dollars(row.totalDollars) : "—"}</td>
                    <td>{row.bestOfDay ? `${row.bestOfDay} day${row.bestOfDay === 1 ? "" : "s"}` : "—"}</td>
                    <td>{row.runs ? `${row.followedRuns} of ${row.runs}` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pr-note">Compare runs stopped at about the same time: a run saved at 9:45 and one played to the close aren’t measuring the same thing.</p>
        </>
      ) : null}
    </section>
  );
}

/** Every practice morning by date, newest first, so she can choose exactly which day to play. */
function DayPicker({ current, played, recorded, onPick }: { current: number; played: { date: string }[]; recorded: Set<string>; onPick: (index: number) => void }) {
  const times = new Map<string, number>();
  for (const entry of played) times.set(entry.date, (times.get(entry.date) ?? 0) + 1);
  const days = BOOK.days.map((day, index) => ({ date: day.date, index })).sort((a, b) => b.date.localeCompare(a.date));
  return (
    <section className="pr-picker" aria-label="Pick a day to play">
      <p className="pr-note">Pick a market day to play. It replaces the day on screen; your batch and history carry on.</p>
      <div className="pr-picker-list">
        {days.map(({ date, index }) => {
          const count = times.get(date) ?? 0;
          return (
            <button key={date} type="button" className="pr-picker-day" aria-pressed={index === current} onClick={() => onPick(index)}>
              <strong>{prettyDate(date)}</strong>
              <span>{index === current ? "On screen" : count === 0 ? "New" : `Played ${count}×`}</span>
              {recorded.has(date) ? <span className="pr-picker-tape">Real tape</span> : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function HotkeyBar({ preset, onPreset }: { preset: number; onPreset: (value: number) => void }) {
  const [draft, setDraft] = useState(String(preset));
  useEffect(() => setDraft(String(preset)), [preset]);
  const commit = () => onPreset(Number(draft));
  return (
    <div className="pr-hotkeys">
      <span className="pr-hotkeys-size">
        Hotkey size
        {[50, 100].map((value) => (
          <button key={value} type="button" className="text-btn" aria-pressed={preset === value} onClick={() => onPreset(value)}>
            {value}%
          </button>
        ))}
        <label className="pr-hotkeys-pct">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={100}
            step={1}
            aria-label="Hotkey size in percent"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                commit();
                event.currentTarget.blur();
              }
            }}
          />
          %
        </label>
      </span>
      <span className="pr-hotkeys-keys">
        <kbd>Shift</kbd>+<kbd>B</kbd> buy {preset}% of account · <kbd>Shift</kbd>+<kbd>S</kbd> sell {preset}% of account · <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd> or{" "}
        <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd> close all
      </span>
    </div>
  );
}

const REASON_LABEL = { stop: "stop hit", target: "target hit", time: "timed exit" } as const;

/** Pick the strategy the next buy carries, and see what the open positions are waiting on. */
function StrategyBar({
  strategies,
  activeId,
  onPick,
  onEdit,
  editing = false,
  game,
  locked,
  onLock,
}: {
  strategies: Strategy[];
  activeId: string;
  onPick: (id: string) => void;
  /** Left out where there is no room for the editor, such as the full-screen chart. */
  onEdit?: () => void;
  editing?: boolean;
  game: GameState;
  /** Once locked the strategy can't change until the next day. */
  locked: boolean;
  onLock: () => void;
}) {
  const active = pickStrategy(strategies, activeId);
  const waiting = (["TQQQ", "SQQQ"] as Ticker[]).flatMap((ticker) => {
    const plan = game.exits?.[ticker];
    const position = game.positions[ticker];
    if (!plan || position.shares <= 0) return [];
    return [`${ticker}${position.short ? " short" : ""} · ${plan.name} · ${describePlan(plan, position.avgCost, !!position.short)}`];
  });
  return (
    <div className={locked ? "pr-strategy pr-strategy-locked" : "pr-strategy"}>
      <label>
        <span>{locked ? "Strategy (locked for today)" : "Pick your strategy, then lock it in"}</span>
        <select value={active.id} disabled={locked} onChange={(event) => onPick(event.target.value)} aria-label="Strategy">
          {strategies.map((strategy) => (
            <option key={strategy.id} value={strategy.id}>
              {strategy.name}
            </option>
          ))}
        </select>
      </label>
      {locked ? null : (
        <button type="button" className="pr-lock" onClick={onLock}>
          Lock strategy
        </button>
      )}
      {onEdit && !locked ? (
        <button type="button" className="text-btn" aria-pressed={editing} onClick={onEdit}>
          {editing ? "Done" : "Edit"}
        </button>
      ) : null}
      <p className="pr-note">{describe(active)}</p>
      {waiting.map((line) => (
        <p key={line} className="pr-note pr-plan">
          {line}
        </p>
      ))}
    </div>
  );
}

type Draft = { id: string | null; name: string; stop: string; target: string; time: string; jump: boolean };
const EMPTY_DRAFT: Draft = { id: null, name: "", stop: "", target: "", time: "", jump: false };

function draftOf(strategy: Strategy): Draft {
  return {
    id: strategy.id,
    name: strategy.name,
    stop: strategy.stopCents === undefined ? "" : String(strategy.stopCents),
    target: strategy.targetCents === undefined ? "" : String(strategy.targetCents),
    time: strategy.exitMinute === undefined ? "" : minuteToClock(strategy.exitMinute),
    jump: !!strategy.jump,
  };
}

/** Add, change or remove strategies. Fields stay as typed until Save, then get checked together. */
function StrategyEditor({ strategies, onChange, onClose }: { strategies: Strategy[]; onChange: (next: Strategy[]) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [error, setError] = useState<string | null>(null);
  const custom = strategies.filter((strategy) => strategy.id !== MANUAL_ID);

  function save() {
    const name = draft.name.trim();
    if (!name) return setError("Give it a name.");
    const stop = draft.stop.trim() === "" ? undefined : Number(draft.stop);
    const target = draft.target.trim() === "" ? undefined : Number(draft.target);
    if (stop !== undefined && !(stop > 0)) return setError("Stop is cents under your cost, like 20.");
    if (target !== undefined && !(target > 0)) return setError("Target is cents over your cost, like 54.");
    let exitMinute: number | undefined;
    if (draft.time.trim() !== "") {
      const minute = clockToMinute(draft.time);
      if (minute === null) return setError(`Out-by time must be between ${minuteToClock(1)} and ${minuteToClock(SESSION_MINUTES - 1)}.`);
      exitMinute = minute;
    }
    if (stop === undefined && target === undefined && exitMinute === undefined) return setError("Set a stop, a target, or an out-by time. Manual is already in the list.");
    const cleaned = cleanStrategy({ id: draft.id ?? newStrategyId(), name, stopCents: stop, targetCents: target, exitMinute, jump: draft.jump });
    if (!cleaned) return setError("Give it a name.");
    onChange(draft.id ? strategies.map((item) => (item.id === draft.id ? cleaned : item)) : [...strategies, cleaned]);
    setDraft(EMPTY_DRAFT);
    setError(null);
  }

  return (
    <section className="pr-strat-edit" aria-label="Edit strategies">
      <p className="pr-note">
        Stops and targets are cents per share from your average cost. A stop sells at the market once the price drops to it, so it can fill lower. A target sells at its price. Out-by sells at that clock time. Manual means you sell by hand. A buy placed as a chart order carries the strategy too, once it fills.
      </p>
      <ul>
        {custom.map((strategy) => (
          <li key={strategy.id}>
            <span>
              <strong>{strategy.name}</strong> · {describe(strategy)}
            </span>
            <button type="button" className="text-btn" onClick={() => { setDraft(draftOf(strategy)); setError(null); }}>
              Edit
            </button>
            <button type="button" className="text-btn" onClick={() => onChange(strategies.filter((item) => item.id !== strategy.id))}>
              Delete
            </button>
          </li>
        ))}
      </ul>
      <div className="pr-strat-form">
        <input aria-label="Strategy name" placeholder="Name" value={draft.name} maxLength={40} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
        <input aria-label="Stop in cents" placeholder="Stop ¢" inputMode="decimal" value={draft.stop} onChange={(event) => setDraft({ ...draft, stop: event.target.value })} />
        <input aria-label="Target in cents" placeholder="Target ¢" inputMode="decimal" value={draft.target} onChange={(event) => setDraft({ ...draft, target: event.target.value })} />
        <input aria-label="Out by time" placeholder="Out by 3:55 PM" inputMode="numeric" value={draft.time} onChange={(event) => setDraft({ ...draft, time: event.target.value })} />
        <label className="pr-strat-jump">
          <input type="checkbox" checked={draft.jump} onChange={(event) => setDraft({ ...draft, jump: event.target.checked })} />
          Fast-forward after entry
        </label>
        <button type="button" className="pr-skip" onClick={save}>
          {draft.id ? "Save changes" : "Add strategy"}
        </button>
        {draft.id ? (
          <button type="button" className="text-btn" onClick={() => { setDraft(EMPTY_DRAFT); setError(null); }}>
            Cancel
          </button>
        ) : null}
      </div>
      {error ? <p className="pr-note pr-strat-error" role="alert">{error}</p> : null}
      <button type="button" className="text-btn" onClick={onClose}>
        Close
      </button>
    </section>
  );
}

/**
 * Gain or loss on each sell, against the average price paid for the shares still held, and a round-trip total each time
 * a ticker goes flat (every share sold), counting all the buys and sells since it was last flat. Fill prices already
 * include the spread and slippage; fees are left out.
 */
function tradeResults(fills: FillNote[]): ({ dollars: number; pct: number; trip?: { dollars: number; pct: number } } | null)[] {
  const book: Record<string, { shares: number; avg: number; spent: number; got: number }> = {};
  return fills.map((fill) => {
    const pos = (book[fill.ticker] ??= { shares: 0, avg: 0, spent: 0, got: 0 });
    // For a short, "spent" is what the shares were sold for and "got" what they cost to buy back.
    if (opensTrade(fill)) {
      pos.avg = pos.shares + fill.shares > 0 ? (pos.avg * pos.shares + fill.price * fill.shares) / (pos.shares + fill.shares) : 0;
      pos.shares += fill.shares;
      pos.spent += fill.price * fill.shares;
      return null;
    }
    const sold = Math.min(fill.shares, pos.shares);
    if (!(sold > 0) || !(pos.avg > 0)) return null;
    const dollars = (fill.short ? pos.avg - fill.price : fill.price - pos.avg) * sold;
    const pct = fill.short ? 1 - fill.price / pos.avg : fill.price / pos.avg - 1;
    pos.shares -= sold;
    pos.got += fill.price * sold;
    let trip: { dollars: number; pct: number } | undefined;
    if (pos.shares <= 0) {
      trip = fill.short
        ? { dollars: pos.spent - pos.got, pct: pos.spent > 0 ? 1 - pos.got / pos.spent : 0 }
        : { dollars: pos.got - pos.spent, pct: pos.spent > 0 ? pos.got / pos.spent - 1 : 0 };
      book[fill.ticker] = { shares: 0, avg: 0, spent: 0, got: 0 };
    }
    return { dollars, pct, trip };
  });
}

type Trip = {
  num: number;
  ticker: string;
  open: number;
  close: number | null;
  bought: number;
  spent: number;
  sold: number;
  got: number;
  slippage: number;
  /** A short: bought/spent are the shares sold short and what they fetched, sold/got those bought back and what that cost. */
  short?: boolean;
};

/**
 * Today's trades grouped into numbered round trips: a trip starts with a buy while flat in that ticker and ends when
 * every share is sold. Returns each fill's trip number and the trips.
 */
function tradeTrips(fills: FillNote[]): { numbers: number[]; trips: Trip[] } {
  const open: Record<string, Trip> = {};
  const held: Record<string, number> = {};
  const trips: Trip[] = [];
  const numbers = fills.map((fill) => {
    let trip = open[fill.ticker];
    if (!trip) {
      trip = { num: trips.length + 1, ticker: fill.ticker, open: fill.minute, close: null, bought: 0, spent: 0, sold: 0, got: 0, slippage: 0, ...(fill.short ? { short: true } : {}) };
      trips.push(trip);
      open[fill.ticker] = trip;
      held[fill.ticker] = 0;
    }
    trip.slippage += fill.slippage;
    if (opensTrade(fill)) {
      trip.bought += fill.shares;
      trip.spent += fill.price * fill.shares;
      held[fill.ticker] += fill.shares;
    } else {
      const shares = Math.min(fill.shares, held[fill.ticker]);
      trip.sold += shares;
      trip.got += fill.price * shares;
      held[fill.ticker] -= shares;
      if (held[fill.ticker] <= 0) {
        trip.close = fill.minute;
        delete open[fill.ticker];
      }
    }
    return trip.num;
  });
  return { numbers, trips };
}

/** Closed trips grouped two ways, to show which kind of trade makes or loses the money. */
function MoneySummary({ fills, fees }: { fills: FillNote[]; fees: number }) {
  const { trips } = tradeTrips(fills);
  const closed = trips.filter((trip) => trip.close !== null && trip.bought > 0);
  if (!closed.length) return null;
  const pnl = (trip: Trip) => (trip.short ? trip.spent - trip.got : trip.got - trip.spent);
  const cents = (trip: Trip) => (trip.short ? trip.spent / trip.bought - trip.got / trip.sold : trip.got / trip.sold - trip.spent / trip.bought) * 100;
  const hold = (trip: Trip) => (trip.close ?? trip.open) - trip.open;
  const group = (label: string, list: Trip[]) => ({
    label,
    count: list.length,
    wins: list.filter((trip) => pnl(trip) > 0).length,
    pnl: list.reduce((sum, trip) => sum + pnl(trip), 0),
    slippage: list.reduce((sum, trip) => sum + trip.slippage, 0),
  });
  const byMove = [
    group("Out within 5¢ a share of your entry", closed.filter((trip) => Math.abs(cents(trip)) < 5)),
    group("Moved 5–20¢ a share", closed.filter((trip) => Math.abs(cents(trip)) >= 5 && Math.abs(cents(trip)) < 20)),
    group("Moved 20¢ or more a share", closed.filter((trip) => Math.abs(cents(trip)) >= 20)),
  ];
  const byHold = [
    group("Held under 1 minute", closed.filter((trip) => hold(trip) < 1)),
    group("Held 1–4 minutes", closed.filter((trip) => hold(trip) >= 1 && hold(trip) < 5)),
    group("Held 5 minutes or more", closed.filter((trip) => hold(trip) >= 5)),
  ];
  const total = group("All closed trades", closed);
  const tone = (value: number) => (value > 0 ? "up" : value < 0 ? "down" : undefined);
  const table = (title: string, rows: ReturnType<typeof group>[]) => (
    <table className="pr-logtable">
      <thead>
        <tr>
          <th>{title}</th>
          <th>Trades</th>
          <th>Won</th>
          <th>Gain / loss</th>
          <th>Slippage paid</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.label}>
            <td>{row.label}</td>
            <td>{row.count}</td>
            <td>{row.count ? `${row.wins} of ${row.count}` : "—"}</td>
            <td className={tone(row.pnl)}>{row.count ? dollars(row.pnl) : "—"}</td>
            <td>{row.count ? formatCents(row.slippage) : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  const before = total.pnl + total.slippage;
  return (
    <div className="pr-logwrap" aria-label="Where the money goes">
      <h3 className="pr-moneytitle">Where the money goes today</h3>
      <p className="pr-note">
        {total.count} closed trade{total.count === 1 ? "" : "s"}: <b className={tone(total.pnl)}>{dollars(total.pnl)}</b> at your fill prices. Slippage and
        the spread took {formatCents(total.slippage)} of that (you'd be at {dollars(before)} without them), and fees took another {formatCents(fees)}.
      </p>
      {table("By how far price moved", byMove)}
      {table("By how long you held", byHold)}
    </div>
  );
}

/** Today's trades as a table: each sell's result, round-trip totals when a ticker is fully sold, and a running total. */
function TradeLog({ fills, start, dayStart }: { fills: FillNote[]; start: number; dayStart: number }) {
  if (fills.length === 0) return null;
  const results = tradeResults(fills);
  const { numbers } = tradeTrips(fills);
  let running = 0;
  const rows = fills.map((fill, index) => {
    const result = results[index];
    if (result) running += result.dollars;
    return { fill, result, running };
  });
  const tone = (value: number) => (value > 0 ? "up" : value < 0 ? "down" : undefined);
  return (
    <div className="pr-logwrap">
      <table className="pr-logtable" aria-label="Trade log">
        <thead>
          <tr>
            <th>#</th>
            <th>Time</th>
            <th>Trade</th>
            <th>Price</th>
            <th>This sell</th>
            <th>Total today</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ fill, result, running: total }, index) => (
            <Fragment key={`${fill.minute}-${fill.side}-${index}`}>
              <tr>
                <td>
                  <b>#{numbers[index]}</b>
                </td>
                <td>{clock(start + fill.minute * 60)}</td>
                <td>
                  <b className={fill.side === "buy" ? "up" : "down"}>{fill.short ? (fill.side === "buy" ? "Cover" : "Short") : fill.side === "buy" ? "Buy" : "Sell"}</b> {fill.shares} {fill.ticker}
                  {fill.reason ? <span className="pr-logslip">{REASON_LABEL[fill.reason]}</span> : null}
                  {fill.strategy ? <span className="pr-logslip">{fill.strategy}</span> : null}
                </td>
                <td>
                  {formatCents(fill.price)}
                  <span className="pr-logslip">slip {formatCents(fill.slippage)}</span>
                </td>
                <td className={result ? tone(result.dollars) : undefined}>{result ? `${pct(result.pct)} · ${dollars(result.dollars)}` : "—"}</td>
                <td className={tone(total)}>
                  {dollars(total)}
                  {dayStart > 0 ? <span className="pr-logslip">{pct(total / dayStart)} of account</span> : null}
                </td>
              </tr>
              {result?.trip ? (
                <tr className={`pr-logtrip ${tone(result.trip.dollars) ?? ""}`}>
                  <td colSpan={6}>
                    Trade #{numbers[index]} closed, {fill.short ? `short in ${fill.ticker} covered:` : `all ${fill.ticker} sold:`} {pct(result.trip.pct)} · {dollars(result.trip.dollars)} on this trade
                  </td>
                </tr>
              ) : null}
            </Fragment>
          ))}
        </tbody>
      </table>
      <p className="pr-note">Results use your fill prices, which include the spread and slippage. Fees aren’t counted here.</p>
    </div>
  );
}

function Stat({ label, value, tone = 0 }: { label: string; value: string; tone?: number }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={tone > 0 ? "up" : tone < 0 ? "down" : undefined}>{value}</dd>
    </div>
  );
}

/** The calls made today for the day log. Once the day is played out the actual day type goes with them. */
function callsFor(game: GameState, date: string): { calls?: DayCalls; actualTrend?: TrendType } {
  if (!game.calls) return {};
  const day = BOOK.days.find((item) => item.date === date);
  const actual = game.phase !== "play" && day ? actualTrend(buildSession(day, game.seeds[game.day] || 1).TQQQ.slice(0, SESSION_MINUTES)) : null;
  return { calls: game.calls, ...(actual ? { actualTrend: actual } : {}) };
}

/**
 * The journal's calls, for each practice day: a difficulty call and a trend call before 10:00 AM (they lock then), a
 * personal mode, and how the day felt at the end. Press a chosen button again to clear it.
 */
function CallsPanel({ calls, open, actual, onSet }: { calls?: DayCalls; open: boolean; actual: TrendType | null; onSet: (key: CallKey, value: string) => void }) {
  const row = (key: CallKey, label: string, options: readonly string[], disabled = false, note?: ReactNode) => (
    <div className="pr-callrow">
      <span className="pr-calllabel">{label}</span>
      {options.map((option) => (
        <button key={option} type="button" className="pr-callbtn" aria-pressed={calls?.[key] === option} disabled={disabled} onClick={() => onSet(key, option)}>
          {option}
        </button>
      ))}
      {note ? <small className="muted pr-callnote">{note}</small> : null}
    </div>
  );
  const marked = !!calls?.difficulty;
  const lockNote = open ? "Mark by 10:00 AM" : marked ? "Marked. Locked at 10:00 AM" : "Not marked by 10:00 AM";
  return (
    <section className="pr-calls" aria-label="Calls">
      {row("difficulty", "Difficulty call:", DIFFICULTY_LEVELS, !open, lockNote)}
      {row(
        "trend",
        "Trend call:",
        TREND_TYPES,
        !open,
        actual ? (
          <>
            Actual: <b>{actual}</b>
            {calls?.trend ? (calls.trend === actual ? " · your call was right" : " · your call was off") : ""}
          </>
        ) : (
          "Actual: shown after the close"
        ),
      )}
      {row("mode", "Personal mode:", MODES)}
      {row("end", "End of day:", DIFFICULTY_LEVELS)}
    </section>
  );
}

function DayReview({ game, onNext, onReview }: { game: GameState; onNext: () => void; onReview: () => void }) {
  const last = game.batchDays[game.batchDays.length - 1];
  const finishesBatch = game.day + 1 >= game.batchDaysTotal;
  return (
    <section className="pr-review">
      <h2>{prettyDate(last.date)}</h2>
      <p className="pr-lead">
        Day {game.day + 1} of {game.batchDaysTotal} · {dollars(last.dollars)} · {pct(last.pct)}
      </p>
      <p className="pr-note">
        Sold flat at the close. Fees {formatCents(last.fees)}. Slippage {slippageText(last.slippage)}. This result is the full session.
      </p>
      <button type="button" className="pr-next" onClick={onNext}>
        Next day
      </button>
      {finishesBatch ? (
        <button type="button" className="text-btn pr-review-link" onClick={onReview}>
          Batch review
        </button>
      ) : null}
    </section>
  );
}

function BatchReview({ game, onNext, onReset }: { game: GameState; onNext: () => void; onReset: () => void }) {
  const batch = game.history.batches[game.history.batches.length - 1];
  const origin = game.history.equity[0]?.value || 31000;
  const latest = game.history.equity[game.history.equity.length - 1]?.value || game.cash;
  return (
    <section className="pr-review">
      <h2>Batch review</h2>
      <p className="pr-lead">
        {prettyDate(batch.startDate)} – {prettyDate(batch.endDate)} · {dollars(batch.endEquity - batch.startEquity)} · {pct(batch.startEquity ? batch.endEquity / batch.startEquity - 1 : 0)}
      </p>
      <ul className="pr-days">
        {batch.days.map((day, index) => (
          <li key={`${day.date}-${index}`}>
            <span>Day {index + 1}</span>
            <span>{prettyDate(day.date)}</span>
            <strong className={day.dollars >= 0 ? "up" : "down"}>
              {dollars(day.dollars)} {pct(day.pct)}
            </strong>
          </li>
        ))}
      </ul>
      <dl className="pr-stats">
        <Stat label="Trades" value={String(batch.trades.length)} />
        <Stat label="Win rate" value={batch.winRate === null ? "—" : pct(batch.winRate).replace("+", "")} />
        <Stat label="Best" value={batch.best === null ? "—" : dollars(batch.best)} tone={batch.best ?? 0} />
        <Stat label="Worst" value={batch.worst === null ? "—" : dollars(batch.worst)} tone={batch.worst ?? 0} />
        <Stat label="Avg hold" value={holdLabel(batch.avgHold)} />
        <Stat label="Max drop" value={pct(-batch.maxDrawdown)} tone={-1} />
        <Stat label="Fees" value={formatCents(batch.fees)} />
        <Stat label="Slippage" value={slippageText(batch.slippage)} />
        <Stat label="Hold TQQQ" value={dollars(batch.holdTqqq - batch.startEquity)} tone={batch.holdTqqq - batch.startEquity} />
      </dl>
      <p className="pr-note">Hold TQQQ buys the 9:30 open and sells at the close each day.</p>
      <h3>Overall</h3>
      <p className="pr-lead">
        {dollars(latest - origin)} · {pct(origin ? latest / origin - 1 : 0)} from {formatWholeDollars(origin)}
      </p>
      <EquityChart points={game.history.equity} />
      <ol className="pr-batches">
        {game.history.batches.map((item, index) => (
          <li key={`${item.startDate}-${index}`}>
            Batch {index + 1}: {dollars(item.endEquity - item.startEquity)} {pct(item.startEquity ? item.endEquity / item.startEquity - 1 : 0)}
          </li>
        ))}
      </ol>
      <button type="button" className="pr-next" onClick={onNext}>
        Next day
      </button>
      <div className="pr-actions">
        <button type="button" className="text-btn" onClick={onReset}>
          New game
        </button>
      </div>
    </section>
  );
}

function EquityChart({ points }: { points: EquityPoint[] }) {
  if (points.length < 2) return null;
  const values = points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const width = 640;
  const height = 150;
  const pad = 18;
  const x = (index: number) => pad + (index / (points.length - 1)) * (width - pad * 2);
  const y = (value: number) => (max === min ? height / 2 : pad + (1 - (value - min) / (max - min)) * (height - pad * 2));
  const path = points.map((point, index) => `${index ? "L" : "M"}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`).join(" ");
  return (
    <svg className="pr-equity" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Account value by day">
      <path d={path} />
    </svg>
  );
}
