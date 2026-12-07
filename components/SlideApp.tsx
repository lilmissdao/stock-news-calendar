"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { SlideChart, type ChartNote, type DrawnLine, type SlideCandle, type SlideLevel, type SlideMark, type Tool } from "@/components/SlideChart";
import { clock } from "@/lib/practice-path";
import { bars, candles, finish, minutesIn, mirrorPrice, replay, SYMS, volumes, type Action, type Order, type SlideDay, type Sym } from "@/lib/slide";
import { CHECKS, checkLabel, checkShort, emptyJournal, journalReport, markShares, markSigned, normalizeJournal, type Journal, type JournalDay } from "@/lib/slide-journal";
import { setJournal, currentWeek, dealWeek, swapDay, finishDay, monthSummaries, newCareer, playing, skipDay, startDay, weekDone, weekSummary, START_BALANCE, type Career, type DaySlot, type Summary } from "@/lib/slide-career";

const GAME_KEY = "snc-slide-game:v2";
const CAREER_KEY = "snc-slide-career:v1";
const PREFS_KEY = "snc-slide-prefs:v1";

/** The day being played: which week and slot of the account it is. */
type Game = { date: string; week: number; slot: number; cursor: number; actions: Action[]; lines: Record<Sym, DrawnLine[]>; balance: number; done: boolean };
type Prefs = { tf: 1 | 5 | 15; show: { lines: boolean; prev: boolean; today: boolean; pre: boolean; volume: boolean; marks: boolean; trades: boolean; otherTrades: boolean } };
const DEFAULT_PREFS: Prefs = { tf: 1, show: { lines: true, prev: true, today: true, pre: false, volume: true, marks: true, trades: true, otherTrades: true } };
/** Short names for journal marks on the chart. */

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

const newGame = (date: string, week: number, slot: number, balance: number): Game => ({ date, week, slot, cursor: 0, actions: [], lines: { TQQQ: [], SQQQ: [] }, balance, done: false });

