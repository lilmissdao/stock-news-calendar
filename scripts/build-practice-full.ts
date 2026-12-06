/**
 * Builds public/practice-market.json with full trading days for the practice game: every 1-minute TQQQ and SQQQ bar
 * from 9:30 to the close (4:00 PM ET, or 1:00 PM on half days), each minute's volume for VWAP, the pre-market high
 * and low (4:00–9:29 ET), and the day's and prior day's daily bars for the prior-day lines.
 *
 * Usage:
 *   npx tsx scripts/build-practice-full.ts                 add any trading days since the last one in the file
 *   npx tsx scripts/build-practice-full.ts YYYY-MM-DD ...  add these days
 *   npx tsx scripts/build-practice-full.ts --random 40     add 40 random trading days from the last 6 months
 *   npx tsx scripts/build-practice-full.ts --random 100 --months 24   ... from the last 24 months
 * Days already in the file are kept as they are and in the same order, so saved games (which store a day by its
 * position) still point at the same day. New days go after them.
 *
 * Auth: Alpaca's APCA-API-KEY-ID and APCA-API-SECRET-KEY headers, from APCA_API_KEY_ID / APCA_API_SECRET_KEY when set,
 * otherwise added by the cloud environment's network secrets. The free plan serves SIP data once it's 15 minutes old.
 */
import { readFile, writeFile } from "node:fs/promises";

type Ohlc = [number, number, number, number];
type Bar = { t: string; o: number; h: number; l: number; c: number; v: number };
const API = "https://data.alpaca.markets/v2/stocks/bars";
const SYMBOLS = ["TQQQ", "SQQQ"] as const;
const OPEN = 9 * 60 + 30;

function headers(): Record<string, string> {
  const id = process.env.APCA_API_KEY_ID;
  const secret = process.env.APCA_API_SECRET_KEY;
  return id && secret ? { "APCA-API-KEY-ID": id, "APCA-API-SECRET-KEY": secret } : {};
}

