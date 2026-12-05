"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadSeconds, type SessionSeconds } from "@/lib/practice-seconds";
import {
  badgeGood,
  badgePoints,
  badgeText,
  chopAt,
  clockAt,
  gradeReadyAt,
  gradeTrip,
  RULES,
  TEMPO_HISTORY_KEY,
  type Badge,
  type RoundResult,
  type Tape,
  type Ticker,
  type Trip,
} from "@/lib/tempo";

/**
 * Tempo Drill: a separate game from Practice. Trade a real recorded morning (9:30 on) at full size and get graded
 * after every trade on waiting for the moment, riding what works and cutting what doesn't, plus points for sitting
 * out the chop. Its settings and history are its own.
 */

const BALANCE = 30000;
const SPREAD = 0.01;
const SETTINGS_KEY = "snc-tempo-settings:v1";
type Settings = { minutes: 15 | 30; speed: number; limit: number; stopAtGoal: boolean };
const DEFAULTS: Settings = { minutes: 15, speed: 1, limit: 0, stopAtGoal: true };
type Graded = { trip: Trip; badges: Badge[]; points: number };
/** One ticker's open position, built from its buys since it was last flat (adds and partial sells allowed). */
type Pos = { shares: number; cost: number; inAt: number; bought: number; boughtValue: number; sold: number; soldValue: number; max: number };
type Round = {
  t: number;
  playing: boolean;
  done: boolean;
  cash: number;
  pos: Record<Ticker, Pos | null>;
  trips: Trip[];
  graded: Graded[];
  sitSeconds: number;
  ended: string;
};

