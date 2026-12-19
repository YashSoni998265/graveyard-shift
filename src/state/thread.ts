// The night's thread id, saved in state/current-night.json (docs/design.md, "How it must use Omega" 2): not derived
// from the date, created by the first run of a night, and cleared only after the night's "report" step finished.
// Every restart in between reads it back, so `app.runWorkflow(night, input, { threadId, checkpointer })` resumes
// the stopped run.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { nightDate } from '../log.ts';

export const CURRENT_NIGHT_FILE = 'current-night.json';

export type NightMode = 'practice' | 'dry-run' | 'real';

const NIGHT_MODES: readonly string[] = ['practice', 'dry-run', 'real'] satisfies NightMode[];

export interface CurrentNight {
  readonly threadId: string;
  /** When the first run of the night started, ISO-8601: the start of the night's window after every restart. */
  readonly startedAt: string;
  readonly mode: NightMode;
  /** The `stop_at` the first run used (settings or --stop-at): a restart keeps it, so the end never moves. */
  readonly stopAt?: string;
  readonly minHours?: number;
  /** When the night ends, ISO-8601, as the first run worked it out. */
  readonly endsAt?: string;
  /** A short `--only` run: it ends when its files are done (no survey, no 6-hour wait). */
  readonly testRun?: boolean;
  /** The run's own folder under runs/, picked by the first start (src/state/run-folder.ts): a restart writes there. */
  readonly runDir?: string;
}

/** What the first run of a night saves about its end and its folder. */
export interface NightPlan {
  readonly stopAt: string;
  readonly minHours: number;
  readonly endsAt: string;
  readonly testRun: boolean;
  readonly runDir?: string;
}

const THREAD_ID = /^night-\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/;

function isCurrentNight(value: unknown): value is CurrentNight {
  if (typeof value !== 'object' || value === null) return false;
  const night = value as Record<string, unknown>;
  return (
    typeof night.threadId === 'string' &&
    THREAD_ID.test(night.threadId) &&
    typeof night.startedAt === 'string' &&
    !Number.isNaN(Date.parse(night.startedAt)) &&
    typeof night.mode === 'string' &&
    NIGHT_MODES.includes(night.mode) &&
    (night.stopAt === undefined || typeof night.stopAt === 'string') &&
    (night.minHours === undefined || typeof night.minHours === 'number') &&
    (night.endsAt === undefined || (typeof night.endsAt === 'string' && !Number.isNaN(Date.parse(night.endsAt)))) &&
    (night.testRun === undefined || typeof night.testRun === 'boolean') &&
    (night.runDir === undefined || (typeof night.runDir === 'string' && night.runDir !== ''))
  );
}

/** Reads current-night.json; undefined when there is none. A file that is not a night throws, naming the file. */
export function readCurrentNight(path: string): CurrentNight | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TypeError(`${path} is not valid JSON; delete it to start a new night`);
  }
  if (!isCurrentNight(parsed)) {
    throw new TypeError(`${path} does not describe a night; delete it to start a new night`);
  }
  return parsed;
}

/** A new thread id, `night-<date>-<mode>-<random>`. */
export function newThreadId(start: Date, mode: NightMode, random: () => string = () => randomBytes(4).toString('hex')): string {
  return `night-${nightDate(start)}-${mode}-${random()}`;
}

function writeAtomically(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

export interface OpenNightOptions {
  readonly mode: NightMode;
  readonly now: Date;
  readonly random?: () => string;
  /** Saved with a new night; a restart keeps the saved one. */
  readonly plan?: (start: Date) => NightPlan;
}

export interface OpenedNight {
  readonly night: CurrentNight;
  /** True when current-night.json already existed: a restart of a night that has not finished. */
  readonly existing: boolean;
}

/** The night in current-night.json, or a new one written there. A saved night of another mode throws. */
export function openNight(path: string, options: OpenNightOptions): OpenedNight {
  const saved = readCurrentNight(path);
  if (saved !== undefined) {
    if (saved.mode !== options.mode) {
      throw new Error(`${path} holds an unfinished ${saved.mode} night (${saved.threadId}), not a ${options.mode} one`);
    }
    return { night: saved, existing: true };
  }
  const night: CurrentNight = {
    threadId: newThreadId(options.now, options.mode, options.random),
    startedAt: options.now.toISOString(),
    mode: options.mode,
    ...options.plan?.(options.now),
  };
  writeAtomically(path, `${JSON.stringify(night, null, 2)}\n`);
  return { night, existing: false };
}

/** Removes current-night.json once the night's report is done, so the next start begins a new night. */
export function clearCurrentNight(path: string): void {
  rmSync(path, { force: true });
}
