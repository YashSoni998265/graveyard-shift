// Each run gets its own folder under runs/ (docs/design.md "Where things go"). A night writes night.log, events.jsonl,
// the plan and the survey map into it, so two runs must never share one: a second run that starts on the same date as
// an earlier one gets a folder named after its start time (`runs/2026-12-19-2300/`) instead of the date alone.
//
// A folder says who owns it in `run.json`: the night's thread id, written by the night's first start. The shift
// supervisor writes a claim first (no thread id yet) for the folder it hands the night with `--run-dir`, because its own
// "shift started" line comes before the night picks anything. A folder with files in it and no run.json belongs to a run
// from before run.json existed: it is taken. The night saves its folder in state/current-night.json at its first start,
// so a restart writes into the same folder.
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { nightDate } from '../log.ts';
import type { NightMode } from './thread.ts';

export const RUN_OWNER_FILE = 'run.json';

export interface RunOwner {
  /** The night's thread id; absent while only the shift has claimed the folder. */
  readonly threadId?: string;
  /** `shift` when the supervisor claimed it for the night it starts. */
  readonly claimedBy?: 'shift';
  readonly pid?: number;
  /** ISO-8601. */
  readonly at: string;
}

/** The owner a folder's run.json names; undefined when it has none (or it cannot be read). */
export function readRunOwner(dir: string): RunOwner | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, RUN_OWNER_FILE), 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const owner = parsed as Record<string, unknown>;
    if (typeof owner.at !== 'string') return undefined;
    return {
      at: owner.at,
      ...(typeof owner.threadId === 'string' ? { threadId: owner.threadId } : {}),
      ...(owner.claimedBy === 'shift' ? { claimedBy: 'shift' as const } : {}),
      ...(typeof owner.pid === 'number' ? { pid: owner.pid } : {}),
    };
  } catch {
    return undefined;
  }
}

function isEmptyFolder(dir: string): boolean {
  return readdirSync(dir).length === 0;
}

/**
 * May a run write into `dir`? Yes when it does not exist or is empty, or when its run.json names this run's thread.
 * `acceptShiftClaim`: also when only the shift claimed it (the night it was handed to with --run-dir).
 */
export function isFreeFor(dir: string, threadId?: string, acceptShiftClaim = false): boolean {
  if (!existsSync(dir) || isEmptyFolder(dir)) return true;
  const owner = readRunOwner(dir);
  if (owner === undefined) return false;
  if (owner.threadId !== undefined) return threadId !== undefined && owner.threadId === threadId;
  return acceptShiftClaim && owner.claimedBy === 'shift';
}

function hhmmCompact(start: Date): string {
  return `${String(start.getHours()).padStart(2, '0')}${String(start.getMinutes()).padStart(2, '0')}`;
}

/**
 * The folder a new run of `mode` that starts at `start` may use: `runs/<date>` when no other run owns it, else
 * `runs/<date>-<HHMM>`, then `-2`, `-3`, ...; dry runs end in `-dry-run`. Practice mode always uses runs/practice.
 */
export function pickRunDir(runsRoot: string, mode: NightMode, start: Date): string {
  if (mode === 'practice') return join(runsRoot, 'practice');
  const suffix = mode === 'dry-run' ? '-dry-run' : '';
  const date = nightDate(start);
  const timed = `${date}-${hhmmCompact(start)}`;
  const candidates = [`${date}${suffix}`, `${timed}${suffix}`];
  for (const name of candidates) {
    const dir = join(runsRoot, name);
    if (isFreeFor(dir)) return dir;
  }
  for (let n = 2; ; n += 1) {
    const dir = join(runsRoot, `${timed}-${String(n)}${suffix}`);
    if (isFreeFor(dir)) return dir;
  }
}

/** Writes run.json: this folder now belongs to `owner`. */
export function claimRunDir(dir: string, owner: Omit<RunOwner, 'at'>, now: Date = new Date()): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, RUN_OWNER_FILE), `${JSON.stringify({ ...owner, at: now.toISOString() }, null, 2)}\n`);
}
