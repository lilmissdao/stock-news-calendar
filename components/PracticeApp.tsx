"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import market from "@/data/practice-market.json";
import { PracticeChart, type ChartCandle, type ChartMark, type PracticeChartHandle } from "@/components/PracticeChart";
import { PracticeHistory } from "@/components/PracticeHistory";
import { MiniFiveChart } from "@/components/MiniFiveChart";
import { addDayEntry, DAYLOG_KEY, deleteDayEntry, parseDayLog, type DayLog } from "@/lib/practice-daylog";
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
import { CYCLE_KEY, drawSession, freshLeft, parseCycle, type CycleFile } from "@/lib/practice-cycle";
import type { PracticeMarket } from "@/lib/practice-market";
import { chartBars, clock, clockSeconds, secondsLeft, SESSION_MINUTES, SUBTICKS, buildSession, type Timeframe } from "@/lib/practice-path";
import { formatCents, formatWholeDollars } from "@/lib/simulator";
import { fillDelayMs, slipPerShare, slippedPrice, type FillNote, type Ticker } from "@/lib/practice-trade";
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
const PRESET_KEY = "snc-practice-hotkey-shares";
const DEFAULT_PRESET = 100;

function coercePreset(raw: unknown): number {
  const value = Math.floor(Number(raw));
  return Number.isFinite(value) && value >= 1 ? Math.min(value, 1_000_000) : DEFAULT_PRESET;
}

/** True when the key press is meant for a text box, so hotkeys stay out of the way. */
function typingInField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}
const BOOK = market as PracticeMarket;
const SESSION_DATES = BOOK.days.map((day) => day.date);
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

function dayStarted(state: GameState): boolean {
  const open = state.positions.TQQQ.shares + state.positions.SQQQ.shares > 0;
  return state.cursor > 0 || state.tick > 0 || state.markers.length > 0 || state.dayFees > 0 || open;
}

