// `npm run shift`: what a person starts before bed. It prints when the night ends (decision 17), runs `night` under
// `caffeinate -dimu` so the Mac stays awake, and restarts it after a crash with a short wait and a log line. A crash
// is a signal or an exit code the night does not use on purpose; after a deliberate stop (done, bad settings,
// preflight, the lock, a failed workflow) the shift ends with the night's exit code.
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, DEFAULT_CONFIG_PATH, loadConfig } from './config.ts';
import { NightLog } from './log.ts';
import { EXIT, FINAL_EXIT_CODES, REPO_ROOT, runDirFor, stateDirFor } from './night.ts';
import { CURRENT_NIGHT_FILE, type NightMode, readCurrentNight } from './state/thread.ts';
import { claimRunDir, pickRunDir } from './state/run-folder.ts';
import { crewCommit, describeCommit } from './version.ts';
import { describeNightEnd, nightWindow } from './workflow/clock.ts';

/** How long the shift waits before restarting a crashed night. */
export const RESTART_DELAY_MS = 10_000;
/** Crashes in a row after which the shift gives up. */
export const MAX_CRASHES_IN_A_ROW = 5;
/** A night that ran at least this long before it crashed resets the count. */
export const STEADY_RUN_MS = 10 * 60_000;

export interface NightExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/** One started night process. */
export interface NightProcess {
  readonly exited: Promise<NightExit>;
  kill(signal: NodeJS.Signals): void;
}

export interface SuperviseOptions {
  /** Starts one night process. */
  readonly start: () => NightProcess;
  readonly say: (message: string) => void;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly restartDelayMs?: number;
  readonly maxCrashes?: number;
  /** Lets the caller stop the shift (Ctrl-C): the current night gets the signal and is not restarted. */
  readonly onStop?: (stop: (signal: NodeJS.Signals) => void) => void;
}

export function describeExit(exit: NightExit): string {
  return exit.signal === null ? `exit ${String(exit.code)}` : `killed by ${exit.signal}`;
}

/** True when the night stopped on purpose (see EXIT in night.ts). */
export function isDeliberate(exit: NightExit): boolean {
  return exit.signal === null && exit.code !== null && FINAL_EXIT_CODES.includes(exit.code);
}

/** Runs nights until one stops on purpose; returns the exit code for the shift. */
export async function supervise(options: SuperviseOptions): Promise<number> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = options.now ?? Date.now;
  const delay = options.restartDelayMs ?? RESTART_DELAY_MS;
  const maxCrashes = options.maxCrashes ?? MAX_CRASHES_IN_A_ROW;
  const state: { current?: NightProcess; stopping?: NodeJS.Signals } = {};
  options.onStop?.((signal) => {
    state.stopping = signal;
    state.current?.kill(signal);
  });
  // Read through a function: the stop handler changes it while this loop awaits.
  const stoppedBy = (): NodeJS.Signals | undefined => state.stopping;

  let crashes = 0;
  for (;;) {
    const startedAt = now();
    state.current = options.start();
    const exit = await state.current.exited;
    const stopSignal = stoppedBy();
    if (stopSignal !== undefined) {
      options.say(`shift stopped by ${stopSignal}; the night ended with ${describeExit(exit)}`);
      return exit.code ?? 1;
    }
    if (isDeliberate(exit)) {
      options.say(`night ended with ${describeExit(exit)}; the shift is over`);
      return exit.code ?? EXIT.ok;
    }
    crashes = now() - startedAt >= STEADY_RUN_MS ? 1 : crashes + 1;
    if (crashes > maxCrashes) {
      options.say(`night crashed (${describeExit(exit)}) ${String(crashes)} times in a row; the shift gives up`);
      return 1;
    }
    options.say(
      `night crashed (${describeExit(exit)}); restarting in ${String(Math.round(delay / 1000))} s ` +
        `(restart ${String(crashes)} of at most ${String(maxCrashes)} in a row)`,
    );
    await sleep(delay);
    const stoppedDuringWait = stoppedBy();
    if (stoppedDuringWait !== undefined) {
      options.say(`shift stopped by ${stoppedDuringWait} before the restart`);
      return 1;
    }
  }
}

/** The command the shift starts: `caffeinate -dimu node src/cli.ts night …` on macOS, plain node elsewhere. */
export function nightCommand(args: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const node = [process.execPath, join(REPO_ROOT, 'src', 'cli.ts'), 'night', ...args];
  return platform === 'darwin' ? ['caffeinate', '-dimu', ...node] : node;
}

