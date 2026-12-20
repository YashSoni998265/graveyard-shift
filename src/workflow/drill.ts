// `--drill`: the pull-the-plug test. After each completed step has been saved (Omega's checkpoint for workflow steps
// and files, the file journal for the stages inside a file), the night pauses with a 30-second countdown so a person
// can kill the process and watch the next start pick up where it stopped.
import type { NightLog } from '../log.ts';

export const DRILL_SECONDS = 30;

export interface DrillOptions {
  readonly log: NightLog;
  readonly seconds?: number;
  /** The saved steps to pause after (`preflight`, `src/pricing.ts task-a`, ...); every one when absent. */
  readonly at?: readonly string[];
  /** Prints the countdown; stderr by default. */
  readonly write?: (text: string) => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The pause function the night calls after each saved step; a no-op without `--drill`. */
export type Pause = (what: string) => Promise<void>;

export const NO_PAUSE: Pause = () => Promise.resolve();

/** The seconds the countdown prints: every 5 s, then each of the last 5. */
export function countdownMarks(seconds: number): number[] {
  const marks: number[] = [];
  for (let left = seconds; left > 0; left -= 1) {
    if (left <= 5 || left % 5 === 0) marks.push(left);
  }
  return marks;
}

export function drillPause(options: DrillOptions): Pause {
  const seconds = options.seconds ?? DRILL_SECONDS;
  const write = options.write ?? ((text: string) => process.stderr.write(text));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const at = options.at;
  return async (what) => {
    if (at !== undefined && !at.includes(what)) return;
    options.log.say('night', `drill: ${what} saved; pull the plug now (${String(seconds)} s)`, {
      type: 'drill.pause',
      data: { what, seconds },
    });
    const marks = new Set(countdownMarks(seconds));
    for (let left = seconds; left > 0; left -= 1) {
      if (marks.has(left)) write(`drill: ${String(left)}…\n`);
      await sleep(1_000);
    }
    write('drill: carrying on\n');
  };
}
