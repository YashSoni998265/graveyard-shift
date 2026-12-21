// The rest of a real night, after the fix files: until the night's end time (decision 17) the crew keeps doing real
// work, never padding the time. In order of priority:
//   1. watch mode every 15 minutes (it also runs during a long Stryker run, read-only; what it hands back waits for the
//      run to end);
//   2. the hand-backs and labels a watch check asked for (fixes come first);
//   3. the mutation survey, one file at a time down the ranked list;
//   4. nothing: when the survey list is done and no pull request needs anything, the log says so plainly once, and the
//      crew only watches, every 15 minutes, until the end.
// The pause switch is read before every step. The night's report runs only after this returns, at the end time.
import type { NightLog } from '../log.ts';
import { type PauseSwitch, waitWhilePaused } from '../guards/pause.ts';
import { durationText, hhmm } from './clock.ts';
import { MIN_SURVEY_SLICE_MS, type Survey } from './survey.ts';
import { WATCH_EVERY_MS, type WatchFinding } from './watch.ts';

export interface UntilEndOptions {
  readonly log: NightLog;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  readonly endAt: Date;
  readonly pause: PauseSwitch;
  /** Absent when no target has files to survey. */
  readonly survey?: Survey;
  /** One watch check (it logs its own lines). */
  readonly watch: (number: number) => Promise<WatchFinding[]>;
  /** Acts on a check's findings: labels, hand-backs. */
  readonly handle: (findings: readonly WatchFinding[]) => Promise<void>;
  readonly watchEveryMs?: number;
  /** When the first watch check is due (ms since the epoch): the checks beside the file jobs set the rhythm. Default: now. */
  readonly firstWatchAt?: number;
  /** Watch checks run beside the file jobs, so the numbering carries on. */
  readonly checksSoFar?: number;
}

export interface UntilEndResult {
  readonly checks: number;
  readonly surveyed: number;
  /** When the crew ran out of work, if it did. */
  readonly noWorkSince?: string;
}

/** Runs until the end time; returns what it did. */
export async function untilEnd(options: UntilEndOptions): Promise<UntilEndResult> {
  const { log, now, endAt } = options;
  const every = options.watchEveryMs ?? WATCH_EVERY_MS;
  let nextWatch = options.firstWatchAt ?? now().getTime();
  let checks = options.checksSoFar ?? 0;
  let surveyed = 0;
  let noWorkSince: string | undefined;
  let waiting: WatchFinding[] = [];
  let watching: Promise<void> | undefined;

  const left = (): number => endAt.getTime() - now().getTime();
  const runWatch = async (): Promise<WatchFinding[]> => {
    nextWatch = now().getTime() + every;
    checks += 1;
    return options.watch(checks);
  };
  // During a Stryker run: a due check runs (read-only) and its findings wait for the run to end.
  const onBeat = async (): Promise<void> => {
    if (watching !== undefined || now().getTime() < nextWatch || left() <= 0) return;
    watching = runWatch()
      .then((found) => {
        waiting = [...waiting, ...found];
      })
      .finally(() => {
        watching = undefined;
      });
    await watching;
  };

  if (left() <= 0) {
    // Run 2's file jobs ran to 07:05, past its 06:55 end, and the log still said "until 06:55 the crew runs the mutation
    // survey": nothing of the kind ran. Say what does.
    log.say('night', `the fixes are done at ${hhmm(now())}, ${durationText(-left())} after the night's end (${hhmm(endAt)}): no survey and no more watch checks tonight; the morning report comes now`, {
      type: 'night.until_end',
      data: { endAt: endAt.toISOString(), over: true },
    });
    return { checks, surveyed: 0 };
  }
  // Which ranked files a commit left unchanged is known once their blobs are loaded.
  await options.survey?.ready();
  const firstCheck = nextWatch <= now().getTime() ? 'the first now' : `the next at ${hhmm(new Date(nextWatch))}`;
  const watchWords = `a watch check every ${durationText(every)} (${firstCheck})`;
  const work =
    options.survey === undefined
      ? `${watchWords}; there are no files to survey`
      : `the mutation survey (${String(options.survey.remaining().length)} of ${String(options.survey.size)} ranked files left) and ${watchWords}`;
  log.say('night', `the fixes are done at ${hhmm(now())}: until the night ends at ${hhmm(endAt)} (${durationText(left())} left) the crew runs ${work}`, {
    type: 'night.until_end',
    data: { endAt: endAt.toISOString(), over: false },
  });

  while (left() > 0) {
    const paused = await waitWhilePaused(options.pause, { log, now, sleep: options.sleep, endAt, next: 'the survey and watch mode' });
    if (paused === 'ended') break;
    if (waiting.length > 0) {
      const found = waiting;
      waiting = [];
      await options.handle(found);
      continue;
    }
    if (now().getTime() >= nextWatch) {
      await options.handle(await runWatch());
      continue;
    }
    const survey = options.survey;
    if (survey !== undefined && survey.remaining().length > 0 && left() >= MIN_SURVEY_SLICE_MS) {
      const result = await survey.runNext({ limitMs: left(), onBase: true, onBeat });
      if (result !== 'none') {
        surveyed += 1;
        continue;
      }
    }
    if (noWorkSince === undefined) {
      noWorkSince = now().toISOString();
      const why =
        survey !== undefined && survey.remaining().length > 0
          ? `${durationText(left())} left is too little for another survey file (it needs at least ${durationText(MIN_SURVEY_SLICE_MS)})`
          : `the survey covered all ${String(survey?.size ?? 0)} ranked files and no pull request needs anything`;
      log.say('night', `no work left: ${why}; watch mode keeps checking every ${durationText(every)} until the night ends at ${hhmm(endAt)}`, {
        type: 'night.no_work',
        data: { since: noWorkSince },
      });
    }
    const wait = Math.max(0, Math.min(nextWatch, endAt.getTime()) - now().getTime());
    log.record('night', 'night.idle', { reason: 'no_work', ms: wait });
    await options.sleep(wait);
  }
  if (watching !== undefined) await watching;
  if (waiting.length > 0) await options.handle(waiting);
  return { checks, surveyed, ...(noWorkSince === undefined ? {} : { noWorkSince }) };
}
