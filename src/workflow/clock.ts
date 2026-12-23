// The night's clock and purse: when the night ends, and whether the next stage may start.
// Every function takes the current time and spend as arguments, so nothing here reads the system clock.

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** When one night runs. All times are instants; `stop_at` is read in the machine's local time. */
export interface NightWindow {
  /** When the night started (after a resume: when the first run of the night started). */
  readonly start: Date;
  /** The first `stop_at` after the start. */
  readonly stopAt: Date;
  /** The start plus `min_hours`. */
  readonly minEnd: Date;
  /** When the night ends: the later of `stopAt` and `minEnd`. */
  readonly end: Date;
}

/** The settings the clock reads, as in `graveyard.yml`. */
export interface ClockSettings {
  readonly stop_at: string;
  readonly min_hours: number;
}

export type StopReason = 'time_up' | 'not_enough_time' | 'budget_spent' | 'not_enough_budget';

/** The answer to "may the next stage start?": `ok`, or why not with a line for the log. */
export type StageCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: StopReason; readonly message: string };

const OK: StageCheck = { ok: true };

function assertValidDate(date: Date, name: string): void {
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`${name} must be a valid date`);
  }
}

function assertAmount(value: number, name: string, { positive }: { positive: boolean }): void {
  if (!Number.isFinite(value) || value < 0 || (positive && value === 0)) {
    throw new RangeError(`${name} must be a ${positive ? 'positive' : 'non-negative'} finite number, got ${String(value)}`);
  }
}

