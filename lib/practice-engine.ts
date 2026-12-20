import { minuteSeed, REAL_CANDLE_MS, SESSION_MINUTES, SUBTICKS, subpath, mirroredPath, type MinuteBar, type Timeframe } from "./practice-path";
import type { DayCalls } from "./practice-calls";
import { exitHit, type ExitPlan, type ExitReason } from "./practice-strategy";
import {
  STARTING_CASH,
  accountValue,
  addLots,
  addShortLots,
  buyCount,
  buyShares,
  closeLots,
  coverLots,
  coverShares,
  emptyPosition,
  sellCount,
  sellFees,
  sellShares,
  shortShares,
  signedShares,
  slippedPrice,
  type ClosedTrade,
  type FillNote,
  type Position,
  type Ticker,
} from "./practice-trade";

/** Playback speed: any multiple from MIN_SPEED to MAX_SPEED. SPEEDS are the preset buttons. */
export type Speed = number;
export const SPEEDS: Speed[] = [1, 2, 3, 5];
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 10;

/** The speed slider runs 0–1000 on a log scale, so 1x–2x gets as much room as 5x–10x. */
export function speedFromSlider(value: number): Speed {
  const share = Math.max(0, Math.min(1000, value)) / 1000;
  const raw = MIN_SPEED * Math.pow(MAX_SPEED / MIN_SPEED, share);
  const snapped = SPEEDS.find((preset) => Math.abs(preset - raw) / preset < 0.025);
  return snapped ?? Math.round(raw * 100) / 100;
}

export function sliderFromSpeed(speed: Speed): number {
  return Math.round((1000 * Math.log(Math.max(MIN_SPEED, Math.min(MAX_SPEED, speed)) / MIN_SPEED)) / Math.log(MAX_SPEED / MIN_SPEED));
}

export function speedLabel(speed: Speed): string {
  return `${Number.isInteger(speed) ? speed : speed.toFixed(2).replace(/0$/, "")}x`;
}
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

/**
 * A chart order, as in Robinhood Legend: placed by clicking a price on the TQQQ chart, always 100%, filled by the
 * game when TQQQ reaches `trigger` from the side it was placed. A limit fills at its price (TQQQ) or at SQQQ's
 * price at that moment, with no spread; a stop becomes a market order then and pays `slip` per share.
 */
export type WorkingOrder = {
  ticker: Ticker;
  side: "buy" | "sell";
  kind: "limit" | "stop";
  /** TQQQ chart price that triggers it. */
  trigger: number;
  /** Trigger when TQQQ is at or below the price ("below") or at or above it ("above"). */
  when: "below" | "above";
  slip: number;
  /** Limits: the price was already past the limit when it was placed, so it fills at once at the market. */
  marketable?: boolean;
  /** Limits: where this order sits in line at its price, 0 (front) to 1 (back). Decides fills when the price only touches it. */
  queue?: number;
  /** Limits: the price has reached the limit without trading through it yet. */
  touched?: boolean;
  /** Shares filled so far (a partly filled limit keeps working for the rest). */
  filled?: number;
  /** For a buy: the strategy's exits that go on the position when it fills. */
  plan?: ExitPlan;
};

/** A limit that only gets touched: about a third of the time nothing fills, a third part of it, a third all of it. */
export const TOUCH_FILL = { none: 0.35, partial: 0.7 };

/** Limit or stop, from where the order sits: buying on a drop in the ticker is a limit, buying on a rise a stop. */
export function orderKind(ticker: Ticker, side: "buy" | "sell", when: "below" | "above"): "limit" | "stop" {
  const tickerFalls = ticker === "TQQQ" ? when === "below" : when === "above";
  return side === "buy" ? (tickerFalls ? "limit" : "stop") : tickerFalls ? "stop" : "limit";
}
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
  /** Today's calls (difficulty, trend, mode, end of day). Cleared when a day starts or restarts. */
  calls?: DayCalls;
  batchTrades: ClosedTrade[];
  /** A limit or stop order waiting on the chart (100% of the account or of the shares held), if any. */
  order?: WorkingOrder;
  /** Counts replays of a finished day, so each finish is logged separately. */
  attempt?: number;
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
  // 15x and 60x were removed; a saved one plays at 5x.
  if (speed === 60 || speed === 15) return 5;
  if (!Number.isFinite(speed) || speed <= 0) return 1;
  return Math.max(MIN_SPEED, Math.min(MAX_SPEED, Math.round(speed * 100) / 100));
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
      // SQQQ is no longer traded; older saves may have it selected.
      ticker: "TQQQ",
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
  // SQQQ mirrors TQQQ's path inside the minute, so the two always move against each other.
  const tPath = subpath(tBar, seed, 1, minute === 0, minute);
  return { t: tPath[tick], s: mirroredPath(tPath, sBar.o, sBar.c)[tick] };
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

