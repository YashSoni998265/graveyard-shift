// Stryker, restricted to line ranges: `stryker run <config> --mutate path:start-end,...` in the target's package
// folder, with coverageAnalysis "perTest" so the JSON report's `killedBy` names the tests that caught each mutant
// (design decisions 4 and 5). The report is read into caught / not caught / invalid (decision 2), and each mutant
// gets a key that survives code moving around (decision 7).
//
// Stryker is installed in the target (practice/, or the target's work folder), never in the crew: it has to load
// the target's own test runner. `ensureStryker` installs it, when it is missing, into `.graveyard-stryker/` at the
// work folder's root: its own npm folder, so npm never touches the target's packages (a yarn workspace like Actual's
// would break), while Node still finds the target's test runner in the folders above it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { CREW_VITEST_CONFIG } from '../config.ts';
import { type EnvSettings, type ProcessResult, minimalEnv, runProcess } from './process.ts';
import { type LineRange, type Position, formatRange, functionNamer, mergeRanges, textBetween } from './source.ts';

/** The Stryker version the crew is built and tested against (practice/package.json pins the same). */
export const STRYKER_VERSION = '10.1.1';

export type TestRunner = 'vitest' | 'jest';

/** Decision 2: caught = Killed or Timeout; not caught = Survived, NoCoverage or Ignored; invalid = the rest. */
export type Verdict = 'caught' | 'not_caught' | 'invalid';

const CAUGHT = new Set(['Killed', 'Timeout']);
const NOT_CAUGHT = new Set(['Survived', 'NoCoverage', 'Ignored']);

export function verdictOf(status: string): Verdict {
  if (CAUGHT.has(status)) return 'caught';
  if (NOT_CAUGHT.has(status)) return 'not_caught';
  return 'invalid';
}

/** A test named in the report. */
export interface TestRef {
  readonly id: string;
  /** Like `discountRate > gives members 15 %`; the id itself when the report has no name for it. */
  readonly name: string;
  /** The test file, relative to the package folder, when the report says. */
  readonly file?: string;
}

export interface Mutant {
  /** Stable across runs and code moves; see `mutantKey`. */
  readonly key: string;
  /** Relative to the package folder. */
  readonly file: string;
  /** The innermost enclosing function, like `discountRate` or `Cart.total`; `<module>` outside functions. */
  readonly functionName: string;
  readonly mutator: string;
  /** The source text Stryker replaced. */
  readonly original: string;
  readonly replacement: string;
  /** Stryker's status, like `Killed` or `Survived`. */
  readonly status: string;
  readonly verdict: Verdict;
  readonly statusReason?: string;
  readonly start: Position;
  /** End position; its column is exclusive. */
  readonly end: Position;
  readonly killedBy: readonly TestRef[];
  readonly coveredBy: readonly TestRef[];
}

/** Mutants sorted into decision 2's three groups. */
export interface MutantGroups {
  readonly caught: readonly Mutant[];
  readonly notCaught: readonly Mutant[];
  readonly invalid: readonly Mutant[];
}

export function groupMutants(mutants: readonly Mutant[]): MutantGroups {
  return {
    caught: mutants.filter((mutant) => mutant.verdict === 'caught'),
    notCaught: mutants.filter((mutant) => mutant.verdict === 'not_caught'),
    invalid: mutants.filter((mutant) => mutant.verdict === 'invalid'),
  };
}

const positionSchema = z.object({ line: z.number().int().positive(), column: z.number().int().positive() });

const reportSchema = z.object({
  files: z.record(
    z.string(),
    z.object({
      source: z.string(),
      mutants: z.array(
        z.object({
          id: z.string(),
          mutatorName: z.string(),
          replacement: z.string().optional(),
          status: z.string(),
          statusReason: z.string().optional(),
          killedBy: z.array(z.string()).optional(),
          coveredBy: z.array(z.string()).optional(),
          location: z.object({ start: positionSchema, end: positionSchema }),
        }),
      ),
    }),
  ),
  testFiles: z
    .record(
      z.string(),
      z.object({ tests: z.array(z.object({ id: z.string(), name: z.string() })) }),
    )
    .optional(),
});