/** Local `HH:MM` of an instant, as night.log and the CLI print it. */
export function hhmm(date: Date): string {
  assertValidDate(date, 'the time');
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Splits a 24-hour `HH:MM` time into hours and minutes. */
export function parseStopAt(stopAt: string): { readonly hours: number; readonly minutes: number } {
  const match = HH_MM.exec(stopAt);
  if (match === null) {
    throw new RangeError(`stop_at must be a 24-hour time like "06:55", got "${stopAt}"`);
  }
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

/** The first moment after `start` when the local clock shows `stopAt`. */
export function nextStopAt(start: Date, stopAt: string): Date {
  assertValidDate(start, 'start');
  const { hours, minutes } = parseStopAt(stopAt);
  const candidate = new Date(start.getTime());
  candidate.setHours(hours, minutes, 0, 0);
  if (candidate.getTime() <= start.getTime()) {
    candidate.setDate(candidate.getDate() + 1);
    // Set the time again: the day may have crossed a daylight-saving change.
    candidate.setHours(hours, minutes, 0, 0);
  }
  return candidate;
}

/** The night that starts at `start`: it ends at the later of `stop_at` and start + `min_hours`. */
export function nightWindow(start: Date, settings: ClockSettings): NightWindow {
  assertValidDate(start, 'start');
  assertAmount(settings.min_hours, 'min_hours', { positive: true });
  const stopAt = nextStopAt(start, settings.stop_at);
  const minEnd = new Date(start.getTime() + settings.min_hours * HOUR_MS);
  const end = minEnd.getTime() > stopAt.getTime() ? minEnd : stopAt;
  return { start, stopAt, minEnd, end };
}

function hoursText(window: NightWindow): string {
  const hours = (window.minEnd.getTime() - window.start.getTime()) / HOUR_MS;
  return `${String(Math.round(hours * 100) / 100)} h`;
}

/** One line saying when the night ends and why, for `npm run shift` and night.log. */
export function describeNightEnd(window: NightWindow): string {
  const minimum = `start ${hhmm(window.start)} + ${hoursText(window)} = ${hhmm(window.minEnd)}`;
  if (window.end.getTime() > window.stopAt.getTime()) {
    return `the night ends at ${hhmm(window.end)} (${minimum}, later than stop_at ${hhmm(window.stopAt)})`;
  }
  return `the night ends at ${hhmm(window.end)} (stop_at ${hhmm(window.stopAt)}; ${minimum})`;
}

/** A duration as people say it: `7 h 10 min`, `14 min`, `6 h` (rounded down to whole minutes). */
export function durationText(ms: number): string {
  assertAmount(ms, 'the duration', { positive: false });
  const minutes = Math.floor(ms / MINUTE_MS);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${String(rest)} min`;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}

/**
 * The same as `durationText`, rounded up to the next whole minute: for a gap, which must never be said shorter than it
 * was (Run 4's 5 min 59 s is `6 min`, not `5 min`).
 */
export function durationUpText(ms: number): string {
  assertAmount(ms, 'the duration', { positive: false });
  return durationText(Math.ceil(ms / MINUTE_MS) * MINUTE_MS);
}

/** Milliseconds until the night ends; 0 once it has. */
export function timeLeftMs(window: NightWindow, now: Date): number {
  assertValidDate(now, 'now');
  return Math.max(0, window.end.getTime() - now.getTime());
}

/** True from the end of the night on. */
export function isNightOver(window: NightWindow, now: Date): boolean {
  return timeLeftMs(window, now) === 0;
}

/** Dollars left of the budget; 0 once it is spent. */
export function budgetLeftUsd(budgetUsd: number, spentUsd: number): number {
  assertAmount(budgetUsd, 'budget_usd', { positive: true });
  assertAmount(spentUsd, 'the amount spent', { positive: false });
  return Math.max(0, budgetUsd - spentUsd);
}

function minutesText(ms: number, round: (value: number) => number): string {
  return `${String(round(ms / MINUTE_MS))} min`;
}

function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/**
 * May a stage that needs `needMs` more milliseconds start now? It may not once the night has ended, nor when
 * it would run past the end.
 */
export function checkTime(window: NightWindow, now: Date, needMs = 0): StageCheck {
  assertAmount(needMs, 'the time needed', { positive: false });
  const left = timeLeftMs(window, now);
  if (left === 0) {
    return { ok: false, reason: 'time_up', message: `time is up: the night ended at ${hhmm(window.end)}` };
  }
  if (needMs > left) {
    return {
      ok: false,
      reason: 'not_enough_time',
      message:
        `not enough time: this needs ${minutesText(needMs, Math.ceil)} and the night ends at ` +
        `${hhmm(window.end)} (${minutesText(left, Math.floor)} left)`,
    };
  }
  return OK;
}

/**
 * May a stage that may cost `needUsd` more start now? It may not once the budget is spent, nor when it would
 * go over.
 */
export function checkBudget(budgetUsd: number, spentUsd: number, needUsd = 0): StageCheck {
  assertAmount(needUsd, 'the cost needed', { positive: false });
  const left = budgetLeftUsd(budgetUsd, spentUsd);
  if (left === 0) {
    return {
      ok: false,
      reason: 'budget_spent',
      message: `budget spent: ${usd(spentUsd)} of ${usd(budgetUsd)}`,
    };
  }
  if (needUsd > left) {
    return {
      ok: false,
      reason: 'not_enough_budget',
      message: `not enough budget: this needs about ${usd(needUsd)} and ${usd(left)} of ${usd(budgetUsd)} is left`,
    };
  }
  return OK;
}

/** What the next stage needs, as far as it can be known beforehand. */
export interface StageNeeds {
  readonly ms?: number;
  readonly usd?: number;
}

export interface StageCheckInput {
  readonly window: NightWindow;
  readonly budgetUsd: number;
  readonly now: Date;
  readonly spentUsd: number;
  readonly need?: StageNeeds;
}

/** The time and budget checks every stage runs before it starts; the time is checked first. */
export function checkStage(input: StageCheckInput): StageCheck {
  const time = checkTime(input.window, input.now, input.need?.ms);
  if (!time.ok) return time;
  return checkBudget(input.budgetUsd, input.spentUsd, input.need?.usd);
}
