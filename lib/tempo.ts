/**
 * Tempo Drill: grade quick trades on a real recorded morning on three skills (wait for the moment, ride what works,
 * cut what doesn't) and on sitting out the chop. Prices are one per second (index = seconds after 9:30:00).
 * Separate from the practice game: nothing here reads or writes its state.
 */

export type Ticker = "TQQQ" | "SQQQ";
export type Tape = Record<Ticker, number[]>;

/** A finished round trip: bought at `inAt` (seconds after 9:30) for `inPx`, sold at `outAt` for `outPx`. */
export type Trip = { ticker: Ticker; shares: number; inAt: number; inPx: number; outAt: number; outPx: number };

export type Badge =
  | { kind: "wait"; tag: "good" | "chased" | "ok"; cents: number }
  | { kind: "ride"; tag: "rode" | "left" | "gave"; cents: number }
  | { kind: "cut"; tag: "fast" | "hoped"; cents: number; seconds: number }
  | { kind: "chop"; tag: "chop-entry" };

export const RULES = {
  /** Seconds before an entry that count for chasing, and how far the price must have run your way already. */
  chaseSeconds: 10,
  chaseCents: 5,
  /** Window either side of an entry for judging the moment: a good wait is in the best 30% of it. */
  waitWindow: 15,
  waitShare: 0.3,
  /** Seconds after an exit that the move is watched: still going your way this far means money left. */
  rideSeconds: 15,
  leftCents: 5,
  /** A winner that gave back more than this share of its best open gain (and had at least `gaveMinCents`). */
  gaveShare: 0.5,
  gaveMinCents: 5,
  /** A loser cut within this many seconds, or within this many cents a share, is cut fast. */
  cutSeconds: 15,
  cutCents: 3,
  /** Chop: the last `chopSeconds` of the tape stayed inside this share of the price. */
  chopSeconds: 180,
  chopShare: 0.0025,
  /** Points. */
  points: { good: 10, chased: -10, rode: 10, left: -5, gave: -10, fast: 10, hoped: -10, chopEntry: -10, sitPer10s: 1 },
};

const cents = (dollars: number) => Math.round(dollars * 100);

/** Is the tape choppy at second `at`: the last few minutes stayed in a narrow range? */
export function chopAt(series: number[], at: number): boolean {
  const end = Math.min(series.length - 1, Math.floor(at));
  if (end < RULES.chopSeconds) return false;
  let hi = -Infinity;
  let lo = Infinity;
  for (let s = end - RULES.chopSeconds; s <= end; s += 1) {
    hi = Math.max(hi, series[s]);
    lo = Math.min(lo, series[s]);
  }
  return hi - lo <= series[end] * RULES.chopShare;
}

/** The seconds the grades need to have been played: the trip is graded once the tape has passed this. */
export function gradeReadyAt(trip: Trip): number {
  return Math.max(trip.outAt + RULES.rideSeconds, trip.inAt + RULES.waitWindow);
}

