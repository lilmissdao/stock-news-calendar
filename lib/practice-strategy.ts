import { SESSION_MINUTES } from "./practice-path";

/**
 * A strategy is a set of automatic exits that ride along with a buy. Any of the three can be left out:
 * a stop (cents under the average cost), a target (cents over it) and a clock time to be out by.
 * A strategy with none of them is "Manual": you sell by hand.
 */
export type Strategy = {
  id: string;
  name: string;
  /** Cents per share under the average cost. */
  stopCents?: number;
  /** Cents per share over the average cost. */
  targetCents?: number;
  /** Minutes after the 9:30 open. */
  exitMinute?: number;
  /** After the buy, play on at full speed until the exit time (taking the stop or target on the way). */
  jump?: boolean;
};

/** What a buy leaves on a position. Dollars per share, so it can be compared with prices directly. */
export type ExitPlan = {
  name: string;
  stop?: number;
  target?: number;
  atMinute?: number;
  jump?: boolean;
};

export type ExitReason = "stop" | "target" | "time";

export const STRATEGY_KEY = "snc-practice-strategies";
export const ACTIVE_STRATEGY_KEY = "snc-practice-strategy";
export const MANUAL_ID = "manual";

const OPEN_MINUTES = 9 * 60 + 30;
const MAX_STRATEGIES = 20;
const MAX_CENTS = 10_000;

export const MANUAL: Strategy = { id: MANUAL_ID, name: "Manual" };

export function defaultStrategies(): Strategy[] {
  return [
    MANUAL,
    { id: "bracket-46-54", name: "Bracket 46¢ / 54¢", stopCents: 46, targetCents: 54 },
    // Out five minutes before the 4:00 close.
    { id: "stop-20-timed", name: "20¢ stop + 3:55 PM exit", stopCents: 20, exitMinute: SESSION_MINUTES - 5, jump: true },
  ];
}

export function hasRules(strategy: Strategy | undefined): boolean {
  if (!strategy) return false;
  return strategy.stopCents !== undefined || strategy.targetCents !== undefined || strategy.exitMinute !== undefined;
}

/** The plan a buy attaches to the position, or undefined for Manual. */
export function planFor(strategy: Strategy | undefined): ExitPlan | undefined {
  if (!strategy || !hasRules(strategy)) return undefined;
  const plan: ExitPlan = { name: strategy.name };
  if (strategy.stopCents !== undefined) plan.stop = strategy.stopCents / 100;
  if (strategy.targetCents !== undefined) plan.target = strategy.targetCents / 100;
  if (strategy.exitMinute !== undefined) plan.atMinute = strategy.exitMinute;
  if (strategy.jump) plan.jump = true;
  return plan;
}

/** Price levels for a plan, from the position's average price. A short is the mirror image: the stop is above, the target below. */
export function levels(plan: ExitPlan, avgCost: number, short = false): { stop?: number; target?: number } {
  const out: { stop?: number; target?: number } = {};
  if (plan.stop !== undefined) out.stop = short ? avgCost + plan.stop : Math.max(0.01, avgCost - plan.stop);
  if (plan.target !== undefined) out.target = short ? Math.max(0.01, avgCost - plan.target) : avgCost + plan.target;
  return out;
}

const EPSILON = 1e-9;

/**
 * Does this plan sell right now? A stop is a stop-market order: it triggers at the level and fills at whatever the
 * price is when it does, which may be lower. A target is a resting limit, so it fills at its own price. The clock
 * exit sells at the market. Price rules go first when they land on the same tick as the clock.
 */
export function exitHit(plan: ExitPlan, avgCost: number, price: number, minute: number, short = false): { reason: ExitReason; fill: number } | null {
  if (!(price > 0) || !(avgCost > 0)) return null;
  const level = levels(plan, avgCost, short);
  if (level.stop !== undefined && (short ? price >= level.stop - EPSILON : price <= level.stop + EPSILON)) return { reason: "stop", fill: price };
  if (level.target !== undefined && (short ? price <= level.target + EPSILON : price >= level.target - EPSILON)) return { reason: "target", fill: level.target };
  if (plan.atMinute !== undefined && minute >= plan.atMinute) return { reason: "time", fill: price };
  return null;
}

/** Minutes after the 9:30 open as a clock time: 25 → "9:55 AM", 385 → "3:55 PM". */
export function minuteToClock(minute: number): string {
  const total = OPEN_MINUTES + Math.max(0, Math.floor(minute));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  const shown = hours > 12 ? hours - 12 : hours;
  return `${shown}:${String(mins).padStart(2, "0")} ${hours >= 12 ? "PM" : "AM"}`;
}

