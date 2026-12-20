import { actualTrend, callsOpen, setCall } from "./practice-calls";
import assert from "node:assert/strict";
import { drawSession, emptyCycle, freshLeft, uniformIndex } from "./practice-cycle";
import { fastForward, hasExits, runToExit, runToMinute, REVEAL_MIN_MINUTES, holdTqqqValue, liveQuote, minuteLeft, newGame, nextDay, openBatchReview, skipDay, stepMinute, ticksDue, trade, type GameState, restartDay } from "./practice-engine";
import { accountValue, signedShares } from "./practice-trade";
import { clockToMinute, defaultStrategies, exitHit, levels, minuteToClock, parseStrategies, planFor, serializeStrategies, type Strategy } from "./practice-strategy";
import { deleteAllHistory, deleteGame, emptyHistory, type ArchivedGame } from "./practice-history";
import market from "../public/practice-market.json";
import { recordedBars, buildSession, candleInView, chartBars, clock, growToInclude, minuteSeed, secondsLeft, priceWindow, seriesNeedsReset, SESSION_MINUTES, subpath, SUBTICKS, type Timeframe } from "./practice-path";
import { addDayEntry, attemptNumbers, deleteDayEntry, emptyDayLog, parseDayLog } from "./practice-daylog";
import { mergePracticeDays, type PracticeDay, type PracticeMarket } from "./practice-market";
import { fillCostPerShare, SPREAD_PER_SHARE, buyShares, catFee, fillDelayMs, secFee, sellFees, sellShares, slipPerShare, slippedPrice, tafFee } from "./practice-trade";
import { avgDailyReturn, rowFromGame, rowSlippage } from "./practice-history";
import { perSecond } from "./practice-seconds";
import { newGame as newGameForBuys, trade as tradeForBuys } from "./practice-engine";
import * as engineForOrders from "./practice-engine";

const price = 50;

function fresh() {
  return { ...newGame(10, () => 0.2), ticker: "TQQQ" as const };
}

function resetReplaysTheDay() {
  const start = fresh();
  let game = trade(start, "TQQQ", "buy", 0.5, price, "", 0.01, price);
  game = trade(game, "TQQQ", "sell", 1, price - 0.3, "2026-11-18", 0.01, price - 0.3);
  game = { ...game, cursor: 12, tick: 40 };
  assert.ok(game.cash < start.cash && game.batchTrades.length > 0 && game.batchFees > 0);
  const again = restartDay(game);
  assert.equal(again.cash, start.dayStartEquity, "cash is back to where the day started");
  assert.equal(again.positions.TQQQ.shares, 0);
  assert.equal(again.cursor, 0);
  assert.equal(again.tick, 0);
  assert.equal(again.session, game.session, "same session");
  assert.equal(again.fills.length, 0);
  assert.equal(again.batchTrades.length, 0, "today's closed trades are dropped");
  assert.equal(again.batchFees, 0);
  assert.equal(again.batchSlippage, 0);
  // A game saved before Reset existed has no day-start marker; today's trades are still found from today's sells.
  const older = { ...game, dayTradesFrom: undefined };
  assert.equal(restartDay(older).batchTrades.length, 0);
}

function dayLogKeepsEveryAttempt() {
  const base = { date: "2026-11-18", stoppedAt: "9:42:15", startCash: 31000, endEquity: 31050, dollars: 50, pct: 50 / 31000, fees: 0.5, slippage: 3, fills: [], open: [] };
  let log = addDayEntry(emptyDayLog(), { ...base, outcome: "reset" }, new Date(1));
  log = addDayEntry(log, { ...base, outcome: "finished", stoppedAt: "10:00:00" }, new Date(2));
  assert.equal(log.entries.length, 2, "a reset and the replay are two entries");
  assert.deepEqual(log.entries.map((entry) => entry.date), ["2026-11-18", "2026-11-18"]);
  const numbers = attemptNumbers(log.entries);
  assert.deepEqual(log.entries.map((entry) => numbers.get(entry.id)), [1, 2]);
  const back = parseDayLog(JSON.stringify(log));
  assert.equal(back.entries.length, 2);
  assert.equal(parseDayLog("{oops").entries.length, 0);
  assert.equal(deleteDayEntry(back, back.entries[0].id).entries.length, 1);
}

function exactShareHotkeys() {
  let game = trade(fresh(), "TQQQ", "buy", { shares: 100 }, price);
  assert.equal(game.positions.TQQQ.shares, 100, "Shift+B buys exactly the preset");
  assert.equal(game.cash, 31000 - 100 * price);
  game = trade(game, "TQQQ", "sell", { shares: 40 }, price, "2026-11-18");
  assert.equal(game.positions.TQQQ.shares, 60, "Shift+S sells exactly the preset");
  game = trade(game, "TQQQ", "sell", { shares: 100 }, price, "2026-11-18");
  assert.equal(game.positions.TQQQ.shares, 0, "a preset bigger than the position sells what's held");
  const capped = trade(fresh(), "TQQQ", "buy", { shares: 1_000_000 }, price);
  assert.equal(capped.positions.TQQQ.shares, Math.floor(31000 / price), "a preset bigger than cash buys what cash covers");
  assert.ok(capped.cash >= 0);
}

function buyThenSellAll() {
  let game = trade(fresh(), "TQQQ", "buy", 0.25, price);
  const bought = game.positions.TQQQ.shares;
  assert.ok(bought > 0, "buy 25% gets shares");
  assert.ok(game.cash < 31000, "cash was spent");
  game = trade(game, "TQQQ", "sell", 1, price);
  assert.equal(game.positions.TQQQ.shares, 0, "sell 100% closes every share");
  assert.equal(game.positions.SQQQ.shares, 0);
  // Every fill remembers where TQQQ was on the chart, so a SQQQ entry line can be drawn at that spot.
  const sqqq = trade(fresh(), "SQQQ", "buy", 0.5, 40.12, "", 0.01, 65.99);
  assert.equal(sqqq.fills[0].tqqqAt, 65.99);
  assert.equal(sqqq.fills[0].ticker, "SQQQ");
}

function partialSellsThenAll() {
  // Percent sells are of the whole account's worth, capped at what's held: half in, a 10% sell is a fifth of it.
  let game = trade(fresh(), "TQQQ", "buy", 0.5, price);
  const start = game.positions.TQQQ.shares;
  assert.ok(start >= 4, "buy 50% is large enough to split");
  const worth = (g: typeof game) => g.cash + g.positions.TQQQ.shares * price;
  const first = sellShares(start, price, 0.1, "", worth(game)).shares;
  assert.equal(first, Math.round((worth(game) * 0.1) / price));
  game = trade(game, "TQQQ", "sell", 0.1, price);
  assert.equal(game.positions.TQQQ.shares, start - first);
  const mid = game.positions.TQQQ.shares;
  const second = sellShares(mid, price, 0.1, "", worth(game)).shares;
  game = trade(game, "TQQQ", "sell", 0.1, price);
  assert.equal(game.positions.TQQQ.shares, mid - second);
  assert.ok(game.positions.TQQQ.shares > 0, "two 10% sells leave a position");
  game = trade(game, "TQQQ", "sell", 1, price);
  assert.equal(game.positions.TQQQ.shares, 0, "final 100% sell is flat");
}

function sellWithNoCash() {
  let game = trade(fresh(), "TQQQ", "buy", 1, price);
  assert.ok(game.cash < price, "almost no cash left");
  const held = game.positions.TQQQ.shares;
  game = trade({ ...game, cash: 0 }, "TQQQ", "sell", 1, price);
  assert.equal(game.positions.TQQQ.shares, 0, "a zero cash balance does not block the sell");
  assert.ok(game.cash > 0, "proceeds come back");
  assert.equal(sellShares(held, price, 1).shares, held);
  assert.equal(sellShares(3, price, 0.25).shares, 1, "25% of a tiny lot still sells 1 share");
}

