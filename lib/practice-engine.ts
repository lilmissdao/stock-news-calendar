import { minuteSeed, REAL_CANDLE_MS, SESSION_MINUTES, SUBTICKS, subpath, type MinuteBar, type Timeframe } from "./practice-path";
import { exitHit, type ExitPlan, type ExitReason } from "./practice-strategy";
import {
  STARTING_CASH,
  accountValue,
  addLots,
  buyCount,
  buyShares,
  closeLots,
  emptyPosition,
  sellCount,
  sellFees,
  sellShares,
  slippedPrice,
  type ClosedTrade,
  type FillNote,
  type Position,
  type Ticker,
} from "./practice-trade";

export type Speed = 1 | 2 | 5 | 15;
export const SPEEDS: Speed[] = [1, 2, 5, 15];
const CANDLE_MS = REAL_CANDLE_MS;

/** Milliseconds between live sub-ticks, slowed by PLAYBACK_PACE. */
export function tickMs(speed: Speed): number {
  return Math.round(CANDLE_MS / speed / SUBTICKS);
}

/** How many sub-ticks belong in this much real time. Evenly spaced, so the candle glides. */
export function ticksDue(elapsedMs: number, speed: Speed): number {
  if (!(elapsedMs > 0)) return 0;
  return Math.floor((elapsedMs * speed * SUBTICKS) / CANDLE_MS + 1e-9);
}

/** Time left until the forming candle reaches its close. */
export function minuteLeft(tick: number, speed: Speed): string {
  const clamped = Math.max(0, Math.min(SUBTICKS, tick));
  const seconds = Math.max(0, Math.ceil(((SUBTICKS - clamped) * (CANDLE_MS / 1000)) / speed / SUBTICKS - 1e-6));
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")} left in this minute`;
}
export type Phase = "play" | "day" | "batch";
export type Marker = { minute: number; ticker: Ticker; side: "buy" | "sell" };
export type DayResult = { date: string; dollars: number; pct: number; equity: number; drawdown: number; fees: number; slippage?: number };
export type BatchSummary = {
  startDate: string;
  endDate: string;
  days: DayResult[];
  trades: ClosedTrade[];
  fees: number;
  /** Missing on games played before slippage was tracked. */
  slippage?: number;
  startEquity: number;
  endEquity: number;
  holdTqqq: number;
  winRate: number | null;
  best: number | null;
  worst: number | null;
  avgHold: number | null;
  maxDrawdown: number;
};
export type EquityPoint = { label: string; value: number };

export type GameState = {
  cash: number;
  positions: Record<Ticker, Position>;
  batchStart: number;
  /** Index into the session book for the day on screen. */
  session: number;
  day: number;
  seeds: number[];
  cursor: number;
  /** 0–60. 60 means the current minute has reached its close. */
  tick: number;
  startedAt: string;
  playing: boolean;
  speed: Speed;
  timeframe: Timeframe;
  ticker: Ticker;
  phase: Phase;
  dayStartEquity: number;
  dayFees: number;
  daySlippage: number;
  dayPeak: number;
  dayDrawdown: number;
  markers: Marker[];
  fills: FillNote[];
  /** Automatic exits a buy left on each open position. Missing on games saved before strategies. */
  exits?: Partial<Record<Ticker, ExitPlan>>;
  batchTrades: ClosedTrade[];
  /** How many batch trades existed when the day on screen started, so Reset can drop just today's. */
  dayTradesFrom?: number;
  batchDays: DayResult[];
  batchFees: number;
  batchSlippage: number;
  batchStartEquity: number;
  /** How many sessions are in this batch. Five, or fewer at the end of the book. */
  batchDaysTotal: number;
  /** Hold-TQQQ value for the whole batch, filled in when a day ends. */
  batchHold: number;
  history: { batches: BatchSummary[]; equity: EquityPoint[] };
};

const LAST_MINUTE = SESSION_MINUTES - 1;
export const BATCH_LENGTH = 5;

export function batchLength(dayCount: number, batchStart: number): number {
  if (dayCount <= 0) return 1;
  const start = Math.max(0, Math.min(dayCount - 1, Math.floor(batchStart)));
  return Math.max(1, Math.min(BATCH_LENGTH, dayCount - start));
}