function noteFill(state: GameState, ticker: Ticker, side: "buy" | "sell", shares: number, price: number, slipPerShare: number, tqqqAt?: number, extra: Pick<FillNote, "reason" | "strategy" | "short"> = {}): Pick<GameState, "fills" | "daySlippage" | "batchSlippage"> {
  const slippage = shares * Math.max(0, slipPerShare);
  const note: FillNote = { minute: state.cursor, tick: state.tick, ticker, side, shares, price, slippage, ...(tqqqAt && tqqqAt > 0 ? { tqqqAt } : {}), ...extra };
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

/** The account's worth if `ticker` is marked at `price` (the other ticker, long only, at cost). A short counts against it. */
function worthAt(state: GameState, ticker: Ticker, price: number): number {
  const other = ticker === "TQQQ" ? "SQQQ" : "TQQQ";
  return state.cash + signedShares(state.positions[ticker]) * price + signedShares(state.positions[other]) * state.positions[other].avgCost;
}

/**
 * Buy or sell. On TQQQ, selling with no shares sells short, and buying while short buys the shares back; an order that
 * is bigger than the position closes it and stops there, it never flips to the other side. SQQQ stays long only.
 */
export function trade(state: GameState, ticker: Ticker, side: "buy" | "sell", size: TradeSize, price: number, date = "", slipPerShare = 0, tqqqAt?: number, meta: TradeMeta = {}): GameState {
  if (state.phase !== "play" || !(price > 0)) return state;
  const position = state.positions[ticker];
  const equity = worthAt(state, ticker, price);
  if (side === "buy" && position.short) {
    const fill = coverShares(position.shares, price, size, equity);
    if (fill.shares <= 0) return state;
    const closed = coverLots(position, fill.shares, price, state.cursor, ticker);
    return {
      ...state,
      cash: state.cash - fill.cost,
      ...noteFill(state, ticker, "buy", fill.shares, price, slipPerShare, tqqqAt, { short: true, ...(meta.reason ? { reason: meta.reason } : {}) }),
      positions: { ...state.positions, [ticker]: closed.position },
      exits: closed.position.shares > 0 ? state.exits : withPlan(state.exits, ticker, undefined),
      batchTrades: [...state.batchTrades, ...closed.trades],
      markers: [...state.markers, { minute: state.cursor, ticker, side: "buy" }],
    };
  }
  if (side === "buy") {
    // Percent buys are of the whole account: cash, this ticker's shares at this price, the other's at cost.
    const fill = typeof size === "number" ? buyShares(state.cash, price, size, equity) : buyCount(state.cash, price, size.shares);
    if (fill.shares <= 0) return state;
    return {
      ...state,
      cash: fill.cash,
      dayFees: state.dayFees + fill.fee,
      batchFees: state.batchFees + fill.fee,
      ...noteFill(state, ticker, "buy", fill.shares, price, slipPerShare, tqqqAt, meta.plan ? { strategy: meta.plan.name } : {}),
      positions: { ...state.positions, [ticker]: addLots(position, fill.shares, price, state.cursor) },
      exits: withPlan(state.exits, ticker, meta.plan),
      markers: [...state.markers, { minute: state.cursor, ticker, side: "buy" }],
    };
  }
  if (ticker === "TQQQ" && (position.short || position.shares <= 0)) {
    // Sell with no shares, or with a short already open: sell (more) short.
    const fill = shortShares(equity, price, position.short ? position.shares * price : 0, size, date);
    if (fill.shares <= 0) return state;
    return {
      ...state,
      cash: state.cash + fill.proceeds,
      dayFees: state.dayFees + fill.fee,
      batchFees: state.batchFees + fill.fee,
      ...noteFill(state, ticker, "sell", fill.shares, price, slipPerShare, tqqqAt, { short: true, ...(meta.plan ? { strategy: meta.plan.name } : {}) }),
      positions: { ...state.positions, [ticker]: addShortLots(position, fill.shares, price, state.cursor, fill.fee) },
      exits: withPlan(state.exits, ticker, meta.plan),
      markers: [...state.markers, { minute: state.cursor, ticker, side: "sell" }],
    };
  }
  const held = position.shares;
  // Percent sells are of the whole account too: Sell 50% sells half the account's worth (or all that's held).
  const fill = typeof size === "number" ? sellShares(held, price, size, date, equity) : sellCount(held, price, size.shares, date);
  if (fill.shares <= 0) return state;
  const closed = closeLots(position, fill.shares, price, state.cursor, ticker, fill.fee);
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

/**
 * Play on at full speed after an entry that asked for it, until the position is closed by its stop or target or
 * reaches its clock exit (or the end of the day when it has none). Pauses right there, with the chart showing only
 * what has happened so far, so you can step on to the next entry.
 */
export function runToExit(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string, hold: number, slip?: ExitSlip): GameState {
  if (state.phase !== "play" || tqqq.length === 0) return state;
  const jumping = (g: GameState) =>
    (["TQQQ", "SQQQ"] as Ticker[]).flatMap((ticker) => {
      const plan = g.exits?.[ticker];
      return plan?.jump && g.positions[ticker].shares > 0 ? [plan] : [];
    });
  const plans = jumping(state);
  if (plans.length === 0) return state;
  const stopAt = Math.min(...plans.map((plan) => plan.atMinute ?? Infinity));
  let next = state;
  const cap = (SESSION_MINUTES + 1) * (SUBTICKS + 1);
  for (let step = 0; step < cap && next.phase === "play" && next.cursor < stopAt && jumping(next).length > 0; step += 1) next = tickForward(next, tqqq, sqqq, date, hold, slip);
  return next.phase === "play" ? { ...next, playing: false } : next;
}

/**
 * Play on at full speed to the start of `minute` (never past where a stop, target or order fills: those still happen
 * as usual), then pause. Used by the reveal slider to show the move a little at a time.
 */
export function runToMinute(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string, hold: number, minute: number, slip?: ExitSlip): GameState {
  if (state.phase !== "play" || tqqq.length === 0) return state;
  let next = state;
  const cap = (SESSION_MINUTES + 1) * (SUBTICKS + 1);
  for (let step = 0; step < cap && next.phase === "play" && next.cursor < minute; step += 1) next = tickForward(next, tqqq, sqqq, date, hold, slip);
  return next.phase === "play" ? { ...next, playing: false } : next;
}

/**
 * A fast-forward that would run this many minutes or fewer just plays out. A longer one is revealed with a slider:
 * 20 five-minute candles.
 */
export const REVEAL_MIN_MINUTES = 100;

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
    const short = !!position.short;
    const hit = exitHit(plan, position.avgCost, quote, next.cursor, short);
    if (!hit) continue;
    // Closing a long sells; closing a short buys the shares back.
    const closing = short ? "buy" : "sell";
    const perShare = hit.reason === "target" ? 0 : Math.max(0, slip ? slip(next.cursor) : 0);
    const fill = hit.reason === "target" ? hit.fill : perShare > 0 ? slippedPrice(hit.fill, closing, perShare) : hit.fill;
    next = trade(next, ticker, closing, 1, fill, date, perShare, prices.t, { reason: hit.reason });
  }
  return next;
}