function switchTickerThenSell() {
  let game = trade(fresh(), "TQQQ", "buy", 0.25, price);
  const held = game.positions.TQQQ.shares;
  const cursor = game.cursor;
  const tick = game.tick;
  game = { ...game, ticker: "SQQQ" };
  game = trade(game, "SQQQ", "buy", 0.25, 20);
  assert.equal(game.positions.TQQQ.shares, held, "SQQQ buy leaves the TQQQ lot alone");
  game = { ...game, ticker: "TQQQ" };
  assert.equal(game.cursor, cursor);
  assert.equal(game.tick, tick);
  game = trade(game, game.ticker, "sell", 1, price);
  assert.equal(game.positions.TQQQ.shares, 0, "sell 100% after switching back");
  assert.ok(game.positions.SQQQ.shares > 0, "the SQQQ lot is still there");
}

function tapeMovesAndMirrors() {
  const tqqq = { t: 0, o: 50, h: 51.2, l: 49.4, c: 50.6 };
  // An inverse bar: TQQQ closes up, so SQQQ closes down from near its high.
  const sqqq = { t: 0, o: 18.65, h: 18.8, l: 17.4, c: 17.9 };
  const up = subpath(tqqq, 11, 1);
  const down = subpath(sqqq, 11, -1);
  assert.equal(up[0], tqqq.o);
  assert.equal(up[up.length - 1], tqqq.c);
  assert.equal(down[0], sqqq.o);
  assert.equal(down[down.length - 1], sqqq.c);
  // Each minute plays out as several quicker moves, but the candle stays real: it tags the real high and low and
  // never leaves them. (In play, SQQQ's path is TQQQ's mirrored: see mirroredPath.)
  for (const [path, bar] of [[up, tqqq], [down, sqqq]] as const) {
    assert.ok(Math.abs(Math.max(...path) - bar.h) < 1e-9, "tags the real high");
    assert.ok(Math.abs(Math.min(...path) - bar.l) < 1e-9, "tags the real low");
  }
  // Calmer than the real tape by request (about half its back and forth), but two-sided: the price turns
  // around inside the minute rather than going one way.
  const steps = up.slice(1).map((value, i) => value - up[i]).filter((step) => step !== 0);
  let turns = 0;
  for (let i = 1; i < steps.length; i += 1) if (steps[i] * steps[i - 1] < 0) turns += 1;
  assert.ok(turns >= 2, `price should still turn around inside a minute (${turns})`);
  const cents = up.map((value) => Math.round(value * 100));
  let changes = 0;
  for (let i = 1; i < cents.length; i += 1) if (cents[i] !== cents[i - 1]) changes += 1;
  assert.ok(changes >= 40, `tape should keep ticking, changed ${changes} times`);
}

function clockAndCatchUp() {
  // Playback runs in real time: a 1x candle lasts 60 real seconds.
  assert.equal(minuteLeft(SUBTICKS * 0.3, 1), "0:42 left in this minute");
  assert.equal(minuteLeft(0, 1), "1:00 left in this minute");
  assert.equal(minuteLeft(0, 5), "0:12 left in this minute");
  assert.equal(secondsLeft(0, 1), "1:00", "chart timer agrees with the header");
  assert.equal(secondsLeft(SUBTICKS * 0.3, 1), "0:42");
  assert.equal(ticksDue(10_000, 1), 80, "1x is 8 evenly spaced ticks a second");
  assert.equal(ticksDue(10_000, 2), 160, "2x is twice 1x");
  assert.equal(ticksDue(0, 1), 0);
  const game = fresh();
  const bars = Array.from({ length: 30 }, (_, index) => ({ t: index * 60, o: 10, h: 11, l: 9, c: 10.5 }));
  const next = fastForward(game, ticksDue(10_000, 1), bars, bars, "2026-11-18", 31000);
  assert.equal(next.cursor, 0);
  assert.equal(next.tick, 80);
  assert.equal(next.phase, "play");
}

function historyDeleteLeavesTheRest() {
  const games: ArchivedGame[] = [1, 2, 3].map((number) => ({
    id: `g${number}`,
    number,
    playedAt: "2026-11-18T15:00:00.000Z",
    endedAt: "2026-11-18T16:00:00.000Z",
    batches: [],
    endingBalance: 31000,
    startBalance: 31000,
  }));
  const history = { ...emptyHistory(), games };
  const left = deleteGame(history, "g2");
  assert.deepEqual(left.games.map((game) => game.id), ["g1", "g3"]);
  assert.equal(deleteAllHistory().games.length, 0);
}

function switchKeepsTheLiveCandle() {
  const book = market as unknown as PracticeMarket;
  const session = buildSession(book.days[4], 99);
  const tqqq = session.TQQQ.slice(0, 30);
  const sqqq = session.SQQQ.slice(0, 30);
  const frames: Timeframe[] = ["1m", "5m", "15m", "30m", "1D"];
  const spots = [
    { cursor: 0, tick: 0 },
    { cursor: 0, tick: 10 },
    { cursor: 6, tick: 3 },
    { cursor: 12, tick: 40 },
    { cursor: 29, tick: 15 },
  ];
  for (const frame of frames) {
    for (const spot of spots) {
      const up = chartBars(tqqq, spot.cursor, spot.tick, 99, 1, frame);
      const down = chartBars(sqqq, spot.cursor, spot.tick, 99, -1, frame);
      for (const [bars, minutes, sign] of [
        [up, tqqq, 1],
        [down, sqqq, -1],
      ] as const) {
        assert.ok(bars.length >= 1, `${frame} ${spot.cursor}:${spot.tick} missing the live candle`);
        for (let i = 1; i < bars.length; i += 1) assert.ok(bars[i].t > bars[i - 1].t, "candle times must increase");
        const last = bars[bars.length - 1];
        const path = subpath(minutes[spot.cursor], minuteSeed(99, spot.cursor), sign, spot.cursor === 0, spot.cursor);
        assert.equal(last.c, path[spot.tick], `${frame} live close`);
        assert.ok(last.h >= Math.max(last.o, last.c) - 1e-9);
        assert.ok(last.l <= Math.min(last.o, last.c) + 1e-9);
        assert.ok([last.o, last.h, last.l, last.c].every((value) => Number.isFinite(value)));
      }
      assert.equal(up[up.length - 1].t, down[down.length - 1].t);
      assert.equal(seriesNeedsReset(`TQQQ-${frame}`, `SQQQ-${frame}`, up, down), true);
    }
  }
  const before = chartBars(tqqq, 0, 10, 99, 1, "1m");
  const after = chartBars(tqqq, 0, 11, 99, 1, "1m");
  assert.equal(seriesNeedsReset("TQQQ-1m", "TQQQ-1m", before, after), false, "the same ticker keeps updating the live candle");
}

/**
 * Every candle's path keeps the real open, high, low and close, and across the recorded days it moves like the real
 * per-second tape (public/practice-seconds): similar color flips, wrong-side wick first, and travel.
 */
