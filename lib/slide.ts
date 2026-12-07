/**
 * Slide game: a real trading day revealed one minute at a time by a slider. Orders placed at a point of the slider
 * work on every minute revealed after it. Everything is replayed from the list of actions, so sliding back simply
 * replays fewer minutes (and drops the actions placed after the new point).
 */

export type Sym = "TQQQ" | "SQQQ";
export type Bar = { o: number; h: number; l: number; c: number };
export type SlideDay = {
  date: string;
  /** Unix seconds of 9:30 ET. */
  start: number;
  tqqq: number[][];
  sqqq: number[][];
  vol?: { tqqq: number[]; sqqq: number[] };
  /** Pre-market [high, low]. */
  pre?: { tqqq: number[]; sqqq: number[] };
  /** Previous day [open, high, low, close]. */
  prior?: { tqqq: number[]; sqqq: number[] };
};

export type OrderKind = "market" | "limit" | "stop";
export type Order = {
  id: string;
  sym: Sym;
  side: "buy" | "sell";
  kind: OrderKind;
  /** Limit or stop price (not for market). */
  price?: number;
  /** Buys: share of the whole account, 0.5 or 1. Sells always sell everything held. */
  fraction?: number;
  /** The chart whose price triggers the order, when it isn't the symbol traded (e.g. sell SQQQ when TQQQ hits $X). */
  trigger?: Sym;
};
export type Action = { at: number; type: "place"; order: Order } | { at: number; type: "cancel"; id: string };

export type Fill = { id: string; sym: Sym; side: "buy" | "sell"; kind: OrderKind; shares: number; price: number; minute: number; reason?: string };
export type Trade = { sym: Sym; shares: number; entry: number; exit: number; entryMinute: number; exitMinute: number; pl: number; pct: number; open: boolean };
export type SlideState = {
  cash: number;
  shares: Record<Sym, number>;
  cost: Record<Sym, number>;
  fills: Fill[];
  open: Order[];
  trades: Trade[];
  /** Price now (last revealed close, or the open before anything is revealed). */
  price: Record<Sym, number>;
  equity: number;
};

