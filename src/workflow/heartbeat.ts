// Long steps say they are alive. While a step runs (a Writer run, a gate wait, a Stryker run), a timer looks every
// minute: when night.log has been quiet for PROGRESS_EVERY_MS, it writes one "still working" line with what runs and
// for how long. Each look also calls `onBeat`, which the night uses to run a watch check that has come due. Work that
// reports its own progress (Stryker's tested/total mutants) calls `beat()` itself, so the look also happens on the
// step's own clock (in tests, a fake one).
import type { NightLog, Role } from '../log.ts';
import { durationText } from './clock.ts';

/** night.log is never quiet longer than this while a step runs (the rule is at most 10 minutes). */
export const PROGRESS_EVERY_MS = 5 * 60_000;
/** How often the timer looks. */
export const HEARTBEAT_INTERVAL_MS = 60_000;

export interface HeartbeatOptions {
  readonly log: NightLog;
  readonly role: Role;
  readonly now: () => Date;
  /** What runs, for the line: `task B run b-1 on src/a.ts`. */
  readonly what: () => string;
  readonly everyMs?: number;
  readonly intervalMs?: number;
  /** Runs at each look (at most one at a time); errors are swallowed. */
  readonly onBeat?: () => Promise<void>;
}

export interface Heartbeat {
  /** Looks now: logs when night.log has been quiet too long, and runs `onBeat`. */
  beat(): Promise<void>;
  stop(): void;
}

/** Starts the timer; `stop()` it when the step ends. */
export function startHeartbeat(options: HeartbeatOptions): Heartbeat {
  const started = options.now();
  const every = options.everyMs ?? PROGRESS_EVERY_MS;
  let busy: Promise<void> | undefined;
  const beat = (): Promise<void> => {
    if (busy !== undefined) return busy;
    busy = (async () => {
      try {
        const now = options.now();
        const last = options.log.lastLineAt ?? started;
        if (now.getTime() - Math.max(last.getTime(), started.getTime()) >= every) {
          options.log.say(options.role, `still working: ${options.what()} (${durationText(now.getTime() - started.getTime())} so far)`, { type: 'heartbeat' });
        }
        await options.onBeat?.();
      } catch {
        // A heartbeat never breaks the step it watches.
      } finally {
        busy = undefined;
      }
    })();
    return busy;
  };
  const timer = setInterval(() => {
    void beat();
  }, options.intervalMs ?? HEARTBEAT_INTERVAL_MS);
  timer.unref();
  return {
    beat,
    stop: () => {
      clearInterval(timer);
    },
  };
}

/** Runs `work` with a heartbeat around it. */
export async function withHeartbeat<T>(options: HeartbeatOptions, work: (heartbeat: Heartbeat) => Promise<T>): Promise<T> {
  const heartbeat = startHeartbeat(options);
  try {
    return await work(heartbeat);
  } finally {
    heartbeat.stop();
  }
}