function candlesMoveLikeTheRealTape() {
  const book = market as unknown as PracticeMarket;
  let flips = 0;
  let candles = 0;
  let wrongFirst = 0;
  let wrongTried = 0;
  for (const day of book.days.slice(0, 24)) {
    for (let daySeed = 1; daySeed <= 3; daySeed += 1) {
      const session = buildSession(day, daySeed);
      for (let minute = 0; minute < 30; minute += 1) {
        const bar = session.TQQQ[minute];
        const path = subpath(bar, minuteSeed(daySeed, minute), 1, minute === 0, minute);
        const high = Math.max(bar.h, bar.o, bar.c);
        const low = Math.min(bar.l, bar.o, bar.c);
        assert.equal(path.length, SUBTICKS + 1);
        assert.equal(path[0], bar.o, "opens at the real open");
        assert.equal(path[SUBTICKS], bar.c, "closes at the real close");
        assert.ok(Math.abs(Math.max(...path) - high) < 1e-9, "tags the real high");
        assert.ok(Math.abs(Math.min(...path) - low) < 1e-9, "tags the real low");
        if (minute === 0) continue;
        // Sampled once a second, like the recording.
        const secs = Array.from({ length: 61 }, (_, i) => path[i * (SUBTICKS / 60)]);
        let side = 0;
        for (const x of secs.slice(1)) {
          const sign = x > bar.o + 1e-9 ? 1 : x < bar.o - 1e-9 ? -1 : 0;
          if (sign && side && sign !== side) flips += 1;
          if (sign) side = sign;
        }
        candles += 1;
        const up = bar.c > bar.o;
        const room = up ? bar.o - low : high - bar.o;
        if (room > (high - low) * 0.2) {
          wrongTried += 1;
          if (up ? path.indexOf(low) < path.indexOf(high) : path.indexOf(high) < path.indexOf(low)) wrongFirst += 1;
        }
      }
    }
  }
  const flipRate = flips / candles;
  // About half the real tape's back and forth (~1.5 flips a candle, real ~3), as asked: calmer than real, still two-sided.
  assert.ok(flipRate > 1 && flipRate < 2.5, `one to two color flips a candle (${flipRate.toFixed(2)})`);
  const wrongShare = wrongFirst / wrongTried;
  assert.ok(wrongShare > 0.8 && wrongShare < 0.95, `the wrong-side wick usually prints first (${wrongShare.toFixed(2)})`);
}

function scaleStaysOnTheTicker() {
  const book = market as unknown as PracticeMarket;
  const session = buildSession(book.days[4], 99);
  const sqqq = session.SQQQ.slice(0, 30);
  const frames: Timeframe[] = ["1m", "5m", "15m", "30m", "1D"];
  for (const frame of frames) {
    const bars = chartBars(sqqq, 8, 12, 99, -1, frame);
    const last = bars[bars.length - 1];
    const range = priceWindow(bars);
    assert.ok(range, frame);
    const time = { from: -0.5, to: bars.length - 1 + 1.5 };
    assert.equal(candleInView(range, time, last, bars.length - 1), true, `${frame} live candle outside the view`);
    assert.ok(82 > range.to, `${frame} still includes the other ticker at ${range.to}`);
    assert.ok((range.from + range.to) / 2 < last.c * 1.2, `${frame} scale center drifted`);
  }
}

function scaleFramesTheCandleNotThePriorClose() {
  // A 2% gap up: the prior close (78) must not stretch the view around one small 9:30 candle.
  const bar = { o: 80, h: 80.18, l: 79.95, c: 80.1 };
  const range = priceWindow([bar]);
  assert.ok(range);
  assert.ok(range.from > 79.5, `view reaches down to ${range.from}`);
  assert.ok((bar.h - bar.l) / (range.to - range.from) >= 0.5, "candle fills less than half the view");
}

function frameGrowsWhenTheCandleLeavesIt() {
  const view = { from: 80, to: 81 };
  assert.equal(growToInclude(view, { l: 80.2, h: 80.9 }), null, "fits already");
  const up = growToInclude(view, { l: 80.5, h: 81.4 });
  assert.ok(up && up.to > 81.4 && up.from === 80, "breakout up widens the top only");
  const down = growToInclude(view, { l: 79.3, h: 80.4 });
  assert.ok(down && down.from < 79.3 && down.to === 81, "breakdown widens the bottom only");
  const out = growToInclude(view, { l: 83, h: 84 });
  assert.ok(out && candleInView(out, { from: 0, to: 1 }, { l: 83, h: 84, c: 83.5 }, 0), "gap far away still lands in view");
}

function regulatoryFeesOnly() {
  assert.equal(secFee(500), 0);
  assert.equal(secFee(500.01), 0.02);
  assert.equal(secFee(1_000_000), 20.6);
  assert.equal(catFee(1), 0.01);
  assert.equal(catFee(3333), 0.01);
  assert.equal(catFee(3334), 0.02);
  assert.equal(tafFee(50, "2026-09-01"), 0);
  assert.equal(tafFee(51, "2026-09-01"), 0.01);
  assert.equal(tafFee(100, "2026-09-30"), 0.02);
  assert.equal(tafFee(100, "2026-10-01"), 0);
  assert.equal(tafFee(100, "2026-12-31"), 0);
  assert.equal(tafFee(100, "2027-01-01"), 0.02);
  assert.equal(tafFee(100_000, "2026-09-01"), 9.79);
  const bought = buyShares(31_000, 50, 1);
  assert.equal(bought.shares, 620);
  assert.equal(bought.fee, 0);
  assert.equal(bought.cash, 0);
  const paused = "2026-11-18";
  const charged = "2026-09-15";
  assert.equal(sellFees(620, 50, paused), 0.65);
  assert.equal(sellFees(620, 50, charged), 0.78);
  assert.equal(sellShares(10, 40, 1, charged).fee, 0.01);
  let game = trade(fresh(), "TQQQ", "buy", 1, 50, charged);
  assert.equal(game.dayFees, 0);
  game = trade(game, "TQQQ", "sell", 1, 50, charged);
  assert.equal(game.positions.TQQQ.shares, 0);
  assert.equal(game.dayFees, 0.78);
  assert.equal(game.cash, 31_000 - 0.78);
  const held = holdTqqqValue(31_000, 50, 55, paused);
  assert.equal(held, 31_000 - 620 * 50 + 620 * 55 - sellFees(620, 55, paused));
}

function flatBars() {
  return Array.from({ length: 30 }, (_, index) => ({ t: index * 60, o: 50, h: 51, l: 49, c: 50 }));
}

function playDay(game: GameState, date: string) {
  return fastForward(game, (SESSION_MINUTES + 1) * (SUBTICKS + 1), flatBars(), flatBars(), date, 31_000);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return (value ^ (value >>> 14)) >>> 0;
  };
}

function realMinutesAreUsedAsIs() {
  const book = market as unknown as PracticeMarket;
  for (const day of book.days) {
    assert.ok(day.tqqq.length === 390 || day.tqqq.length === 210, `${day.date} runs to the 4:00 close, or 1:00 on a half day (${day.tqqq.length})`);
    assert.equal(day.sqqq.length, day.tqqq.length, `${day.date} has a SQQQ bar for every TQQQ bar`);
    assert.equal(day.vol?.tqqq.length, day.tqqq.length, `${day.date} has volume for every minute`);
    const session = buildSession(day, 1);
    session.TQQQ.forEach((bar, index) => {
      assert.equal(bar.c, day.tqqq[index][3], `${day.date} ${index} TQQQ close is the real close`);
      assert.equal(bar.t, day.start + index * 60);
      assert.equal(bar.o, index === 0 ? day.tqqq[0][0] : session.TQQQ[index - 1].c, "each candle opens at the previous close");
    });
    session.SQQQ.forEach((bar, index) => assert.equal(bar.c, day.sqqq[index][3], `${day.date} ${index} SQQQ close is the real close`));
  }
}