const freshRound = (): Round => ({ t: 0, playing: false, done: false, cash: BALANCE, pos: { TQQQ: null, SQQQ: null }, trips: [], graded: [], sitSeconds: 0, ended: "" });
const TICKERS: Ticker[] = ["TQQQ", "SQQQ"];
const flat = (r: Round) => !r.pos.TQQQ && !r.pos.SQQQ;
const money = (v: number) => `${v < 0 ? "−" : "+"}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v: number) => `${v < 0 ? "−" : "+"}${Math.abs(v * 100).toFixed(2)}%`;
const prettyDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

function priceAt(series: number[], t: number): number {
  const i = Math.max(0, Math.min(series.length - 2, Math.floor(t)));
  const f = Math.max(0, Math.min(1, t - i));
  return series[i] + (series[i + 1] - series[i]) * f;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Private mode can refuse storage. */
  }
}

/** The score for a finished round, and its summary for the history. */
function summarize(round: Round, date: string, minutes: number): RoundResult {
  const all = round.graded.flatMap((g) => g.badges);
  const count = (kind: Badge["kind"], tag: string) => all.filter((b) => b.kind === kind && b.tag === tag).length;
  const holds = (win: boolean) => {
    const list = round.graded.filter((g) => (g.trip.outPx - g.trip.inPx > 0) === win).map((g) => g.trip.outAt - g.trip.inAt);
    return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
  };
  const sitPoints = Math.floor(round.sitSeconds / 10) * RULES.points.sitPer10s;
  return {
    id: `${Date.now().toString(36)}`,
    date,
    playedAt: new Date().toISOString(),
    minutes,
    score: round.graded.reduce((a, g) => a + g.points, 0) + sitPoints,
    pct: round.cash / BALANCE - 1,
    dollars: round.cash - BALANCE,
    trips: round.trips.length,
    waits: { good: count("wait", "good"), chased: count("wait", "chased") },
    rides: { rode: count("ride", "rode"), left: count("ride", "left"), gave: count("ride", "gave") },
    cuts: { fast: count("cut", "fast"), hoped: count("cut", "hoped") },
    chopEntries: count("chop", "chop-entry"),
    sitPoints,
    winHold: holds(true),
    lossHold: holds(false),
  };
}

/** The one habit that cost the most points this round, in words. */
function biggestCost(r: RoundResult): string {
  const p = RULES.points;
  const costs: [number, string][] = [
    [r.waits.chased * -p.chased, `${r.waits.chased} chase${r.waits.chased === 1 ? "" : "s"}: wait for a pullback before getting in`],
    [r.rides.left * -p.left + r.rides.gave * -p.gave, `${r.rides.left + r.rides.gave} winner${r.rides.left + r.rides.gave === 1 ? "" : "s"} let go too early or held too long: stay in while it keeps going your way`],
    [r.cuts.hoped * -p.hoped, `${r.cuts.hoped} loser${r.cuts.hoped === 1 ? "" : "s"} held too long: cut within ${RULES.cutSeconds} seconds or ${RULES.cutCents}¢`],
    [r.chopEntries * -p.chopEntry, `${r.chopEntries} trade${r.chopEntries === 1 ? "" : "s"} in the chop: sit out when the price stops going anywhere`],
  ];
  const worst = costs.sort((a, b) => b[0] - a[0])[0];
  return worst[0] > 0 ? `Biggest cost: ${worst[1]} (${-worst[0]} points).` : "No habit cost you points this round.";
}

function Chart({ tape, t, minutes, pos, trips }: { tape: Tape; t: number; minutes: number; pos: { ticker: Ticker; inAt: number }[]; trips: Trip[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { w: W, h: H } = size;
  const span = minutes * 60;
  const end = Math.min(span, Math.floor(t));
  const series = tape.TQQQ;
  // The price axis fits what has been played so far (never the future), at least 0.6% of the price tall.
  const seen = series.slice(0, end + 1);
  let lo = Math.min(...seen);
  let hi = Math.max(...seen);
  const min = series[end] * 0.006;
  if (hi - lo < min) {
    const mid = (hi + lo) / 2;
    lo = mid - min / 2;
    hi = mid + min / 2;
  }
  const pad = (hi - lo) * 0.08;
  const L = 6, R = 50, T = 8, B = 22;
  const x = (s: number) => L + (s / span) * (W - L - R);
  const y = (v: number) => T + (1 - (v - (lo - pad)) / (hi - lo + 2 * pad)) * (H - T - B);
  const marks: React.ReactNode[] = [];
  if (W > 0 && H > 0) {
    // Chop, shaded where the last few minutes stayed in a narrow range.
    for (let s = RULES.chopSeconds; s <= end; s += 5) {
      if (chopAt(series, s)) marks.push(<rect key={`c${s}`} x={x(s)} y={T} width={Math.max(1, x(5) - x(0))} height={H - T - B} className="tp-chop" />);
    }
    const step = hi - lo > 0.8 ? 0.2 : hi - lo > 0.3 ? 0.1 : 0.05;
    for (let v = Math.ceil((lo - pad) / step) * step; v <= hi + pad; v += step) {
      marks.push(<line key={`g${v.toFixed(2)}`} x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="tp-grid" />);
      marks.push(<text key={`l${v.toFixed(2)}`} x={W - R + 5} y={y(v) + 4} className="tp-axis">{v.toFixed(2)}</text>);
    }
    for (let m = 0; m <= minutes; m += minutes > 15 ? 5 : W < 520 ? 5 : 1) {
      if (m % 5 === 0) marks.push(<text key={`m${m}`} x={x(m * 60)} y={H - 6} textAnchor={m === 0 ? "start" : m === minutes ? "end" : "middle"} className="tp-axis">{clockAt(m * 60).slice(0, 4)}</text>);
    }
    const cw = Math.max(3, ((W - L - R) / minutes) * 0.68);
    for (let m = 0; m * 60 <= end && m < minutes; m += 1) {
      const a = m * 60;
      const b = Math.min(end, a + 59);
      const seg = series.slice(a, b + 1);
      const o = m === 0 ? seg[0] : series[a - 1];
      const c = seg[seg.length - 1];
      const h = Math.max(o, ...seg);
      const l = Math.min(o, ...seg);
      const cls = c >= o ? "tp-up" : "tp-down";
      marks.push(<line key={`w${m}`} x1={x(a + 30)} x2={x(a + 30)} y1={y(h)} y2={y(l)} className={`${cls} tp-wick`} />);
      marks.push(<rect key={`b${m}`} x={x(a + 30) - cw / 2} y={Math.min(y(o), y(c))} width={cw} height={Math.max(2, Math.abs(y(o) - y(c)))} className={cls} rx={1} />);
    }
    // Finished trades: a short line from entry to exit at TQQQ's price at those moments.
    trips.forEach((trip, i) => {
      const a = priceAt(series, trip.inAt);
      const b = priceAt(series, trip.outAt);
      marks.push(<line key={`t${i}`} x1={x(trip.inAt)} x2={x(trip.outAt)} y1={y(a)} y2={y(b)} className={trip.outPx > trip.inPx ? "tp-win" : "tp-loss"} />);
    });
    for (const open of pos) {
      const level = priceAt(series, open.inAt);
      marks.push(<line key={`entry-${open.ticker}`} x1={x(open.inAt)} x2={x(Math.min(t, span))} y1={y(level)} y2={y(level)} className={open.ticker === "TQQQ" ? "tp-entry-t" : "tp-entry-s"} />);
    }
    marks.push(<line key="now" x1={x(Math.min(t, span))} x2={x(Math.min(t, span))} y1={T} y2={H - B} className="tp-now" />);
  }
  return (
    <div className="tp-chart" ref={box}>
      {W > 0 ? (
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label="TQQQ one-minute candles">
          {marks}
        </svg>
      ) : null}
    </div>
  );
}

export function TempoApp() {
  const [dates, setDates] = useState<string[]>([]);
  const [date, setDate] = useState("");
  const [tape, setTape] = useState<Tape | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [round, setRound] = useState<Round>(freshRound);
  const [history, setHistory] = useState<RoundResult[]>([]);
  const [result, setResult] = useState<RoundResult | null>(null);
  const [clearArmed, setClearArmed] = useState(false);
  const [ticker, setTicker] = useState<Ticker>("TQQQ");
  const roundRef = useRef(round);
  roundRef.current = round;
  const tapeRef = useRef(tape);
  tapeRef.current = tape;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Days with a recording, a fresh one to start, saved settings and history.
  useEffect(() => {
    setSettings({ ...DEFAULTS, ...readJson<Partial<Settings>>(SETTINGS_KEY, {}) });
    const saved = readJson<RoundResult[]>(TEMPO_HISTORY_KEY, []);
    setHistory(Array.isArray(saved) ? saved : []);
    fetch("/practice-seconds/index.json")
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { dates?: string[] } | null) => {
        const list = (body?.dates ?? []).slice().sort().reverse();
        setDates(list);
        const played = new Set((Array.isArray(saved) ? saved : []).map((r) => r.date));
        const fresh = list.filter((d) => !played.has(d));
        const pool = fresh.length ? fresh : list;
        setDate(pool[Math.floor(Math.random() * pool.length)] ?? "");
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => writeJson(SETTINGS_KEY, settings), [settings]);

  useEffect(() => {
    if (!date) return;
    setTape(null);
    setRound(freshRound());
    setResult(null);
    let live = true;
    void loadSeconds(date).then((s: SessionSeconds | null) => {
      if (live && s) setTape({ TQQQ: s.tqqq, SQQQ: s.sqqq });
    });
    return () => {
      live = false;
    };
  }, [date]);

  const finish = useCallback((r: Round, why: string): Round => {
    const tp = tapeRef.current;
    if (!tp) return r;
    let next = r;
    for (const k of TICKERS) if (next.pos[k]) next = sellAt(next, tp, next.t, k, 1);
    // Grade anything still waiting on tape that the round no longer has.
    const graded = [...next.graded];
    for (const trip of next.trips.slice(graded.length)) {
      const badges = gradeTrip(trip, tp);
      graded.push({ trip, badges, points: badgePoints(badges) });
    }
    next = { ...next, graded, playing: false, done: true, ended: why };
    const summary = summarize(next, date, settingsRef.current.minutes);
    setResult(summary);
    setHistory((h) => {
      const list = [summary, ...h].slice(0, 200);
      writeJson(TEMPO_HISTORY_KEY, list);
      return list;
    });
    return next;
  }, [date]);

  // The clock: real recorded seconds, at the chosen speed.
  useEffect(() => {
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const r = roundRef.current;
      const tp = tapeRef.current;
      if (!r.playing || r.done || !tp) {
        last = 0;
        return;
      }
      const dt = last ? Math.min(0.25, (now - last) / 1000) * settingsRef.current.speed : 0;
      last = now;
      if (!dt) return;
      const span = settingsRef.current.minutes * 60;
      const t = Math.min(span, r.t + dt);
      let next: Round = { ...r, t };
      // Sitting flat through chop earns patience points.
      if (flat(r) && chopAt(tp.TQQQ, t)) next.sitSeconds = r.sitSeconds + dt;
      // Grade trips once the tape has played past what their grades look at.
      if (next.graded.length < next.trips.length) {
        const trip = next.trips[next.graded.length];
        if (t >= gradeReadyAt(trip)) {
          const badges = gradeTrip(trip, tp);
          next.graded = [...next.graded, { trip, badges, points: badgePoints(badges) }];
        }
      }
      if (t >= span) next = finish(next, "Time's up");
      setRound(next);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [finish]);

  /** The account's worth right now: cash plus both positions at the bid. */
  function worth(r: Round, tp: Tape): number {
    return r.cash + TICKERS.reduce((sum, k) => sum + (r.pos[k]?.shares ?? 0) * (priceAt(tp[k], r.t) - SPREAD), 0);
  }

  /** Buy a share of the whole account (as in Practice), capped at the cash left. */
  function buy(fraction: number) {
    const r = roundRef.current;
    const tp = tapeRef.current;
    if (!tp || r.done) return;
    // A new trade (from flat in this ticker) counts toward the limit; adding to one doesn't.
    if (!r.pos[ticker] && settings.limit && r.trips.length + TICKERS.filter((k) => r.pos[k]).length >= settings.limit) return;
    const px = priceAt(tp[ticker], r.t) + SPREAD;
    const budget = Math.min(r.cash, worth(r, tp) * fraction);
    const shares = Math.floor(budget / px);
    if (shares <= 0) return;
    const prev = r.pos[ticker];
    const pos: Pos = prev
      ? { ...prev, shares: prev.shares + shares, cost: prev.cost + shares * px, bought: prev.bought + shares, boughtValue: prev.boughtValue + shares * px, max: Math.max(prev.max, prev.shares + shares) }
      : { shares, cost: shares * px, inAt: r.t, bought: shares, boughtValue: shares * px, sold: 0, soldValue: 0, max: shares };
    setRound({ ...r, playing: true, cash: r.cash - shares * px, pos: { ...r.pos, [ticker]: pos } });
  }

  /** Sell a share of the whole account's worth (as in Practice), capped at what's held; 100% sells it all. */
  function sell(fraction: number) {
    const r = roundRef.current;
    const tp = tapeRef.current;
    if (!tp || !r.pos[ticker]) return;
    let next = sellAt(r, tp, r.t, ticker, fraction, worth(r, tp));
    if (settings.stopAtGoal && flat(next) && next.cash / BALANCE - 1 >= 0.01) next = finish(next, "You hit +1%: round over");
    setRound(next);
  }

  // Keys, as in Practice: Shift+B buys 100%, Shift+S sells 100%.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "SELECT" || !e.shiftKey) return;
      if (e.key === "B" || e.key === "b") buy(1);
      else if (e.key === "S" || e.key === "s") sell(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const nextDay = () => {
    const played = new Set(history.map((r) => r.date));
    const pool = dates.filter((d) => d !== date && !played.has(d));
    const list = pool.length ? pool : dates.filter((d) => d !== date);
    setDate(list[Math.floor(Math.random() * list.length)] ?? date);
  };

  const t = round.t;
  const span = settings.minutes * 60;
  const tNow = tape ? priceAt(tape.TQQQ, t) : 0;
  const sNow = tape ? priceAt(tape.SQQQ, t) : 0;
  const held = TICKERS.filter((k) => round.pos[k]);
  const openValue = tape ? held.reduce((sum, k) => sum + round.pos[k]!.shares * (priceAt(tape[k], t) - SPREAD), 0) : 0;
  const openCost = held.reduce((sum, k) => sum + round.pos[k]!.cost, 0);
  const equity = round.cash + openValue;
  const dayPct = equity / BALANCE - 1;
  const openPl = held.length ? openValue - openCost : 0;
  const chopNow = tape ? chopAt(tape.TQQQ, t) : false;
  const score = round.graded.reduce((a, g) => a + g.points, 0) + Math.floor(round.sitSeconds / 10) * RULES.points.sitPer10s;
  const limitHit = settings.limit > 0 && !round.pos[ticker] && round.trips.length + held.length >= settings.limit;
  const recent = history.slice(0, 10);

  return (
    <div className="shell">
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
            <a href="/tempo" aria-current="page">
              Tempo
            </a>
            <a href="/slide">Slide</a>
            <a href="/cheat-sheet">Cheat sheet</a>
          </nav>
        </div>
      </header>
      <main className="tp-main">
        <div className="tp-head">
          <div>
            <h2>Tempo drill</h2>
            <p className="tp-lede">Real recorded mornings. Get in at the right moment, stay in while it works, get out fast when it doesn&apos;t, and sit out the chop. Every trade is graded.</p>
          </div>
          <div className="tp-settings">
            <label>
              Day
              <select value={date} onChange={(e) => setDate(e.target.value)} disabled={round.playing}>
                {dates.map((d) => (
                  <option key={d} value={d}>
                    {prettyDate(d)}
                    {history.some((r) => r.date === d) ? " ✓" : ""}
                  </option>
                ))}
              </select>
            </label>
            <span className="tp-seg" role="group" aria-label="Round length">
              {([15, 30] as const).map((m) => (
                <button key={m} type="button" aria-pressed={settings.minutes === m} disabled={round.t > 0 && !round.done} onClick={() => setSettings((s) => ({ ...s, minutes: m }))}>
                  {m} min
                </button>
              ))}
            </span>
            <span className="tp-seg" role="group" aria-label="Speed">
              {[1, 1.5, 2].map((v) => (
                <button key={v} type="button" aria-pressed={settings.speed === v} onClick={() => setSettings((s) => ({ ...s, speed: v }))}>
                  {v}×
                </button>
              ))}
            </span>
            <span className="tp-seg" role="group" aria-label="Trade limit">
              {[0, 8].map((v) => (
                <button key={v} type="button" aria-pressed={settings.limit === v} onClick={() => setSettings((s) => ({ ...s, limit: v }))}>
                  {v ? `${v} trades max` : "No limit"}
                </button>
              ))}
            </span>
            <label className="tp-check">
              <input type="checkbox" checked={settings.stopAtGoal} onChange={(e) => setSettings((s) => ({ ...s, stopAtGoal: e.target.checked }))} /> Stop at +1%
            </label>
          </div>
        </div>

        <section className="tp-board">
          <div className="tp-bar">
            <span className="tp-clock">{clockAt(t)}</span>
            <span>
              TQQQ <b>${tNow.toFixed(2)}</b>
            </span>
            <span>
              SQQQ <b>${sNow.toFixed(2)}</b>
            </span>
            {chopNow ? <span className="tp-chopnow">Chop: sit tight</span> : null}
            <span className="tp-score">
              Score <b>{score}</b>
            </span>
          </div>
          {tape ? <Chart tape={tape} t={t} minutes={settings.minutes} pos={held.map((k) => ({ ticker: k, inAt: round.pos[k]!.inAt }))} trips={round.trips} /> : <div className="tp-chart tp-loading">Loading {date ? prettyDate(date) : "a day"}…</div>}
          <div className="tp-trade">
            <div className="pr-tickrow">
              <button type="button" className={round.playing ? "pr-play pr-bigplay pr-bigplay-on" : "pr-play pr-bigplay"} disabled={!tape || round.done} onClick={() => setRound((r) => ({ ...r, playing: !r.playing }))}>
                {round.playing ? "Pause" : round.t > 0 ? "Resume" : "Start"}
              </button>
              <div className="pr-toggle pr-ticker" role="group" aria-label="Ticker">
                {TICKERS.map((k) => (
                  <button key={k} type="button" aria-pressed={ticker === k} onClick={() => setTicker(k)}>
                    {k}
                  </button>
                ))}
              </div>
            </div>
            <p className="pr-book">
              TQQQ ${tNow.toFixed(2)} · {round.pos.TQQQ?.shares ?? 0} sh | SQQQ ${sNow.toFixed(2)} · {round.pos.SQQQ?.shares ?? 0} sh
            </p>
            <div className="pr-pad">
              <div>
                {[0.5, 1].map((f) => (
                  <button key={f} type="button" className="pr-buy" disabled={!tape || round.done || limitHit} onClick={() => buy(f)}>
                    Buy {f * 100}%
                  </button>
                ))}
              </div>
              <div>
                {[0.5, 1].map((f) => (
                  <button key={f} type="button" className="pr-sell" disabled={!round.pos[ticker]} onClick={() => sell(f)}>
                    Sell {f * 100}%
                  </button>
                ))}
              </div>
            </div>
            <p className="tp-keys">
              <kbd>Shift</kbd>+<kbd>B</kbd> buy 100% · <kbd>Shift</kbd>+<kbd>S</kbd> sell 100% of {ticker}
            </p>
          </div>
          <div className="tp-status">
            <span>
              Holding <b>{held.length ? held.map((k) => `${round.pos[k]!.shares} ${k}`).join(" + ") : "nothing"}</b>
              {held.length ? <b className={openPl >= 0 ? "tp-pos" : "tp-neg"}> {money(openPl)}</b> : null}
            </span>
            <span>
              Day <b className={dayPct >= 0 ? "tp-pos" : "tp-neg"}>{pct(dayPct)}</b> of 1% goal
            </span>
            <span>
              Trades <b>{round.trips.length}{settings.limit ? ` / ${settings.limit}` : ""}</b>
            </span>
            <span>{Math.max(0, Math.ceil((span - t) / 60))} min left</span>
          </div>
          <div className="tp-goal" aria-hidden="true">
            <span style={{ width: `${Math.max(0, Math.min(100, (dayPct / 0.01) * 100))}%` }} />
          </div>
        </section>

        {result ? (
          <section className="tp-card" aria-label="Round scorecard">
            <h3>
              {round.ended} · {prettyDate(result.date)}
            </h3>
            <div className="tp-figs">
              <div>
                <b>{result.score}</b>
                <span>score</span>
              </div>
              <div>
                <b className={result.pct >= 0 ? "tp-pos" : "tp-neg"}>{pct(result.pct)}</b>
                <span>{result.pct >= 0.01 ? "goal hit" : "vs +1% goal"}</span>
              </div>
              <div>
                <b>
                  {result.waits.good} / {result.waits.chased}
                </b>
                <span>good waits / chases</span>
              </div>
              <div>
                <b>
                  {result.rides.rode} / {result.rides.left + result.rides.gave}
                </b>
                <span>rode / let go wrong</span>
              </div>
              <div>
                <b>
                  {result.cuts.fast} / {result.cuts.hoped}
                </b>
                <span>cut fast / hoped</span>
              </div>
              <div>
                <b>
                  {result.winHold === null ? "—" : `${Math.round(result.winHold)}s`} · {result.lossHold === null ? "—" : `${Math.round(result.lossHold)}s`}
                </b>
                <span>hold: winners · losers</span>
              </div>
            </div>
            <p>{biggestCost(result)}</p>
            <p className="tp-soft">
              Sat out the chop for {result.sitPoints} point{result.sitPoints === 1 ? "" : "s"}
              {result.chopEntries ? `, traded it ${result.chopEntries} time${result.chopEntries === 1 ? "" : "s"}` : ""}.
            </p>
            <div className="tp-actions">
              <button type="button" className="tp-play" onClick={nextDay}>
                Next round
              </button>
              <button type="button" onClick={() => { setRound(freshRound()); setResult(null); }}>
                Replay this day
              </button>
            </div>
          </section>
        ) : null}

        <section className="tp-feed" aria-label="Your trades this round">
          <h3>This round</h3>
          {round.trips.length === 0 ? <p className="tp-soft">Press Start, then trade. Each trade is graded about 15 seconds after you sell, once the tape shows what happened next.</p> : null}
          <ol>
            {round.trips
              .map((trip, i) => ({ trip, i, g: round.graded[i] }))
              .reverse()
              .map(({ trip, i, g }) => (
                <li key={i}>
                  <span className="tp-n">#{i + 1}</span>
                  <span>
                    {trip.ticker} {clockAt(trip.inAt)} → {clockAt(trip.outAt).slice(2)} ({Math.round(trip.outAt - trip.inAt)}s)
                  </span>
                  <b className={trip.outPx > trip.inPx ? "tp-pos" : "tp-neg"}>{money((trip.outPx - trip.inPx) * trip.shares)}</b>
                  <span className="tp-badges">
                    {g ? g.badges.map((b, k) => <span key={k} className={badgeGood(b) === true ? "tp-good" : badgeGood(b) === false ? "tp-bad" : "tp-meh"}>{badgeText(b)}</span>) : <span className="tp-meh">Grading…</span>}
                    {g ? <span className="tp-pts">{g.points > 0 ? `+${g.points}` : g.points}</span> : null}
                  </span>
                </li>
              ))}
          </ol>
        </section>

        <section className="tp-history" aria-label="Past rounds">
          <h3>Your rounds</h3>
          {recent.length === 0 ? (
            <p className="tp-soft">Finished rounds show up here, so you can see your waits, rides and cuts improve.</p>
          ) : (
            <div className="tp-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Day</th>
                    <th className="r">Score</th>
                    <th className="r">P/L</th>
                    <th className="r">Trades</th>
                    <th className="r">Good wait / chase</th>
                    <th className="r">Rode / let go</th>
                    <th className="r">Cut / hoped</th>
                    <th className="r">Chop trades</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map((r) => (
                    <tr key={r.id}>
                      <td>{prettyDate(r.date)}</td>
                      <td className="r">{r.score}</td>
                      <td className={`r ${r.pct >= 0 ? "tp-pos" : "tp-neg"}`}>{pct(r.pct)}</td>
                      <td className="r">{r.trips}</td>
                      <td className="r">
                        {r.waits.good} / {r.waits.chased}
                      </td>
                      <td className="r">
                        {r.rides.rode} / {r.rides.left + r.rides.gave}
                      </td>
                      <td className="r">
                        {r.cuts.fast} / {r.cuts.hoped}
                      </td>
                      <td className="r">{r.chopEntries}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {history.length ? (
            <button type="button" className="tp-clear" onClick={() => {
              if (!clearArmed) { setClearArmed(true); return; }
              setHistory([]);
              writeJson(TEMPO_HISTORY_KEY, []);
              setClearArmed(false);
            }}>
              {clearArmed ? "Tap again to clear all rounds" : "Clear rounds"}
            </button>
          ) : null}
        </section>

        <details className="tp-rules">
          <summary>How trades are graded</summary>
          <ul>
            <li><b>Good wait</b> (+{RULES.points.good}): you got in near the best price of the {RULES.waitWindow} seconds either side. <b>Chased</b> ({RULES.points.chased}): the price had already run {RULES.chaseCents}¢+ your way in the {RULES.chaseSeconds} seconds before you got in.</li>
            <li><b>Rode it</b> (+{RULES.points.rode}): a winner you left at a good spot. <b>Left money</b> ({RULES.points.left}): it kept going {RULES.leftCents}¢+ your way in the {RULES.rideSeconds} seconds after you sold. <b>Gave back</b> ({RULES.points.gave}): you held while it took back more than half of your best open gain.</li>
            <li><b>Cut fast</b> (+{RULES.points.fast}): a loser closed within {RULES.cutSeconds} seconds or {RULES.cutCents}¢ a share. <b>Hoped</b> ({RULES.points.hoped}): held longer and deeper.</li>
            <li><b>Chop</b>: when TQQQ has stayed within {(RULES.chopShare * 100).toFixed(2)}% for {RULES.chopSeconds / 60} minutes (shaded on the chart), each 10 seconds flat earns +{RULES.points.sitPer10s}; getting in costs {RULES.points.chopEntry}.</li>
            <li>Buy and Sell work as in Practice: a share of the whole ${BALANCE.toLocaleString("en-US")} practice balance, so Buy 50% twice puts it all in and Sell 50% twice takes it all out; every fill pays a 1¢ spread. A trade runs from your first buy until you&apos;re flat again, graded at your average prices. Prices are the real tape, one median trade per second, from 9:30.</li>
          </ul>
        </details>
      </main>
    </div>
  );
}

/**
 * Sell part or all of one ticker's position. With `worth`, `fraction` is of the whole account's worth (as in
 * Practice), capped at the shares held; 1 sells everything. When the position goes flat it becomes one round trip:
 * from the first buy to the last sell, at the average buy and sell prices.
 */
function sellAt(r: Round, tp: Tape, at: number, ticker: Ticker, fraction: number, worth?: number): Round {
  const p = r.pos[ticker];
  if (!p) return r;
  const px = priceAt(tp[ticker], at) - SPREAD;
  const want = fraction >= 1 || worth === undefined ? p.shares : Math.round((Math.max(worth, p.shares * px) * fraction) / px);
  const shares = Math.max(1, Math.min(p.shares, want));
  const avg = p.cost / p.shares;
  const left = p.shares - shares;
  const after: Pos = { ...p, shares: left, cost: p.cost - shares * avg, sold: p.sold + shares, soldValue: p.soldValue + shares * px };
  const cash = r.cash + shares * px;
  if (left > 0) return { ...r, cash, pos: { ...r.pos, [ticker]: after } };
  const trip: Trip = { ticker, shares: p.max, inAt: p.inAt, inPx: p.boughtValue / p.bought, outAt: at, outPx: after.soldValue / after.sold };
  return { ...r, cash, pos: { ...r.pos, [ticker]: null }, trips: [...r.trips, trip] };
}