export function SlideApp() {
  const [days, setDays] = useState<SlideDay[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [game, setGame] = useState<Game | null>(null);
  const [career, setCareer] = useState<Career | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [sym, setSym] = useState<Sym>("TQQQ");
  const [tool, setTool] = useState<Tool>("none");
  const [form, setForm] = useState({ buyLimit: "", buyStop: "", sellLimit: "", sellStop: "" });
  const [note, setNote] = useState<string | null>(null);
  /** The checklist row being measured with the Mark tool. */
  const [markItem, setMarkItem] = useState<string | null>(null);
  /** A habit singled out: only its marks stand out on the chart, and they can be dragged. */
  const [focusHabit, setFocusHabit] = useState<string | null>(null);
  /** The order ticket opened by clicking a price on the chart. */
  const [pick, setPick] = useState<{ price: number; x: number; y: number } | null>(null);

  // Load the real days, the account and the day in progress saved on this device.
  useEffect(() => {
    const savedPrefs = load<Prefs>(PREFS_KEY, DEFAULT_PREFS);
    setPrefs({ ...DEFAULT_PREFS, ...savedPrefs, show: { ...DEFAULT_PREFS.show, ...savedPrefs.show } });
    fetch("/practice-market.json")
      .then((r) => r.json())
      .then((book: { days: SlideDay[] }) => {
        const list = book.days.filter((d) => d.tqqq?.length && d.sqqq?.length === d.tqqq.length);
        setDays(list);
        let saved: Career | null = null;
        let savedGame: Game | null = null;
        try {
          const raw = localStorage.getItem(CAREER_KEY);
          saved = raw ? (JSON.parse(raw) as Career) : null;
          const rawGame = localStorage.getItem(GAME_KEY);
          savedGame = rawGame ? (JSON.parse(rawGame) as Game) : null;
        } catch {
          saved = null;
        }
        let c = saved && Array.isArray(saved.weeks) ? saved : newCareer();
        if (!c.weeks.length) c = dealWeek(c, list.map((d) => d.date));
        setCareer(c);
        const now = playing(c);
        if (savedGame && now && savedGame.week === now.week && savedGame.slot === now.slot && list.some((d) => d.date === savedGame?.date)) setGame(savedGame);
      })
      .catch(() => setError("Couldn't load the price history. Refresh to try again."));
  }, []);

  useEffect(() => {
    if (game) store(GAME_KEY, game);
    else
      try {
        localStorage.removeItem(GAME_KEY);
      } catch {
        /* Private mode can refuse storage. */
      }
  }, [game]);
  useEffect(() => {
    if (career) store(CAREER_KEY, career);
  }, [career]);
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

  // Reaching 4:00 ends the day and records it in the account.
  useEffect(() => {
    if (!day || !game || game.done || game.cursor < n) return;
    const end = finish(day, game.actions, game.balance);
    setCareer((c) => (c ? finishDay(c, game.week, game.slot, end.state.equity, end.trades, game.actions) : c));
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
  /** A sell order set on the chart of a symbol not held: make it sell the other one when this chart hits the price. */
  const retarget = (order: Order) =>
    update((g) => ({
      ...g,
      actions: g.actions.map((a) => (a.type === "place" && a.order.id === order.id ? { ...a, order: { ...a.order, sym: order.sym === "TQQQ" ? "SQQQ" : "TQQQ", trigger: order.sym } } : a)),
    }));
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

  const resetTools = () => {
    setForm({ buyLimit: "", buyStop: "", sellLimit: "", sellStop: "" });
    setTool("none");
  };
  /** Open one of this week's days (only one day can be in progress). */
  const playSlot = (slot: number) => {
    if (!career) return;
    const week = career.weeks.length - 1;
    const d = career.weeks[week].days[slot];
    const now = playing(career);
    if (now && now.slot !== slot) return;
    if (d.status === "done" || d.status === "skipped") return;
    setCareer(d.status === "playing" ? career : startDay(career, week, slot));
    if (!game || game.slot !== slot || game.week !== week) setGame(newGame(d.date, week, slot, career.balance));
    resetTools();
  };
  const skipSlot = (slot: number) => {
    if (!career) return;
    const week = career.weeks.length - 1;
    setCareer(skipDay(career, week, slot));
    if (game && game.week === week && game.slot === slot) setGame(null);
  };
  /** Swap a day that isn't finished for another random day. */
  const swapSlot = (slot: number) => {
    if (!career || !days) return;
    const week = career.weeks.length - 1;
    const d = career.weeks[week].days[slot];
    if (d.status === "playing" && !window.confirm("Swap this day for a different one? This day's trades are dropped.")) return;
    setCareer(swapDay(career, week, slot, days.map((x) => x.date)));
    if (game && game.week === week && game.slot === slot) setGame(null);
    resetTools();
  };
  /** Open a finished day again: the whole day on the chart with its trades, to review it and fill in the journal. */
  const reviewSlot = (slot: number) => {
    if (!career || !days) return;
    const week = career.weeks.length - 1;
    const d = career.weeks[week].days[slot];
    const data = days.find((x) => x.date === d.date);
    if (!data || d.status !== "done") return;
    setGame({ ...newGame(d.date, week, slot, d.startBalance ?? career.balance), actions: d.actions ?? [], cursor: minutesIn(data), done: true });
    resetTools();
  };
  const backToWeek = () => {
    setGame(null);
    resetTools();
  };
  const nextWeek = () => {
    if (!career || !days) return;
    setCareer(dealWeek(career, days.map((d) => d.date)));
    setGame(null);
  };
  const resetAccount = () => {
    if (!days || !window.confirm(`Start over with a new $${START_BALANCE.toLocaleString("en-US")} account? Every week and month so far is erased.`)) return;
    setCareer(dealWeek(newCareer(), days.map((d) => d.date)));
    setGame(null);
  };
  const finishNow = () => moveTo(n);

  // Chart data for the chosen symbol and timeframe.
  const tf = prefs.tf;
  const otherSym: Sym = sym === "TQQQ" ? "SQQQ" : "TQQQ";
  const chart = useMemo(() => {
    if (!day || !game) return null;
    const list = bars(day, sym);
    const key = sym === "TQQQ" ? "tqqq" : "sqqq";
    const vols = volumes(day.vol?.[key], game.cursor, tf);
    const done = game.cursor % tf === 0 || game.cursor >= n;
    const shown: SlideCandle[] = candles(list, game.cursor, tf).map((c, i, all) => ({
      time: day.start + c.i * tf * 60,
      o: c.o,
      h: c.h,
      l: c.l,
      c: c.c,
      v: vols[c.i],
      // The last candle is still forming until its tf minutes are all shown.
      ...(!done && i === all.length - 1 ? { forming: game.cursor % tf, of: tf } : {}),
    }));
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
      if ((o.trigger ?? o.sym) !== sym || o.price === undefined) continue;
      const kind = o.side === "buy" ? "buy" : o.kind === "stop" ? "stop" : "sell";
      const other = o.trigger && o.trigger !== o.sym ? ` ${o.sym}` : "";
      const title = o.side === "buy" ? `Buy${other} ${o.kind} ${Math.round((o.fraction ?? 1) * 100)}%` : `Sell${other} ${o.kind}`;
      out.push({ price: o.price, title, kind, id: o.id });
    }
    return out;
  }, [day, state, chart, sym, prefs.show, game]);

  const marks = useMemo<SlideMark[]>(() => {
    if (!day || !state) return [];
    return state.fills
      .filter((f) => (f.sym === sym ? prefs.show.trades : prefs.show.otherTrades))
      .map((f) => {
        // A market order fills at the last shown close, so it marks the last shown candle.
        const minute = f.kind === "market" ? Math.max(0, f.minute - 1) : f.minute;
        const time = day.start + Math.floor(minute / tf) * tf * 60;
        const what = `${f.side === "buy" ? "B" : "S"} ${f.shares} @ ${f.price.toFixed(2)}`;
        // This chart's trades sit at their exact price; the other symbol's show at their time, labeled with the symbol.
        return f.sym === sym ? { time, side: f.side, text: what, price: f.price } : { time, side: f.side, text: `${f.sym} ${what}`, other: true };
      });
  }, [day, state, sym, tf, prefs.show.trades, prefs.show.otherTrades]);

  if (error) return <Shell><p className="sl-msg">{error}</p></Shell>;
  if (!days || !career) return <Shell><p className="sl-msg">Loading real price history…</p></Shell>;
  const week = currentWeek(career);
  const strip = week ? <WeekStrip week={week} career={career} openSlot={game ? game.slot : null} onPlay={playSlot} onSkip={skipSlot} onSwap={swapSlot} onReview={reviewSlot} /> : null;
  const reports = <Reports career={career} days={days} onReset={resetAccount} />;
  const slotNow = game ? career.weeks[game.week]?.days[game.slot] : undefined;
  const journal: Journal = normalizeJournal(slotNow?.journal ?? emptyJournal());
  const saveJournal = (j: Journal) => {
    if (game) setCareer((c) => (c ? setJournal(c, game.week, game.slot, j) : c));
  };
  if (!day || !game || !state || !chart)
    return (
      <Shell>
        <div className="sl-head">
          <div>
            <h2>Slide</h2>
            <p className="sl-lede">Real trading days, hidden. Each week you get 5 random days: play them in any order or skip any. One account, starting at {usd(career.start)}, carries over from day to day.</p>
          </div>
          <div className="sl-daytag">Account {usd(career.balance)}</div>
        </div>
        {strip}
        {week && weekDone(week) ? (
          <WeekReport week={week} career={career} onNext={nextWeek} />
        ) : (
          <p className="sl-small">Pick a day above to play it. Skipped days count as $0.</p>
        )}
        {reports}
      </Shell>
    );

  const price = state.price[sym];
  const held = state.shares[sym];
  const timeLabel = cursor === 0 ? "9:30 · nothing shown yet" : `${clock(day.start + cursor * 60)}${cursor >= n ? " · close" : ""}`;
  const dayPl = state.equity - game.balance;
  const setShow = (k: keyof Prefs["show"]) => setPrefs((p) => ({ ...p, show: { ...p.show, [k]: !p.show[k] } }));

  return (
    <Shell>
      <div className="sl-head">
        <div>
          <h2>Slide</h2>
          <p className="sl-lede">A real trading day, hidden. Slide to reveal it a minute at a time, place your orders where you&apos;d really trade, and see how it would have played out.</p>
        </div>
        <div className="sl-daytag">
          Week {game.week + 1} · Day {game.slot + 1} · {game.done ? longDate(day.date) : "date hidden"}
        </div>
      </div>
      {strip}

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
                ["trades", "My trades"],
                ["otherTrades", "Other side"],
                ["marks", "Journal marks"],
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
          <div className="sl-chartbox">
          <SlideChart
            onPriceClick={(p, x, y) => (game.done ? null : setPick({ price: p, x, y }))}
            onCancel={cancel}
            notes={journal.marks
              .filter((m) => m.sym === sym && (prefs.show.marks || m.item === focusHabit))
              .map<ChartNote>((m) => ({ ...m, label: checkShort(m.item), dim: Boolean(focusHabit) && m.item !== focusHabit, edit: m.item === focusHabit }))}
            onNoteChange={(id, span) => saveJournal({ ...journal, marks: journal.marks.map((x) => (x.id === id ? { ...x, ...span } : x)) })}
            onNoteSelect={(id) => {
              const item = journal.marks.find((x) => x.id === id)?.item;
              if (item) setFocusHabit(item);
            }}
            onNoteLink={(id) => {
              // "Same move as that mark": copy it onto the habit being marked, linked so it counts once.
              const src = journal.marks.find((x) => x.id === id);
              if (!markItem || !src || src.item === markItem) return setMarkItem(null);
              const { t1, p1, t2, p2 } = src;
              saveJournal({ ...journal, marks: [...journal.marks, { id: `m${Date.now()}`, item: markItem, sym: src.sym, t1, p1, t2, p2, effect: journal.checks[markItem] === "yes" ? "gain" : "cost", same: src.id }] });
              setMarkItem(null);
            }}
            onMark={(m) => {
              if (!markItem) return;
              // The sign follows the habit: Yes = saved (+), No = cost (−).
              saveJournal({ ...journal, marks: [...journal.marks, { id: `m${Date.now()}`, item: markItem, sym, ...m, effect: journal.checks[markItem] === "yes" ? "gain" : "cost" }] });
              setMarkItem(null);
            }}
            candles={chart.shown}
            slots={chart.slots}
            start={day.start}
            step={tf * 60}
            futureFrom={chart.futureFrom}
            levels={levels}
            marks={marks}
            showVolume={prefs.show.volume}
            lines={[
              ...game.lines[sym],
              // Lines drawn on the other chart, reversed onto this one (moving or deleting them changes the original).
              ...game.lines[otherSym].map((l) => ({ ...l, id: `~${l.id}`, mirror: true, p1: mirrorPrice(day, otherSym, l.t1, l.p1), p2: mirrorPrice(day, otherSym, l.t2, l.p2) })),
            ]}
            showLines={prefs.show.lines}
            tool={tool}
            onLines={(lines) =>
              update((g) => ({
                ...g,
                lines: {
                  ...g.lines,
                  [sym]: lines.filter((l) => !l.mirror).map(({ mirror: _m, ...l }) => l),
                  [otherSym]: lines
                    .filter((l) => l.mirror)
                    .map(({ mirror: _m, ...l }) => ({ ...l, id: l.id.slice(1), p1: mirrorPrice(day, sym, l.t1, l.p1), p2: mirrorPrice(day, sym, l.t2, l.p2) })),
                },
              }))
            }
            onToolDone={() => {
              setTool("none");
              setMarkItem(null);
            }}
            fitKey={`${day.date}:${tf}:${sym}:${game.done ? "review" : "play"}`}
            focus={game.done && state.fills.length ? day.start + Math.max(0, state.fills[0].minute - 1) * 60 : null}
          />
          {pick ? (
            <ChartTicket
              sym={sym}
              price={pick.price}
              now={price}
              held={held}
              otherHeld={state.shares[sym === "TQQQ" ? "SQQQ" : "TQQQ"]}
              x={pick.x}
              y={pick.y}
              onClose={() => setPick(null)}
              onPlace={(order) => {
                place(order);
                setPick(null);
              }}
            />
          ) : null}
          </div>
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
          <JournalPanel
            journal={journal}
            startBalance={slotNow?.startBalance ?? game.balance}
            marking={markItem}
            focus={focusHabit}
            onFocus={(id) => setFocusHabit((f) => (f === id ? null : id))}
            onChange={saveJournal}
            onMark={(item) => {
              setMarkItem(item);
              setFocusHabit(item);
              setTool("mark");
              // The chart sits above the journal: bring it into view to drag the mark on it.
              document.querySelector(".sl-chartbox")?.scrollIntoView({ behavior: "smooth", block: "center" });
            }}
          />
        </section>

        <aside className="sl-panel">
          {slotNow?.status === "done" && !slotNow.actions ? null : (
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
          )}

          {game.done && result ? (
            <div className="sl-result">
              <h3>{longDate(day.date)}</h3>
              {slotNow?.status === "done" && !slotNow.actions ? (
                <>
                  {/* Finished before trades were saved with the day: show the recorded result, not a replay. */}
                  <p className={(slotNow.pl ?? 0) >= 0 ? "sl-big sl-up" : "sl-big sl-down"}>
                    {signed(slotNow.pl ?? 0)} <small>{pctText(slotNow.pct ?? 0)}</small>
                  </p>
                  <p className="sl-small">
                    {slotNow.trades ?? 0} trade{slotNow.trades === 1 ? "" : "s"}. This day was played before the game saved each day&apos;s trades, so they can&apos;t be drawn on the chart. Days you finish from now on keep them. You can still write the journal and mark the chart.
                  </p>
                </>
              ) : (
                <>
                  <p className={result.pl >= 0 ? "sl-big sl-up" : "sl-big sl-down"}>
                    {signed(result.pl)} <small>{pctText(result.pct)}</small>
                  </p>
                  <p className="sl-small">{result.pct >= 1 ? "Hit your 1% goal." : result.trades ? "Below your 1% goal." : "No trades this day."} Anything still held was sold at the close.</p>
                  <TradeList trades={result.state.trades} start={day.start} />
                </>
              )}
              <p className="sl-small">Account now {usd(career.balance)}.</p>
              <button type="button" className="sl-primary" onClick={backToWeek}>
                {week && weekDone(week) ? "See the week's report" : "Back to the week"}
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
                      <b>{o.sym}</b> {o.side} {o.kind} {o.trigger && o.trigger !== o.sym ? `when ${o.trigger} hits ` : ""}
                      {o.price?.toFixed(2)}
                      {o.side === "buy" ? ` · ${Math.round((o.fraction ?? 1) * 100)}%` : " · all"}
                      {o.side === "sell" && !o.trigger && !state.shares[o.sym] && state.shares[o.sym === "TQQQ" ? "SQQQ" : "TQQQ"] ? (
                        <span className="sl-warn">
                          You hold no {o.sym}, so this sells nothing.{" "}
                          <button type="button" className="text-btn" onClick={() => retarget(o)}>
                            Make it sell {o.sym === "TQQQ" ? "SQQQ" : "TQQQ"}
                          </button>
                        </span>
                      ) : null}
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
                    if (window.confirm("Skip this day? Its trades are dropped and it counts as $0.")) skipSlot(game.slot);
                  }}
                >
                  Skip day
                </button>
              </div>
              <p className="sl-small">Finish plays out the rest of the day: your working orders still fill, and anything held is sold at the close.</p>
            </>
          )}

        </aside>
      </div>

      {reports}
    </Shell>
  );
}