function shuffleUsesEveryDayBeforeRepeating() {
  const book = market as unknown as PracticeMarket;
  const total = book.days.length;
  assert.ok(total >= 20, `the book holds the real 1-minute sessions Yahoo keeps, ${total}`);
  const dates = book.days.map((day) => day.date);
  const history = dates.slice(0, 10);
  let cycle = emptyCycle();
  const next = mulberry32(99);
  const dealt: string[] = [];
  for (let step = 0; step < dates.length - history.length; step += 1) {
    const draw = drawSession(dates, history, cycle, "", next);
    assert.equal(history.includes(draw.date) || dealt.includes(draw.date), false);
    dealt.push(draw.date);
    cycle = draw.cycle;
    assert.equal(freshLeft(dates, history, cycle, draw.date), dates.length - history.length - dealt.length + 1);
  }
  assert.equal(new Set([...history, ...dealt]).size, total);
  const again = drawSession(dates, history, cycle, dealt[dealt.length - 1], next);
  assert.equal(again.cycle.generation, 1);
  assert.notEqual(again.date, dealt[dealt.length - 1]);
  assert.equal(again.cycle.dates.length, 1);
  assert.equal(freshLeft(dates, history, again.cycle, again.date), total);
  const counts = Array.from({ length: 60 }, () => 0);
  const roll = mulberry32(3);
  for (let sample = 0; sample < 12000; sample += 1) counts[uniformIndex(60, roll)] += 1;
  assert.ok(Math.min(...counts) > 120, `shuffle missed an end: ${counts[0]} … ${counts[59]}`);
  const older: PracticeDay[] = [{ date: "2020-01-02", start: 1, tqqq: [], sqqq: [] }];
  const newer: PracticeDay[] = [
    { date: "2020-01-03", start: 2, tqqq: [], sqqq: [] },
    { date: "2020-01-02", start: 9, tqqq: [], sqqq: [] },
  ];
  const merged = mergePracticeDays(older, newer);
  assert.deepEqual(merged.map((day) => [day.date, day.start]), [["2020-01-02", 9], ["2020-01-03", 2]]);
}

function dealtSessionAdvancesTheBatch() {
  const book = market as unknown as PracticeMarket;
  const count = book.days.length;
  let game = newGame(count, () => 0, 1, 3);
  assert.equal(game.session, 3);
  assert.equal(game.batchDaysTotal, 5);
  const seen = [3];
  for (let day = 0; day < 4; day += 1) {
    game = playDay(game, book.days[game.session].date);
    game = nextDay(game, count, 4 + day);
    assert.equal(game.phase, "play");
    assert.equal(game.day, day + 1);
    seen.push(game.session);
  }
  assert.deepEqual(seen, [3, 4, 5, 6, 7]);
  game = playDay(game, book.days[game.session].date);
  const reviewed = openBatchReview(game);
  assert.equal(reviewed.history.batches[0].days.map((day) => day.date).join(), seen.map((index) => book.days[index].date).join());
  const continued = nextDay(game, count, 8);
  assert.equal(continued.phase, "play");
  assert.equal(continued.day, 0);
  assert.equal(continued.session, 8);
  assert.equal(continued.history.batches.length, 1);
  assert.equal(continued.cash, 31_000);
  const label = clock(book.days[0].start);
  assert.match(label, /\d{1,2}:\d{2}/);
  assert.equal(/\d{4}|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun/.test(label), false);
}

function skipUntouchedDayDoesNotScore() {
  const bars = flatBars();
  let game: GameState = { ...fresh(), cursor: 4, tick: 10 };
  const cash = game.cash;
  const day = game.day;
  game = skipDay(game, 10, 4, bars, bars, "2026-09-01", 31_000);
  assert.equal(game.phase, "play");
  assert.equal(game.day, day);
  assert.equal(game.session, 4);
  assert.equal(game.batchDays.length, 0);
  assert.equal(game.cash, cash);
  assert.equal(game.cursor, 0);
}

function skipSellsAndCountsTheDay() {
  const bars = flatBars();
  let game = trade(fresh(), "TQQQ", "buy", 0.25, 50, "2026-09-01");
  assert.ok(game.positions.TQQQ.shares > 0);
  game = skipDay(game, 10, 6, bars, bars, "2026-09-01", 31_000);
  assert.equal(game.positions.TQQQ.shares, 0);
  assert.equal(game.batchDays.length, 1);
  assert.equal(game.batchDays[0].date, "2026-09-01");
  assert.ok(game.batchDays[0].fees > 0);
  assert.equal(game.day, 1);
  assert.equal(game.session, 6);
  assert.equal(game.phase, "play");
}

function skipAfterARoundTripStillCounts() {
  const bars = flatBars();
  let game = trade(fresh(), "TQQQ", "buy", 1, 50, "2026-09-15");
  game = trade(game, "TQQQ", "sell", 1, 50, "2026-09-15");
  assert.equal(game.positions.TQQQ.shares, 0);
  game = skipDay(game, 10, 2, bars, bars, "2026-09-15", 31_000);
  assert.equal(game.batchDays.length, 1);
  assert.equal(game.day, 1);
  assert.equal(game.phase, "play");
}

function skipAfterTheCloseDoesNotDoubleCount() {
  const bars = flatBars();
  let game = playDay(fresh(), "2026-09-01");
  assert.equal(game.phase, "day");
  assert.equal(game.batchDays.length, 1);
  game = skipDay(game, 10, 3, bars, bars, "2026-09-01", 31_000);
  assert.equal(game.batchDays.length, 1);
  assert.equal(game.day, 1);
  assert.equal(game.session, 3);
  assert.equal(game.phase, "play");
}

function realisticFillMath() {
  assert.equal(slipPerShare(0, () => 0), 0.01);
  assert.equal(slipPerShare(4, () => 0.999), 0.02);
  assert.equal(slipPerShare(5, () => 0), 0);
  assert.equal(slipPerShare(14, () => 0.999), 0.01);
  assert.equal(slipPerShare(15, () => 0), 0);
  assert.equal(slipPerShare(29, () => 0.999), 0.01);
  assert.equal(slippedPrice(50, "buy", 0.04), 50.04);
  assert.equal(slippedPrice(50, "sell", 0.04), 49.96);
  assert.equal(fillDelayMs(() => 0), 500);
  assert.equal(fillDelayMs(() => 1), 1200);
  let game = trade(fresh(), "TQQQ", "buy", 0.25, 50.04, "2026-09-01", 0.04);
  assert.equal(game.dayFees, 0);
  assert.equal(game.daySlippage, game.positions.TQQQ.shares * 0.04);
  assert.equal(game.fills[0].side, "buy");
  game = trade(game, "TQQQ", "sell", 1, 49.96, "2026-09-01", 0.04);
  assert.ok(game.dayFees > 0);
  assert.ok(game.daySlippage > game.fills[0].slippage);
  assert.equal(rowSlippage([{ fees: 1, days: [{ slippage: 0.2 }] } as never, { fees: 1 } as never]), null);
  assert.equal(rowSlippage([{ slippage: 0.2 } as never, { slippage: 0.3 } as never]), 0.5);
}

function avgDailyAndTotalReturn() {
  const day = (pct: number) => ({ date: "2026-10-01", dollars: 0, pct, equity: 0, drawdown: 0, fees: 0 });
  const batch = { days: [day(0.01), day(-0.004), day(0.006)], startEquity: 1000, endEquity: 1012 } as never;
  assert.ok(Math.abs((avgDailyReturn([batch]) ?? 0) - 0.004) < 1e-12);
  assert.equal(avgDailyReturn([]), null);
  const row = rowFromGame({ id: "g", number: 1, playedAt: "", endedAt: "", batches: [batch], endingBalance: 1012, startBalance: 1000 } as never);
  assert.ok(Math.abs(row.returnPct - 0.012) < 1e-12);
  assert.ok(Math.abs((row.avgDaily ?? 0) - 0.004) < 1e-12);
}