export function newGame(dayCount: number, random: () => number = Math.random, speed: Speed = 1, session = 0): GameState {
  const index = dayCount <= 0 ? 0 : Math.max(0, Math.min(dayCount - 1, Math.floor(session)));
  return fresh(index, STARTING_CASH, { batches: [], equity: [{ label: "Start", value: STARTING_CASH }] }, random, speed, dayCount);
}

export function coerceSpeed(value: unknown): Speed {
  const speed = Number(value);
  if (speed === 60) return 15;
  return (SPEEDS as number[]).includes(speed) ? (speed as Speed) : 1;
}

function fresh(batchStart: number, cash: number, history: GameState["history"], random: () => number, speed: Speed, dayCount: number): GameState {
  return {
    cash,
    positions: { TQQQ: emptyPosition(), SQQQ: emptyPosition() },
    batchStart,
    session: batchStart,
    day: 0,
    seeds: [0, 1, 2, 3, 4].map(() => Math.floor(random() * 1_000_000_000)),
    cursor: 0,
    tick: 0,
    startedAt: new Date().toISOString(),
    playing: false,
    speed,
    timeframe: "1m",
    ticker: "TQQQ",
    phase: "play",
    dayStartEquity: cash,
    dayTradesFrom: 0,
    dayFees: 0,
    daySlippage: 0,
    dayPeak: cash,
    dayDrawdown: 0,
    markers: [],
    fills: [],
    exits: {},
    batchTrades: [],
    batchDays: [],
    batchFees: 0,
    batchSlippage: 0,
    batchStartEquity: cash,
    batchDaysTotal: Math.max(1, Math.min(BATCH_LENGTH, dayCount)),
    batchHold: 0,
    history,
  };
}

export function loadGame(raw: string | null, dayCount: number): GameState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as GameState;
    if (!parsed?.positions?.TQQQ || !parsed.positions.SQQQ || parsed.seeds?.length !== 5) return null;
    if (parsed.batchStart < 0 || parsed.batchStart >= dayCount) return null;
    if (parsed.cursor < 0) return null;
    // Older saves have no sub-tick, or a cursor from the full 6.5-hour day.
    // Those playheads sit on a finished candle or past 10:00, so Play appears to do nothing.
    const legacy = typeof parsed.tick !== "number" || parsed.cursor > LAST_MINUTE;
    let cursor = legacy ? 0 : parsed.cursor;
    let tick = legacy ? 0 : parsed.tick;
    tick = Math.max(0, Math.min(SUBTICKS, Math.round(tick)));
    const startedAt = parsed.startedAt || parsed.history?.batches?.[0]?.startDate || new Date().toISOString();
    const savedSession = Number((parsed as GameState).session);
    const hasSession = Number.isInteger(savedSession) && savedSession >= 0 && savedSession < dayCount;
    const room = hasSession ? Math.max(1, Math.min(BATCH_LENGTH, dayCount)) : batchLength(dayCount, parsed.batchStart);
    const savedLength = Number(parsed.batchDaysTotal);
    const batchDaysTotal = savedLength >= 1 && savedLength <= room ? savedLength : room;
    const legacySession = parsed.batchStart + (Number.isFinite(parsed.day) ? parsed.day : 0);
    const session = hasSession ? savedSession : Math.max(0, Math.min(dayCount - 1, legacySession));
    return {
      ...parsed,
      cursor,
      tick,
      speed: coerceSpeed(parsed.speed),
      startedAt,
      playing: false,
      session,
      batchDaysTotal,
      batchHold: Number.isFinite(parsed.batchHold) ? parsed.batchHold : 0,
      fills: Array.isArray(parsed.fills) ? parsed.fills : [],
      exits: parsed.exits && typeof parsed.exits === "object" && !Array.isArray(parsed.exits) ? parsed.exits : {},
      daySlippage: Number.isFinite(parsed.daySlippage) ? parsed.daySlippage : 0,
      batchSlippage: Number.isFinite(parsed.batchSlippage) ? parsed.batchSlippage : 0,
    };
  } catch {
    return null;
  }
}

function livePrices(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[]): { t: number; s: number } {
  const last = Math.max(0, Math.min(tqqq.length, SESSION_MINUTES) - 1);
  const minute = Math.max(0, Math.min(state.cursor, last));
  const tick = Math.max(0, Math.min(state.tick, SUBTICKS));
  const tBar = tqqq[minute];
  const sBar = sqqq[minute];
  if (!tBar || !sBar) return { t: 0, s: 0 };
  const seed = minuteSeed(state.seeds[state.day] || 1, minute);
  return { t: subpath(tBar, seed, 1, minute === 0)[tick], s: subpath(sBar, seed, -1, minute === 0)[tick] };
}