/** Grade one round trip against the tape. */
export function gradeTrip(trip: Trip, tape: Tape): Badge[] {
  const series = tape[trip.ticker];
  const at = (s: number) => series[Math.max(0, Math.min(series.length - 1, Math.floor(s)))];
  const badges: Badge[] = [];
  const pnl = trip.outPx - trip.inPx;

  // Wait: chased if the price had already run your way, good if you got in near the low of the moment.
  const before = series.slice(Math.max(0, Math.floor(trip.inAt) - RULES.chaseSeconds), Math.floor(trip.inAt) + 1);
  const ran = at(trip.inAt) - Math.min(...before);
  const window = series.slice(Math.max(0, Math.floor(trip.inAt) - RULES.waitWindow), Math.floor(trip.inAt) + RULES.waitWindow + 1);
  const lo = Math.min(...window);
  const hi = Math.max(...window);
  const place = hi - lo > 0.005 ? (at(trip.inAt) - lo) / (hi - lo) : 0.5;
  if (cents(ran) >= RULES.chaseCents) badges.push({ kind: "wait", tag: "chased", cents: cents(ran) });
  else if (place <= RULES.waitShare) badges.push({ kind: "wait", tag: "good", cents: cents(hi - at(trip.inAt)) });
  else badges.push({ kind: "wait", tag: "ok", cents: cents(at(trip.inAt) - lo) });

  if (pnl > 0) {
    // Ride: how much more the move gave after you left, and how much of your best open gain you gave back.
    const after = series.slice(Math.floor(trip.outAt), Math.floor(trip.outAt) + RULES.rideSeconds + 1);
    const more = Math.max(...after) - at(trip.outAt);
    const during = series.slice(Math.floor(trip.inAt), Math.floor(trip.outAt) + 1);
    const peak = Math.max(...during) - trip.inPx;
    if (cents(more) >= RULES.leftCents) badges.push({ kind: "ride", tag: "left", cents: cents(more) });
    else if (cents(peak) >= RULES.gaveMinCents && pnl < peak * (1 - RULES.gaveShare)) badges.push({ kind: "ride", tag: "gave", cents: cents(peak - pnl) });
    else badges.push({ kind: "ride", tag: "rode", cents: cents(pnl) });
  } else {
    // Cut: out quickly or for a small loss is good; holding and hoping isn't.
    const seconds = Math.round(trip.outAt - trip.inAt);
    const lost = cents(-pnl);
    badges.push({ kind: "cut", tag: seconds <= RULES.cutSeconds || lost <= RULES.cutCents ? "fast" : "hoped", cents: lost, seconds });
  }

  if (chopAt(tape.TQQQ, trip.inAt)) badges.push({ kind: "chop", tag: "chop-entry" });
  return badges;
}

export function badgePoints(badges: Badge[]): number {
  const p = RULES.points;
  let total = 0;
  for (const b of badges) {
    if (b.kind === "wait") total += b.tag === "good" ? p.good : b.tag === "chased" ? p.chased : 0;
    if (b.kind === "ride") total += b.tag === "rode" ? p.rode : b.tag === "left" ? p.left : p.gave;
    if (b.kind === "cut") total += b.tag === "fast" ? p.fast : p.hoped;
    if (b.kind === "chop") total += p.chopEntry;
  }
  return total;
}

export function badgeText(b: Badge): string {
  if (b.kind === "wait") return b.tag === "good" ? "Good wait" : b.tag === "chased" ? `Chased (ran ${b.cents}¢ first)` : "Entry OK";
  if (b.kind === "ride") return b.tag === "rode" ? "Rode it" : b.tag === "left" ? `Left ${b.cents}¢ on the table` : `Gave back ${b.cents}¢`;
  if (b.kind === "cut") return b.tag === "fast" ? `Cut fast (${b.seconds}s)` : `Hoped (${b.seconds}s, −${b.cents}¢)`;
  return "Traded the chop";
}

export function badgeGood(b: Badge): boolean | null {
  if (b.kind === "wait") return b.tag === "good" ? true : b.tag === "chased" ? false : null;
  if (b.kind === "ride") return b.tag === "rode";
  if (b.kind === "cut") return b.tag === "fast";
  return false;
}

/** 9:30:00 ET on a date, as unix seconds (13:30 UTC during daylight time, 14:30 otherwise). */
export function openUnix(date: string): number {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false });
  for (const utc of ["13:30", "14:30"]) {
    const t = Date.parse(`${date}T${utc}:00Z`);
    if (fmt.format(new Date(t)) === "09:30") return t / 1000;
  }
  return Date.parse(`${date}T14:30:00Z`) / 1000;
}

/** "9:31:05" for seconds after 9:30:00. */
export function clockAt(seconds: number): string {
  const t = 9 * 3600 + 30 * 60 + Math.max(0, Math.floor(seconds));
  return `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

export type RoundResult = {
  id: string;
  date: string;
  playedAt: string;
  minutes: number;
  score: number;
  pct: number;
  dollars: number;
  trips: number;
  waits: { good: number; chased: number };
  rides: { rode: number; left: number; gave: number };
  cuts: { fast: number; hoped: number };
  chopEntries: number;
  sitPoints: number;
  winHold: number | null;
  lossHold: number | null;
};

export const TEMPO_HISTORY_KEY = "snc-tempo-history:v1";