/**
 * "9:55", "3:55", "3:55 pm" or "15:55" → minutes after the open. Without am/pm, 1–8 o'clock means the afternoon.
 * Rejected: the open itself, and the close or later, because the game ends there anyway.
 */
export function clockToMinute(text: string): number | null {
  const match = /^\s*(\d{1,2}):(\d{2})\s*([ap]m?)?\s*$/i.exec(text);
  if (!match) return null;
  let hours = Number(match[1]);
  const mins = Number(match[2]);
  const meridiem = match[3]?.toLowerCase();
  if (mins > 59 || hours > 23) return null;
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    hours = hours % 12 + (meridiem.startsWith("p") ? 12 : 0);
  } else if (hours < 9) {
    hours += 12;
  }
  const minute = hours * 60 + mins - OPEN_MINUTES;
  return Number.isInteger(minute) && minute >= 1 && minute < SESSION_MINUTES ? minute : null;
}

function cents(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function describe(strategy: Strategy): string {
  const parts: string[] = [];
  if (strategy.stopCents !== undefined) parts.push(`stop ${cents(strategy.stopCents)}¢`);
  if (strategy.targetCents !== undefined) parts.push(`target ${cents(strategy.targetCents)}¢`);
  if (strategy.exitMinute !== undefined) parts.push(`out by ${minuteToClock(strategy.exitMinute)}`);
  if (parts.length && strategy.jump) parts.push("fast-forwards after entry");
  return parts.length ? parts.join(" · ") : "you sell by hand";
}

export function describePlan(plan: ExitPlan, avgCost: number, short = false): string {
  const level = levels(plan, avgCost, short);
  const parts: string[] = [];
  if (level.stop !== undefined) parts.push(`stop ${level.stop.toFixed(2)}`);
  if (level.target !== undefined) parts.push(`target ${level.target.toFixed(2)}`);
  if (plan.atMinute !== undefined) parts.push(`out by ${minuteToClock(plan.atMinute)}`);
  return parts.join(" · ");
}

function cleanCents(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > MAX_CENTS) return undefined;
  return Math.round(number * 10) / 10;
}

function cleanMinute(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number < SESSION_MINUTES ? number : undefined;
}

/** Make a strategy safe to keep: trimmed name, only valid numbers. Returns null when it has no name. */
export function cleanStrategy(raw: Partial<Strategy> & { id?: string }): Strategy | null {
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 40) : "";
  if (!name) return null;
  const id = typeof raw.id === "string" && raw.id ? raw.id : newStrategyId();
  const out: Strategy = { id, name };
  const stop = cleanCents(raw.stopCents);
  const target = cleanCents(raw.targetCents);
  const minute = cleanMinute(raw.exitMinute);
  if (stop !== undefined) out.stopCents = stop;
  if (target !== undefined) out.targetCents = target;
  if (minute !== undefined) out.exitMinute = minute;
  if (raw.jump === true && (stop !== undefined || target !== undefined || minute !== undefined)) out.jump = true;
  return out;
}

export function newStrategyId(): string {
  return `s-${Date.now().toString(36)}-${Math.floor(Math.random() * 46656).toString(36)}`;
}

/** Saved strategies, with Manual always first and always present. Bad or missing data gives the defaults. */
export function parseStrategies(raw: string | null): Strategy[] {
  if (!raw) return defaultStrategies();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return defaultStrategies();
    const seen = new Set<string>([MANUAL_ID]);
    const list: Strategy[] = [MANUAL];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const strategy = cleanStrategy(item as Partial<Strategy>);
      if (!strategy || strategy.id === MANUAL_ID || seen.has(strategy.id)) continue;
      seen.add(strategy.id);
      list.push(strategy);
      if (list.length >= MAX_STRATEGIES) break;
    }
    return list;
  } catch {
    return defaultStrategies();
  }
}

export function serializeStrategies(strategies: Strategy[]): string {
  return JSON.stringify(strategies.filter((strategy) => strategy.id !== MANUAL_ID));
}

/** The chosen strategy if it still exists, otherwise Manual. */
export function pickStrategy(strategies: Strategy[], id: string | null | undefined): Strategy {
  return strategies.find((strategy) => strategy.id === id) ?? MANUAL;
}