export function liveQuote(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[]): { TQQQ: number; SQQQ: number } {
  const prices = livePrices(state, tqqq, sqqq);
  return { TQQQ: prices.t, SQQQ: prices.s };
}

export function equityNow(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[]): number {
  const prices = livePrices(state, tqqq, sqqq);
  return accountValue(state.cash, state.positions.TQQQ, state.positions.SQQQ, prices.t, prices.s);
}

function track(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[]): GameState {
  const value = equityNow(state, tqqq, sqqq);
  const peak = Math.max(state.dayPeak, value);
  const drop = peak > 0 ? (peak - value) / peak : 0;
  return { ...state, dayPeak: peak, dayDrawdown: Math.max(state.dayDrawdown, drop) };
}

type TradeMeta = {
  /** On a buy: the exits to leave on the position. Leave it out for Manual, which clears any earlier plan. */
  plan?: ExitPlan;
  /** On a sell: why a strategy sold. */
  reason?: ExitReason;
};

function noteFill(state: GameState, ticker: Ticker, side: "buy" | "sell", shares: number, price: number, slipPerShare: number, tqqqAt?: number, extra: Pick<FillNote, "reason" | "strategy"> = {}): Pick<GameState, "fills" | "daySlippage" | "batchSlippage"> {
  const slippage = shares * Math.max(0, slipPerShare);
  const note: FillNote = { minute: state.cursor, ticker, side, shares, price, slippage, ...(tqqqAt && tqqqAt > 0 ? { tqqqAt } : {}), ...extra };
  return {
    fills: [...state.fills, note],
    daySlippage: state.daySlippage + slippage,
    batchSlippage: state.batchSlippage + slippage,
  };
}

/** How much to trade: a fraction (of cash for buys, of shares held for sells), or an exact share count. */
export type TradeSize = number | { shares: number };

function withPlan(exits: GameState["exits"], ticker: Ticker, plan: ExitPlan | undefined): NonNullable<GameState["exits"]> {
  const next = { ...(exits ?? {}) };
  if (plan) next[ticker] = plan;
  else delete next[ticker];
  return next;
}

export function trade(state: GameState, ticker: Ticker, side: "buy" | "sell", size: TradeSize, price: number, date = "", slipPerShare = 0, tqqqAt?: number, meta: TradeMeta = {}): GameState {
  if (state.phase !== "play" || !(price > 0)) return state;
  if (side === "buy") {
    const fill = typeof size === "number" ? buyShares(state.cash, price, size) : buyCount(state.cash, price, size.shares);
    if (fill.shares <= 0) return state;
    return {
      ...state,
      cash: fill.cash,
      dayFees: state.dayFees + fill.fee,
      batchFees: state.batchFees + fill.fee,
      ...noteFill(state, ticker, "buy", fill.shares, price, slipPerShare, tqqqAt, meta.plan ? { strategy: meta.plan.name } : {}),
      positions: { ...state.positions, [ticker]: addLots(state.positions[ticker], fill.shares, price, state.cursor) },
      exits: withPlan(state.exits, ticker, meta.plan),
      markers: [...state.markers, { minute: state.cursor, ticker, side: "buy" }],
    };
  }
  const held = state.positions[ticker].shares;
  const fill = typeof size === "number" ? sellShares(held, price, size, date) : sellCount(held, price, size.shares, date);
  if (fill.shares <= 0) return state;
  const closed = closeLots(state.positions[ticker], fill.shares, price, state.cursor, ticker, fill.fee);
  return {
    ...state,
    cash: state.cash + fill.proceeds,
    dayFees: state.dayFees + fill.fee,
    batchFees: state.batchFees + fill.fee,
    ...noteFill(state, ticker, "sell", fill.shares, price, slipPerShare, tqqqAt, meta.reason ? { reason: meta.reason } : {}),
    positions: { ...state.positions, [ticker]: closed.position },
    // A plan belongs to the shares it was bought with, so it goes when they do.
    exits: closed.position.shares > 0 ? state.exits : withPlan(state.exits, ticker, undefined),
    batchTrades: [...state.batchTrades, ...closed.trades],
    markers: [...state.markers, { minute: state.cursor, ticker, side: "sell" }],
  };
}

