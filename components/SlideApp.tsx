"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { SlideChart, type DrawnLine, type SlideCandle, type SlideLevel, type SlideMark, type Tool } from "@/components/SlideChart";
import { clock } from "@/lib/practice-path";
import { bars, candles, finish, minutesIn, replay, SYMS, volumes, type Action, type Order, type SlideDay, type Sym } from "@/lib/slide";

const GAME_KEY = "snc-slide-game:v1";
const HISTORY_KEY = "snc-slide-history:v1";
const PREFS_KEY = "snc-slide-prefs:v1";
const DEFAULT_BALANCE = 31000;

type Game = { date: string; cursor: number; actions: Action[]; lines: Record<Sym, DrawnLine[]>; balance: number; done: boolean };
type HistoryRow = { date: string; pl: number; pct: number; trades: number; playedAt: number };
type Prefs = { tf: 1 | 5 | 15; show: { lines: boolean; prev: boolean; today: boolean; pre: boolean; volume: boolean }; balance: number };
const DEFAULT_PREFS: Prefs = { tf: 1, show: { lines: true, prev: true, today: true, pre: false, volume: true }, balance: DEFAULT_BALANCE };

const load = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? ({ ...fallback, ...JSON.parse(raw) } as T) : fallback;
  } catch {
    return fallback;
  }
};
const store = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Private mode can refuse storage. */
  }
};
const usd = (v: number) => `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (v: number) => `${v >= 0 ? "+" : "−"}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pctText = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}%`;
const longDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
let seq = 0;
const newId = () => `o${Date.now().toString(36)}${(seq += 1)}`;

function pickDay(days: SlideDay[], history: HistoryRow[], not?: string): SlideDay {
  const played = new Set(history.map((h) => h.date));
  const fresh = days.filter((d) => !played.has(d.date) && d.date !== not);
  const pool = fresh.length ? fresh : days.filter((d) => d.date !== not);
  return pool[Math.floor(Math.random() * pool.length)] ?? days[0];
}
const newGame = (day: SlideDay, balance: number): Game => ({ date: day.date, cursor: 0, actions: [], lines: { TQQQ: [], SQQQ: [] }, balance, done: false });

export function SlideApp() {
  const [days, setDays] = useState<SlideDay[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [game, setGame] = useState<Game | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [sym, setSym] = useState<Sym>("TQQQ");
  const [tool, setTool] = useState<Tool>("none");
  const [form, setForm] = useState({ buyLimit: "", buyStop: "", sellLimit: "", sellStop: "" });
  const [note, setNote] = useState<string | null>(null);

  // Load the real days and whatever was saved on this device.
  useEffect(() => {
    const savedHistory = load<HistoryRow[]>(HISTORY_KEY, []);
    const savedPrefs = load<Prefs>(PREFS_KEY, DEFAULT_PREFS);
    setHistory(Array.isArray(savedHistory) ? savedHistory : []);
    setPrefs({ ...DEFAULT_PREFS, ...savedPrefs, show: { ...DEFAULT_PREFS.show, ...savedPrefs.show } });
    fetch("/practice-market.json")
      .then((r) => r.json())
      .then((book: { days: SlideDay[] }) => {
        const list = book.days.filter((d) => d.tqqq?.length && d.sqqq?.length === d.tqqq.length);
        setDays(list);
        let saved: Game | null = null;
        try {
          const raw = localStorage.getItem(GAME_KEY);
          saved = raw ? (JSON.parse(raw) as Game) : null;
        } catch {
          saved = null;
        }
        if (saved && list.some((d) => d.date === saved?.date)) setGame(saved);
        else setGame(newGame(pickDay(list, Array.isArray(savedHistory) ? savedHistory : []), savedPrefs.balance ?? DEFAULT_BALANCE));
      })
      .catch(() => setError("Couldn't load the price history. Refresh to try again."));
  }, []);

  useEffect(() => {
    if (game) store(GAME_KEY, game);
  }, [game]);
  useEffect(() => {
    store(PREFS_KEY, prefs);
  }, [prefs]);

  const day = useMemo(() => days?.find((d) => d.date === game?.date) ?? null, [days, game?.date]);
  const n = day ? minutesIn(day) : 390;
  const cursor = game?.cursor ?? 0;
  const state = useMemo(() => (day && game ? replay(day, game.actions, game.cursor, game.balance) : null), [day, game]);
  const result = useMemo(() => (day && game?.done ? finish(day, game.actions, game.balance) : null), [day, game]);

  const update = useCallback((fn: (g: Game) => Game) => setGame((g) => (g ? fn(g) : g)), []);

  // Move the slider. Going back undoes everything placed after the new point.
  const moveTo = useCallback(
    (next: number) => {
      update((g) => {
        if (g.done) return g;
        const c = Math.max(0, Math.min(n, Math.round(next)));
        const actions = c < g.cursor ? g.actions.filter((a) => a.at <= c) : g.actions;
        return { ...g, cursor: c, actions };
      });
    },
    [n, update],
  );

  // Reaching 4:00 ends the day and logs it.
  useEffect(() => {
    if (!day || !game || game.done || game.cursor < n) return;
    const end = finish(day, game.actions, game.balance);
    const row: HistoryRow = { date: day.date, pl: end.pl, pct: end.pct, trades: end.trades, playedAt: Date.now() };
    setHistory((h) => {
      const next = [row, ...h].slice(0, 500);
      store(HISTORY_KEY, next);
      return next;
    });
    update((g) => ({ ...g, done: true }));
  }, [day, game, n, update]);

  // Arrow keys step the slider (Shift: 5 minutes), unless typing in a box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) return;
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      const by = (e.shiftKey ? 5 : 1) * (e.key === "ArrowRight" ? 1 : -1);
      moveTo(cursor + by);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cursor, moveTo]);

  const place = (order: Omit<Order, "id">) => {
    if (!game || game.done) return;
    update((g) => ({ ...g, actions: [...g.actions, { at: g.cursor, type: "place", order: { ...order, id: newId() } }] }));
  };
  const cancel = (id: string) => update((g) => ({ ...g, actions: [...g.actions, { at: g.cursor, type: "cancel", id }] }));
  const priced = (field: keyof typeof form) => {
    const v = Number(form[field].replace(/[$,\s]/g, ""));
    if (!Number.isFinite(v) || v <= 0) {
      setNote("Type a price first.");
      return null;
    }
    setNote(null);
    return Math.round(v * 100) / 100;
  };

  const startNewDay = () => {
    if (!days) return;
    const g = newGame(pickDay(days, history, game?.date), prefs.balance);
    setGame(g);
    setForm({ buyLimit: "", buyStop: "", sellLimit: "", sellStop: "" });
    setTool("none");
  };
  const finishNow = () => moveTo(n);

  // Chart data for the chosen symbol and timeframe.
  const tf = prefs.tf;
  const chart = useMemo(() => {
    if (!day || !game) return null;
    const list = bars(day, sym);
    const key = sym === "TQQQ" ? "tqqq" : "sqqq";
    const vols = volumes(day.vol?.[key], game.cursor, tf);
    const shown: SlideCandle[] = candles(list, game.cursor, tf).map((c) => ({ time: day.start + c.i * tf * 60, o: c.o, h: c.h, l: c.l, c: c.c, v: vols[c.i] }));
    const count = Math.ceil(n / tf);
    const slots = Array.from({ length: count }, (_, i) => day.start + i * tf * 60);
    // The forming candle counts as shown; the next one starts the hidden part.
    const firstHidden = Math.ceil(game.cursor / tf);
    const futureFrom = firstHidden >= count ? null : day.start + firstHidden * tf * 60;
    return { list, shown, slots, futureFrom };
  }, [day, game, sym, tf, n]);

  const levels = useMemo<SlideLevel[]>(() => {
    if (!day || !state || !chart) return [];
    const key = sym === "TQQQ" ? "tqqq" : "sqqq";
    const out: SlideLevel[] = [];
    const prior = day.prior?.[key];
    if (prefs.show.prev && prior) out.push({ price: prior[1], title: "Prev high", kind: "level" }, { price: prior[2], title: "Prev low", kind: "level" }, { price: prior[3], title: "Prev close", kind: "level" });
    const pre = day.pre?.[key];
    if (prefs.show.pre && pre) out.push({ price: pre[0], title: "Pre-mkt high", kind: "level" }, { price: pre[1], title: "Pre-mkt low", kind: "level" });
    if (prefs.show.today && game && game.cursor > 0) {
      const seen = chart.list.slice(0, game.cursor);
      out.push({ price: Math.max(...seen.map((b) => b.h)), title: "Today high", kind: "level" }, { price: Math.min(...seen.map((b) => b.l)), title: "Today low", kind: "level" });
    }
    for (const o of state.open) {
      if (o.sym !== sym || o.price === undefined) continue;
      const kind = o.side === "buy" ? "buy" : o.kind === "stop" ? "stop" : "sell";
      const title = o.side === "buy" ? `Buy ${o.kind} ${Math.round((o.fraction ?? 1) * 100)}%` : `Sell ${o.kind}`;
      out.push({ price: o.price, title, kind });
    }
    return out;
  }, [day, state, chart, sym, prefs.show, game]);

  const marks = useMemo<SlideMark[]>(() => {
    if (!day || !state) return [];
    return state.fills
      .filter((f) => f.sym === sym)
      .map((f) => {
        // A market order fills at the last shown close, so it marks the last shown candle.
        const minute = f.kind === "market" ? Math.max(0, f.minute - 1) : f.minute;
        return { time: day.start + Math.floor(minute / tf) * tf * 60, side: f.side, text: `${f.side === "buy" ? "B" : "S"} ${f.shares} @ ${f.price.toFixed(2)}` };
      });
  }, [day, state, sym, tf]);

  if (error) return <Shell><p className="sl-msg">{error}</p></Shell>;
  if (!day || !game || !state || !chart) return <Shell><p className="sl-msg">Loading real price history…</p></Shell>;

  const price = state.price[sym];
  const held = state.shares[sym];
  const timeLabel = cursor === 0 ? "9:30 · nothing shown yet" : `${clock(day.start + cursor * 60)}${cursor >= n ? " · close" : ""}`;
  const dayPl = state.equity - game.balance;
  const setShow = (k: keyof Prefs["show"]) => setPrefs((p) => ({ ...p, show: { ...p.show, [k]: !p.show[k] } }));
  const avg = history.length ? history.reduce((a, h) => a + h.pct, 0) / history.length : 0;
  const hitGoal = history.filter((h) => h.pct >= 1).length;

  return (
    <Shell>
      <div className="sl-head">
        <div>
          <h2>Slide</h2>
          <p className="sl-lede">A real trading day, hidden. Slide to reveal it a minute at a time, place your orders where you&apos;d really trade, and see how it would have played out.</p>
        </div>
        <div className="sl-daytag">{game.done ? longDate(day.date) : "Mystery day"}</div>
      </div>

      <div className="sl-layout">
        <section className="sl-left">
          <div className="sl-bar">
            <div className="sl-seg" role="group" aria-label="Chart">
              {SYMS.map((s) => (
                <button key={s} type="button" aria-pressed={sym === s} className={`sl-sym sl-sym-${s.toLowerCase()}`} onClick={() => {
                    setSym(s);
                    setForm({ buyLimit: "", buyStop: "", sellLimit: "", sellStop: "" });
                  }}>
                  {s}
                  {state.shares[s] > 0 ? <small> · {state.shares[s]} sh</small> : null}
                </button>
              ))}
            </div>
            <div className="sl-seg" role="group" aria-label="Candle size">
              {([1, 5, 15] as const).map((m) => (
                <button key={m} type="button" aria-pressed={tf === m} onClick={() => setPrefs((p) => ({ ...p, tf: m }))}>
                  {m}m
                </button>
              ))}
            </div>
            <div className="sl-seg" role="group" aria-label="Tools">
              <button type="button" aria-pressed={tool === "line"} onClick={() => setTool(tool === "line" ? "none" : "line")} title="Click two points to draw a line">
                Line
              </button>
              <button type="button" aria-pressed={tool === "ruler"} onClick={() => setTool(tool === "ruler" ? "none" : "ruler")} title="Drag to measure $ and %. Shortcut: Shift+drag">
                Ruler
              </button>
              <button type="button" onClick={() => update((g) => ({ ...g, lines: { ...g.lines, [sym]: [] } }))} disabled={!game.lines[sym].length}>
                Clear lines
              </button>
            </div>
          </div>
          <div className="sl-toggles" role="group" aria-label="Show on chart">
            {(
              [
                ["lines", "Lines"],
                ["prev", "Prev day"],
                ["today", "Today H/L"],
                ["pre", "Pre-mkt"],
                ["volume", "Volume"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="sl-toggle">
                <input type="checkbox" checked={prefs.show[k]} onChange={() => setShow(k)} />
                {label}
              </label>
            ))}
            {tool === "line" ? <span className="sl-hint">Click two points on the chart. Esc cancels.</span> : null}
            {tool === "ruler" ? <span className="sl-hint">Drag on the chart to measure.</span> : null}
            {tool === "none" ? <span className="sl-hint">Shift+drag to measure · click a line to move or delete it</span> : null}
          </div>
          <SlideChart
            candles={chart.shown}
            slots={chart.slots}
            start={day.start}
            step={tf * 60}
            futureFrom={chart.futureFrom}
            levels={levels}
            marks={marks}
            showVolume={prefs.show.volume}
            lines={game.lines[sym]}
            showLines={prefs.show.lines}
            tool={tool}
            onLines={(lines) => update((g) => ({ ...g, lines: { ...g.lines, [sym]: lines } }))}
            onToolDone={() => setTool("none")}
            fitKey={`${day.date}:${tf}:${sym}`}
          />
          <div className="sl-slider">
            <button type="button" className="sl-step" onClick={() => moveTo(cursor - 1)} disabled={game.done || cursor <= 0} aria-label="Back one minute">
              ◀
            </button>
            <label className="sl-range">
              <span className="sl-time">{timeLabel}</span>
              <input type="range" min={0} max={n} step={1} value={cursor} disabled={game.done} onChange={(e) => moveTo(Number(e.target.value))} aria-label="Time of day" aria-valuetext={timeLabel} />
              <span className="sl-ends">
                <span>9:30</span>
                <span>{clock(day.start + n * 60)}</span>
              </span>
            </label>
            <button type="button" className="sl-step" onClick={() => moveTo(cursor + 1)} disabled={game.done || cursor >= n} aria-label="Forward one minute">
              ▶
            </button>
          </div>
          <p className="sl-small">← → step a minute · Shift for 5 · sliding back undoes trades after that point</p>
        </section>

        <aside className="sl-panel">
          <div className="sl-acct">
            <div>
              <span>Account</span>
              <b>{usd(state.equity)}</b>
            </div>
            <div>
              <span>Cash</span>
              <b>{usd(state.cash)}</b>
            </div>
            <div className={dayPl >= 0 ? "sl-up" : "sl-down"}>
              <span>Today</span>
              <b>
                {signed(dayPl)} <small>{pctText((dayPl / game.balance) * 100)}</small>
              </b>
            </div>
          </div>

          {game.done && result ? (
            <div className="sl-result">
              <h3>{longDate(day.date)}</h3>
              <p className={result.pl >= 0 ? "sl-big sl-up" : "sl-big sl-down"}>
                {signed(result.pl)} <small>{pctText(result.pct)}</small>
              </p>
              <p className="sl-small">{result.pct >= 1 ? "Hit your 1% goal." : result.trades ? "Below your 1% goal." : "No trades this day."} Anything still held was sold at the close.</p>
              <TradeList trades={result.state.trades} start={day.start} />
              <button type="button" className="sl-primary" onClick={startNewDay}>
                New day
              </button>
            </div>
          ) : (
            <>
              <div className={`sl-ticket sl-ticket-${sym.toLowerCase()}`}>
                <div className="sl-tickethead">
                  <b>{sym}</b>
                  <span>{usd(price)}</span>
                </div>
                <div className="sl-row">
                  <span>Buy now</span>
                  <button type="button" className="sl-buy" onClick={() => place({ sym, side: "buy", kind: "market", fraction: 0.5 })}>
                    50%
                  </button>
                  <button type="button" className="sl-buy" onClick={() => place({ sym, side: "buy", kind: "market", fraction: 1 })}>
                    100%
                  </button>
                </div>
                {(
                  [
                    ["buyLimit", "Buy limit", "limit", "Buys if it dips to this price"],
                    ["buyStop", "Buy stop", "stop", "Buys if it breaks up to this price"],
                  ] as const
                ).map(([field, label, kind, tip]) => (
                  <div className="sl-row" key={field} title={tip}>
                    <span>{label}</span>
                    <input inputMode="decimal" placeholder={price.toFixed(2)} value={form[field]} onChange={(e) => setForm({ ...form, [field]: e.target.value })} aria-label={`${label} price`} />
                    {[0.5, 1].map((fraction) => (
                      <button
                        key={fraction}
                        type="button"
                        className="sl-buy sl-ghost"
                        onClick={() => {
                          const p = priced(field);
                          if (p) place({ sym, side: "buy", kind, price: p, fraction });
                        }}
                      >
                        {fraction * 100}%
                      </button>
                    ))}
                  </div>
                ))}
                <div className="sl-row">
                  <span>Sell now</span>
                  <button type="button" className="sl-sell" disabled={!held} onClick={() => place({ sym, side: "sell", kind: "market" })}>
                    Sell all{held ? ` ${held}` : ""}
                  </button>
                </div>
                {(
                  [
                    ["sellLimit", "Sell limit", "limit", "Sells everything if it rises to this price"],
                    ["sellStop", "Sell stop", "stop", "Sells everything if it falls to this price"],
                  ] as const
                ).map(([field, label, kind, tip]) => (
                  <div className="sl-row" key={field} title={tip}>
                    <span>{label}</span>
                    <input inputMode="decimal" placeholder={price.toFixed(2)} value={form[field]} onChange={(e) => setForm({ ...form, [field]: e.target.value })} aria-label={`${label} price`} />
                    <button
                      type="button"
                      className="sl-sell sl-ghost"
                      onClick={() => {
                        const p = priced(field);
                        if (p) place({ sym, side: "sell", kind, price: p });
                      }}
                    >
                      Set
                    </button>
                  </div>
                ))}
                {note ? <p className="sl-note">{note}</p> : null}
              </div>

              <div className="sl-box">
                <h3>Holding</h3>
                {SYMS.every((s) => !state.shares[s]) ? <p className="sl-small">Nothing yet.</p> : null}
                {SYMS.filter((s) => state.shares[s]).map((s) => {
                  const entry = state.cost[s] / state.shares[s];
                  const pl = (state.price[s] - entry) * state.shares[s];
                  return (
                    <p key={s} className="sl-pos">
                      <b>{s}</b> {state.shares[s]} @ {entry.toFixed(2)} <span className={pl >= 0 ? "sl-up" : "sl-down"}>{signed(pl)} {pctText((state.price[s] / entry - 1) * 100)}</span>
                    </p>
                  );
                })}
              </div>

              <div className="sl-box">
                <h3>Working orders</h3>
                {!state.open.length ? <p className="sl-small">None.</p> : null}
                {state.open.map((o) => (
                  <p key={o.id} className="sl-order">
                    <span>
                      <b>{o.sym}</b> {o.side} {o.kind} {o.price?.toFixed(2)}
                      {o.side === "buy" ? ` · ${Math.round((o.fraction ?? 1) * 100)}%` : " · all"}
                    </span>
                    <button type="button" className="sl-x" onClick={() => cancel(o.id)} aria-label="Cancel order">
                      ✕
                    </button>
                  </p>
                ))}
              </div>

              {state.trades.length ? (
                <div className="sl-box">
                  <h3>Trades</h3>
                  <TradeList trades={state.trades} start={day.start} />
                </div>
              ) : null}

              <div className="sl-actions">
                <button type="button" className="sl-primary" onClick={finishNow}>
                  Finish day
                </button>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    if (window.confirm("Skip this day without logging it?")) startNewDay();
                  }}
                >
                  Skip day
                </button>
              </div>
              <p className="sl-small">Finish plays out the rest of the day: your working orders still fill, and anything held is sold at the close.</p>
            </>
          )}

          <label className="sl-balance">
            Starting balance
            <input
              inputMode="decimal"
              value={prefs.balance}
              onChange={(e) => {
                const v = Number(e.target.value.replace(/[$,\s]/g, ""));
                if (Number.isFinite(v) && v > 0) setPrefs((p) => ({ ...p, balance: v }));
              }}
            />
            <small>for new days</small>
          </label>
        </aside>
      </div>

      <section className="sl-history">
        <h3>History</h3>
        {history.length ? (
          <>
            <p className="sl-small">
              {history.length} day{history.length === 1 ? "" : "s"} · average {pctText(avg)} a day · hit 1% on {hitGoal} of {history.length}
            </p>
            <div className="sl-tablewrap">
              <table className="sl-table">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>P/L</th>
                    <th>%</th>
                    <th>Trades</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.playedAt}>
                      <td>{longDate(h.date)}</td>
                      <td className={h.pl >= 0 ? "sl-up" : "sl-down"}>{signed(h.pl)}</td>
                      <td className={h.pct >= 0 ? "sl-up" : "sl-down"}>{pctText(h.pct)}</td>
                      <td>{h.trades}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="sl-small">Finished days show up here.</p>
        )}
      </section>
    </Shell>
  );
}

function TradeList({ trades, start }: { trades: { sym: Sym; shares: number; entry: number; exit: number; entryMinute: number; exitMinute: number; pl: number; pct: number; open: boolean }[]; start: number }) {
  return (
    <ol className="sl-trades">
      {trades.map((t, i) => (
        <li key={i}>
          <b>{t.sym}</b> {t.shares} sh · {clock(start + t.entryMinute * 60)} @ {t.entry.toFixed(2)} → {t.open ? "now" : clock(start + t.exitMinute * 60)} @ {t.exit.toFixed(2)}{" "}
          <span className={t.pl >= 0 ? "sl-up" : "sl-down"}>
            {signed(t.pl)} {pctText(t.pct)}
          </span>
          {t.open ? <small> (still held)</small> : null}
        </li>
      ))}
    </ol>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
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
            <a href="/tempo">Tempo</a>
            <a href="/slide" aria-current="page">
              Slide
            </a>
            <a href="/cheat-sheet">Cheat sheet</a>
          </nav>
        </div>
      </header>
      <main className="sl-main">{children}</main>
    </div>
  );
}