function recordedTapeReplaysRealSeconds() {
  const start = 1_000_000;
  const at = (second: number, ms = 0) => new Date((start + second) * 1000 + ms).toISOString();
  // Odd lots (I), out-of-sequence (Z) and off-exchange TRF reports (D) are left out; each second is the median of the rest.
  const seconds = perSecond(
    [
      { t: at(0, 100), p: 10.01, s: 100, c: ["@"], x: "Q" },
      { t: at(0, 500), p: 10.02, s: 100, c: ["@"], x: "P" },
      { t: at(0, 900), p: 10.03, s: 100, c: ["@"], x: "Z" },
      { t: at(0, 950), p: 9.5, s: 100, c: ["@"], x: "D" },
      { t: at(1, 10), p: 99, s: 5, c: ["@", "I"], x: "Q" },
      { t: at(2, 10), p: 1, s: 100, c: ["Z"], x: "Q" },
      { t: at(3, 500), p: 10.04, s: 300, x: "Q" },
    ],
    start,
    10,
  );
  assert.equal(seconds.length, 1800);
  assert.deepEqual(seconds.slice(0, 5), [10.02, 10.02, 10.02, 10.04, 10.04]);

  const tqqq = Array.from({ length: 1800 }, (_, i) => 50 + Math.sin(i / 7) * 0.2 + i * 0.001);
  const sqqq = tqqq.map((price) => 100 - price);
  const bars = recordedBars(tqqq, 50, start);
  assert.equal(bars.length, 30);
  assert.equal(bars[0].o, 50);
  assert.equal(bars[1].o, bars[0].c, "each candle opens at the previous close");
  assert.equal(bars[29].c, tqqq[1799]);
  const path = subpath(bars[3], 1, 1);
  assert.equal(path.length, SUBTICKS + 1);
  assert.equal(path[0], bars[3].o);
  assert.equal(path[SUBTICKS], bars[3].c);
  assert.equal(path[SUBTICKS / 2], tqqq[3 * 60 + 29], "halfway through the minute shows the price as of 30 seconds in");
  assert.equal(Math.max(...path), bars[3].h);
  assert.equal(Math.min(...path), bars[3].l);

}

function everyFillPaysTheSpread() {
  assert.equal(SPREAD_PER_SHARE, 0.01);
  assert.equal(fillCostPerShare(10, false), 0.01, "spread even with Realistic fills off");
  assert.equal(fillCostPerShare(10, true, () => 0), 0.01, "after the open, slippage can be 0, the spread stays");
  assert.equal(fillCostPerShare(10, true, () => 0.9), 0.02);
  assert.equal(fillCostPerShare(0, true, () => 0.9), 0.03, "opening minutes: 1¢ spread + 2¢ slippage");
  assert.equal(slippedPrice(50, "buy", fillCostPerShare(10, false)), 50.01);
  assert.equal(slippedPrice(50, "sell", fillCostPerShare(10, false)), 49.99);
}

function strategiesFile() {
  const defaults = defaultStrategies();
  assert.equal(defaults[0].id, "manual");
  assert.equal(planFor(defaults[0]), undefined, "Manual has no exits");
  const bracket = planFor(defaults[1]);
  assert.deepEqual([bracket?.stop, bracket?.target, bracket?.atMinute], [0.46, 0.54, undefined]);
  const timed = planFor(defaults[2]);
  assert.deepEqual([timed?.stop, timed?.target, timed?.atMinute], [0.2, undefined, SESSION_MINUTES - 5]);
  assert.equal(minuteToClock(25), "9:55 AM");
  assert.equal(minuteToClock(SESSION_MINUTES - 5), "3:55 PM");
  assert.equal(clockToMinute("9:55"), 25);
  assert.equal(clockToMinute("9:30"), null, "9:30 is the open");
  assert.equal(clockToMinute("10:00"), 30);
  assert.equal(clockToMinute("3:55"), SESSION_MINUTES - 5, "an afternoon hour needs no PM");
  assert.equal(clockToMinute("3:55 pm"), SESSION_MINUTES - 5);
  assert.equal(clockToMinute("15:55"), SESSION_MINUTES - 5);
  assert.equal(clockToMinute("12:00"), 150, "noon");
  assert.equal(clockToMinute("4:00 PM"), null, "the close is where the game ends");
  assert.equal(clockToMinute("9:29"), null, "before the open");
  assert.equal(clockToMinute("nope"), null);
  assert.deepEqual(levels(bracket!, 50), { stop: 49.54, target: 50.54 });
  const mine: Strategy[] = [...defaults, { id: "mine", name: "Quick scalp", stopCents: 12.5, targetCents: 20 }];
  const back = parseStrategies(serializeStrategies(mine));
  assert.equal(back.length, 4);
  assert.deepEqual(back[3], { id: "mine", name: "Quick scalp", stopCents: 12.5, targetCents: 20 });
  assert.equal(parseStrategies("[]").length, 1, "deleting every custom strategy leaves only Manual");
  assert.equal(parseStrategies(null).length, defaults.length, "nothing saved gives the starter set");
  assert.equal(parseStrategies("{oops").length, defaults.length);
  const dirty = parseStrategies(JSON.stringify([{ id: "x", name: "  ", stopCents: 5 }, { id: "y", name: "Bad nums", stopCents: -3, targetCents: "abc", exitMinute: 999 }]));
  assert.deepEqual(dirty.map((item) => item.name), ["Manual", "Bad nums"]);
  assert.equal(planFor(dirty[1]), undefined, "invalid numbers are dropped, leaving no rules");
}

function exitRules() {
  const plan = { name: "t", stop: 0.46, target: 0.54, atMinute: 25 };
  assert.equal(exitHit(plan, 50, 49.6, 3), null);
  assert.deepEqual(exitHit(plan, 50, 49.54, 3), { reason: "stop", fill: 49.54 });
  assert.deepEqual(exitHit(plan, 50, 49.4, 3), { reason: "stop", fill: 49.4 }, "a stop that gaps through fills at the lower print");
  assert.deepEqual(exitHit(plan, 50, 50.6, 3), { reason: "target", fill: 50.54 }, "a target is a limit and fills at its own price");
  assert.deepEqual(exitHit(plan, 50, 50, 25), { reason: "time", fill: 50 });
  assert.equal(exitHit({ name: "m" }, 50, 10, 29), null, "no rules never exits");
}