/** How many cents of slippage a stop or clock exit pays for a given minute. Targets are limits and pay none. */
export type ExitSlip = (minute: number) => number;

/** Does any open position carry a plan? */
export function hasExits(state: GameState): boolean {
  const exits = state.exits;
  if (!exits) return false;
  return (["TQQQ", "SQQQ"] as Ticker[]).some((ticker) => !!exits[ticker] && state.positions[ticker].shares > 0);
}

/**
 * Run each open position's plan against the price on screen. Sells the whole position when a rule is hit.
 * The prices come from the same sub-tick path the chart draws, so an exit can only fire where a real tick printed.
 */
export function checkExits(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string, slip?: ExitSlip): GameState {
  if (state.phase !== "play" || !hasExits(state)) return state;
  const prices = livePrices(state, tqqq, sqqq);
  let next = state;
  for (const ticker of ["TQQQ", "SQQQ"] as Ticker[]) {
    const plan = next.exits?.[ticker];
    const position = next.positions[ticker];
    if (!plan || position.shares <= 0) continue;
    const quote = ticker === "TQQQ" ? prices.t : prices.s;
    const hit = exitHit(plan, position.avgCost, quote, next.cursor);
    if (!hit) continue;
    const perShare = hit.reason === "target" ? 0 : Math.max(0, slip ? slip(next.cursor) : 0);
    const fill = hit.reason === "target" ? hit.fill : perShare > 0 ? slippedPrice(hit.fill, "sell", perShare) : hit.fill;
    next = trade(next, ticker, "sell", 1, fill, date, perShare, prices.t, { reason: hit.reason });
  }
  return next;
}

function liquidate(state: GameState, tqqqPrice: number, sqqqPrice: number, date: string): GameState {
  let next = state;
  if (next.positions.TQQQ.shares > 0) next = trade({ ...next, phase: "play" }, "TQQQ", "sell", 1, tqqqPrice, date);
  if (next.positions.SQQQ.shares > 0) next = trade({ ...next, phase: "play" }, "SQQQ", "sell", 1, sqqqPrice, date);
  return next;
}

function finishDay(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string, holdTqqq: number): GameState {
  const prices = livePrices(state, tqqq, sqqq);
  const flat = track(liquidate(state, prices.t, prices.s, date), tqqq, sqqq);
  const equity = flat.cash;
  const result: DayResult = {
    date,
    dollars: equity - state.dayStartEquity,
    pct: state.dayStartEquity > 0 ? equity / state.dayStartEquity - 1 : 0,
    equity,
    drawdown: flat.dayDrawdown,
    fees: flat.dayFees,
    slippage: flat.daySlippage,
  };
  const batchDays = [...state.batchDays, result];
  const history = { ...state.history, equity: [...state.history.equity, { label: date, value: equity }] };
  return { ...flat, phase: "day", playing: false, batchDays, history, batchHold: holdTqqq };
}

export function summarizeBatch(
  days: DayResult[],
  trades: ClosedTrade[],
  startEquity: number,
  endEquity: number,
  fees: number,
  holdTqqq: number,
): BatchSummary {
  const wins = trades.filter((trade) => trade.pnl > 0).length;
  const pnls = trades.map((trade) => trade.pnl);
  const holds = trades.map((trade) => trade.exitMinute - trade.entryMinute);
  return {
    startDate: days[0]?.date ?? "",
    endDate: days[days.length - 1]?.date ?? "",
    days,
    trades,
    fees,
    startEquity,
    endEquity,
    holdTqqq,
    winRate: trades.length ? wins / trades.length : null,
    best: pnls.length ? Math.max(...pnls) : null,
    worst: pnls.length ? Math.min(...pnls) : null,
    avgHold: holds.length ? holds.reduce((sum, value) => sum + value, 0) / holds.length : null,
    maxDrawdown: Math.max(0, ...days.map((day) => day.drawdown)),
    slippage: days.every((day) => typeof day.slippage === "number") ? days.reduce((sum, day) => sum + (day.slippage ?? 0), 0) : undefined,
  };
}

export function sessionHoldValue(startEquity: number, windows: { open: number; close: number; date?: string }[]): number {
  return windows.reduce((equity, window) => holdTqqqValue(equity, window.open, window.close, window.date ?? ""), startEquity);
}