async function bars(timeframe: string, start: string, end: string): Promise<Record<string, Bar[]>> {
  const out: Record<string, Bar[]> = { TQQQ: [], SQQQ: [] };
  let token: string | null = null;
  for (let page = 0; page < 200; page += 1) {
    const params = new URLSearchParams({ symbols: SYMBOLS.join(","), timeframe, start, end, limit: "10000", adjustment: "split", feed: "sip", sort: "asc" });
    if (token) params.set("page_token", token);
    const response = await fetch(`${API}?${params}`, { headers: headers() });
    if (response.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      page -= 1;
      continue;
    }
    if (!response.ok) throw new Error(`Alpaca ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const body = (await response.json()) as { bars?: Record<string, Bar[]> | null; next_page_token?: string | null };
    for (const [symbol, list] of Object.entries(body.bars ?? {})) out[symbol]?.push(...list);
    token = body.next_page_token ?? null;
    if (!token) return out;
  }
  throw new Error("Too many pages");
}

const px = (value: number) => Math.round(value * 10000) / 10000;
const ohlc = (bar: Bar): Ohlc => [px(bar.o), px(Math.max(bar.h, bar.o, bar.c)), px(Math.min(bar.l, bar.o, bar.c)), px(bar.c)];

const etFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
function et(iso: string): { date: string; minute: number } {
  const parts = Object.fromEntries(etFormat.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: (Number(parts.hour) % 24) * 60 + Number(parts.minute) };
}

/** One bar per minute from 9:30 to the close; a minute with no trades repeats the last close with no volume. */
function session(list: Bar[], date: string, close: number): { bars: Ohlc[]; vol: number[] } {
  const byMinute = new Map<number, Bar>();
  for (const bar of list) {
    const at = et(bar.t);
    if (at.date === date && at.minute >= OPEN && at.minute < close) byMinute.set(at.minute - OPEN, bar);
  }
  const out: Ohlc[] = [];
  const vol: number[] = [];
  let prior: Ohlc | null = null;
  for (let minute = 0; minute < close - OPEN; minute += 1) {
    const bar = byMinute.get(minute);
    if (bar) prior = ohlc(bar);
    else if (prior) prior = [prior[3], prior[3], prior[3], prior[3]];
    if (!prior) continue;
    out.push(prior);
    vol.push(bar ? bar.v : 0);
  }
  return { bars: out, vol };
}

async function main() {
  const path = new URL("../public/practice-market.json", import.meta.url);
  const previous = JSON.parse(await readFile(path, "utf8")) as { days: { date: string }[] };
  const have = new Set(previous.days.map((day) => day.date));
  const now = Date.now();
  const monthsAt = process.argv.indexOf("--months");
  const months = monthsAt >= 0 ? Math.max(1, Number(process.argv[monthsAt + 1] ?? 6)) : 6;
  const daily = await bars("1Day", new Date(now - (months * 31 + 20) * 24 * 3600 * 1000).toISOString(), new Date(now - 20 * 60 * 1000).toISOString());
  const tradingDays = daily.TQQQ.map((bar) => et(bar.t).date);
  const args = process.argv.slice(2);
  const asked = args.filter((arg) => /^\d{4}-\d{2}-\d{2}$/.test(arg));
  const randomAt = args.indexOf("--random");
  let dates: string[];
  if (randomAt >= 0) {
    const count = Number(args[randomAt + 1] ?? 40);
    const since = new Date(now - months * 30.5 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const pool = tradingDays.filter((date, i) => i >= 1 && date >= since && !have.has(date));
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    dates = pool.slice(0, count).sort();
  } else if (asked.length) {
    dates = asked.filter((date) => !have.has(date));
  } else {
    const last = previous.days.map((day) => day.date).sort().pop() ?? "";
    dates = tradingDays.filter((date) => date > last);
  }
  const days: unknown[] = [...previous.days];
  for (const date of dates) {
    const index = tradingDays.indexOf(date);
    if (index < 1) {
      console.log(`${date}: not a trading day with a prior day in range, skipped`);
      continue;
    }
    // 4:00 AM to 8:00 PM ET covers pre-market and the whole session.
    const minute = await bars("1Min", `${date}T08:00:00Z`, `${date}T23:59:00Z`);
    // Half days (around holidays) close at 1:00 PM. After-hours trades still print, but volume collapses: 1:15–4:00
    // trades a few percent of the late morning's rate (normal days run 30–70%).
    const volumeIn = (from: number, to: number) => {
      const list = minute.TQQQ.filter((bar) => {
        const at = et(bar.t);
        return at.date === date && at.minute >= from && at.minute < to;
      });
      return list.reduce((sum, bar) => sum + bar.v, 0) / Math.max(1, to - from);
    };
    const close = volumeIn(13 * 60 + 15, 16 * 60) < 0.1 * volumeIn(10 * 60, 12 * 60) ? 13 * 60 : 16 * 60;
    const tqqq = session(minute.TQQQ, date, close);
    const sqqq = session(minute.SQQQ, date, close);
    if (tqqq.bars.length < 60 || sqqq.bars.length !== tqqq.bars.length) {
      console.log(`${date}: incomplete (${tqqq.bars.length} / ${sqqq.bars.length} minutes), skipped`);
      continue;
    }
    const pre = (list: Bar[]): [number, number] | null => {
      const early = list.filter((bar) => {
        const at = et(bar.t);
        return at.date === date && at.minute >= 4 * 60 && at.minute < OPEN;
      });
      return early.length ? [px(Math.max(...early.map((bar) => bar.h))), px(Math.min(...early.map((bar) => bar.l)))] : null;
    };
    const dayBar = (symbol: "TQQQ" | "SQQQ", at: number) => ohlc(daily[symbol][at]);
    const sIndex = daily.SQQQ.findIndex((bar) => et(bar.t).date === date);
    // 9:30 ET as UTC: 13:30 during daylight time, 14:30 otherwise.
    const startIso = ["13:30", "14:30"].map((utc) => `${date}T${utc}:00Z`).find((iso) => et(iso).minute === OPEN) ?? `${date}T14:30:00Z`;
    days.push({
      date,
      start: Math.floor(Date.parse(startIso) / 1000),
      tqqq: tqqq.bars,
      sqqq: sqqq.bars,
      vol: { tqqq: tqqq.vol, sqqq: sqqq.vol },
      pre: { tqqq: pre(minute.TQQQ), sqqq: pre(minute.SQQQ) },
      daily: { tqqq: dayBar("TQQQ", index), sqqq: dayBar("SQQQ", sIndex) },
      prior: { tqqq: dayBar("TQQQ", index - 1), sqqq: dayBar("SQQQ", sIndex - 1) },
    });
    console.log(`${date}: ${tqqq.bars.length} minutes to ${close === 13 * 60 ? "1:00 PM" : "4:00 PM"}`);
  }
  const market = {
    source: "Alpaca SIP 1-minute bars, split-adjusted",
    fetchedAt: new Date().toISOString(),
    tickers: ["TQQQ", "SQQQ"],
    session: "09:30-16:00 America/New_York (13:00 on half days)",
    days,
  };
  await writeFile(path, `${JSON.stringify(market)}\n`);
  console.log(`Wrote ${days.length} days to public/practice-market.json (${days.length - previous.days.length} new)`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