function strategyExitsRunInTheGame() {
  const book = market as PracticeMarket;
  const session = buildSession(book.days[4], 99);
  const tqqq = session.TQQQ.slice(0, SESSION_MINUTES);
  const sqqq = session.SQQQ.slice(0, SESSION_MINUTES);
  const date = book.days[4].date;
  const base = { ...newGame(10, () => 0.2), ticker: "TQQQ" as const };
  const quote = liveQuote(base, tqqq, sqqq).TQQQ;
  const play = (state: GameState, ticks: number, slip?: (minute: number) => number) => fastForward(state, ticks, tqqq, sqqq, date, 31_000, slip);
  const all = (SESSION_MINUTES + 1) * (SUBTICKS + 1);
  const early = 6 * (SUBTICKS + 1);

  // Bought on a tight bracket, the price trades through one side long before 10:00.
  const bracket = { name: "Tight", stop: 0.01, target: 0.01 };
  let bought = trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: bracket });
  assert.ok(hasExits(bought));
  assert.equal(bought.fills[0].strategy, "Tight");
  let after = play(bought, 2 * SUBTICKS);
  const exit = after.fills.find((fill) => fill.side === "sell");
  assert.ok(exit, "the bracket sold");
  assert.ok(exit.reason === "stop" || exit.reason === "target");
  assert.equal(after.positions.TQQQ.shares, 0);
  assert.equal(after.exits?.TQQQ, undefined, "the plan goes with the shares");
  assert.ok(after.cursor <= 2, "it sold in the first couple of minutes, not at the close");
  if (exit.reason === "target") assert.equal(Number(exit.price.toFixed(4)), Number((bought.positions.TQQQ.avgCost + 0.01).toFixed(4)));

  // A stop sold with realistic slippage fills lower than a clean one; a target never pays it.
  const stopOnly = { name: "Stop", stop: 0.01 };
  const clean = play(trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: stopOnly }), early);
  const slipped = play(trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: stopOnly }), early, () => 0.02);
  const cleanSell = clean.fills.find((fill) => fill.side === "sell" && fill.reason === "stop");
  const slippedSell = slipped.fills.find((fill) => fill.side === "sell" && fill.reason === "stop");
  if (cleanSell && slippedSell) {
    assert.ok(slippedSell.price < cleanSell.price + 1e-9);
    assert.ok(slippedSell.slippage > 0);
  }

  // A clock exit sells at that minute and no sooner.
  const timed = { name: "Timed", atMinute: 3 };
  const held = trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: timed });
  // Each minute is SUBTICKS ticks plus the step that rolls onto the next candle.
  const before = play(held, 3 * (SUBTICKS + 1) - 1);
  assert.equal(before.positions.TQQQ.shares > 0, true, "still holding just before 9:33");
  const out = play(held, 3 * (SUBTICKS + 1));
  const timeSell = out.fills.find((fill) => fill.side === "sell");
  assert.equal(timeSell?.reason, "time");
  assert.equal(timeSell?.minute, 3);

  // Stepping a whole minute at a time must not jump over a stop or target.
  let tickwise = trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: bracket });
  let stepwise = tickwise;
  tickwise = play(tickwise, early);
  for (let step = 0; step < 6 && stepwise.phase === "play"; step += 1) stepwise = stepMinute(stepwise, tqqq, sqqq, date, 31_000);
  const a = tickwise.fills.find((fill) => fill.side === "sell");
  const b = stepwise.fills.find((fill) => fill.side === "sell");
  assert.equal(b?.reason, a?.reason, "Step and Play exit for the same reason");
  assert.equal(b?.price, a?.price, "and at the same price");
  assert.equal(b?.minute, a?.minute, "and in the same minute");

  // Manual never sells on its own; the end of the day still closes it, with no reason attached.
  const manual = play(trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote), all);
  assert.equal(manual.phase, "day");
  const manualSell = manual.fills.find((fill) => fill.side === "sell");
  assert.equal(manualSell?.reason, undefined);

  // Buying again under Manual drops the earlier plan; buying under a plan replaces it.
  let swapped = trade(bought, "TQQQ", "buy", 0.5, quote, date, 0, quote);
  assert.equal(swapped.exits?.TQQQ, undefined);
  swapped = trade(bought, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: { name: "Other", stop: 0.3 } });
  assert.equal(swapped.exits?.TQQQ?.name, "Other");

  // A manual sell of everything clears the plan too, and a partial sell keeps it.
  assert.equal(trade(bought, "TQQQ", "sell", { shares: 1 }, quote).exits?.TQQQ?.name, "Tight", "selling some shares keeps the plan");
  assert.equal(trade(bought, "TQQQ", "sell", 1, quote).exits?.TQQQ, undefined);

  // "Fast-forward after entry": play on until the stop is hit, then pause right there (not at the exit time).
  const rush = { name: "Rush", stop: 0.01, atMinute: 6, jump: true };
  const rushed = runToExit(trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: rush }), tqqq, sqqq, date, 31_000);
  assert.equal(rushed.positions.TQQQ.shares, 0, "the position is closed");
  assert.equal(rushed.playing, false);
  assert.equal(rushed.phase, "play", "the day is not over; it paused where it was stopped out");
  const sells = rushed.fills.filter((fill) => fill.side === "sell");
  assert.equal(sells.length, 1);
  assert.equal(sells[0].reason, "stop");
  assert.ok(rushed.cursor < 6, "it did not keep running on to the exit time after the stop");
  assert.equal(rushed.cursor, sells[0].minute, "the chart is where the stop filled");
  // Never stopped: it runs to the clock exit, sells there, and pauses.
  const jumpTimed = runToExit(trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: { name: "Timed", atMinute: 6, jump: true } }), tqqq, sqqq, date, 31_000);
  assert.equal(jumpTimed.cursor >= 6, true);
  assert.equal(jumpTimed.positions.TQQQ.shares, 0);
  assert.equal(jumpTimed.fills.filter((fill) => fill.side === "sell")[0].reason, "time");
  assert.equal(jumpTimed.phase, "play");
  // With no clock exit and nothing hit, it runs to the end of the day.
  const toClose = runToExit(trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: { name: "Rest of day", target: 1000, jump: true } }), tqqq, sqqq, date, 31_000);
  assert.equal(toClose.phase, "day");
  // Without the flag nothing jumps.
  const stays = runToExit(trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan: { name: "Plain", stop: 0.01 } }), tqqq, sqqq, date, 31_000);
  assert.equal(stays.cursor, 0);

  // A chart order carries its strategy: when the buy fills, the exits go on the position.
  const working = { ticker: "TQQQ" as const, side: "buy" as const, kind: "limit" as const, trigger: quote + 1, when: "below" as const, slip: 0, marketable: true, queue: 0.5, plan: { name: "Chart", stop: 0.2, target: 0.3 } };
  const filled = fastForward({ ...base, order: working }, 2, tqqq, sqqq, date, 31_000);
  assert.equal(filled.order, undefined, "the order filled");
  assert.equal(filled.positions.TQQQ.shares > 0, true);
  assert.equal(filled.exits?.TQQQ?.name, "Chart", "and the strategy rode with it");
  assert.equal(filled.fills[0].strategy, "Chart");
  // Games saved before strategies have no exits at all and play on as before.
  const old = { ...bought, exits: undefined };
  assert.equal(hasExits(old), false);
  assert.equal(restartDay(bought).exits?.TQQQ, undefined, "Reset day clears plans with the positions");
}

function shortSelling() {
  const date = "2026-12-01";
  const start = fresh();
  const fee = sellFees(620, 50, date);
  // Selling with no shares opens a short, sized like a buy: all-in is the whole account.
  let game = trade(start, "TQQQ", "sell", 1, 50, date, 0, 50);
  assert.equal(game.positions.TQQQ.short, true);
  assert.equal(game.positions.TQQQ.shares, 620);
  assert.equal(game.fills[0].side, "sell");
  assert.equal(game.fills[0].short, true);
  assert.equal(game.dayFees, fee, "a short sale pays the regulatory fees any sale pays");
  assert.equal(signedShares(game.positions.TQQQ), -620);
  const worth = (price: number, g = game) => accountValue(g.cash, g.positions.TQQQ, g.positions.SQQQ, price, 0);
  assert.ok(Math.abs(worth(50) - (31_000 - fee)) < 1e-6, "right after the sale the account is worth what it was, less the fee");
  assert.ok(Math.abs(worth(49) - (31_000 - fee + 620)) < 1e-6, "a fall of a dollar makes 620 dollars");
  assert.ok(Math.abs(worth(51) - (31_000 - fee - 620)) < 1e-6, "a rise of a dollar loses 620 dollars");
  // Already all-in: no room for more.
  assert.equal(trade(game, "TQQQ", "sell", 1, 50, date, 0, 50), game);
  // Buy back part: still short, one closed trade, gain is sold minus bought back, less the fee on those shares.
  const half = trade(game, "TQQQ", "buy", { shares: 20 }, 49, date, 0, 49);
  assert.equal(half.positions.TQQQ.shares, 600);
  assert.equal(half.positions.TQQQ.short, true);
  assert.equal(half.batchTrades.length, 1);
  assert.equal(half.batchTrades[0].short, true);
  assert.ok(Math.abs(half.batchTrades[0].pnl - (20 - fee * (20 / 620))) < 1e-9);
  assert.equal(half.fills[1].short, true);
  // Buying more than is owed closes the short and stops: no flip to long.
  const flat = trade(game, "TQQQ", "buy", { shares: 10_000 }, 49, date, 0, 49);
  assert.equal(flat.positions.TQQQ.shares, 0);
  assert.equal(flat.positions.TQQQ.short, undefined);
  assert.ok(Math.abs(flat.cash - (31_000 + 620 - fee)) < 1e-6, "all the cash back, plus the 620 made, less the fee");
  assert.equal(flat.batchTrades.length, 1);
  assert.ok(Math.abs(flat.batchTrades[0].pnl - (620 - fee)) < 1e-9);
  // A percent buy covers a share of the short, and 100% covers it all.
  assert.equal(trade(game, "TQQQ", "buy", 1, 49, date, 0, 49).positions.TQQQ.shares, 0);
  assert.equal(trade(game, "TQQQ", "buy", 0.5, 50, date, 0, 50).positions.TQQQ.shares, 620 - 310);
  // Only TQQQ can be shorted.
  assert.equal(trade(start, "SQQQ", "sell", 1, 50, date), start);
  // Percent sizes are of the account: a 50% short is half of it.
  assert.equal(trade(start, "TQQQ", "sell", 0.5, 50, date, 0, 50).positions.TQQQ.shares, 310);
  // A long position still sells as before; selling more than is held closes it and does not go short.
  const long = trade(start, "TQQQ", "buy", { shares: 100 }, 50, date, 0, 50);
  const sold = trade(long, "TQQQ", "sell", { shares: 500 }, 50, date, 0, 50);
  assert.equal(sold.positions.TQQQ.shares, 0);
  assert.equal(sold.positions.TQQQ.short, undefined);

  // The end of the day buys a short back at the closing price.
  const closed = playDay(game, date);
  assert.equal(closed.phase, "day");
  assert.equal(closed.positions.TQQQ.shares, 0);
  assert.ok(Math.abs(closed.cash - (31_000 - fee)) < 1e-6, "flat prices: the account lost only the fee");
}