function sessionWindow(day: (typeof BOOK.days)[number]): { open: number; close: number; date: string } {
  // The 10:00 close: the 30th real 1-minute bar, or the 6th bar of an older 5-minute book.
  const closeBar = (day.tqqq.length <= SESSION_MINUTES ? day.tqqq[day.tqqq.length - 1] : day.tqqq[5]) ?? day.tqqq[day.tqqq.length - 1];
  return { open: day.tqqq[0][0], close: closeBar[3], date: day.date };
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

/** Stops and clock exits pay the same slippage a market order does when Realistic fills is on. Targets are limits and pay none. */
function exitSlip(realisticOn: boolean): ((minute: number) => number) | undefined {
  return realisticOn ? (minute) => slipPerShare(minute) : undefined;
}

function run(state: GameState, step: typeof tickForward, realisticOn = true): GameState {
  const day = bookDay(state);
  const paths = buildSession(day, state.seeds[state.day] || 1);
  return step(state, paths.TQQQ.slice(0, SESSION_MINUTES), paths.SQQQ.slice(0, SESSION_MINUTES), day.date, holdSoFar(state), exitSlip(realisticOn));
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
  return trade(state, ticker, side, fraction, price, day?.date ?? "", slip, quotes.TQQQ, side === "buy" ? { plan } : {});
}

type EntryLine = { kind: "tqqq" | "sqqq"; price: number; avg: number };

/**
 * Where to draw each open position's average entry on the TQQQ chart: at the TQQQ chart price at the moment of
 * each buy, weighted by shares, the same way an average cost works (sells don't move it; going flat resets it).
 * So a SQQQ buy made when TQQQ was at the top of a candle draws its line at that top.
 */
function entryLines(session: ReturnType<typeof buildSession>, positions: Record<Ticker, { shares: number; avgCost: number }>, fills: FillNote[]): EntryLine[] {
  const lines: EntryLine[] = [];
  for (const ticker of ["TQQQ", "SQQQ"] as const) {
    const position = positions[ticker];
    if (!(position.shares > 0 && position.avgCost > 0)) continue;
    let held = 0;
    let level = 0;
    let known = true;
    for (const fill of fills) {
      if (fill.ticker !== ticker) continue;
      if (fill.side === "buy") {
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
    if (Number.isFinite(level) && level > 0) lines.push({ kind: ticker === "TQQQ" ? "tqqq" : "sqqq", price: level, avg: position.avgCost });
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

function priorClose(index: number, ticker: Ticker): number | null {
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
  const [theme, setTheme] = useState("light");
  const [tab, setTab] = useState<"play" | "history">("play");
  const [confirm, setConfirm] = useState(false);
  const [skipAsk, setSkipAsk] = useState(false);
  const [realistic, setRealistic] = useState(true);
  const [filling, setFilling] = useState(false);
  const [strategies, setStrategies] = useState<Strategy[]>(() => defaultStrategies());
  const [strategyId, setStrategyId] = useState(MANUAL_ID);
  const [strategiesReady, setStrategiesReady] = useState(false);
  const [editingStrategies, setEditingStrategies] = useState(false);
  const gameRef = useRef<GameState | null>(null);
  const realisticRef = useRef(true);
  const fillTimer = useRef<number | null>(null);
  /** The order waiting out the fill delay, so close-all can run it first instead of being ignored. */
  const pendingFill = useRef<((state: GameState) => GameState) | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cycle, setCycle] = useState<CycleFile | null>(null);
  const [chartH, setChartH] = useState<number | null>(null);
  const [full, setFull] = useState(false);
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

  // Robinhood Legend–style hotkeys: Shift+B buy preset, Shift+S sell preset, Shift+Alt+F or Ctrl+Alt+F close all.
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
        keys.act("buy", { shares: keys.preset });
      } else if (plainShift && event.code === "KeyS") {
        event.preventDefault();
        keys.act("sell", { shares: keys.preset });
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

  useEffect(() => {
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
  }, []);

  useEffect(() => {
    return () => {
      if (fillTimer.current !== null) window.clearTimeout(fillTimer.current);
    };
  }, []);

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

  useEffect(() => {
    if (!dayLog) return;
    try {
      localStorage.setItem(DAYLOG_KEY, JSON.stringify(dayLog));
    } catch {
      /* ignore */
    }
  }, [dayLog]);

  // A day played to 10:00 goes into the day log once, with its real session date.
  const finishedKey =
    game && game.phase === "day" && game.batchDays.length
      ? `${game.startedAt}|${game.batchStart}|${game.day}|${game.batchDays[game.batchDays.length - 1].date}|${game.batchDays.length}`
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
              stoppedAt: "10:00:00",
              startCash: game.dayStartEquity,
              endEquity: last.equity,
              dollars: last.dollars,
              pct: last.pct,
              fees: last.fees,
              slippage: last.slippage ?? 0,
              fills: game.fills,
              open: [],
            },
          )
        : log,
    );
  }, [finishedKey, dayLog?.lastFinishedKey]);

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
      if (!clockRef.current || clockRef.current.speed !== speed) clockRef.current = { at: Date.now(), applied: 0, speed, drawn: 0 };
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

  const pathKey = game ? `${game.session}:${game.day}:${game.seeds[game.day] ?? 0}` : "";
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
        <p className="pr-loading">Loading practice…</p>
      </div>
    );
  }

  const quote = liveQuote(game, session.TQQQ, session.SQQQ);
  const price = quote[game.ticker];
  const value = equityNow(game, session.TQQQ, session.SQQQ);
  const position = game.positions[game.ticker];
  const other = game.ticker === "TQQQ" ? "SQQQ" : "TQQQ";
  const today = game.dayStartEquity > 0 ? value / game.dayStartEquity - 1 : 0;
  // The chart is always TQQQ; SQQQ is traded against the same tape.
  const candles = chartBars(session.TQQQ, game.cursor, game.tick, game.seeds[game.day] || 1, 1, game.timeframe);
  const fiveCandles = chartBars(session.TQQQ, game.cursor, game.tick, game.seeds[game.day] || 1, 1, "5m");
  const costLines = entryLines(session, game.positions, game.fills);
  const shown = session.TQQQ[Math.min(game.cursor, session.TQQQ.length - 1)];
  const asOf = shown ? clock(shown.t + (game.tick >= SUBTICKS ? 60 : 0)) : "";
  const liveTime = shown ? clockSeconds(shown.t + (Math.min(game.tick, SUBTICKS) * 60) / SUBTICKS) : "";
  const prior = priorClose(game.session, "TQQQ");
  const rows = historyRows(game, history, value);
  const active = game;
  const tape = session;
  const saved = history;

  function clearFill() {
    if (fillTimer.current !== null) {
      window.clearTimeout(fillTimer.current);
      fillTimer.current = null;
    }
    pendingFill.current = null;
    setFilling(false);
  }

  /**
   * Sell everything in both TQQQ and SQQQ at once, at the prices showing when the key was pressed.
   * A buy or sell still filling goes through first, then everything is sold, so close-all is never ignored.
   */
  function flatten() {
    const snapshot = gameRef.current;
    if (!snapshot || snapshot.phase !== "play") return;
    const at = quotesNow(snapshot);
    const pending = pendingFill.current;
    if (fillTimer.current !== null) window.clearTimeout(fillTimer.current);
    fillTimer.current = null;
    pendingFill.current = null;
    const sellAll = (state: GameState, slip: number) =>
      (["TQQQ", "SQQQ"] as Ticker[]).reduce((next, ticker) => (next.positions[ticker].shares > 0 ? applyFill(next, "sell", 1, ticker, slip, at) : next), state);
    const run = (state: GameState, slip: number) => sellAll(pending ? pending(state) : state, slip);
    if (!realisticRef.current) {
      setFilling(false);
      setGame((state) => (state && state.phase === "play" ? run(state, 0) : state));
      return;
    }
    setFilling(true);
    fillTimer.current = window.setTimeout(() => {
      fillTimer.current = null;
      setFilling(false);
      setGame((state) => {
        if (!state || state.phase !== "play") return state;
        return run(state, realisticRef.current ? slipPerShare(state.cursor) : 0);
      });
    }, fillDelayMs());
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
    if (!snapshot || snapshot.phase !== "play" || filling) return;
    const ticker = snapshot.ticker;
    // Lock the price on screen at the key press; the fill delay no longer lets the price run away.
    const at = quotesNow(snapshot);
    // The strategy picked when the key is pressed is the one the buy carries, even if the fill lands a moment later.
    const plan = side === "buy" ? planFor(pickStrategy(strategies, strategyId)) : undefined;
    if (!realisticRef.current) {
      setGame((state) => (state ? applyFill(state, side, fraction, ticker, 0, at, plan) : state));
      return;
    }
    const slip = slipPerShare(snapshot.cursor);
    const fill = (state: GameState) => applyFill(state, side, fraction, ticker, slip, at, plan);
    pendingFill.current = fill;
    setFilling(true);
    fillTimer.current = window.setTimeout(() => {
      fillTimer.current = null;
      pendingFill.current = null;
      setFilling(false);
      setGame((state) => (state && state.phase === "play" ? fill(state) : state));
    }, fillDelayMs());
  }

  hotkeys.current = { act, flatten, preset };

  function chooseSpeed(speed: Speed) {
    rememberSpeed(speed);
    setGame({ ...active, speed });
  }

  function askNew() {
    setGame((current) => (current ? { ...current, playing: false } : current));
    setSkipAsk(false);
    setConfirm(true);
  }

  function skipNow() {
    if (!active || !cycle) return;
    setSkipAsk(false);
    setFull(false);
    const dealt = deal(playedDates(saved, active), cycle, bookDay(active)?.date ?? "");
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

  function askSkip() {
    if (!active) return;
    clearFill();
    setGame((current) => (current ? { ...current, playing: false } : current));
    if (active.phase === "play" && sharesHeld(active) > 0) {
      setSkipAsk(true);
      return;
    }
    skipNow();
  }

  function goNext() {
    if (!active || !cycle) return;
    const dealt = deal(playedDates(saved, active), cycle, bookDay(active)?.date ?? "");
    setCycle(dealt.cycle);
    setGame(nextDay(active, BOOK.days.length, dealt.index));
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
    if (id === "this") return;
    setHistory((current) => (current ? deleteGame(current, id) : current));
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
                <p className="pr-left">{game.phase === "play" ? minuteLeft(game.tick, game.speed) : "9:30–10:00"}</p>
                <p className="pr-day">
                  {game.phase === "play" ? `Day ${game.day + 1} of ${game.batchDaysTotal}` : prettyDate(session.day.date)}
                  <span>{game.phase === "play" ? asOf : `Day ${game.day + 1} of ${game.batchDaysTotal}${asOf ? ` · ${asOf}` : ""}`}</span>
                  <span>9:30–10:00{prior !== null ? ` · Prior ${formatCents(prior)}` : ""}</span>
                </p>
              </div>
              <strong className={today >= 0 ? "up" : "down"}>
                {dollars(value - game.dayStartEquity)} {pct(today)}
              </strong>
            </div>
            {game.phase === "play" || game.phase === "day" ? (
              <div className="pr-skiprow">
                <button type="button" className="pr-skip" onClick={askSkip}>
                  Skip day
                </button>
              </div>
            ) : null}
            {skipAsk ? (
              <section className="pr-confirm">
                <h2>Sell and skip this day?</h2>
                <p className="pr-lead">The open position sells at the current price.</p>
                <div className="pr-actions">
                  <button type="button" className="text-btn" onClick={() => setSkipAsk(false)}>
                    Keep playing
                  </button>
                  <button type="button" className="pr-skip" onClick={skipNow}>
                    Sell and skip
                  </button>
                </div>
              </section>
            ) : null}
            {cycle && game.phase === "play" && !dayStarted(game) ? (
              <p className="pr-fresh">Fresh days left: {freshLeft(SESSION_DATES, playedDates(history, game), cycle, session.day.date)} of {BOOK.days.length}</p>
            ) : null}
            {game.phase === "play" ? (
              <div className="pr-chartbar">
                <button type="button" className="pr-play" onClick={() => setGame((current) => (current ? { ...current, playing: !current.playing } : current))}>
                  {game.playing ? "Pause" : "Play"}
                </button>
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
                    if (game.cursor > 0 || game.tick > 0 || game.fills.length > 0) {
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
                <span className="pr-chartnote">
                  TQQQ chart
                  {costLines.map((line) => (
                    <span key={line.kind} className={`pr-costkey pr-costkey-${line.kind}`}>
                      {line.kind === "tqqq" ? `TQQQ avg ${formatCents(line.avg)}` : `SQQQ avg ${formatCents(line.avg)}`}
                    </span>
                  ))}
                </span>
              </div>
            ) : null}
            {game.phase === "play" ? (
              <div ref={stageRef} className={full ? "pr-full" : chartH ? "pr-stage pr-stage-set" : "pr-stage"} style={!full && chartH ? { height: chartH } : undefined}>
                <span className="pr-timer" aria-hidden="true" title="Market time · real time left in this candle">
                  <span className="pr-timer-clock">{liveTime}</span>
                  <span className="pr-timer-left">{secondsLeft(game.tick, game.speed)}</span>
                </span>
                <MiniFiveChart candles={fiveCandles as ChartCandle[]} pxPerDollar={pxPerDollar} />
                <PracticeChart
                  ref={chartRef}
                  candles={candles as ChartCandle[]}
                  markers={NO_MARKS}
                  theme={theme}
                  priorClose={prior}
                  costLines={costLines}
                  seriesId={`TQQQ-${game.timeframe}`}
                  onScale={onScale}
                />
                {full ? (
                  <button type="button" className="pr-skip pr-fullskip" onClick={askSkip}>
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
                    <div className="pr-toggle pr-ticker" role="group" aria-label="Ticker">
                      {(["TQQQ", "SQQQ"] as Ticker[]).map((symbol) => (
                        <button key={symbol} type="button" aria-pressed={game.ticker === symbol} onClick={() => setGame({ ...game, ticker: symbol })}>
                          {symbol}
                        </button>
                      ))}
                    </div>
                    <p className="pr-book">
                      TQQQ {formatCents(quote.TQQQ)} · {game.positions.TQQQ.shares} sh | SQQQ {formatCents(quote.SQQQ)} · {game.positions.SQQQ.shares} sh
                    </p>
                    {filling ? <p className="pr-note">Filling…</p> : null}
                    <StrategyBar strategies={strategies} activeId={strategyId} onPick={setStrategyId} game={game} />
                    <HotkeyBar preset={preset} onPreset={choosePreset} />
                  </div>
                )}
              </div>
            ) : null}
            {game.phase === "play" && !full ? (
              <>
                <div className="pr-trade">
                <div className="pr-toggle pr-ticker" role="group" aria-label="Ticker">
                  {(["TQQQ", "SQQQ"] as Ticker[]).map((symbol) => (
                    <button key={symbol} type="button" aria-pressed={game.ticker === symbol} onClick={() => setGame({ ...game, ticker: symbol })}>
                      {symbol}
                    </button>
                  ))}
                </div>
                <p className="pr-book">
                  TQQQ {formatCents(quote.TQQQ)} · {game.positions.TQQQ.shares} sh | SQQQ {formatCents(quote.SQQQ)} · {game.positions.SQQQ.shares} sh
                </p>
                {filling ? <p className="pr-note">Filling…</p> : null}
                <StrategyBar strategies={strategies} activeId={strategyId} onPick={setStrategyId} onEdit={() => setEditingStrategies((value) => !value)} editing={editingStrategies} game={game} />
                {editingStrategies ? (
                  <StrategyEditor
                    strategies={strategies}
                    onChange={(next) => {
                      setStrategies(next);
                      if (!next.some((item) => item.id === strategyId)) setStrategyId(MANUAL_ID);
                    }}
                    onClose={() => setEditingStrategies(false)}
                  />
                ) : null}
                <HotkeyBar preset={preset} onPreset={choosePreset} />
                </div>
                <div className="pr-dock">
                  {SPEEDS.map((speed) => (
                    <button key={speed} type="button" className="text-btn" aria-pressed={game.speed === speed} onClick={() => chooseSpeed(speed)}>
                      {speed}x
                    </button>
                  ))}
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      clockRef.current = { at: Date.now(), applied: 0, speed: game.speed, drawn: 0 };
                      setGame((current) => (current ? run(current, stepMinute, realisticRef.current) : current));
                    }}
                  >
                    Step
                  </button>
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
                <p className="pr-note">1x is real time. One minute on the chart takes one minute.</p>
                <dl className="pr-stats">
                  <Stat label="Cash" value={formatWholeDollars(game.cash)} />
                  <Stat label="Value" value={formatWholeDollars(value)} />
                  <Stat label="Today" value={pct(today)} tone={today} />
                  <Stat label={position.shares ? `${position.shares} sh` : "Flat"} value={position.shares ? formatWholeDollars(position.avgCost) : "—"} />
                  <Stat
                    label="Open P/L"
                    value={position.shares ? `${dollars((price - position.avgCost) * position.shares)} ${pct(position.avgCost ? price / position.avgCost - 1 : 0)}` : "—"}
                    tone={position.shares ? price - position.avgCost : 0}
                  />
                  <Stat label="Fees" value={formatCents(game.dayFees)} />
                  <Stat label="Slippage" value={formatCents(game.daySlippage)} />
                </dl>
                <TradeLog fills={game.fills ?? []} />
                {game.positions[other].shares > 0 ? (
                  <p className="pr-note">
                    Also holding {game.positions[other].shares} {other}
                  </p>
                ) : null}
              </>
            ) : null}
            {game.phase === "day" ? (
              <DayReview game={game} onNext={goNext} onReview={() => setGame((current) => (current ? openBatchReview(current) : current))} />
            ) : null}
            {game.phase === "batch" ? (
              <BatchReview game={game} onNext={goNext} onReset={askNew} />
            ) : null}
            <p className="chart-note">
              {BOOK.source}. Snapshot {BOOK.fetchedAt.slice(0, 10)}. Each day is 9:30–10:00 AM ET. Every 1-minute candle’s close, high, and low are real; the price path inside each minute is simulated, and each candle opens at the previous close.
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


function HotkeyBar({ preset, onPreset }: { preset: number; onPreset: (value: number) => void }) {
  const [draft, setDraft] = useState(String(preset));
  useEffect(() => setDraft(String(preset)), [preset]);
  const commit = () => onPreset(Number(draft));
  return (
    <div className="pr-hotkeys">
      <label>
        Hotkey shares
        <input
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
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
      </label>
      <span className="pr-hotkeys-keys">
        <kbd>Shift</kbd>+<kbd>B</kbd> buy · <kbd>Shift</kbd>+<kbd>S</kbd> sell · <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd> or <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd> close all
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
}: {
  strategies: Strategy[];
  activeId: string;
  onPick: (id: string) => void;
  /** Left out where there is no room for the editor, such as the full-screen chart. */
  onEdit?: () => void;
  editing?: boolean;
  game: GameState;
}) {
  const active = pickStrategy(strategies, activeId);
  const waiting = (["TQQQ", "SQQQ"] as Ticker[]).flatMap((ticker) => {
    const plan = game.exits?.[ticker];
    const position = game.positions[ticker];
    if (!plan || position.shares <= 0) return [];
    return [`${ticker} · ${plan.name} · ${describePlan(plan, position.avgCost)}`];
  });
  return (
    <div className="pr-strategy">
      <label>
        <span>Strategy for the next buy</span>
        <select value={active.id} onChange={(event) => onPick(event.target.value)} aria-label="Strategy for the next buy">
          {strategies.map((strategy) => (
            <option key={strategy.id} value={strategy.id}>
              {strategy.name}
            </option>
          ))}
        </select>
      </label>
      {onEdit ? (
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

type Draft = { id: string | null; name: string; stop: string; target: string; time: string };
const EMPTY_DRAFT: Draft = { id: null, name: "", stop: "", target: "", time: "" };

function draftOf(strategy: Strategy): Draft {
  return {
    id: strategy.id,
    name: strategy.name,
    stop: strategy.stopCents === undefined ? "" : String(strategy.stopCents),
    target: strategy.targetCents === undefined ? "" : String(strategy.targetCents),
    time: strategy.exitMinute === undefined ? "" : minuteToClock(strategy.exitMinute),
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
      if (minute === null) return setError("Out-by time must be between 9:31 and 9:59. The game ends at 10:00.");
      exitMinute = minute;
    }
    if (stop === undefined && target === undefined && exitMinute === undefined) return setError("Set a stop, a target, or an out-by time. Manual is already in the list.");
    const cleaned = cleanStrategy({ id: draft.id ?? newStrategyId(), name, stopCents: stop, targetCents: target, exitMinute });
    if (!cleaned) return setError("Give it a name.");
    onChange(draft.id ? strategies.map((item) => (item.id === draft.id ? cleaned : item)) : [...strategies, cleaned]);
    setDraft(EMPTY_DRAFT);
    setError(null);
  }

  return (
    <section className="pr-strat-edit" aria-label="Edit strategies">
      <p className="pr-note">
        Stops and targets are cents per share from your average cost. A stop sells at the market once the price drops to it, so it can fill lower. A target sells at its price. Out-by sells at that clock time. Manual means you sell by hand.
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
        <input aria-label="Out by time" placeholder="Out by 9:55" inputMode="numeric" value={draft.time} onChange={(event) => setDraft({ ...draft, time: event.target.value })} />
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

function TradeLog({ fills }: { fills: FillNote[] }) {
  if (fills.length === 0) return null;
  return (
    <ul className="pr-log" aria-label="Trade log">
      {fills.map((fill, index) => (
        <li key={`${fill.minute}-${fill.side}-${index}`}>
          {fill.side === "buy" ? "Buy" : "Sell"} {fill.shares} {fill.ticker} at {formatCents(fill.price)}
          {fill.reason ? ` · ${REASON_LABEL[fill.reason]}` : ""}
          {fill.strategy ? ` · ${fill.strategy}` : ""} · slippage {formatCents(fill.slippage)}
        </li>
      ))}
    </ul>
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
        Sold flat at 10:00. Fees {formatCents(last.fees)}. Slippage {slippageText(last.slippage)}. This result is the 9:30–10:00 window.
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
      <p className="pr-note">Hold TQQQ buys the 9:30 open and sells at 10:00 each day.</p>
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
