import assert from "node:assert/strict";
import { candles, finish, mirrorPrice, replay, type Action, type SlideDay } from "./slide";

// A tiny made-up day: TQQQ bars, SQQQ mirrors roughly.
const t = [
  [10, 10.2, 9.9, 10.1],
  [10.1, 10.5, 10.0, 10.4],
  [10.4, 10.6, 9.5, 9.6], // touches both 10.55 (limit) and 9.8 (stop)
  [9.0, 9.2, 8.9, 9.1], // gaps down through 9.5
  [9.1, 9.3, 9.0, 9.2],
];
const s = t.map(([o, h, l, c]) => [20 - o, 20 - l, 20 - h, 20 - c]);
const day: SlideDay = { date: "2026-01-02", start: 0, tqqq: t, sqqq: s };
const buy = (at: number, fraction = 1, kind: "market" | "limit" | "stop" = "market", price?: number): Action => ({ at, type: "place", order: { id: `b${at}${kind}${price}`, sym: "TQQQ", side: "buy", kind, price, fraction } });
const sell = (at: number, kind: "market" | "limit" | "stop", price?: number, id = `s${at}${kind}${price}`): Action => ({ at, type: "place", order: { id, sym: "TQQQ", side: "sell", kind, price } });

// Market buy at the start fills at the open, 100% of the account.
{
  const st = replay(day, [buy(0)], 0, 1000);
  assert.equal(st.shares.TQQQ, 100);
  assert.equal(st.cash, 0);
}
// 50% buys half; a second 50% buys the rest of the account.
{
  const st = replay(day, [buy(1, 0.5), buy(1, 0.5)], 1, 1000);
  assert.equal(st.shares.TQQQ, 49 + 49);
}
// Buy limit fills at the limit when the low touches it, not before it was placed.
{
  const st = replay(day, [buy(1, 1, "limit", 10.05)], 5, 1000);
  assert.equal(st.fills[0].minute, 1);
  assert.equal(st.fills[0].price, 10.05);
}
// Both a sell limit and a sell stop touched in one minute: the stop fills (worst case), the limit cancels.
{
  const st = replay(day, [buy(0), sell(1, "limit", 10.55), sell(1, "stop", 9.8)], 5, 1000);
  const out = st.fills.find((f) => f.side === "sell");
  assert.equal(out?.kind, "stop");
  assert.equal(out?.price, 9.8);
  assert.equal(st.open.length, 0);
  assert.ok(out?.reason);
}
// A gap through a stop fills at the open (worse than the stop).
{
  const st = replay(day, [buy(0), sell(3, "stop", 9.5)], 5, 1000);
  assert.equal(st.fills[1].price, 9.0);
}
// No sell set: still holding; finish sells at the close.
{
  const st = replay(day, [buy(0)], 5, 1000);
  assert.equal(st.shares.TQQQ, 100);
  assert.ok(st.trades[0].open);
  const end = finish(day, [buy(0)], 1000);
  assert.equal(end.state.equity, 920);
  assert.equal(end.pl, -80);
}
// Rewind: the state at an earlier cursor ignores later fills.
{
  const acts = [buy(0), sell(0, "stop", 9.8)];
  assert.equal(replay(day, acts, 2, 1000).shares.TQQQ, 100);
  assert.equal(replay(day, acts, 3, 1000).shares.TQQQ, 0);
}
// Cancel removes a working order.
{
  const acts: Action[] = [buy(0), sell(0, "stop", 9.8, "x"), { at: 1, type: "cancel", id: "x" }];
  assert.equal(replay(day, acts, 5, 1000).shares.TQQQ, 100);
}
// Buy stop fills on the breakout; holding both symbols at once works.
{
  const acts: Action[] = [buy(0, 1, "stop", 10.3), { at: 0, type: "place", order: { id: "q", sym: "SQQQ", side: "buy", kind: "market", fraction: 0.5 } }];
  const st = replay(day, acts, 5, 1000);
  assert.ok(st.shares.SQQQ > 0);
  assert.ok(st.shares.TQQQ > 0);
  assert.equal(st.fills.find((f) => f.sym === "TQQQ")?.price, 10.3);
}
// Bought in a minute: a sell limit can't fill in that same minute, a stop can.
{
  const st = replay(day, [buy(2, 1, "limit", 10.5), sell(2, "limit", 10.58)], 3, 1000);
  assert.equal(st.shares.TQQQ > 0, true);
}
// 5-minute candles from revealed minutes only.
{
  const c = candles(day.tqqq.map(([o, h, l, c]) => ({ o, h, l, c })), 3, 5);
  assert.equal(c.length, 1);
  assert.equal(c[0].c, 9.6);
  assert.equal(c[0].h, 10.6);
}
// Sell SQQQ when TQQQ falls to 9.8 (set on the TQQQ chart while holding SQQQ).
{
  const acts: Action[] = [
    { at: 0, type: "place", order: { id: "q", sym: "SQQQ", side: "buy", kind: "market", fraction: 1 } },
    { at: 0, type: "place", order: { id: "x", sym: "SQQQ", side: "sell", kind: "stop", price: 9.8, trigger: "TQQQ" } },
  ];
  const st = replay(day, acts, 5, 1000);
  const out = st.fills.find((f) => f.side === "sell");
  assert.equal(out?.minute, 2, "fires in the minute TQQQ reaches 9.8");
  assert.equal(st.shares.SQQQ, 0);
  // TQQQ fell 10.4 -> 9.8 (-5.8%) from that minute's open, so SQQQ is about +5.8% from its open, inside its bar.
  const bar = s[2];
  assert.ok(out!.price >= bar[2] && out!.price <= bar[1]);
  assert.ok(out!.price > bar[0]);
}
// A line drawn on one chart shows mirrored on the other: +2% on TQQQ is about −2% on SQQQ, and back again.
{
  const q = mirrorPrice(day, "TQQQ", 60, 10.1 * 1.02); // minute 1: TQQQ opens 10.1, SQQQ 9.9
  assert.ok(Math.abs(q - 9.9 * 0.98) < 1e-9);
  assert.ok(Math.abs(mirrorPrice(day, "SQQQ", 60, q) - 10.1 * 1.02) < 1e-9);
}
console.log("slide ok");
