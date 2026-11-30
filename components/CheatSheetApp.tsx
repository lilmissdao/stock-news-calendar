"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Half-size cheat sheet: shares for ½, ¼ and all of a balance across a $10 price range for TQQQ and SQQQ.
 * Typing either price fills the other. Both funds reset daily from their closes (TQQQ = close × (1 + 3q),
 * SQQQ = close × (1 − 3q)), so with yesterday's closes the fill is exact to a few cents; without them the move is
 * taken from the prices already in the boxes, the same % the other way.
 */

type Ticker = "tqqq" | "sqqq";
type Sheet = { balance: number; step: number; tqqq: number; sqqq: number; closeT: number | null; closeS: number | null; auto: Ticker | null };

const KEY = "snc-cheat-sheet:v1";
const START: Sheet = { balance: 31000, step: 0.25, tqqq: 70, sqqq: 38, closeT: null, closeS: null, auto: null };
const STEPS = [0.1, 0.25, 0.5];

function num(text: string): number | null {
  const value = Number(String(text).replace(/[$,\s]/g, ""));
  return Number.isFinite(value) && value > 0 ? value : null;
}

const money = (value: number) => `$${Math.round(value).toLocaleString("en-US")}`;
const shares = (cash: number, price: number) => Math.floor(cash / price).toLocaleString("en-US");
const other = (id: Ticker): Ticker => (id === "tqqq" ? "sqqq" : "tqqq");

function linked(sheet: Sheet): boolean {
  return (sheet.closeT ?? 0) > 0 && (sheet.closeS ?? 0) > 0;
}

/** The other ticker's price after `from` moves to `value`, measured from the closes or from `start`. */
function derive(sheet: Sheet, from: Ticker, value: number, start: Record<Ticker, number>): Sheet {
  const next = { ...sheet, [from]: value, auto: null } as Sheet;
  const to = other(from);
  const close = (id: Ticker) => (id === "tqqq" ? sheet.closeT : sheet.closeS) ?? 0;
  const fromRef = linked(sheet) ? close(from) : start[from];
  const toRef = linked(sheet) ? close(to) : start[to];
  if (!(fromRef > 0) || !(toRef > 0)) return next;
  const filled = toRef * (1 - (value / fromRef - 1));
  return filled > 0 ? { ...next, [to]: Math.round(filled * 100) / 100, auto: to } : next;
}