function shortExits() {
  const plan = { name: "t", stop: 0.46, target: 0.54, atMinute: 25 };
  assert.deepEqual(levels(plan, 50, true), { stop: 50.46, target: 49.46 }, "for a short the stop is above and the target below");
  assert.equal(exitHit(plan, 50, 50.2, 3, true), null);
  assert.deepEqual(exitHit(plan, 50, 50.46, 3, true), { reason: "stop", fill: 50.46 });
  assert.deepEqual(exitHit(plan, 50, 50.7, 3, true), { reason: "stop", fill: 50.7 }, "a stop that gaps through fills at the higher print");
  assert.deepEqual(exitHit(plan, 50, 49.3, 3, true), { reason: "target", fill: 49.46 }, "a target is a limit at its own price");
  assert.deepEqual(exitHit(plan, 50, 50, 25, true), { reason: "time", fill: 50 });

  const book = market as PracticeMarket;
  const session = buildSession(book.days[4], 99);
  const tqqq = session.TQQQ.slice(0, SESSION_MINUTES);
  const sqqq = session.SQQQ.slice(0, SESSION_MINUTES);
  const date = book.days[4].date;
  const base = { ...newGame(10, () => 0.2), ticker: "TQQQ" as const };
  const quote = liveQuote(base, tqqq, sqqq).TQQQ;
  // Shorted with a tight bracket, the price trades through one side and the short is bought back.
  const short = trade(base, "TQQQ", "sell", 0.5, quote, date, 0, quote, { plan: { name: "Tight", stop: 0.01, target: 0.01 } });
  assert.equal(short.positions.TQQQ.short, true);
  assert.equal(short.fills[0].strategy, "Tight", "a short opened under a strategy carries it");
  assert.ok(hasExits(short));
  const out = fastForward(short, 6 * (SUBTICKS + 1), tqqq, sqqq, date, 31_000, () => 0.01);
  const cover = out.fills.find((fill) => fill.side === "buy");
  assert.ok(cover, "the bracket bought the short back");
  assert.equal(cover.short, true);
  assert.ok(cover.reason === "stop" || cover.reason === "target");
  assert.equal(out.positions.TQQQ.shares, 0);
  assert.equal(out.exits?.TQQQ, undefined);
  if (cover.reason === "target") assert.ok(cover.price < short.positions.TQQQ.avgCost);
  if (cover.reason === "stop") assert.ok(cover.price > short.positions.TQQQ.avgCost, "the stop bought it back higher, and paid the cost of a market order");
  // Fast-forward after entry works for a short too.
  const rushed = runToExit(trade(base, "TQQQ", "sell", 0.5, quote, date, 0, quote, { plan: { name: "Rush", stop: 0.01, atMinute: 6, jump: true } }), tqqq, sqqq, date, 31_000);
  assert.equal(rushed.positions.TQQQ.shares, 0);
  assert.ok(rushed.cursor < 6, "it paused where the short was stopped out");
}

regulatoryFeesOnly();
realMinutesAreUsedAsIs();
shuffleUsesEveryDayBeforeRepeating();
dealtSessionAdvancesTheBatch();
buyThenSellAll();
exactShareHotkeys();
candlesMoveLikeTheRealTape();
dayLogKeepsEveryAttempt();
resetReplaysTheDay();
partialSellsThenAll();
sellWithNoCash();
switchTickerThenSell();
tapeMovesAndMirrors();
switchKeepsTheLiveCandle();
scaleStaysOnTheTicker();
scaleFramesTheCandleNotThePriorClose();
frameGrowsWhenTheCandleLeavesIt();
clockAndCatchUp();
historyDeleteLeavesTheRest();
avgDailyAndTotalReturn();
everyFillPaysTheSpread();
recordedTapeReplaysRealSeconds();
strategiesFile();
exitRules();
strategyExitsRunInTheGame();
shortSelling();
shortExits();
console.log("practice behavior ok");

// Two 50% buys put the whole account in (50% of the account each time, not 50% of the cash left).
{
  let state = newGameForBuys(1);
  const start = state.cash;
  state = tradeForBuys(state, "TQQQ", "buy", 0.5, 50);
  assert.ok(Math.abs(state.positions.TQQQ.shares * 50 - start / 2) <= 50, "first 50% buy is half the account");
  state = tradeForBuys(state, "TQQQ", "buy", 0.5, 50);
  assert.ok(state.cash < 50, `second 50% buy uses the rest (cash left ${state.cash})`);
  // And two 50% sells take everything back out.
  const all = state.positions.TQQQ.shares;
  state = tradeForBuys(state, "TQQQ", "sell", 0.5, 50);
  assert.ok(Math.abs(state.positions.TQQQ.shares - all / 2) <= 1, `first 50% sell is half the account (${state.positions.TQQQ.shares} of ${all} left)`);
  state = tradeForBuys(state, "TQQQ", "sell", 0.5, 50);
  assert.equal(state.positions.TQQQ.shares, 0, "second 50% sell closes it out");
  // Half in, then Sell 50%: that's the whole position.
  state = tradeForBuys(state, "TQQQ", "buy", 0.5, 50);
  state = tradeForBuys(state, "TQQQ", "sell", 0.5, 50);
  assert.equal(state.positions.TQQQ.shares, 0, "half in, Sell 50% sells it all");
  console.log("buys and sells ok");
}