function liquidate(state: GameState, tqqqPrice: number, sqqqPrice: number, date: string): GameState {
  let next = state;
  // A short is closed by buying the shares back.
  if (next.positions.TQQQ.shares > 0) next = trade({ ...next, phase: "play" }, "TQQQ", next.positions.TQQQ.short ? "buy" : "sell", 1, tqqqPrice, date);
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
  return { ...flat, phase: "day", playing: false, batchDays, history, batchHold: holdTqqq, order: undefined };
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
    const next = track(checkExits(fillOrder({ ...state, cursor, tick: state.tick + 1 }, tqqq, sqqq, date), tqqq, sqqq, date, slip), tqqq, sqqq);
    if (next.cursor >= last && next.tick >= SUBTICKS) return finishDay(next, tqqq, sqqq, date, hold);
    return next;
  }
  if (cursor >= last) return finishDay({ ...state, cursor, tick: SUBTICKS }, tqqq, sqqq, date, hold);
  return track(checkExits(fillOrder({ ...state, cursor: cursor + 1, tick: 0 }, tqqq, sqqq, date), tqqq, sqqq, date, slip), tqqq, sqqq);
}

/** The order's strategy rides with the fill if it opens a position (a buy, or a sell that opens a short). It's ignored when the order closes one. */
function planMeta(order: WorkingOrder): TradeMeta {
  return order.plan ? { plan: order.plan } : {};
}

