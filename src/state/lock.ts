// The single-instance lock (docs/design.md, "How it must use Omega" 6): one night process at a time. Omega's docs
// warn that a second process calling the same thread resumes the run too, even while the first still runs, so a
// step could run twice. The lock file holds the owner's pid; a lock whose owner is gone (a crash) is taken over.
import { mkdirSync, openSync, readFileSync, rmSync, writeSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';

export const LOCK_FILE = 'night.lock';

/** What the lock file holds. */
export interface LockOwner {
  readonly pid: number;
  /** ISO-8601. */
  readonly since: string;
}

/** Thrown when a live process holds the lock. */
export class LockBusyError extends Error {
  readonly owner: LockOwner;

  constructor(path: string, owner: LockOwner) {
    super(`another night is running (pid ${String(owner.pid)}, since ${owner.since}); lock: ${path}`);
    this.name = 'LockBusyError';
    this.owner = owner;
  }
}

export interface LockOptions {
  readonly pid?: number;
  readonly now?: () => Date;
  /** True when a process with this pid is alive; tests pass a fake. */
  readonly isAlive?: (pid: number) => boolean;
}

export interface HeldLock {
  readonly path: string;
  readonly owner: LockOwner;
  /** The owner a stale lock had, when this one took it over. */
  readonly tookOverFrom?: LockOwner;
  /** Removes the lock file if it is still ours. Safe to call more than once. */
  release(): void;
}

/** True when the process exists (a process of another user counts as alive). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Reads a lock file; undefined when it is missing or unreadable (a crash while writing it). */
export function readLock(path: string): LockOwner | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(text) as Partial<LockOwner>;
    if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0 && typeof parsed.since === 'string') {
      return { pid: parsed.pid, since: parsed.since };
    }
  } catch {
    // Not JSON: treated as stale.
  }
  return undefined;
}

function tryCreate(path: string, owner: LockOwner): boolean {
  let fd: number;
  try {
    fd = openSync(path, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeSync(fd, `${JSON.stringify(owner)}\n`);
  } finally {
    closeSync(fd);
  }
  return true;
}

/** Takes the lock at `path`, taking over a stale one; throws `LockBusyError` when a live process holds it. */
export function acquireLock(path: string, options: LockOptions = {}): HeldLock {
  const pid = options.pid ?? process.pid;
  const isAlive = options.isAlive ?? processAlive;
  const owner: LockOwner = { pid, since: (options.now ?? (() => new Date()))().toISOString() };
  mkdirSync(dirname(path), { recursive: true });

  let tookOverFrom: LockOwner | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (tryCreate(path, owner)) {
      let released = false;
      return {
        path,
        owner,
        ...(tookOverFrom === undefined ? {} : { tookOverFrom }),
        release: () => {
          if (released) return;
          released = true;
          if (readLock(path)?.pid === pid) rmSync(path, { force: true });
        },
      };
    }
    const current = readLock(path);
    if (current !== undefined && current.pid !== pid && isAlive(current.pid)) {
      throw new LockBusyError(path, current);
    }
    tookOverFrom = current ?? tookOverFrom;
    rmSync(path, { force: true });
  }
  throw new Error(`could not take the lock ${path}: it keeps coming back`);
}