function startNight(command: readonly string[]): NightProcess {
  const [program, ...args] = command as [string, ...string[]];
  const child = spawn(program, args, { stdio: 'inherit' });
  const exited = new Promise<NightExit>((done) => {
    child.once('error', () => {
      done({ code: 127, signal: null });
    });
    child.once('exit', (code, signal) => {
      done({ code, signal });
    });
  });
  return {
    exited,
    kill: (signal) => {
      child.kill(signal);
    },
  };
}

/** The kind of night the flags ask for. */
export function shiftMode(args: readonly string[]): NightMode {
  if (args.includes('--practice')) return 'practice';
  return args.includes('--dry-run') ? 'dry-run' : 'real';
}

/** The value after `flag` in the arguments, if any. */
function flagValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

/**
 * The night's folder and the line saying when it ends, read from the settings, `--stop-at` and current-night.json
 * (a restart keeps the end the first start worked out). A run with --only is a test run, not a night.
 */
export function shiftStart(
  args: readonly string[],
  now: Date,
  stateRoot: string = join(REPO_ROOT, 'state'),
  runsRoot: string = join(REPO_ROOT, 'runs'),
): { runDir: string; endLine: string; claimed: boolean } {
  const mode = shiftMode(args);
  // The first --config sets the night's window (night.ts uses its stop_at and min_hours too).
  const configPath = flagValue(args, '--config') ?? join(REPO_ROOT, DEFAULT_CONFIG_PATH);
  const stateDir = stateDirFor(stateRoot, mode);
  let start = now;
  let saved;
  try {
    saved = readCurrentNight(join(stateDir, CURRENT_NIGHT_FILE));
    if (saved !== undefined) start = new Date(saved.startedAt);
  } catch {
    // The night itself reports a broken current-night.json.
  }
  // A restart writes into the folder the night's first start saved; a new night gets a folder no other run owns.
  const savedDir = saved === undefined ? undefined : (saved.runDir ?? runDirFor(runsRoot, mode, start));
  const runDir = savedDir ?? pickRunDir(runsRoot, mode, start);
  const claimed = savedDir === undefined && mode !== 'practice';
  const where = { runDir, claimed };
  if (saved?.testRun ?? args.includes('--only')) {
    return { ...where, endLine: 'a short test run (--only), not a night: it ends when its files are done, with no survey and no 6-hour wait' };
  }
  if (mode !== 'real') return { ...where, endLine: `${mode === 'practice' ? 'practice mode' : 'a dry run'} is not a night: it ends when it is done` };
  try {
    const config = loadConfig(configPath);
    const stopAt = saved?.stopAt ?? flagValue(args, '--stop-at') ?? config.stop_at;
    const window = nightWindow(start, { stop_at: stopAt, min_hours: saved?.minHours ?? config.min_hours });
    return { ...where, endLine: describeNightEnd(window) };
  } catch (error) {
    const reason = error instanceof ConfigError ? `${error.source}: ${error.problems.join('; ')}` : String(error);
    return { ...where, endLine: `the settings could not be read, so the night will say what is wrong (${reason})` };
  }
}

async function shiftMain(args: readonly string[]): Promise<number> {
  const { runDir, endLine, claimed } = shiftStart(args, new Date());
  // The shift's own lines come first, so it claims the new run's folder and hands it to the night (--run-dir).
  if (claimed) claimRunDir(runDir, { claimedBy: 'shift', pid: process.pid });
  const log = new NightLog({ dir: runDir, echo: (line) => process.stdout.write(`${line}\n`) });
  const command = nightCommand(args.includes('--run-dir') ? args : [...args, '--run-dir', runDir]);
  log.say('shift', `shift started: ${endLine}; runs from ${describeCommit(await crewCommit(REPO_ROOT))}; running ${command.slice(0, 3).join(' ')} …`, { type: 'shift.started' });
  return supervise({
    start: () => startNight(command),
    say: (message) => log.say('shift', message, { type: 'shift.line' }),
    onStop: (stop) => {
      process.once('SIGINT', () => {
        stop('SIGINT');
      });
      process.once('SIGTERM', () => {
        stop('SIGTERM');
      });
    },
  });
}

const script = process.argv[1];
if (script !== undefined && resolve(script) === fileURLToPath(import.meta.url)) {
  process.exitCode = await shiftMain(process.argv.slice(2));
}