/** Fill the working order if TQQQ has reached its price at this tick. An order that can't fill (no cash, no shares) is dropped. */
function fillOrder(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string): GameState {
  const order = state.order;
  if (!order || state.phase !== "play") return state;
  const prices = livePrices(state, tqqq, sqqq);
  const quote = order.ticker === "TQQQ" ? prices.t : prices.s;
  // How far TQQQ is past the order's price, in dollars (negative: not there yet).
  const through = order.when === "below" ? order.trigger - prices.t : prices.t - order.trigger;
  if (order.kind === "stop") {
    if (through < 0) return state;
    // A stop becomes a market order: it pays the spread and slippage.
    const price = order.side === "buy" ? quote + order.slip : Math.max(0.01, quote - order.slip);
    return trade({ ...state, order: undefined }, order.ticker, order.side, 1, price, date, order.slip, prices.t, planMeta(order));
  }
  // Limits never pay the spread. The fill price is the limit (for SQQQ, its price when TQQQ is at the limit).
  const atLimit = order.ticker === "TQQQ" ? order.trigger : quote;
  const fillAll = (price: number) => trade({ ...state, order: undefined }, order.ticker, order.side, 1, price, date, 0, prices.t, planMeta(order));
  if (order.marketable) {
    // Already past the limit when placed: fills at once, at the market, which is better than the limit.
    return fillAll(order.ticker === "TQQQ" ? (order.side === "buy" ? Math.min(order.trigger, quote) : Math.max(order.trigger, quote)) : quote);
  }
  // Traded through by a cent or more: everyone at the limit gets filled.
  if (through >= 0.01) return fillAll(atLimit);
  // Reached the limit but not through it: wait and see.
  if (through >= 0) return order.touched ? state : { ...state, order: { ...order, touched: true } };
  // Touched, then pulled a cent away without trading through: whether it fills depends on the place in line.
  if (!order.touched || through > -0.01) return state;
  const queue = order.queue ?? 0.5;
  const nextQueue = (queue * 7.31 + 0.381) % 1;
  if (queue < TOUCH_FILL.none) return { ...state, order: { ...order, touched: false, queue: nextQueue } };
  if (queue >= TOUCH_FILL.partial) return fillAll(atLimit);
  // Part of it fills (20–80%); the rest stays working at the same price.
  const share = 0.2 + ((queue - TOUCH_FILL.none) / (TOUCH_FILL.partial - TOUCH_FILL.none)) * 0.6;
  const held = state.positions[order.ticker];
  const opensShort = order.side === "sell" && order.ticker === "TQQQ" && (held.short || held.shares <= 0);
  const whole =
    order.side === "buy"
      ? held.short
        ? held.shares
        : Math.floor(Math.min(state.cash, state.cash + held.shares * atLimit) / atLimit)
      : opensShort
        ? Math.floor(Math.max(0, worthAt(state, order.ticker, atLimit) - (held.short ? held.shares * atLimit : 0)) / atLimit)
        : held.shares;
  const part = Math.max(1, Math.floor(whole * share));
  if (part >= whole) return fillAll(atLimit);
  const traded = trade(state, order.ticker, order.side, { shares: part }, atLimit, date, 0, prices.t, planMeta(order));
  if (traded === state) return { ...state, order: undefined };
  return { ...traded, order: { ...order, touched: false, queue: nextQueue, filled: (order.filled ?? 0) + part } };
}

export function stepMinute(state: GameState, tqqq: MinuteBar[], sqqq: MinuteBar[], date: string, hold: number, slip?: ExitSlip): GameState {
  if (state.phase !== "play" || tqqq.length === 0) return state;
  const watching = (game: GameState) => !!game.order || hasExits(game);
  if (watching(state)) {
    // A working order or a stop/target is checked at every tick of the minute, so stepping can't skip over its price.
    const target = state.tick < SUBTICKS ? state.cursor : state.cursor + 1;
    let next = state;
    while (next.phase === "play" && watching(next) && !(next.cursor >= target && next.tick >= SUBTICKS)) next = tickForward(next, tqqq, sqqq, date, hold, slip);
    if (next.phase !== "play" || watching(next)) return next;
    if (next.cursor >= target && next.tick >= SUBTICKS) return next;
    return stepMinute(next, tqqq, sqqq, date, hold, slip);
  }
  const last = Math.min(tqqq.length, SESSION_MINUTES) - 1;
  const cursor = Math.min(state.cursor, last);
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
    order: undefined,
    dayFees: 0,
    daySlippage: 0,
    dayPeak: state.dayStartEquity,
    dayDrawdown: 0,
    markers: [],
    fills: [],
    exits: {},
    calls: undefined,
  };
}

/**
 * Play a finished day again from 9:30 with the same tape (for the technique test): the day's result is taken back
 * out of the batch, so the batch only ever counts the day once.
 */
export function replayFinishedDay(state: GameState): GameState {
  if (state.phase !== "day" || !state.batchDays.length) return state;
  const last = state.batchDays[state.batchDays.length - 1];
  const equity = state.history.equity;
  const reopened: GameState = {
    ...state,
    phase: "play",
    batchDays: state.batchDays.slice(0, -1),
    history: { ...state.history, equity: equity.length > 1 && equity[equity.length - 1].label === last.date ? equity.slice(0, -1) : equity },
    attempt: (state.attempt ?? 0) + 1,
  };
  return restartDay(reopened);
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
    order: undefined,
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
    calls: undefined,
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
