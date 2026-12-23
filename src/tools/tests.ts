// Runs a target's tests: the whole suite (the Prover's "full suite passes"), or chosen tests N times in a row
// (the Prover's "new tests pass 5 runs in a row"). The command comes from graveyard.yml (`test_command`), and
// runs without a shell and without the crew's secrets (see process.ts).
import { type EnvSettings, type ProcessResult, commandWords, runProcess } from './process.ts';
import { clearStrykerTemp } from './stryker.ts';

/** `test_command` as written in graveyard.yml, or already split into words. */
export type TestCommand = string | readonly string[];

export interface TestRun extends ProcessResult {
  /** True only when the run ended by itself with exit code 0. */
  readonly passed: boolean;
}

export interface RunSuiteOptions {
  /** The package folder the command runs in. */
  readonly cwd: string;
  readonly command: TestCommand;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Which tests to run. Both Vitest and Jest take test files as positional filters and a test-name pattern after
 * `-t`. At least one of the two must be given: an empty selection would run the whole suite.
 */
export interface TestSelection {
  readonly files?: readonly string[];
  readonly namePattern?: string;
}

export interface RunRepeatedlyOptions extends RunSuiteOptions {
  readonly selection: TestSelection;
  /** How many runs in a row must pass. */
  readonly times: number;
  /** Stop at the first failing run (default true): the answer is already no. */
  readonly stopOnFailure?: boolean;
}

export interface RepeatedRuns {
  /** True when all `times` runs passed. */
  readonly passed: boolean;
  readonly times: number;
  readonly runs: readonly TestRun[];
  /** The 1-based number of the first failing run. */
  readonly firstFailure?: number;
}

function toTestRun(result: ProcessResult): TestRun {
  return { ...result, passed: result.exitCode === 0 && !result.timedOut };
}

/** The arguments a selection adds to the test command. */
export function selectionArgs(selection: TestSelection): string[] {
  const files = selection.files ?? [];
  const pattern = selection.namePattern;
  if (files.some((file) => file.trim() === '')) {
    throw new TypeError('a selected test file must not be empty');
  }
  if (pattern?.trim() === '') {
    throw new TypeError('the test-name pattern must not be empty');
  }
  if (files.length === 0 && pattern === undefined) {
    throw new TypeError('choose at least one test file or a test-name pattern');
  }
  return [...files, ...(pattern === undefined ? [] : ['-t', pattern])];
}

/** A value as one POSIX shell word: as it is when it is plain, else in single quotes. */
function shellWord(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/**
 * The test command as a person (or the Writer, in its shell) would type it with the target's environment settings in
 * front, like `TZ=UTC npx jest`, or `env -u NO_COLOR npx vitest run` for a variable left out. The crew itself never runs
 * this string: it passes the settings as the environment.
 */
export function commandWithEnv(command: string, env: EnvSettings = {}): string {
  const entries = Object.entries(env);
  const unset = entries.filter(([, value]) => value === null).map(([name]) => `-u ${name}`);
  const settings = entries.flatMap(([name, value]) => (value === null ? [] : [`${name}=${shellWord(value)}`]));
  return [...(unset.length === 0 ? [] : ['env', ...unset]), ...settings, command].join(' ');
}

/**
 * Runs the whole suite once. Stryker's temp folder goes first: a sandbox a stopped or crashed run left there is a copy
 * of the project, and the test command would run its tests too. No Stryker runs in the package folder meanwhile (file
 * jobs run one at a time, and the survey only between them).
 */
export async function runSuite(options: RunSuiteOptions): Promise<TestRun> {
  clearStrykerTemp(options.cwd);
  return toTestRun(await runProcess(commandWords(options.command), options));
}

/** Runs the chosen tests up to `times` times in a row. */
export async function runTestsRepeatedly(options: RunRepeatedlyOptions): Promise<RepeatedRuns> {
  if (!Number.isInteger(options.times) || options.times < 1) {
    throw new RangeError(`times must be a whole number of at least 1, got ${String(options.times)}`);
  }
  const command = [...commandWords(options.command), ...selectionArgs(options.selection)];
  const stopOnFailure = options.stopOnFailure ?? true;
  const runs: TestRun[] = [];
  let firstFailure: number | undefined;
  for (let run = 1; run <= options.times; run += 1) {
    const result = toTestRun(await runProcess(command, options));
    runs.push(result);
    if (!result.passed) {
      firstFailure ??= run;
      if (stopOnFailure) break;
    }
  }
  return {
    passed: firstFailure === undefined,
    times: options.times,
    runs,
    ...(firstFailure === undefined ? {} : { firstFailure }),
  };
}