/** Buy the open and sell the close at those exact prices. The sell pays Robinhood's regulatory fees. */
export function holdTqqqValue(startEquity: number, open: number, close: number, date = ""): number {
  if (!(open > 0) || !(close > 0)) return startEquity;
  const shares = Math.floor(startEquity / open);
  if (shares <= 0) return startEquity;
  const cash = startEquity - shares * open;
  return cash + shares * close - sellFees(shares, close, date);
}

export function tickForward(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string, hold: number, slip?: ExitSlip): GameState {
  if (state.phase !== "play" || tqqq.length === 0) return state;
  const last = Math.min(tqqq.length, SESSION_MINUTES) - 1;
  const cursor = Math.min(state.cursor, last);
  if (state.tick < SUBTICKS) {
    const moved = { ...state, cursor, tick: state.tick + 1 };
    const next = track(checkExits(moved, tqqq, sqqq, date, slip), tqqq, sqqq);
    if (next.cursor >= last && next.tick >= SUBTICKS) return finishDay(next, tqqq, sqqq, date, hold);
    return next;
  }
  if (cursor >= last) return finishDay({ ...state, cursor, tick: SUBTICKS }, tqqq, sqqq, date, hold);
  const moved = { ...state, cursor: cursor + 1, tick: 0 };
  return track(checkExits(moved, tqqq, sqqq, date, slip), tqqq, sqqq);
}

export function stepMinute(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string, hold: number, slip?: ExitSlip): GameState {
  if (state.phase !== "play" || tqqq.length === 0) return state;
  const last = Math.min(tqqq.length, SESSION_MINUTES) - 1;
  const cursor = Math.min(state.cursor, last);
  if (hasExits(state)) {
    // Jumping straight to the close would skip the ticks in between, where a stop or target can fire.
    const targetCursor = state.tick < SUBTICKS ? cursor : Math.min(last, cursor + 1);
    let next = state;
    for (let guard = 0; guard < SUBTICKS * 2 + 4 && next.phase === "play" && !(next.cursor >= targetCursor && next.tick >= SUBTICKS); guard += 1) {
      next = tickForward(next, tqqq, sqqq, date, hold, slip);
    }
    return next;
  }
  if (state.tick < SUBTICKS) {
    const done = track({ ...state, cursor, tick: SUBTICKS }, tqqq, sqqq);
    if (done.cursor >= last) return finishDay(done, tqqq, sqqq, date, hold);
    return done;
  }
  if (cursor >= last) return finishDay({ ...state, cursor, tick: SUBTICKS }, tqqq, sqqq, date, hold);
  const done = track({ ...state, cursor: cursor + 1, tick: SUBTICKS }, tqqq, sqqq);
  if (done.cursor >= last) return finishDay(done, tqqq, sqqq, date, hold);
  return done;
}

export function fastForward(state: GameState, steps: number, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string, hold: number, slip?: ExitSlip): GameState {
  let next = state;
  // Enough steps to play a whole session in one catch-up.
  const cap = Math.max(0, Math.min(Math.floor(steps), (SESSION_MINUTES + 1) * (SUBTICKS + 1)));
  for (let step = 0; step < cap && next.phase === "play"; step += 1) next = tickForward(next, tqqq, sqqq, date, hold, slip);
  return next;
}

export function advance(state: GameState, steps: number, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string, hold: number, slip?: ExitSlip): GameState {
  let next = state;
  for (let step = 0; step < steps && next.phase === "play"; step += 1) next = stepMinute(next, tqqq, sqqq, date, hold, slip);
  return next;
}

function closeBatch(state: GameState): GameState {
  if (state.phase === "batch") return state;
  const equity = state.batchDays.length ? state.batchDays[state.batchDays.length - 1].equity : state.cash;
  const summary = summarizeBatch(state.batchDays, state.batchTrades, state.batchStartEquity, equity, state.batchFees, state.batchHold);
  return {
    ...state,
    phase: "batch",
    playing: false,
    history: { equity: state.history.equity, batches: [...state.history.batches, summary] },
  };
}

/**
 * Replay the day on screen from 9:30: the same session, the cash it started with, and everything from this
 * attempt (trades, fees, slippage) taken back out of the batch. Finished days and history are untouched.
 */