export const SYMS: Sym[] = ["TQQQ", "SQQQ"];
const key = (sym: Sym) => (sym === "TQQQ" ? "tqqq" : "sqqq");
export function bars(day: SlideDay, sym: Sym): Bar[] {
  return day[key(sym)].map(([o, h, l, c]) => ({ o, h, l, c }));
}
export const minutesIn = (day: SlideDay) => day.tqqq.length;
/** The price shown with `cursor` minutes revealed. */
export function priceAt(list: Bar[], cursor: number): number {
  return cursor <= 0 ? list[0].o : list[Math.min(cursor, list.length) - 1].c;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Where an order fills on one minute bar, or null. Gaps through the price fill at the open. */
export function fillPrice(order: Order, bar: Bar): number | null {
  const p = order.price ?? 0;
  if (order.side === "buy" && order.kind === "limit") return bar.o <= p ? bar.o : bar.l <= p ? p : null;
  if (order.side === "buy" && order.kind === "stop") return bar.o >= p ? bar.o : bar.h >= p ? p : null;
  if (order.side === "sell" && order.kind === "limit") return bar.o >= p ? bar.o : bar.h >= p ? p : null;
  if (order.side === "sell" && order.kind === "stop") return bar.o <= p ? bar.o : bar.l <= p ? p : null;
  return null;
}

/**
 * Where an order fills on one minute, with both symbols' bars. An order watching the other chart triggers on that
 * chart's price and fills the traded symbol at the matching point of its own minute: SQQQ moves the opposite way to
 * TQQQ by about the same percent, so the fill is the traded symbol's open moved by the trigger's move from its open
 * (kept inside the traded bar). A gap through the trigger price fills at the traded symbol's open.
 */
export function fillOn(order: Order, bars: Record<Sym, Bar>): number | null {
  const watch = order.trigger ?? order.sym;
  if (watch === order.sym) return fillPrice(order, bars[order.sym]);
  const t = bars[watch];
  const p = order.price ?? 0;
  // Which way the trigger chart has to go: buy limit and sell stop wait for a fall, buy stop and sell limit a rise.
  const falls = (order.side === "buy" && order.kind === "limit") || (order.side === "sell" && order.kind === "stop");
  const traded = bars[order.sym];
  if (falls ? t.o <= p : t.o >= p) return traded.o;
  if (falls ? t.l > p : t.h < p) return null;
  const mirrored = traded.o * (2 - p / t.o);
  return Math.round(Math.min(traded.h, Math.max(traded.l, mirrored)) * 100) / 100;
}

/** Replays the day up to `cursor` revealed minutes. */
export function replay(day: SlideDay, actions: Action[], cursor: number, balance: number): SlideState {
  const list: Record<Sym, Bar[]> = { TQQQ: bars(day, "TQQQ"), SQQQ: bars(day, "SQQQ") };
  const n = minutesIn(day);
  const end = Math.max(0, Math.min(n, cursor));
  const s: SlideState = {
    cash: balance,
    shares: { TQQQ: 0, SQQQ: 0 },
    cost: { TQQQ: 0, SQQQ: 0 },
    fills: [],
    open: [],
    trades: [],
    price: { TQQQ: priceAt(list.TQQQ, end), SQQQ: priceAt(list.SQQQ, end) },
    equity: balance,
  };
  const entries: Record<Sym, { minute: number }> = { TQQQ: { minute: 0 }, SQQQ: { minute: 0 } };
  const equityAt = (prices: Record<Sym, number>) => s.cash + SYMS.reduce((acc, sym) => acc + s.shares[sym] * prices[sym], 0);

  const buy = (order: Order, price: number, minute: number, prices: Record<Sym, number>) => {
    const want = (order.fraction ?? 1) * equityAt(prices);
    const shares = Math.floor(Math.min(s.cash, want) / price + 1e-9);
    if (shares <= 0) return false;
    if (s.shares[order.sym] === 0) entries[order.sym].minute = minute;
    s.cash = r2(s.cash - shares * price);
    s.cost[order.sym] += shares * price;
    s.shares[order.sym] += shares;
    s.fills.push({ id: order.id, sym: order.sym, side: "buy", kind: order.kind, shares, price, minute });
    return true;
  };
  const sell = (order: Order, price: number, minute: number, reason?: string) => {
    const shares = s.shares[order.sym];
    if (shares <= 0) return false;
    const entry = s.cost[order.sym] / shares;
    s.cash = r2(s.cash + shares * price);
    s.trades.push({ sym: order.sym, shares, entry, exit: price, entryMinute: entries[order.sym].minute, exitMinute: minute, pl: r2((price - entry) * shares), pct: (price / entry - 1) * 100, open: false });
    s.shares[order.sym] = 0;
    s.cost[order.sym] = 0;
    s.fills.push({ id: order.id, sym: order.sym, side: "sell", kind: order.kind, shares, price, minute, reason });
    // Nothing left to sell: the other sell orders on this symbol are done too.
    s.open = s.open.filter((o) => !(o.sym === order.sym && o.side === "sell"));
    return true;
  };

  const apply = (at: number) => {
    const prices = { TQQQ: priceAt(list.TQQQ, at), SQQQ: priceAt(list.SQQQ, at) };
    for (const action of actions) {
      if (action.at !== at) continue;
      if (action.type === "cancel") {
        s.open = s.open.filter((o) => o.id !== action.id);
        continue;
      }
      const order = action.order;
      if (order.kind === "market") {
        const price = prices[order.sym];
        if (order.side === "buy") buy(order, price, at, prices);
        else sell(order, price, at);
      } else s.open.push(order);
    }
  };

  for (let m = 0; m < end; m += 1) {
    apply(m);
    const bar = { TQQQ: list.TQQQ[m], SQQQ: list.SQQQ[m] };
    const opens = { TQQQ: bar.TQQQ.o, SQQQ: bar.SQQQ.o };
    // Buys first, so a sell order can protect a position bought in the same minute.
    const boughtNow = new Set<Sym>();
    for (const order of [...s.open].filter((o) => o.side === "buy")) {
      const price = fillOn(order, bar);
      if (price === null) continue;
      s.open = s.open.filter((o) => o.id !== order.id);
      if (buy(order, price, m, opens)) boughtNow.add(order.sym);
    }
    for (const sym of SYMS) {
      if (s.shares[sym] <= 0) continue;
      const sells = s.open.filter((o) => o.sym === sym && o.side === "sell");
      const stop = sells.find((o) => o.kind === "stop" && fillOn(o, bar) !== null);
      // Bought this minute: we can't know whether the high came after the fill, so only a stop can fill (the worse
      // case). Otherwise, when the bar touches both a stop and a limit, the stop wins (also the worse case).
      const limit = boughtNow.has(sym) ? undefined : sells.find((o) => o.kind === "limit" && fillOn(o, bar) !== null);
      const hit = stop ?? limit;
      if (hit) {
        const both = Boolean(stop && sells.some((o) => o.kind === "limit" && fillOn(o, bar) !== null));
        sell(hit, fillOn(hit, bar) as number, m, both ? "Limit and stop both touched in this minute: the stop counts (worst case)" : undefined);
      }
    }
  }
  apply(end);

  for (const sym of SYMS) {
    const shares = s.shares[sym];
    if (shares > 0) {
      const entry = s.cost[sym] / shares;
      const price = s.price[sym];
      s.trades.push({ sym, shares, entry, exit: price, entryMinute: entries[sym].minute, exitMinute: end, pl: r2((price - entry) * shares), pct: (price / entry - 1) * 100, open: true });
    }
  }
  s.equity = r2(equityAt(s.price));
  return s;
}

/**
 * The price on the other symbol matching `p` on `from` at time `t` (unix seconds): SQQQ moves the opposite way to
 * TQQQ by about the same percent, measured from each one's price in that minute. Mirroring twice gives `p` back.
 */
export function mirrorPrice(day: SlideDay, from: Sym, t: number, p: number): number {
  const n = minutesIn(day);
  const m = Math.max(0, Math.min(n - 1, Math.floor((t - day.start) / 60)));
  const a = day[key(from)][m][0];
  const b = day[key(from === "TQQQ" ? "SQQQ" : "TQQQ")][m][0];
  return b * (2 - p / a);
}

/** Final result: the whole day replayed, anything still held sold at the close. */
export function finish(day: SlideDay, actions: Action[], balance: number) {
  const n = minutesIn(day);
  const s = replay(day, actions, n, balance);
  return { state: s, pl: r2(s.equity - balance), pct: (s.equity / balance - 1) * 100, trades: s.trades.length };
}

/** Candles of `tf` minutes from the first `cursor` minutes (the last one may be partial). */
export function candles(list: Bar[], cursor: number, tf: number) {
  const out: (Bar & { i: number })[] = [];
  for (let m = 0; m < Math.min(cursor, list.length); m += 1) {
    const b = list[m];
    const i = Math.floor(m / tf);
    const last = out[out.length - 1];
    if (last && last.i === i) {
      last.h = Math.max(last.h, b.h);
      last.l = Math.min(last.l, b.l);
      last.c = b.c;
    } else out.push({ ...b, i });
  }
  return out;
}

export function volumes(vol: number[] | undefined, cursor: number, tf: number) {
  const out: number[] = [];
  if (!vol) return out;
  for (let m = 0; m < Math.min(cursor, vol.length); m += 1) {
    const i = Math.floor(m / tf);
    out[i] = (out[i] ?? 0) + vol[m];
  }
  return out;
}
