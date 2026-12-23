// The Breaker: plants mutants in the lines a file's issues point at, and reports which ones the tests catch.
// A pure tool, no model: it runs Stryker on the issues' line ranges, saves `<label>.json` (mutants-1.json, ...)
// in the file's run folder, logs one line plus one line per invalid mutant (decision 2), and returns the mutants
// with their stable keys.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NightLog } from '../log.ts';
import type { EnvSettings } from '../tools/process.ts';
import { type LineRange, mergeRanges } from '../tools/source.ts';
import {
  type Mutant,
  type RunStrykerOptions,
  type StrykerRun,
  type TestRunner,
  describeMutant,
  describeRanges,
  groupMutants,
  runStryker,
} from '../tools/stryker.ts';

export interface BreakFileOptions {
  /** The package folder (the target's, or practice/). */
  readonly packageDir: string;
  /** The file to break, relative to the package folder. */
  readonly file: string;
  readonly ranges: readonly LineRange[];
  readonly testRunner: TestRunner;
  /** The file's run folder, `runs/<date>/files/<fileId>`. */
  readonly outDir: string;
  /** `mutants-1` for Break #1, `mutants-2` after task A, ... */
  readonly label: string;
  readonly log?: NightLog;
  readonly timeoutMs?: number;
  /** The target's environment settings (`env` in graveyard.yml), for Stryker's test runs. */
  readonly env?: EnvSettings;
  /** Gets Stryker's progress lines (the survey logs them). */
  readonly onProgress?: RunStrykerOptions['onProgress'];
  /** Stops Stryker when aborted (the survey: a gate's result is in). */
  readonly signal?: AbortSignal;
  /** Runs Stryker; tests pass a fake. */
  readonly stryker?: (options: RunStrykerOptions) => Promise<StrykerRun>;
}

export interface BreakResult {
  readonly file: string;
  readonly label: string;
  readonly ranges: readonly LineRange[];
  readonly mutants: readonly Mutant[];
  readonly caught: readonly Mutant[];
  readonly notCaught: readonly Mutant[];
  readonly invalid: readonly Mutant[];
  /** The saved summary, `<outDir>/<label>.json`. */
  readonly summaryPath: string;
  /** Stryker's own report. */
  readonly reportPath: string;
}

/** Runs Break #N on one file. */
export async function breakFile(options: BreakFileOptions): Promise<BreakResult> {
  const ranges = mergeRanges(options.ranges);
  const stryker = options.stryker ?? runStryker;
  const run = await stryker({
    cwd: options.packageDir,
    file: options.file,
    ranges,
    testRunner: options.testRunner,
    outDir: options.outDir,
    label: options.label,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const groups = groupMutants(run.mutants);
  mkdirSync(options.outDir, { recursive: true });
  const summaryPath = join(options.outDir, `${options.label}.json`);
  const summary = {
    file: options.file,
    label: options.label,
    ranges,
    counts: {
      total: run.mutants.length,
      caught: groups.caught.length,
      notCaught: groups.notCaught.length,
      invalid: groups.invalid.length,
    },
    mutants: run.mutants,
  };
  writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);

  const log = options.log;
  if (log !== undefined) {
    log.say(
      'breaker',
      `${options.label}: ${describeRanges(options.file, ranges)}: ${String(run.mutants.length)} mutants, ` +
        `${String(groups.caught.length)} caught, ${String(groups.notCaught.length)} not caught, ` +
        `${String(groups.invalid.length)} invalid`,
      {
        type: 'breaker.result',
        data: {
          file: options.file,
          label: options.label,
          ...summary.counts,
          notCaught: groups.notCaught.map((mutant) => mutant.key),
          summaryPath,
        },
      },
    );
    for (const mutant of groups.invalid) {
      log.say('breaker', `invalid mutant (${mutant.status}), counted neither way: ${describeMutant(mutant)}`, {
        type: 'breaker.invalid_mutant',
        data: { key: mutant.key, status: mutant.status },
      });
    }
  }
  return {
    file: options.file,
    label: options.label,
    ranges,
    mutants: run.mutants,
    ...groups,
    summaryPath,
    reportPath: run.reportPath,
  };
}