/** A number box that keeps what's typed while it has focus and shows the sheet's value otherwise. */
function NumberBox({ id, value, digits, onValue, onFocus, className, label, placeholder }: { id: string; value: number | null; digits: number; onValue: (value: number | null) => void; onFocus?: () => void; className?: string; label?: string; placeholder?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = value === null ? "" : digits === 0 ? Math.round(value).toLocaleString("en-US") : value.toFixed(digits);
  return (
    <input
      id={id}
      className={className}
      inputMode="decimal"
      autoComplete="off"
      aria-label={label}
      placeholder={placeholder}
      value={draft ?? shown}
      onFocus={() => {
        setDraft(shown);
        onFocus?.();
      }}
      onBlur={() => setDraft(null)}
      onChange={(event) => {
        setDraft(event.target.value);
        onValue(num(event.target.value));
      }}
    />
  );
}

function Ladder({ id, sheet, start, onPrice }: { id: Ticker; sheet: Sheet; start: React.MutableRefObject<Record<Ticker, number>>; onPrice: (value: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const center = sheet[id];
  const step = sheet.step;
  const now = Math.round(center / step) * step;
  const rows: number[] = [];
  for (let p = Math.max(step, Math.round((center - 5) / step) * step); p <= center + 5 + 1e-9; p += step) rows.push(Math.round(p * 100) / 100);
  // Highest price at the top, like a chart's price axis.
  rows.reverse();
  // Open on the "now" row, in the middle of the table's window.
  useEffect(() => {
    const el = box.current;
    const row = el?.querySelector<HTMLTableRowElement>("tr.cs-on");
    if (el && row) el.scrollTop = Math.max(0, row.offsetTop - el.clientHeight / 2 + row.offsetHeight / 2);
  }, [center, step]);
  return (
    <section className={`cs-ladder cs-${id}`} aria-label={id.toUpperCase()}>
      <header>
        <h3>{id.toUpperCase()}</h3>
        <label className="cs-now">
          {sheet.auto === id ? <span className="cs-auto">auto</span> : null}
          Price now
          <NumberBox
            id={`cs-center-${id}`}
            value={sheet[id]}
            digits={2}
            onFocus={() => {
              start.current = { tqqq: sheet.tqqq, sqqq: sheet.sqqq };
            }}
            onValue={(value) => {
              if (value) onPrice(value);
            }}
          />
        </label>
      </header>
      <div className="cs-scroll" ref={box}>
        <table>
          <thead>
            <tr>
              <th>Price</th>
              <th>½ shares</th>
              <th>¼</th>
              <th>All</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((price) => (
              <tr key={price} className={[Math.abs(price - now) < 1e-9 ? "cs-on" : "", Math.abs(price - Math.round(price)) < 1e-9 ? "cs-whole" : ""].join(" ").trim() || undefined}>
                <td className="cs-p">
                  ${price.toFixed(2)}
                  {Math.abs(price - now) < 1e-9 ? <span className="cs-tag"> now</span> : null}
                </td>
                <td className="cs-h">{shares(sheet.balance / 2, price)}</td>
                <td className="cs-q">{shares(sheet.balance / 4, price)}</td>
                <td className="cs-q">{shares(sheet.balance, price)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function CheatSheetApp() {
  const [sheet, setSheet] = useState<Sheet>(START);
  const [ready, setReady] = useState(false);
  const start = useRef<Record<Ticker, number>>({ tqqq: START.tqqq, sqqq: START.sqqq });

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || "{}") as Partial<Sheet>;
      setSheet((current) => ({ ...current, ...saved }));
    } catch {
      /* Private mode can refuse storage. */
    }
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(sheet));
    } catch {
      /* Private mode can refuse storage. */
    }
  }, [sheet, ready]);

  const balanceBar = (where: string) => (
    <div className="cs-bal">
      <label htmlFor={`cs-balance-${where}`}>Balance</label>
      <span className="cs-money">
        <span>$</span>
        <NumberBox id={`cs-balance-${where}`} value={sheet.balance} digits={0} label="Balance" onValue={(value) => value && setSheet((s) => ({ ...s, balance: value }))} />
      </span>
      <span className="cs-half">
        Half = <b>{money(sheet.balance / 2)}</b>
      </span>
      {where === "top" ? (
        <span className="cs-steps" role="group" aria-label="Price step">
          Step
          {STEPS.map((step) => (
            <button key={step} type="button" aria-pressed={sheet.step === step} onClick={() => setSheet((s) => ({ ...s, step }))}>
              {Math.round(step * 100)}¢
            </button>
          ))}
        </span>
      ) : null}
    </div>
  );

  const onPrice = (id: Ticker) => (value: number) => setSheet((s) => derive(s, id, value, start.current));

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
            <a href="/cheat-sheet" aria-current="page">
              Cheat sheet
            </a>
          </nav>
        </div>
      </header>
      <main className="cs-main">
        <h2>Half-size cheat sheet</h2>
        <p className="cs-lede">Shares for half, a quarter and all of your balance across a $10 price range. Type either price and the other fills in.</p>
        {balanceBar("top")}
        <div className="cs-close" role="group" aria-label="Prior close">
          <b>Prior close</b>
          <label>
            TQQQ <NumberBox id="cs-close-tqqq" value={sheet.closeT} digits={2} placeholder="—" onValue={(value) => setSheet((s) => ({ ...s, closeT: value }))} />
          </label>
          <label>
            SQQQ <NumberBox id="cs-close-sqqq" value={sheet.closeS} digits={2} placeholder="—" onValue={(value) => setSheet((s) => ({ ...s, closeS: value }))} />
          </label>
          <span className="cs-link">{linked(sheet) ? "Linked to the closes: type either price, the other fills in" : "Linked by % move. Add both closes for the most accurate fill"}</span>
          {sheet.closeT || sheet.closeS ? (
            <button type="button" onClick={() => setSheet((s) => ({ ...s, closeT: null, closeS: null }))}>
              Clear
            </button>
          ) : null}
        </div>
        <div className="cs-grid">
          <Ladder id="tqqq" sheet={sheet} start={start} onPrice={onPrice("tqqq")} />
          <Ladder id="sqqq" sheet={sheet} start={start} onPrice={onPrice("sqqq")} />
        </div>
        {balanceBar("bottom")}
        <p className="cs-note">
          Shares are rounded down so an order never needs more cash than you have. Each ladder runs $5 below to $5 above the price now and opens on that row. The filled-in price moves the same % as the one you typed, the other way: from yesterday&apos;s closes it&apos;s usually within a few cents; without them it can drift a few cents over a big move. Everything stays saved on this device.
        </p>
      </main>
    </div>
  );
}