function WeekStrip({ week, career, openSlot, onPlay, onSkip, onSwap, onReview }: { week: { n: number; days: DaySlot[] }; career: Career; openSlot: number | null; onPlay: (slot: number) => void; onSkip: (slot: number) => void; onSwap: (slot: number) => void; onReview: (slot: number) => void }) {
  const now = playing(career);
  return (
    <div className="sl-week">
      <div className="sl-weekhead">
        <b>Week {week.n}</b>
        <span>Account {usd(career.balance)}</span>
      </div>
      <div className="sl-slots">
        {week.days.map((d, i) => {
          const busy = now !== null && now.slot !== i;
          return (
            <div key={i} className={`sl-slot sl-slot-${d.status}${openSlot === i ? " sl-slot-open" : ""}`}>
              <b>Day {i + 1}</b>
              {d.status === "done" ? (
                <>
                  <span className={(d.pl ?? 0) >= 0 ? "sl-up" : "sl-down"}>
                    {signed(d.pl ?? 0)} {pctText(d.pct ?? 0)}
                  </span>
                  <small>{longDate(d.date)}</small>
                  {openSlot === i ? null : (
                    <span className="sl-slotbtns">
                      <button type="button" className="text-btn" disabled={busy} onClick={() => onReview(i)} title="Look at the day again and fill in the journal">
                        Review{d.journal ? "" : " · journal"}
                      </button>
                    </span>
                  )}
                </>
              ) : d.status === "skipped" ? (
                <small>Skipped</small>
              ) : (
                <>
                  <small>{d.status === "playing" ? "In progress" : "Date hidden"}</small>
                  {openSlot === i ? (
                    <span className="sl-slotbtns">
                      <button type="button" className="text-btn" onClick={() => onSwap(i)} title="Swap for a different random day">
                        ↻ New day
                      </button>
                    </span>
                  ) : (
                    <span className="sl-slotbtns">
                      <button type="button" className="sl-buy" disabled={busy} onClick={() => onPlay(i)} title={busy ? "Finish or skip the day in progress first" : undefined}>
                        {d.status === "playing" ? "Resume" : "Play"}
                      </button>
                      {d.status === "new" ? (
                        <button type="button" className="text-btn" onClick={() => onSkip(i)}>
                          Skip
                        </button>
                      ) : null}
                      <button type="button" className="text-btn" disabled={busy} onClick={() => onSwap(i)} title="Swap for a different random day">
                        ↻
                      </button>
                    </span>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SummaryGrid({ s }: { s: Summary }) {
  return (
    <div className="sl-sumgrid">
      <div>
        <span>Start → end</span>
        <b>
          {usd(s.startBalance)} → {usd(s.endBalance)}
        </b>
      </div>
      <div>
        <span>Result</span>
        <b className={s.pl >= 0 ? "sl-up" : "sl-down"}>
          {signed(s.pl)} {pctText(s.pct)}
        </b>
      </div>
      <div>
        <span>Days played / skipped</span>
        <b>
          {s.played} / {s.skipped}
        </b>
      </div>
      <div>
        <span>Green days</span>
        <b>
          {s.wins} of {s.played}
        </b>
      </div>
      <div>
        <span>Hit 1%</span>
        <b>
          {s.goalDays} of {s.played}
        </b>
      </div>
      <div>
        <span>Average day</span>
        <b className={s.avgPct >= 0 ? "sl-up" : "sl-down"}>{pctText(s.avgPct)}</b>
      </div>
      <div>
        <span>Best day</span>
        <b>{s.best ? `${pctText(s.best.pct ?? 0)} · ${longDate(s.best.date)}` : "—"}</b>
      </div>
      <div>
        <span>Worst day</span>
        <b>{s.worst ? `${pctText(s.worst.pct ?? 0)} · ${longDate(s.worst.date)}` : "—"}</b>
      </div>
      <div>
        <span>Trades</span>
        <b>{s.trades}</b>
      </div>
    </div>
  );
}

function WeekReport({ week, career, onNext }: { week: { n: number; days: DaySlot[]; startBalance: number; dealtAt: number }; career: Career; onNext: () => void }) {
  const s = weekSummary(week);
  const months = monthSummaries(career);
  const month = months[months.length - 1];
  const monthJustEnded = month?.complete && month.weeks[month.weeks.length - 1] === week.n;
  return (
    <section className="sl-report">
      <h3>Week {week.n} report</h3>
      <SummaryGrid s={s} />
      <JournalTable days={week.days} />
      {monthJustEnded ? (
        <>
          <h3>
            Month {month.month} report <small>(weeks {month.weeks[0]}–{month.weeks[month.weeks.length - 1]})</small>
          </h3>
          <SummaryGrid s={month} />
          <JournalTable days={career.weeks.filter((w) => month.weeks.includes(w.n)).flatMap((w) => w.days)} />
        </>
      ) : null}
      <button type="button" className="sl-primary" onClick={onNext}>
        Start week {week.n + 1}
      </button>
    </section>
  );
}

/**
 * Plain-text write-up of every played day (trades with times and prices, orders placed, journal), to paste into a
 * chat for a review. The dates are included so the real candles can be looked up.
 */
function reviewText(career: Career, days: SlideDay[]): string {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const out: string[] = [`Slide game review: account ${usd(career.start)} -> ${usd(career.balance)}`];
  career.weeks.forEach((w) =>
    w.days.forEach((slot, i) => {
      if (slot.status !== "done") return;
      const data = byDate.get(slot.date);
      out.push("", `=== Week ${w.n} Day ${i + 1}: ${slot.date} (${longDate(slot.date)}) ===`);
      out.push(`Start ${usd(slot.startBalance ?? 0)} -> end ${usd(slot.endBalance ?? 0)}: ${signed(slot.pl ?? 0)} (${pctText(slot.pct ?? 0)}), ${slot.trades ?? 0} trades`);
      if (data && slot.actions?.length) {
        const t = (m: number) => clock(data.start + m * 60);
        out.push("Orders (time placed):");
        for (const a of slot.actions) {
          if (a.type === "cancel") out.push(`  ${t(a.at)} cancel ${a.id}`);
          else {
            const o = a.order;
            const watch = o.trigger && o.trigger !== o.sym ? ` (when ${o.trigger} hits it)` : "";
            out.push(`  ${t(a.at)} ${o.side} ${o.sym} ${o.kind}${o.price !== undefined ? ` @ ${o.price.toFixed(2)}${watch}` : ""}${o.side === "buy" ? ` ${Math.round((o.fraction ?? 1) * 100)}%` : ""} [${o.id}]`);
          }
        }
        const end = finish(data, slot.actions, slot.startBalance ?? career.start);
        out.push("Fills:");
        for (const f of end.state.fills) out.push(`  ${t(f.minute)} ${f.side} ${f.shares} ${f.sym} @ ${f.price.toFixed(2)} (${f.kind}${f.reason ? `, ${f.reason}` : ""})`);
        out.push("Trades:");
        for (const tr of end.state.trades)
          out.push(`  ${tr.sym} ${tr.shares} sh ${t(tr.entryMinute)} @ ${tr.entry.toFixed(2)} -> ${tr.open ? "close" : t(tr.exitMinute)} @ ${tr.exit.toFixed(2)}: ${signed(tr.pl)} (${pctText(tr.pct)})`);
      } else out.push("(Trades not saved for this day: it was played before the game kept them.)");
      const j = slot.journal ? normalizeJournal(slot.journal) : null;
      if (j) {
        if (j.notes.trim()) out.push(`Notes: ${j.notes.trim()}`);
        out.push(`Checklist: ${CHECKS.map((c) => `${c.label} = ${j.checks[c.id] ?? "-"}`).join("; ")}`);
        const shares = markShares(j.marks);
        for (const m of j.marks) {
          const when = (s: number) => (data ? clock(s) : String(s));
          const sh = shares.get(m.id);
          out.push(
            `  Mark on "${checkLabel(m.item)}" ${m.sym} ${when(m.t1)} ${m.p1.toFixed(2)} -> ${when(m.t2)} ${m.p2.toFixed(2)}: ${m.effect}${m.flip ? " (result went against the answer)" : ""}${sh?.shared.length ? `, same move as ${sh.shared.map(checkLabel).join(", ")}` : ""}`,
          );
        }
      }
    }),
  );
  return out.join("\n");
}

function CopyReview({ career, days }: { career: Career; days: SlideDay[] }) {
  const [state, setState] = useState<"idle" | "copied" | "show">("idle");
  const text = useMemo(() => reviewText(career, days), [career, days]);
  if (!career.weeks.some((w) => w.days.some((d) => d.status === "done"))) return null;
  return (
    <div className="sl-copyreview">
      <button
        type="button"
        className="sl-primary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setState("copied");
          } catch {
            setState("show");
          }
        }}
      >
        📋 Copy my days for a review
      </button>
      <span className="sl-small">{state === "copied" ? " Copied. Paste it into the chat with Claude." : " Your trades, orders and journal as text, to paste into a chat."}</span>
      {state === "show" ? <textarea className="sl-notes" readOnly value={text} onFocus={(e) => e.currentTarget.select()} /> : null}
    </div>
  );
}

function Reports({ career, days, onReset }: { career: Career; days: SlideDay[]; onReset: () => void }) {
  const months = monthSummaries(career);
  const total = career.balance - career.start;
  return (
    <section className="sl-history">
      <h3>Account</h3>
      <p className="sl-acctline">
        Started with {usd(career.start)} · now <b>{usd(career.balance)}</b>{" "}
        <span className={total >= 0 ? "sl-up" : "sl-down"}>
          {signed(total)} {pctText((total / career.start) * 100)}
        </span>
      </p>
      <h3>Weeks</h3>
      <div className="sl-tablewrap">
        <table className="sl-table">
          <thead>
            <tr>
              <th>Week</th>
              <th>Played</th>
              <th>Skipped</th>
              <th>P/L</th>
              <th>%</th>
              <th>Hit 1%</th>
              <th>End balance</th>
            </tr>
          </thead>
          <tbody>
            {[...career.weeks].reverse().map((w) => {
              const s = weekSummary(w);
              return (
                <tr key={w.n}>
                  <td>
                    {w.n}
                    {weekDone(w) ? "" : " (in progress)"}
                  </td>
                  <td>{s.played}</td>
                  <td>{s.skipped}</td>
                  <td className={s.pl >= 0 ? "sl-up" : "sl-down"}>{signed(s.pl)}</td>
                  <td className={s.pct >= 0 ? "sl-up" : "sl-down"}>{pctText(s.pct)}</td>
                  <td>{s.goalDays}</td>
                  <td>{usd(s.endBalance)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <h3>Months (4 weeks each)</h3>
      <div className="sl-tablewrap">
        <table className="sl-table">
          <thead>
            <tr>
              <th>Month</th>
              <th>Weeks</th>
              <th>Played</th>
              <th>P/L</th>
              <th>%</th>
              <th>Green days</th>
              <th>Hit 1%</th>
              <th>Avg day</th>
              <th>End balance</th>
            </tr>
          </thead>
          <tbody>
            {[...months].reverse().map((m) => (
              <tr key={m.month}>
                <td>
                  {m.month}
                  {m.complete ? "" : " (in progress)"}
                </td>
                <td>
                  {m.weeks[0]}–{m.weeks[m.weeks.length - 1]}
                </td>
                <td>{m.played}</td>
                <td className={m.pl >= 0 ? "sl-up" : "sl-down"}>{signed(m.pl)}</td>
                <td className={m.pct >= 0 ? "sl-up" : "sl-down"}>{pctText(m.pct)}</td>
                <td>
                  {m.wins} of {m.played}
                </td>
                <td>{m.goalDays}</td>
                <td className={m.avgPct >= 0 ? "sl-up" : "sl-down"}>{pctText(m.avgPct)}</td>
                <td>{usd(m.endBalance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <JournalReports career={career} />
      <CopyReview career={career} days={days} />
      <button type="button" className="text-btn sl-reset" onClick={onReset}>
        Reset account to {usd(START_BALANCE)}
      </button>
    </section>
  );
}

/** Ticket opened by clicking a price on the chart: limit or stop orders at that price, working from the next candle. */
function ChartTicket({ sym, price, now, held, otherHeld, x, y, onClose, onPlace }: { sym: Sym; price: number; now: number; held: number; otherHeld: number; x: number; y: number; onClose: () => void; onPlace: (order: Omit<Order, "id">) => void }) {
  const other: Sym = sym === "TQQQ" ? "SQQQ" : "TQQQ";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const below = price <= now;
  const buyKind = below ? "limit" : "stop";
  const sellKind = below ? "stop" : "limit";
  const pct = ((price / now - 1) * 100).toFixed(2);
  return (
    <div className="sl-pick" style={{ left: Math.max(8, x - 110), top: Math.max(8, y + 14) }} role="dialog" aria-label={`Order at ${price.toFixed(2)}`}>
      <div className="sl-pickhead">
        <b>
          {sym} @ {price.toFixed(2)}
        </b>
        <small>
          {Number(pct) >= 0 ? "+" : ""}
          {pct}% from now
        </small>
        <button type="button" className="sl-x" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="sl-pickrow">
        <span>Buy {buyKind}</span>
        {[0.5, 1].map((fraction) => (
          <button key={fraction} type="button" className="sl-buy" onClick={() => onPlace({ sym, side: "buy", kind: buyKind, price, fraction })}>
            {fraction * 100}%
          </button>
        ))}
      </div>
      {held > 0 || otherHeld === 0 ? (
        <div className="sl-pickrow">
          <span>Sell {sellKind}</span>
          <button type="button" className="sl-sell" onClick={() => onPlace({ sym, side: "sell", kind: sellKind, price })}>
            Sell {sym}
            {held ? ` ${held}` : ""}
          </button>
        </div>
      ) : null}
      {otherHeld > 0 ? (
        <div className="sl-pickrow">
          <span>Sell {other}</span>
          <button type="button" className="sl-sell" onClick={() => onPlace({ sym: other, trigger: sym, side: "sell", kind: sellKind, price })}>
            Sell {other} {otherHeld}
          </button>
        </div>
      ) : null}
      <div className="sl-pickrow">
        <span>Buy {other}</span>
        {[0.5, 1].map((fraction) => (
          <button key={fraction} type="button" className="sl-buy sl-ghost" onClick={() => onPlace({ sym: other, trigger: sym, side: "buy", kind: buyKind, price, fraction })}>
            {fraction * 100}%
          </button>
        ))}
      </div>
      <p className="sl-small">
        Every order here fires when {sym} {below ? "falls" : "rises"} to {price.toFixed(2)}, from the next candle on. Cancel any time with ✕.
      </p>
    </div>
  );
}

/** Per-day journal: free notes, the yes/no habit checklist, and chart marks that put a % on each habit. */
function JournalPanel({ journal, startBalance, marking, focus, onFocus, onChange, onMark }: { journal: Journal; startBalance: number; marking: string | null; focus: string | null; onFocus: (id: string) => void; onChange: (j: Journal) => void; onMark: (item: string) => void }) {
  const [notes, setNotes] = useState(journal.notes);
  useEffect(() => setNotes(journal.notes), [journal.notes]);
  const setCheck = (id: string, v: "yes" | "no") => {
    const checks = { ...journal.checks };
    if (checks[id] === v) delete checks[id];
    else checks[id] = v;
    onChange({ ...journal, checks });
  };
  const usdOf = (pct: number) => `${pct >= 0 ? "+" : "−"}$${Math.round((Math.abs(pct) / 100) * startBalance).toLocaleString("en-US")}`;
  const remove = (id: string) => onChange({ ...journal, marks: journal.marks.filter((x) => x.id !== id).map((x) => (x.same === id ? { ...x, same: undefined } : x)) });
  // Link a mark to another as the same move, or unlink it from everything (then it never merges on overlap either).
  const link = (id: string, to: string) => {
    if (!to) return;
    if (to === "__none")
      return onChange({ ...journal, marks: journal.marks.map((x) => (x.id === id ? { ...x, same: undefined, solo: true } : x.same === id ? { ...x, same: undefined } : x)) });
    onChange({ ...journal, marks: journal.marks.map((x) => (x.id === id ? { ...x, same: to, solo: undefined } : x.id === to ? { ...x, solo: undefined } : x)) });
  };
  // A move marked on two habits counts once, split between them.
  const shares = markShares(journal.marks);
  const share = (m: Journal["marks"][number]) => shares.get(m.id)?.pct ?? markSigned(m);
  const net = journal.marks.reduce((a, m) => a + share(m), 0);
  const loose = journal.marks.filter((m) => !m.item);
  const chip = (m: Journal["marks"][number]) => {
    const v = share(m);
    const with_ = shares.get(m.id)?.shared ?? [];
    const tip = with_.length
      ? `Same move as a mark on ${with_.map(checkLabel).join(", ")}: counted once (${Math.abs(markSigned(m)).toFixed(2)}% here), split between them. Tap to show this habit's marks.`
      : "Tap to show this habit's marks on the chart";
    return (
      <span key={m.id} className={`sl-markchip sl-markchip-${m.effect}${m.flip ? " sl-markchip-flip" : ""}`}>
        <span title={tip} role="button" tabIndex={0} style={{ cursor: "pointer" }} onClick={() => m.item && onFocus(m.item)}>
          {usdOf(v)} <small>({Math.abs(v).toFixed(2)}%)</small>
          {with_.length ? <small className="sl-shared"> · shared ÷{with_.length + 1}</small> : null}
        </span>
        <button
          type="button"
          aria-pressed={Boolean(m.flip)}
          aria-label="Result went the other way"
          title={
            journal.checks[m.item] === "yes"
              ? m.flip
                ? "Followed it, but it still cost me. Tap to count it as saved again."
                : "Followed it but it still cost me? Tap to count this one as a cost."
              : m.flip
                ? "Broke it, but it worked out. Tap to count it as a cost again."
                : "Broke it but it worked out? Tap to count this one as a gain."
          }
          onClick={() => onChange({ ...journal, marks: journal.marks.map((x) => (x.id === m.id ? { ...x, flip: !x.flip } : x)) })}
        >
          ±
        </button>
        <select
          className="sl-link"
          aria-label="Same move as another mark"
          title="Same move as a mark on another habit? Pick it so the move counts once, split between them."
          value=""
          onChange={(e) => link(m.id, e.target.value)}
        >
          <option value="">🔗</option>
          {with_.length ? <option value="__none">Not the same move (unlink)</option> : null}
          {journal.marks
            .filter((x) => x.id !== m.id && x.item && x.item !== m.item)
            .map((x) => (
              <option key={x.id} value={x.id}>
                Same move as {checkShort(x.item)} {usdOf(markSigned(x))}
              </option>
            ))}
        </select>
        <button type="button" aria-label="Remove mark" onClick={() => remove(m.id)}>
          ✕
        </button>
      </span>
    );
  };
  return (
    <section className="sl-journal">
      <h3>Journal</h3>
      <textarea
        className="sl-notes"
        placeholder="What did you do right? What would you do differently? Anything you noticed about this day…"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        onBlur={() => notes !== journal.notes && onChange({ ...journal, notes })}
      />
      {marking ? <p className="sl-hint sl-marking">Drag on the chart over the move this habit made or saved you. Esc cancels.</p> : null}
      <div className="sl-tablewrap">
        <table className="sl-checks">
          <thead>
            <tr>
              <th>Habit</th>
              <th>Yes</th>
              <th>No</th>
              <th>+ saved / − cost</th>
            </tr>
          </thead>
          <tbody>
            {CHECKS.map((c, i) => (
              <tr key={c.id} className={focus === c.id ? "sl-hfocus" : undefined}>
                <td title={c.hint}>
                  <button type="button" className="sl-hname" aria-pressed={focus === c.id} title={`${c.hint}. Tap to show only this habit's marks on the chart (drag them to edit).`} onClick={() => onFocus(c.id)}>
                    <span className="sl-hnum">{i + 1}</span> {c.label}
                    {focus === c.id ? <span className="sl-hshow"> · showing</span> : null}
                  </button>
                </td>
                {(["yes", "no"] as const).map((v) => (
                  <td key={v}>
                    <button type="button" className={`sl-yn sl-yn-${v}`} aria-pressed={journal.checks[c.id] === v} aria-label={`${c.label}: ${v}`} onClick={() => setCheck(c.id, v)}>
                      {journal.checks[c.id] === v ? (v === "yes" ? "✓" : "✗") : ""}
                    </button>
                  </td>
                ))}
                <td>
                  <div className="sl-marks">
                    {journal.marks.filter((m) => m.item === c.id).map(chip)}
                    <button type="button" className={marking === c.id ? "sl-markbtn sl-markbtn-on" : "sl-markbtn"} onClick={() => onMark(c.id)} title="Measure on the chart what this habit saved or cost you">
                      📏
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {loose.length ? (
              <tr>
                <td>Older marks: pick a habit</td>
                <td colSpan={3}>
                  <div className="sl-marks">
                    {loose.map((m) => (
                      <span key={m.id} className="sl-marks">
                        {chip(m)}
                        <select aria-label="Habit for this mark" value="" onChange={(e) => onChange({ ...journal, marks: journal.marks.map((x) => (x.id === m.id ? { ...x, item: e.target.value } : x)) })}>
                          <option value="">Habit…</option>
                          {CHECKS.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </span>
                    ))}
                  </div>
                </td>
              </tr>
            ) : null}
          </tbody>
          {journal.marks.length ? (
            <tfoot>
              <tr>
                <td colSpan={3}>Net from habits</td>
                <td className={net >= 0 ? "sl-up" : "sl-down"}>
                  <b>
                    {net >= 0 ? "+" : "−"}
                    {Math.abs(net).toFixed(2)}% ≈ {usdOf(net)}
                  </b>
                </td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      <p className="sl-small">Tap a box again to clear it. 📏 measures a move on the chart: Yes counts it as saved (+), No as cost (−); tap ± on a mark when the result went the other way (followed it but it still cost, or broke it and got lucky). Same move on two habits? Tap 🔗 on one mark and pick the other, or tap 📏 and then tap the existing mark's label on the chart: it counts once, split between them. Mark each move on one habit only. Tap a habit&apos;s name (or a mark&apos;s label on the chart) to show only its marks; then drag a mark&apos;s ends or its label to fix it. Tap the name again to show all. ≈$ is that % of the day&apos;s starting balance (as if all in).</p>
    </section>
  );
}

const pct1 = (v: number | null) => (v === null ? "—" : `${Math.round(v)}%`);
const usd0 = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;

/** The habit table for a set of days: how often each was followed and what the marks say it cost or gained. */
function JournalTable({ days }: { days: JournalDay[] }) {
  const r = journalReport(days);
  if (!r.journaled) return <p className="sl-small">No journal entries for these days yet.</p>;
  return (
    <div className="sl-tablewrap">
      <table className="sl-table sl-jtable">
        <thead>
          <tr>
            <th>Habit</th>
            <th>Yes</th>
            <th>No</th>
            <th>Followed</th>
            <th>Cost</th>
            <th>Gained</th>
          </tr>
        </thead>
        <tbody>
          {r.rows.map((row) => (
            <tr key={row.id}>
              <td>{row.label}</td>
              <td>{row.yes}</td>
              <td>{row.no}</td>
              <td className={row.followed === null ? "" : row.followed >= 80 ? "sl-up" : row.followed < 50 ? "sl-down" : ""}>{pct1(row.followed)}</td>
              <td className={row.cost ? "sl-down" : ""}>
                {row.cost ? `−${row.cost.toFixed(2)}% · ${usd0(row.costUsd)}` : "—"}
                {row.paidUsd ? <small className="sl-sub">{usd0(row.paidUsd)} of it while following (the rule&apos;s price)</small> : null}
              </td>
              <td className={row.gain ? "sl-up" : ""}>
                {row.gain ? `+${row.gain.toFixed(2)}% · ${usd0(row.gainUsd)}` : "—"}
                {row.luckUsd ? <small className="sl-sub">{usd0(row.luckUsd)} of it while breaking it (luck)</small> : null}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4}>
              {r.journaled} day{r.journaled === 1 ? "" : "s"} journaled · net from marks
            </td>
            <td colSpan={2} className={r.netPct >= 0 ? "sl-up" : "sl-down"}>
              {r.netPct >= 0 ? "+" : "−"}
              {Math.abs(r.netPct).toFixed(2)}% · {r.netUsd >= 0 ? "+" : "−"}
              {usd0(Math.abs(r.netUsd))}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Journal report for all time, a month, or a week, with the notes written for those days. */
function JournalReports({ career }: { career: Career }) {
  const [scope, setScope] = useState("all");
  const months = monthSummaries(career);
  const weeks = scope === "all" ? career.weeks : scope.startsWith("m") ? career.weeks.filter((w) => months[Number(scope.slice(1)) - 1]?.weeks.includes(w.n)) : career.weeks.filter((w) => w.n === Number(scope.slice(1)));
  const days = weeks.flatMap((w) => w.days.map((d, i) => ({ ...d, week: w.n, slot: i }))).filter((d) => d.status === "done");
  const noted = days.filter((d) => d.journal?.notes.trim());
  return (
    <>
      <h3>Journal report</h3>
      <label className="sl-scope">
        Show{" "}
        <select value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">All time</option>
          {months.map((m) => (
            <option key={`m${m.month}`} value={`m${m.month}`}>
              Month {m.month}
            </option>
          ))}
          {[...career.weeks].reverse().map((w) => (
            <option key={`w${w.n}`} value={`w${w.n}`}>
              Week {w.n}
            </option>
          ))}
        </select>
      </label>
      <JournalTable days={days} />
      {noted.length ? (
        <details className="sl-notelist">
          <summary>Notes ({noted.length})</summary>
          {noted.map((d) => (
            <div key={`${d.week}-${d.slot}`} className="sl-noteitem">
              <b>
                Week {d.week} · Day {d.slot + 1} · {longDate(d.date)}
              </b>{" "}
              <span className={(d.pl ?? 0) >= 0 ? "sl-up" : "sl-down"}>
                {signed(d.pl ?? 0)} {pctText(d.pct ?? 0)}
              </span>
              <p>{d.journal?.notes}</p>
            </div>
          ))}
        </details>
      ) : null}
    </>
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
    <div className="shell sl-shell">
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