// Chart orders: a 100% limit or stop waits until TQQQ reaches its price, then fills.
{
  const { stepMinute, orderKind } = engineForOrders;
  const day = (market as unknown as PracticeMarket).days[0] as PracticeDay;
  const paths = buildSession(day, 1);
  const tq = paths.TQQQ.slice(0, SESSION_MINUTES);
  const sq = paths.SQQQ.slice(0, SESSION_MINUTES);
  // Fixed seeds, so the path inside each candle is the same on every run.
  const base = { ...newGameForBuys(1), seeds: [1, 1, 1, 1, 1] };
  // First minute after 9:30 whose low is at least 3 cents below its open: a buy limit there must fill at exactly that price.
  const minute = tq.findIndex((bar, i) => i > 0 && bar.o - bar.l > 0.03);
  assert.ok(minute > 0, "a minute that dips");
  const target = Math.round((tq[minute].l + 0.01) * 100) / 100;
  let state: GameState = { ...base, cursor: minute, tick: 0, order: { ticker: "TQQQ", side: "buy", kind: orderKind("TQQQ", "buy", "below"), trigger: target, when: "below", slip: 0.01 } };
  assert.equal(state.order?.kind, "limit", "buying below the price is a limit");
  state = stepMinute(state, tq, sq, day.date, 0);
  assert.equal(state.order, undefined, "the limit filled during the minute (stepping can't skip it)");
  assert.ok(state.fills.length >= 1, "filled, in one piece or (if the price only touched it first) more");
  for (const fill of state.fills) assert.equal(fill.price, target, "a TQQQ limit fills at its price");
  assert.ok(state.cash < state.fills[0].price, "100%: all the cash went in");
  // A sell stop below the price then sells everything when TQQQ falls to it.
  assert.equal(orderKind("TQQQ", "sell", "below"), "stop");
  assert.equal(orderKind("SQQQ", "buy", "above"), "limit", "SQQQ falls when TQQQ rises, so buying it there is a limit");
  const lowLater = Math.min(...tq.slice(minute + 1, minute + 30).map((bar) => bar.l));
  state = { ...state, order: { ticker: "TQQQ", side: "sell", kind: "stop", trigger: Math.round((lowLater + 0.02) * 100) / 100, when: "below", slip: 0.01 } };
  for (let i = 0; i < 30 && state.order; i += 1) state = stepMinute(state, tq, sq, day.date, 0);
  assert.equal(state.order, undefined, "the stop triggered");
  assert.equal(state.positions.TQQQ.shares, 0, "100% sold");
  // An order that never gets hit stays working, and Reset clears it.
  const far = { ...base, cursor: 1, tick: 0, order: { ticker: "TQQQ" as const, side: "buy" as const, kind: "limit" as const, trigger: 0.5, when: "below" as const, slip: 0 } };
  const later = stepMinute(far, tq, sq, day.date, 0);
  assert.ok(later.order, "still working when the price never gets there");
  assert.equal(restartDay(later).order, undefined, "Reset clears a working order");
  // A sell limit whose price the market is already above fills right away, at the better market price, with no slippage.
  const bought = tradeForBuys({ ...base, cursor: 1, tick: 0 }, "TQQQ", "buy", 1, tq[1].o);
  const passed = { ...bought, order: { ticker: "TQQQ" as const, side: "sell" as const, kind: "limit" as const, trigger: 1, when: "above" as const, slip: 0.02, marketable: true } };
  const sold = engineForOrders.tickForward(passed, tq, sq, day.date, 0);
  assert.equal(sold.order, undefined, "filled at once");
  const sale = sold.fills[sold.fills.length - 1];
  assert.ok(sale.price > 1, "at the market price, not the far-off limit");
  assert.equal(sale.slippage, 0, "limit orders pay no slippage");
  // A buy limit the price only touches (its exact low) and then leaves: the place in line decides.
  const touchMinute = tq.findIndex((bar, i) => i > 2 && bar.o - bar.l > 0.05 && bar.c - bar.l > 0.03);
  assert.ok(touchMinute > 0, "a minute that dips and comes back");
  const exactLow = tq[touchMinute].l;
  const touchOnly = (queue: number) => {
    let s2: GameState = { ...base, cursor: touchMinute, tick: 0, order: { ticker: "TQQQ", side: "buy", kind: "limit", trigger: exactLow, when: "below", slip: 0, queue } };
    s2 = stepMinute(s2, tq, sq, day.date, 0);
    return s2;
  };
  const none = touchOnly(0.1);
  assert.equal(none.fills.length, 0, "back of the line: a touch doesn't fill");
  assert.ok(none.order, "and the order keeps working");
  const partial = touchOnly(0.5);
  assert.equal(partial.fills.length, 1, "middle of the line: part fills");
  assert.ok(partial.order && (partial.order.filled ?? 0) > 0, "the rest keeps working");
  assert.equal(partial.fills[0].price, exactLow, "at the limit");
  assert.ok(partial.cash > partial.fills[0].price * 10, "not all the cash went in");
  const full = touchOnly(0.9);
  assert.equal(full.order, undefined, "front of the line: all of it fills");
  assert.ok(full.cash < exactLow, "100% in");
  console.log("chart orders ok");
}


function dayCalls() {
  const bar = (o: number, h: number, l: number, c: number) => ({ t: 0, o, h, l, c });
  assert.equal(actualTrend([bar(100, 101, 99, 100), bar(100, 112, 99, 110)]), "Trend up");
  assert.equal(actualTrend([bar(100, 101, 88, 90)]), "Trend down");
  assert.equal(actualTrend([bar(100, 110, 90, 101)]), "Chop");
  assert.equal(actualTrend([bar(100, 110, 90, 106)]), "Mixed");
  assert.equal(actualTrend([]), null);
  // The difficulty and trend calls are open until 10:00 AM, or until the first move when the day starts later.
  assert.equal(callsOpen(29, true), true);
  assert.equal(callsOpen(30, true), false);
  assert.equal(callsOpen(120, false), true);
  let calls = setCall(undefined, "difficulty", "Hard", true);
  calls = setCall(calls, "trend", "Chop", true);
  assert.deepEqual(calls, { difficulty: "Hard", trend: "Chop" });
  // Locked: the call stays as it was. The mode and the end-of-day rating can still change.
  assert.deepEqual(setCall(calls, "difficulty", "Easy", false), calls);
  assert.deepEqual(setCall(calls, "mode", "Fluid", false), { difficulty: "Hard", trend: "Chop", mode: "Fluid" });
  assert.equal(setCall(calls, "trend", "Chop", true)?.trend, undefined, "pressing it again clears it");
  assert.equal(setCall({ mode: "Fluid" }, "mode", "Fluid", false), undefined);
  // A restart or a new day starts without calls.
  const g = newGame(10, () => 0.2);
  assert.equal(restartDay({ ...g, calls: { mode: "Fluid" } }).calls, undefined);
  console.log("calls ok");
}
dayCalls();

function revealSlider() {
  const book = market as PracticeMarket;
  const session = buildSession(book.days[4], 99);
  const tqqq = session.TQQQ.slice(0, SESSION_MINUTES);
  const sqqq = session.SQQQ.slice(0, SESSION_MINUTES);
  const date = book.days[4].date;
  const base = { ...newGame(10, () => 0.2), ticker: "TQQQ" as const };
  const quote = liveQuote(base, tqqq, sqqq).TQQQ;
  // A wide stop and a late exit: a long way to run, so the slider is used. Sliding stops at the minute asked for, with the position still on.
  const plan = { name: "Wide", stop: 50, atMinute: SESSION_MINUTES - 5, jump: true };
  const held = trade(base, "TQQQ", "buy", 0.5, quote, date, 0, quote, { plan });
  const full = runToExit(held, tqqq, sqqq, date, 31_000);
  assert.ok(full.cursor - held.cursor > REVEAL_MIN_MINUTES, "this one runs more than 20 five-minute candles");
  const partway = runToMinute(held, tqqq, sqqq, date, 31_000, 10);
  assert.equal(partway.cursor, 10);
  assert.equal(partway.playing, false);
  assert.equal(partway.positions.TQQQ.shares > 0, true, "still in the trade at minute 10");
  assert.equal(partway.fills.length, 1);
  // Sliding on from there reaches the same end as running straight through.
  const rest = runToExit(partway, tqqq, sqqq, date, 31_000);
  assert.equal(rest.cursor, full.cursor);
  assert.equal(rest.cash, full.cash);
  console.log("reveal ok");
}
revealSlider();