export function restartDay(state: GameState): GameState {
  if (state.phase !== "play") return state;
  const from = Math.max(0, Math.min(state.dayTradesFrom ?? tradesBeforeToday(state), state.batchTrades.length));
  return {
    ...state,
    cash: state.dayStartEquity,
    positions: { TQQQ: emptyPosition(), SQQQ: emptyPosition() },
    batchTrades: state.batchTrades.slice(0, from),
    batchFees: Math.max(0, state.batchFees - state.dayFees),
    batchSlippage: Math.max(0, state.batchSlippage - state.daySlippage),
    cursor: 0,
    tick: 0,
    playing: false,
    dayFees: 0,
    daySlippage: 0,
    dayPeak: state.dayStartEquity,
    dayDrawdown: 0,
    markers: [],
    fills: [],
    exits: {},
  };
}

/** For games saved before the day's start was recorded: peel off trailing trades that match today's sells. */
function tradesBeforeToday(state: GameState): number {
  const sells = state.fills.filter((fill) => fill.side === "sell");
  let end = state.batchTrades.length;
  while (end > 0) {
    const trade = state.batchTrades[end - 1];
    const match = sells.some((fill) => fill.ticker === trade.ticker && fill.minute === trade.exitMinute && Math.abs(fill.price - trade.exit) < 1e-9);
    if (!match) break;
    end -= 1;
  }
  return end;
}

function resetDay(state: GameState, session: number, day: number): GameState {
  return {
    ...state,
    session,
    day,
    cursor: 0,
    tick: 0,
    playing: false,
    phase: "play",
    dayStartEquity: state.cash,
    dayTradesFrom: state.batchTrades.length,
    dayFees: 0,
    daySlippage: 0,
    dayPeak: state.cash,
    dayDrawdown: 0,
    markers: [],
    fills: [],
    exits: {},
  };
}

function sessionIndex(dayCount: number, session: number): number {
  if (dayCount <= 0) return 0;
  return Math.max(0, Math.min(dayCount - 1, Math.floor(session)));
}

export function sharesHeld(state: GameState): number {
  return state.positions.TQQQ.shares + state.positions.SQQQ.shares;
}

/** A buy or a sell happened. Watching the clock does not count. */
export function sessionTraded(state: GameState): boolean {
  return state.markers.length > 0 || sharesHeld(state) > 0 || state.dayFees > 0;
}

/**
 * Jump to another session.
 * An untouched day is only marked used. A day she traded is closed at the current price and counts toward the five.
 */
export function skipDay(
  state: GameState,
  dayCount: number,
  nextSession: number,
  tqqq: MinuteBar[],
  sqqq: MinuteBar[],
  date: string,
  hold: number,
): GameState {
  if (state.phase === "batch") return nextBatch(state, dayCount, nextSession);
  if (state.phase === "day") return nextDay(state, dayCount, nextSession);
  if (state.phase !== "play") return state;
  const index = sessionIndex(dayCount, nextSession);
  if (!sessionTraded(state)) return resetDay(state, index, state.day);
  const finished = finishDay({ ...state, playing: false }, tqqq, sqqq, date, hold);
  return nextDay(finished, dayCount, index);
}

/** Leave the day review for the session she was dealt. The fifth day records the batch, then continues. */
export function nextDay(state: GameState, dayCount: number, session = 0): GameState {
  const index = sessionIndex(dayCount, session);
  if (state.phase === "batch") return nextBatch(state, dayCount, index);
  if (state.phase !== "day") return state;
  if (state.day + 1 < state.batchDaysTotal) return resetDay(state, index, state.day + 1);
  const closed = closeBatch(state);
  const advanced = nextBatch(closed, dayCount, index);
  return advanced === closed ? closed : advanced;
}

/** Open the five-day review without leaving the book. */
export function openBatchReview(state: GameState): GameState {
  if (state.phase !== "day" || state.day + 1 < state.batchDaysTotal) return state;
  return closeBatch(state);
}

export function nextBatch(state: GameState, dayCount: number, session = 0): GameState {
  if (state.phase !== "batch" || dayCount <= 0) return state;
  const game = fresh(sessionIndex(dayCount, session), state.cash, state.history, Math.random, state.speed, dayCount);
  return { ...game, startedAt: state.startedAt, ticker: state.ticker, timeframe: state.timeframe };
}