/** Collapses runs of whitespace, so re-indented code keeps its mutant keys. */
function normalise(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** What a mutant key is made of (decision 7): never line numbers or Stryker's ids. */
export interface MutantKeyParts {
  readonly file: string;
  readonly functionName: string;
  readonly mutator: string;
  readonly original: string;
  readonly replacement: string;
}

/** A 16-hex-digit hash of the file, enclosing function, mutator, original text and replacement. */
export function mutantKey(parts: MutantKeyParts): string {
  const material = JSON.stringify([
    parts.file,
    parts.functionName,
    parts.mutator,
    normalise(parts.original),
    normalise(parts.replacement),
  ]);
  return createHash('sha256').update(material).digest('hex').slice(0, 16);
}

/**
 * Reads a Stryker JSON report (mutation-testing-report-schema) into mutants with stable keys. Identical mutants
 * in one function (same text, same replacement) get `-2`, `-3`, ... after the key, in source order.
 */
export function parseReport(report: unknown): Mutant[] {
  const parsed = reportSchema.safeParse(report);
  if (!parsed.success) {
    throw new TypeError(`not a Stryker JSON report: ${parsed.error.issues[0]?.message ?? 'unknown problem'}`);
  }
  const tests = new Map<string, TestRef>();
  for (const [file, testFile] of Object.entries(parsed.data.testFiles ?? {})) {
    for (const test of testFile.tests) tests.set(test.id, { id: test.id, name: test.name, ...(file === '' ? {} : { file }) });
  }
  const testRef = (id: string): TestRef => tests.get(id) ?? { id, name: id };

  const mutants: Mutant[] = [];
  for (const [file, entry] of Object.entries(parsed.data.files)) {
    const nameAt = functionNamer(entry.source, file);
    const ordered = [...entry.mutants].sort(
      (a, b) =>
        a.location.start.line - b.location.start.line ||
        a.location.start.column - b.location.start.column ||
        a.mutatorName.localeCompare(b.mutatorName),
    );
    const seen = new Map<string, number>();
    for (const raw of ordered) {
      const { start, end } = raw.location;
      const functionName = nameAt(start);
      const original = textBetween(entry.source, start, end);
      const replacement = raw.replacement ?? '';
      const baseKey = mutantKey({ file, functionName, mutator: raw.mutatorName, original, replacement });
      const count = (seen.get(baseKey) ?? 0) + 1;
      seen.set(baseKey, count);
      mutants.push({
        key: count === 1 ? baseKey : `${baseKey}-${String(count)}`,
        file,
        functionName,
        mutator: raw.mutatorName,
        original,
        replacement,
        status: raw.status,
        verdict: verdictOf(raw.status),
        ...(raw.statusReason === undefined ? {} : { statusReason: raw.statusReason }),
        start,
        end,
        killedBy: (raw.killedBy ?? []).map(testRef),
        coveredBy: (raw.coveredBy ?? []).map(testRef),
      });
    }
  }
  return mutants;
}

/** The `--mutate` value: `file:start-end` for each merged range, joined with commas. */
export function mutateArg(file: string, ranges: readonly LineRange[]): string {
  if (file.trim() === '' || file.includes(',') || file.includes(':')) {
    throw new TypeError(`cannot pass "${file}" to --mutate`);
  }
  const merged = mergeRanges(ranges);
  if (merged.length === 0) {
    throw new TypeError('--mutate needs at least one line range');
  }
  return merged.map((range) => `${file}:${String(range.startLine)}-${String(range.endLine)}`).join(',');
}

/**
 * The Vitest settings Stryker should load in `cwd`: the crew's own (CREW_VITEST_CONFIG, written by npm run target-ci from
 * the target's `vitest` settings) when the package folder has them, so Stryker runs the same tests as test_command;
 * undefined otherwise (Vitest finds the target's own).
 */
export function crewVitestConfigIn(cwd: string, testRunner: TestRunner): string | undefined {
  return testRunner === 'vitest' && existsSync(join(cwd, CREW_VITEST_CONFIG)) ? CREW_VITEST_CONFIG : undefined;
}

/**
 * The Stryker config the crew writes for each run; `--mutate` is passed on the command line. `vitestConfigFile` is
 * relative to the package folder, so it also resolves in Stryker's sandbox copy of it.
 */
export function strykerConfig(testRunner: TestRunner, reportPath: string, vitestConfigFile?: string): Record<string, unknown> {
  return {
    testRunner,
    ...(vitestConfigFile === undefined ? {} : { vitest: { configFile: vitestConfigFile } }),
    coverageAnalysis: 'perTest',
    // progress-append-only prints `12/30 tested (3 survived, 0 timed out)` every 10 s: the survey's progress lines.
    reporters: ['json', 'progress-append-only'],
    jsonReporter: { fileName: reportPath },
    incremental: false,
    cleanTempDir: 'always',
    logLevel: 'warn',
    fileLogLevel: 'off',
    allowConsoleColors: false,
  };
}

/** Thrown when Stryker or its runner plugin is not installed in the package folder (or a folder above it). */
export class StrykerNotInstalledError extends Error {
  readonly missing: string;

  constructor(cwd: string, missing: string) {
    super(`${missing} is not installed in ${cwd}: install Stryker in the target (ensureStryker), not in the crew`);
    this.name = 'StrykerNotInstalledError';
    this.missing = missing;
  }
}

/** Thrown when a Stryker run fails or leaves no report. */
export class StrykerRunError extends Error {
  readonly result: ProcessResult;

  constructor(message: string, result: ProcessResult) {
    super(`${message}\n${result.output.slice(-2_000)}`);
    this.name = 'StrykerRunError';
    this.result = result;
  }
}

/** Stryker's own words when no test reaches the mutated file. */
export const NO_TESTS_OUTPUT = /No tests were executed|failed to find test files related to mutated files|No affected test files found|No tests found/i;

/**
 * True when Stryker's output says no test reaches the mutated file with the target's test command: its first run of the
 * tests ran none ("No tests were executed"), or Vitest found no test file related to it ("No affected test files found").
 */
export function reachesNoTests(output: string): boolean {
  return NO_TESTS_OUTPUT.test(output);
}

export function runnerPackage(testRunner: TestRunner): string {
  return `@stryker-mutator/${testRunner}-runner`;
}

/** The crew's own npm folder for Stryker, at the root of a work folder (git-excluded). */
export const STRYKER_HOME = '.graveyard-stryker';

/**
 * Where Stryker puts its sandbox, a copy of the project, in the package folder (its `tempDirName`). `cleanTempDir:
 * 'always'` removes it only when Stryker ends by itself; a run the crew stops leaves it, and the target's own test
 * command then runs the tests of every copy too (Run 4 lost 6 files to that).
 */
export const STRYKER_TEMP_DIR = '.stryker-tmp';

/** The entries of the package folder's Stryker temp folder (empty when it has none). */
function tempEntries(cwd: string): string[] {
  try {
    return readdirSync(join(cwd, STRYKER_TEMP_DIR));
  } catch {
    return [];
  }
}

/** Removes the temp folder when nothing is left in it. */
function removeTempIfEmpty(cwd: string): void {
  if (existsSync(join(cwd, STRYKER_TEMP_DIR)) && tempEntries(cwd).length === 0) rmSync(join(cwd, STRYKER_TEMP_DIR), { recursive: true, force: true });
}

/**
 * Removes the whole Stryker temp folder of a package folder: every sandbox an earlier run left behind. For when no
 * Stryker runs there (before the full suite, when a night starts or picks up again). True when there was one.
 */
export function clearStrykerTemp(cwd: string): boolean {
  const dir = join(cwd, STRYKER_TEMP_DIR);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * The folder of an installed package, looked up from `cwd` upwards as Node does, also in each folder's
 * `.graveyard-stryker/`; undefined when missing.
 */
function findPackage(cwd: string, name: string): string | undefined {
  let dir = resolve(cwd);
  for (;;) {
    for (const candidate of [join(dir, 'node_modules', name), join(dir, STRYKER_HOME, 'node_modules', name)]) {
      if (existsSync(join(candidate, 'package.json'))) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The path of Stryker's CLI script as installed for `cwd`. Throws StrykerNotInstalledError. */
export function resolveStryker(cwd: string, testRunner: TestRunner): string {
  const core = findPackage(cwd, '@stryker-mutator/core');
  if (core === undefined) throw new StrykerNotInstalledError(cwd, '@stryker-mutator/core');
  if (findPackage(cwd, runnerPackage(testRunner)) === undefined) {
    throw new StrykerNotInstalledError(cwd, runnerPackage(testRunner));
  }
  const manifest = JSON.parse(readFileSync(join(core, 'package.json'), 'utf8')) as { bin?: string | Record<string, string> };
  const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.stryker;
  if (bin === undefined) throw new StrykerNotInstalledError(cwd, '@stryker-mutator/core (it has no stryker command)');
  return join(core, bin);
}

export interface EnsureStrykerOptions {
  readonly cwd: string;
  /** Where `.graveyard-stryker/` goes when Stryker is missing: the work folder's root; `cwd` by default. */
  readonly installRoot?: string;
  readonly testRunner: TestRunner;
  /** Runs the install command; tests pass a fake. */
  readonly run?: typeof runProcess;
  readonly timeoutMs?: number;
}

/**
 * Makes sure Stryker and the runner plugin can be found from the target's package folder. When missing, installs
 * them into `<installRoot>/.graveyard-stryker/` with npm, so the target's package.json, lockfile and node_modules stay
 * untouched (the diff guard would refuse any change to them, and npm would break a yarn workspace).
 */
export async function ensureStryker(options: EnsureStrykerOptions): Promise<'present' | 'installed'> {
  try {
    resolveStryker(options.cwd, options.testRunner);
    return 'present';
  } catch (error) {
    if (!(error instanceof StrykerNotInstalledError)) throw error;
  }
  const run = options.run ?? runProcess;
  const home = join(resolve(options.installRoot ?? options.cwd), STRYKER_HOME);
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'package.json'), `${JSON.stringify({ name: 'graveyard-stryker', private: true }, null, 2)}\n`);
  const result = await run(
    [
      'npm',
      'install',
      '--no-package-lock',
      '--no-audit',
      '--no-fund',
      `@stryker-mutator/core@${STRYKER_VERSION}`,
      `${runnerPackage(options.testRunner)}@${STRYKER_VERSION}`,
    ],
    { cwd: home, timeoutMs: options.timeoutMs ?? 10 * 60_000, env: minimalEnv() },
  );
  if (result.exitCode !== 0 || result.timedOut) {
    throw new StrykerRunError(`installing Stryker in ${home} failed`, result);
  }
  resolveStryker(options.cwd, options.testRunner);
  return 'installed';
}

export interface RunStrykerOptions {
  /** The package folder: Stryker runs here, and `file` is relative to it. */
  readonly cwd: string;
  readonly file: string;
  readonly ranges: readonly LineRange[];
  readonly testRunner: TestRunner;
  /** Where the config and the report go (outside the package folder, so the target's git status stays clean). */
  readonly outDir: string;
  /** Names the files: `<label>.stryker.json`, `<label>.report.json`. */
  readonly label: string;
  readonly timeoutMs?: number;
  /** The target's environment settings (`env` in graveyard.yml), added to the minimal environment. */
  readonly env?: EnvSettings;
  /** Gets Stryker's progress as it prints it (about every 10 s once mutants are being tested). */
  readonly onProgress?: (progress: StrykerProgress) => void;
  /** Stops the run when aborted (a gate's result is in): it throws a StrykerRunError whose result says `stopped`. */
  readonly signal?: AbortSignal;
}

/** One progress line: `12/30 tested (3 survived, 0 timed out)`. */
export interface StrykerProgress {
  readonly tested: number;
  readonly total: number;
  readonly survived: number;
  readonly timedOut: number;
}

const TESTED = ' tested (';
/** What follows `12/30 tested (`; anchored, with bounded counts, so it runs in linear time. */
const PROGRESS_TAIL = /^(\d{1,9}) survived, (\d{1,9}) timed out\)/;
const COUNT = /^\d{1,9}$/;

/** One line's progress, read without a backtracking search: the `12/30` word before " tested (", then the tail. */
function progressOf(line: string): StrykerProgress | undefined {
  const at = line.lastIndexOf(TESTED);
  if (at < 0) return undefined;
  const [tested = '', total = ''] = (line.slice(0, at).split(' ').at(-1) ?? '').split('/');
  const tail = PROGRESS_TAIL.exec(line.slice(at + TESTED.length));
  if (!COUNT.test(tested) || !COUNT.test(total) || tail === null) return undefined;
  return { tested: Number(tested), total: Number(total), survived: Number(tail[1]), timedOut: Number(tail[2]) };
}

/** The last progress line in `text`, or undefined. */
export function parseProgress(text: string): StrykerProgress | undefined {
  let last: StrykerProgress | undefined;
  for (const line of text.split('\n')) last = progressOf(line) ?? last;
  return last;
}

/** `40/120 mutants tested (5 survived)` for night.log. */
export function describeProgress(progress: StrykerProgress): string {
  return `${String(progress.tested)}/${String(progress.total)} mutants tested (${String(progress.survived)} survived)`;
}

export interface StrykerRun extends MutantGroups {
  readonly mutants: readonly Mutant[];
  readonly reportPath: string;
  readonly durationMs: number;
  /** The `--mutate` value used. */
  readonly mutate: string;
}

/**
 * Runs Stryker on `file`, mutating only `ranges`, and reads the report. However the run ends (by itself, a time limit,
 * a stop), once its processes are gone the sandbox it made in the package folder is removed.
 */
export async function runStryker(options: RunStrykerOptions): Promise<StrykerRun> {
  const mutate = mutateArg(options.file, options.ranges);
  const bin = resolveStryker(options.cwd, options.testRunner);
  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });
  const reportPath = join(outDir, `${options.label}.report.json`);
  const configPath = join(outDir, `${options.label}.stryker.json`);
  const config = strykerConfig(options.testRunner, reportPath, crewVitestConfigIn(options.cwd, options.testRunner));
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

  const onProgress = options.onProgress;
  let pending = '';
  // The sandboxes there before this run belong to someone else (or to a crash: cleared before the full suite).
  const before = new Set(tempEntries(options.cwd));
  const result = await runProcess([process.execPath, bin, 'run', configPath, '--mutate', mutate], {
    cwd: options.cwd,
    timeoutMs: options.timeoutMs ?? 30 * 60_000,
    env: minimalEnv(process.env, options.env),
    waitForGroup: true,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(onProgress === undefined
      ? {}
      : {
          onOutput: (chunk: string) => {
            pending += chunk;
            const cut = pending.lastIndexOf('\n');
            if (cut < 0) return;
            const progress = parseProgress(pending.slice(0, cut));
            pending = pending.slice(cut + 1);
            if (progress !== undefined) onProgress(progress);
          },
        }),
  }).finally(() => {
    for (const entry of tempEntries(options.cwd)) {
      if (!before.has(entry)) rmSync(join(options.cwd, STRYKER_TEMP_DIR, entry), { recursive: true, force: true });
    }
    removeTempIfEmpty(options.cwd);
  });
  if (result.stopped === true) throw new StrykerRunError(`Stryker was stopped on ${mutate}`, result);
  if (result.timedOut) throw new StrykerRunError(`Stryker timed out on ${mutate}`, result);
  if (result.exitCode !== 0) throw new StrykerRunError(`Stryker failed on ${mutate} (exit ${String(result.exitCode)})`, result);
  if (!existsSync(reportPath)) throw new StrykerRunError(`Stryker left no report for ${mutate}`, result);

  const mutants = parseReport(JSON.parse(readFileSync(reportPath, 'utf8')) as unknown).filter(
    (mutant) => mutant.file === options.file,
  );
  return { mutants, ...groupMutants(mutants), reportPath, durationMs: result.durationMs, mutate };
}

/** One line per mutant for logs and hand-backs: `src/a.ts:23:9 discountRate EqualityOperator: total >= 100 → total > 100`. */
export function describeMutant(mutant: Mutant): string {
  return (
    `${mutant.file}:${String(mutant.start.line)}:${String(mutant.start.column)} ${mutant.functionName} ` +
    `${mutant.mutator}: ${normalise(mutant.original)} → ${normalise(mutant.replacement)}`
  );
}

/** `src/a.ts lines 11, 23-27` for logs. */
export function describeRanges(file: string, ranges: readonly LineRange[]): string {
  const merged = mergeRanges(ranges);
  return `${file} line${merged.length === 1 && merged[0]?.startLine === merged[0]?.endLine ? '' : 's'} ${merged.map(formatRange).join(', ')}`;
}
