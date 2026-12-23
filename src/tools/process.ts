// Runs a program without a shell, with a time limit and a minimal environment, and keeps the tail of its output.
// The test, Stryker and git tools all go through here. Tests and mutants run code the Writer wrote, so they never
// get the crew's environment (GITHUB_TOKEN, SONARQUBE_TOKEN, ...): only the variables in PASSED_ENV.
import { spawn } from 'node:child_process';

/** Host variables a child process may see; everything else (every secret included) stays out. */
export const PASSED_ENV = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'SystemRoot'] as const;

/** The default time limit: 10 minutes. */
export const DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** How much output is kept (the end of it): 20 000 characters. */
export const DEFAULT_MAX_OUTPUT_CHARS = 20_000;
/** How long a process gets to stop after SIGTERM before it is killed. */
const KILL_GRACE_MS = 5_000;

/** Characters a shell would treat specially. A command written as one string must not contain them. */
const SHELL_SPECIAL = /[|&;<>()$`'"\\*?[\]{}~#!\n]/;

export interface ProcessResult {
  /** The program and its arguments, as run. */
  readonly command: readonly string[];
  /** The exit code; `null` when a signal ended the process. */
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  /** True when the time limit ended the process. */
  readonly timedOut: boolean;
  /** True when the caller stopped the process (`signal` in the options) before it ended by itself. */
  readonly stopped?: boolean;
  readonly durationMs: number;
  /** stdout and stderr in arrival order; only the last `maxOutputChars` characters. */
  readonly output: string;
  /** stdout alone; only the last `maxOutputChars` characters. */
  readonly stdout: string;
}

export interface RunProcessOptions {
  readonly cwd: string;
  readonly timeoutMs?: number;
  /** The whole environment of the process; `minimalEnv()` when absent. */
  readonly env?: NodeJS.ProcessEnv;
  readonly maxOutputChars?: number;
  /** Gets the output as it arrives (Stryker's progress lines). */
  readonly onOutput?: (chunk: string) => void;
  /** Written to the program's stdin, which is then closed; without it, stdin is closed from the start. */
  readonly input?: string;
  /** Stops the program (and its process group) when aborted, as a time-out does; the result says `stopped`. */
  readonly signal?: AbortSignal;
  /**
   * Resolve only once every process of the program's group is gone (its workers too), killing what is left after a
   * grace: for a caller that removes the files those processes use (Stryker's sandbox).
   */
  readonly waitForGroup?: boolean;
}

/** Thrown when a program cannot be started at all (not found, not executable, missing folder). */
export class ProcessStartError extends Error {
  readonly command: readonly string[];

  constructor(command: readonly string[], cause: unknown) {
    const code = (cause as NodeJS.ErrnoException | undefined)?.code ?? String(cause);
    super(`could not start ${command[0] ?? '(nothing)'}: ${code}`, { cause });
    this.name = 'ProcessStartError';
    this.command = command;
  }
}

/**
 * Who the user is (USER, LOGNAME), for the programs that sign in through this Mac's keychain: Tirion and Claude Code on
 * a Claude plan say "This Claude plan is unavailable" or "Not logged in" without them. Not for tests or Stryker.
 */
export const LOGIN_ENV = ['USER', 'LOGNAME'] as const;

/** LOGIN_ENV's variables from `source`, those that are set. */
export function loginEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of LOGIN_ENV) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Variables to set for a child process; `null` leaves one out (like a target's `NO_COLOR: null`). */
export type EnvSettings = Readonly<Record<string, string | null>>;

/**
 * The environment for a child process: PASSED_ENV from `source`, plus CI mode and no colours, plus `extra`, without
 * the variables `extra` sets to null.
 */
export function minimalEnv(source: NodeJS.ProcessEnv = process.env, extra: EnvSettings = {}): NodeJS.ProcessEnv {
  const passed = PASSED_ENV.flatMap((name) => {
    const value = source[name];
    return value === undefined ? [] : [[name, value] as const];
  });
  const merged: Record<string, string | null> = { ...Object.fromEntries(passed), CI: 'true', FORCE_COLOR: '0', NO_COLOR: '1', ...extra };
  return Object.fromEntries(Object.entries(merged).filter((entry): entry is [string, string] => entry[1] !== null));
}

/**
 * Splits a command written as one string (`test_command` in graveyard.yml) into words. Commands run without a
 * shell, so quotes, pipes, redirects, variables and globs are refused rather than misread.
 */
export function splitCommand(command: string): string[] {
  if (SHELL_SPECIAL.test(command)) {
    throw new TypeError(
      `"${command}" runs without a shell: write it as plain words (no quotes, pipes, redirects, variables or globs)`,
    );
  }
  const words = command.split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) {
    throw new TypeError('the command is empty');
  }
  return words;
}

/** A command as words: a string is split with `splitCommand`, a list is copied. */
export function commandWords(command: string | readonly string[]): string[] {
  if (typeof command === 'string') return splitCommand(command);
  if (command.length === 0 || command[0] === '') {
    throw new TypeError('the command is empty');
  }
  return [...command];
}

/** Keeps the last `max` characters of everything appended. */
class OutputTail {
  private text = '';
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  append(chunk: string): void {
    this.text += chunk;
    if (this.text.length > this.max * 2) this.text = this.text.slice(-this.max);
  }

  toString(): string {
    return this.text.length > this.max ? this.text.slice(-this.max) : this.text;
  }
}

/** Signals the whole process group (test runners start workers), falling back to the process alone. */
function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

/** True while any process of the group led by `pid` is alive. */
export function groupAlive(pid: number): boolean {
  try {
    process.kill(process.platform === 'win32' ? pid : -pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, but belongs to someone else (never ours): it is alive all the same.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** How often `untilGroupGone` looks. */
const GROUP_POLL_MS = 50;

/** Waits until the group led by `pid` is gone: a grace for it to end, then SIGKILL, then a last wait. */
export async function untilGroupGone(pid: number | undefined, graceMs: number = KILL_GRACE_MS): Promise<void> {
  if (pid === undefined) return;
  const wait = async (ms: number): Promise<boolean> => {
    for (let waited = 0; waited < ms; waited += GROUP_POLL_MS) {
      if (!groupAlive(pid)) return true;
      await new Promise<void>((resolve) => setTimeout(resolve, GROUP_POLL_MS));
    }
    return !groupAlive(pid);
  };
  if (await wait(graceMs)) return;
  signalGroup(pid, 'SIGKILL');
  await wait(graceMs);
}

/**
 * Runs `command` (program first) in `cwd` and resolves when it ends, whatever its exit code. Rejects only with
 * `ProcessStartError` when the program cannot be started.
 */
export function runProcess(command: readonly string[], options: RunProcessOptions): Promise<ProcessResult> {
  const words = commandWords(command);
  const [program, ...args] = words as [string, ...string[]];
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  const output = new OutputTail(maxChars);
  const stdout = new OutputTail(maxChars);
  const started = Date.now();

  return new Promise((resolve, reject) => {
    const spawnOptions = {
      cwd: options.cwd,
      env: options.env ?? minimalEnv(),
      // Its own process group, so a time-out stops the workers too.
      detached: process.platform !== 'win32',
    };
    const child =
      options.input === undefined
        ? spawn(program, args, { ...spawnOptions, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn(program, args, { ...spawnOptions, stdio: ['pipe', 'pipe', 'pipe'] });
    let timedOut = false;
    let stopped = false;
    let killTimer: NodeJS.Timeout | undefined;
    const stop = (): void => {
      if (killTimer !== undefined) return;
      signalGroup(child.pid, 'SIGTERM');
      killTimer = setTimeout(() => {
        signalGroup(child.pid, 'SIGKILL');
      }, KILL_GRACE_MS);
    };
    const timer = setTimeout(() => {
      if (stopped) return;
      timedOut = true;
      stop();
    }, timeoutMs);
    const onAbort = (): void => {
      if (timedOut) return;
      stopped = true;
      stop();
    };
    if (options.signal?.aborted === true) onAbort();
    else options.signal?.addEventListener('abort', onAbort, { once: true });

    if (options.input !== undefined && child.stdin !== null) {
      // A program that exits before reading all of it closes the pipe: that is its own outcome, not an error here.
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.input);
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const onOutput = options.onOutput;
    child.stdout.on('data', (chunk: string) => {
      output.append(chunk);
      stdout.append(chunk);
      onOutput?.(chunk);
    });
    child.stderr.on('data', (chunk: string) => {
      output.append(chunk);
      onOutput?.(chunk);
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(new ProcessStartError(words, error));
    });
    child.on('close', (exitCode, signal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', onAbort);
      const result: ProcessResult = {
        command: words,
        exitCode,
        signal,
        timedOut,
        ...(stopped ? { stopped } : {}),
        durationMs: Date.now() - started,
        output: output.toString(),
        stdout: stdout.toString(),
      };
      if (options.waitForGroup !== true || process.platform === 'win32') {
        resolve(result);
        return;
      }
      void untilGroupGone(child.pid).then(() => {
        resolve(result);
      });
    });
  });
}
