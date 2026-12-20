// The Prover: deterministic checks after each Writer run, the two check lists of docs/design.md ("The crew").
//
// Task A ("strengthen tests"):
//   1. only test files changed (the diff guard, task A rules);
//   2. the new tests pass 5 runs in a row;
//   3. the full suite passes;
//   4. every mutant that survived before is now killed, and Stryker's `killedBy` names one of the new tests (a test
//      in a test file task A changed; decision 5);
//   5. the new tests check behaviour, not how the code is written: no new line spies on, stubs or replaces a global
//      or a built-in (src/guards/behaviour-tests.ts). A mutant no test can catch through inputs and outputs is
//      possibly harmless and goes to the approval inbox instead.
// Task B ("fix the issues"):
//   1. only the allowed file changed, within the line cap (the diff guard, task B rules);
//   2. the full suite passes;
//   3. every mutant on the lines the fix changed is caught (Break #2 on the new ranges; decision 6);
//   4. the SonarQube issues are gone. The hosted SonarQube MCP server has no `analyze_code_snippet`, so this is
//      SonarQube Cloud's analysis of the pull request; the check runs only when the caller gives one, and is
//      otherwise reported as skipped.
// Both tasks, for a target with a `format_command`: the changed files are formatted the project's way (its own
// formatter, which the crew ran after the Writer, changes nothing more; src/tools/format.ts).
//
// Checks stop early where the rest would mean nothing: after a diff guard failure nothing else runs, and Stryker
// does not run while tests fail. Every failed check gives one reason line; the reasons go to the Writer's hand-back.
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { GLOBALS_RULE, implementationSpies, testOverrides } from '../guards/behaviour-tests.ts';
import { type DiffRules, type FileChange, checkDiff, collectChanges, isTestFile } from '../guards/diff-guard.ts';
import type { JsonObject, NightLog } from '../log.ts';
import { type FormatCheck, type FormatOptions, checkFormatted, formattableFiles } from '../tools/format.ts';
import { type EnvSettings, minimalEnv, runProcess } from '../tools/process.ts';
import { type LineRange, formatRange, mergeRanges } from '../tools/source.ts';
import { type Mutant, type TestRef, type TestRunner, describeMutant } from '../tools/stryker.ts';
import { type RepeatedRuns, type RunRepeatedlyOptions, type RunSuiteOptions, type TestRun, runSuite, runTestsRepeatedly } from '../tools/tests.ts';
import { type BreakFileOptions, type BreakResult, breakFile } from './breaker.ts';
import type { WriterTask } from './writer.ts';

/** How many runs in a row the new tests must pass. */
export const RUNS_IN_A_ROW = 5;

export type CheckId =
  | 'diff_guard'
  | 'formatted'
  | 'new_tests_repeat'
  | 'full_suite'
  | 'survivors_killed_by_new_tests'
  | 'tests_observe_behaviour'
  | 'changed_lines_caught'
  | 'sonar_issues_gone'
  | 'tests_review'
  | 'tests_removal_review';

export const CHECK_TITLES: Readonly<Record<CheckId, string>> = {
  diff_guard: 'only allowed files changed',
  formatted: "the changed files are formatted the project's way (format_command)",
  new_tests_repeat: `new tests pass ${String(RUNS_IN_A_ROW)} runs in a row`,
  full_suite: 'full suite passes',
  survivors_killed_by_new_tests: 'every surviving mutant is killed by a new test',
  tests_observe_behaviour: 'the new tests check behaviour, not how the code is written',
  changed_lines_caught: 'every mutant on the changed lines is caught',
  sonar_issues_gone: 'the SonarQube issues are gone',
  tests_review: 'the new tests are meaningful, readable and not duplicates (the Prover agent)',
  tests_removal_review: 'the test lines the Writer removed or rewrote were rightly removed (the Prover agent)',
};

export type CheckOutcome = 'passed' | 'failed' | 'skipped';

export interface ProverCheck {
  readonly id: CheckId;
  readonly outcome: CheckOutcome;
  readonly detail: string;
}

export interface ProverVerdict {
  readonly task: WriterTask;
  readonly file: string;
  /** True when no check failed (skipped checks do not fail the verdict). */
  readonly passed: boolean;
  readonly checks: readonly ProverCheck[];
  /** One line per failed check, for the hand-back. */
  readonly reasons: readonly string[];
  readonly changes: readonly FileChange[];
  /** The Stryker run the Prover made, when it got that far. */
  readonly breakResult?: BreakResult;
  /**
   * The Prover agent's reason for each mutant that still survives, by its place (`src/a.ts:12:5`): why no test catches
   * it through inputs and outputs, and what it would do in the real app. Filed with the mutant in the approval inbox.
   */
  readonly mutantReasons?: Readonly<Record<string, string>>;
}

/** What the Prover runs; tests replace them. */
export interface ProverDeps {
  readonly collectChanges: (repoDir: string) => Promise<FileChange[]>;
  /** `git diff --unified=0 HEAD -- <path>` in the repo, for the changed line ranges of task B. */
  readonly diffText: (repoDir: string, path: string) => Promise<string>;
  readonly runSuite: (options: RunSuiteOptions) => Promise<TestRun>;
  readonly runTestsRepeatedly: (options: RunRepeatedlyOptions) => Promise<RepeatedRuns>;
  readonly breakFile: (options: BreakFileOptions) => Promise<BreakResult>;
  /** Runs the target's formatter once more on the changed files; a file it changes was not formatted. */
  readonly checkFormatted: (options: FormatOptions) => Promise<FormatCheck>;
}

export interface ProverInput {
  /** The work folder: the repo root. */
  readonly workDir: string;
  /** `package_path`; '.' for a single-package repo. */
  readonly packagePath: string;
  /** The job's file, relative to the package folder. */
  readonly file: string;
  readonly testCommand: string | readonly string[];
  readonly testRunner: TestRunner;
  readonly allowedPaths: readonly string[];
  readonly maxLinesChangedPerFix: number;
  readonly maxTestLinesPerFile: number;
  /** The file's run folder, for Stryker's output. */
  readonly outDir: string;
  /** Names the Stryker run: `mutants-2` after the first task A run, ... */
  readonly breakLabel: string;
  readonly log?: NightLog;
  readonly testTimeoutMs?: number;
  readonly strykerTimeoutMs?: number;
  /** The target's environment settings (`env` in graveyard.yml), for its tests and Stryker. */
  readonly env?: EnvSettings;
  /** The target's own formatter (`format_command`); absent: no format check. */
  readonly formatCommand?: string;
  readonly deps?: Partial<ProverDeps>;
}

export interface ProveTaskAInput extends ProverInput {
  /** The ranges start-fix decided on. */
  readonly ranges: readonly LineRange[];
  /** The mutants not caught before task A. */
  readonly survivors: readonly Mutant[];
  /**
   * The Writer's own account of the run (Tirion's last message): which tests it changed, replaced or removed, and why.
   * The Prover agent weighs it when it judges a removal; the code's checks never read it.
   */
  readonly writerSummary?: string;
}

export interface IssuesCheck {
  readonly gone: boolean;
  readonly detail: string;
}

export interface ProveTaskBInput extends ProverInput {
  /** Checks that the file's SonarQube issues are gone; absent where there is no analysis to ask (practice, or before the PR). */
  readonly issuesGone?: () => Promise<IssuesCheck>;
}

/** `git diff --unified=0 HEAD -- <path>`: the default `diffText`. */
export async function gitDiffText(repoDir: string, path: string): Promise<string> {
  const result = await runProcess(['git', '-C', repoDir, 'diff', '--no-color', '--no-ext-diff', '--unified=0', 'HEAD', '--', path], {
    cwd: repoDir,
    timeoutMs: 60_000,
    env: minimalEnv(),
    maxOutputChars: 50_000_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(`git diff ${path} failed (exit ${String(result.exitCode)}): ${result.output.slice(-1_000)}`);
  }
  return result.stdout;
}

function depsOf(input: ProverInput): ProverDeps {
  return {
    collectChanges: (repoDir) => collectChanges(repoDir),
    diffText: gitDiffText,
    runSuite,
    runTestsRepeatedly,
    breakFile,
    checkFormatted,
    ...input.deps,
  };
}

/** `count,start` of a hunk side, like `+33,4`; a missing count is 1. */
function hunkSide(side: string): { start: number; count: number } {
  const [start = '0', count = '1'] = side.slice(1).split(',');
  return { start: Number(start), count: Number(count) };
}

/**
 * The lines of the new file a `git diff --unified=0` changed, from its hunk headers (`@@ -a,b +c,d @@`). A hunk
 * that only deletes lines (d = 0) counts as the lines on both sides of the cut.
 */
export function changedLineRanges(diffText: string): LineRange[] {
  const ranges: LineRange[] = [];
  for (const line of diffText.split('\n')) {
    if (!line.startsWith('@@ ')) continue;
    const added = line.split(' ')[2];
    if (added?.startsWith('+') !== true) continue;
    const { start, count } = hunkSide(added);
    if (!Number.isInteger(start) || !Number.isInteger(count)) continue;
    if (count === 0) {
      const at = Math.max(start, 1);
      ranges.push({ startLine: at, endLine: start + 1 });
    } else {
      ranges.push({ startLine: start, endLine: start + count - 1 });
    }
  }
  return mergeRanges(ranges);
}

function packagePrefix(packagePath: string): string {
  const normal = posix.normalize(packagePath.replaceAll('\\', '/'));
  return normal === '.' || normal === '' ? '' : `${normal.replace(/\/$/, '')}/`;
}

/** The test files task A added or changed, relative to the package folder. */
export function changedTestFiles(changes: readonly FileChange[], packagePath: string): string[] {
  const prefix = packagePrefix(packagePath);
  return changes
    .filter((change) => change.status !== 'deleted' && change.path.startsWith(prefix))
    .map((change) => change.path.slice(prefix.length))
    .filter((path) => isTestFile(path));
}

/** True when the test is in one of the files (Stryker names test files relative to the package folder). */
function inFiles(test: TestRef, files: readonly string[]): boolean {
  const file = test.file?.replaceAll('\\', '/');
  if (file === undefined) return false;
  return files.some((candidate) => file === candidate || file.endsWith(`/${candidate}`));
}

/** Why a surviving mutant still fails task A after the re-break; undefined when a new test kills it. */
export function survivorProblem(survivor: Mutant, now: readonly Mutant[], newTestFiles: readonly string[]): string | undefined {
  const current = now.find((mutant) => mutant.key === survivor.key);
  if (current === undefined) return `no longer in Stryker's report: ${describeMutant(survivor)}`;
  if (current.verdict !== 'caught') return `still not caught (${current.status}): ${describeMutant(current)}`;
  if (current.status === 'Killed' && !current.killedBy.some((test) => inFiles(test, newTestFiles))) {
    const by = current.killedBy.map((test) => test.name).join(', ') || 'no test named';
    return `caught, but not by a new test (killed by ${by}): ${describeMutant(current)}`;
  }
  return undefined;
}

function outputTail(text: string): string {
  const tail = text.trim().split('\n').slice(-12).join('\n');
  return tail === '' ? '(no output)' : tail;
}

class CheckList {
  readonly checks: ProverCheck[] = [];

  add(id: CheckId, outcome: CheckOutcome, detail: string): boolean {
    this.checks.push({ id, outcome, detail });
    return outcome !== 'failed';
  }

  skipRest(ids: readonly CheckId[], why: string): void {
    for (const id of ids) this.add(id, 'skipped', why);
  }
}

function diffCheck(list: CheckList, changes: readonly FileChange[], rules: DiffRules): boolean {
  const verdict = checkDiff(changes, rules);
  const detail = verdict.ok
    ? `${String(changes.length)} file(s), ${String(verdict.linesChanged)} lines changed`
    : verdict.violations.map((violation) => violation.message).join('; ');
  return list.add('diff_guard', verdict.ok ? 'passed' : 'failed', detail);
}

/**
 * The changed files are formatted the project's way: its formatter, run once more, changes nothing. Only for a target
 * with a `format_command`; without one there is no check.
 */
async function formatCheck(list: CheckList, deps: ProverDeps, input: ProverInput, changes: readonly FileChange[]): Promise<void> {
  if (input.formatCommand === undefined) return;
  const check = await deps.checkFormatted({ workDir: input.workDir, command: input.formatCommand, files: formattableFiles(changes) });
  list.add('formatted', check.formatted ? 'passed' : 'failed', check.detail);
}

/** The file under test's own test overrides (GLOBALS_RULE); none when it cannot be read. */
export function overridesOf(packageDir: string, file: string): Set<string> {
  try {
    return testOverrides(readFileSync(join(packageDir, file), 'utf8'));
  } catch {
    return new Set();
  }
}

/**
 * Check 5 of task A: no added test line spies on, stubs or replaces a built-in or switches the code's mode; it may set a
 * value the file under test reads as its own test override (GLOBALS_RULE).
 */
function behaviourCheck(list: CheckList, changes: readonly FileChange[], files: readonly string[], packagePath: string, overrides: ReadonlySet<string>): boolean {
  const prefix = packagePrefix(packagePath);
  const problems: string[] = [];
  for (const change of changes) {
    if (!files.includes(change.path.slice(prefix.length))) continue;
    for (const spy of implementationSpies(change.addedLines, overrides)) problems.push(`${change.path}: \`${spy.text}\` ${spy.what}`);
  }
  const allowed = overrides.size === 0 ? '' : ` (it may set the file's own test overrides: ${[...overrides].sort((a, b) => a.localeCompare(b)).join(', ')})`;
  if (problems.length === 0) {
    return list.add('tests_observe_behaviour', 'passed', `no new test spies on, stubs or replaces a built-in or switches the code's mode${allowed}`);
  }
  return list.add(
    'tests_observe_behaviour',
    'failed',
    `${problems.join('; ')}. ${GLOBALS_RULE} A test must catch a mutant through the code's inputs and outputs; a mutant no test can catch that way is possibly harmless: leave it, and it goes to a person`,
  );
}

async function suiteCheck(list: CheckList, deps: ProverDeps, input: ProverInput, packageDir: string): Promise<boolean> {
  const run = await deps.runSuite({ cwd: packageDir, command: input.testCommand, ...timeout(input.testTimeoutMs), ...testEnv(input) });
  const detail = run.passed ? 'the whole suite passed' : `the whole suite failed${run.timedOut ? ' (timed out)' : ''}:\n${outputTail(run.output)}`;
  return list.add('full_suite', run.passed ? 'passed' : 'failed', detail);
}

function timeout(ms: number | undefined): { timeoutMs?: number } {
  return ms === undefined ? {} : { timeoutMs: ms };
}

/** The test runs' whole environment when the target has settings of its own; absent means the minimal one. */
function testEnv(input: ProverInput): { env?: NodeJS.ProcessEnv } {
  return input.env === undefined ? {} : { env: minimalEnv(process.env, input.env) };
}

async function repeatCheck(list: CheckList, deps: ProverDeps, input: ProverInput, packageDir: string, files: readonly string[]): Promise<boolean> {
  const runs = await deps.runTestsRepeatedly({
    cwd: packageDir,
    command: input.testCommand,
    selection: { files },
    times: RUNS_IN_A_ROW,
    ...timeout(input.testTimeoutMs),
    ...testEnv(input),
  });
  if (runs.passed) return list.add('new_tests_repeat', 'passed', `${files.join(', ')}: ${String(RUNS_IN_A_ROW)} runs in a row passed`);
  const failing = runs.runs[(runs.firstFailure ?? 1) - 1];
  return list.add(
    'new_tests_repeat',
    'failed',
    `${files.join(', ')}: run ${String(runs.firstFailure ?? 1)} of ${String(RUNS_IN_A_ROW)} failed:\n${outputTail(failing?.output ?? '')}`,
  );
}

async function rebreak(input: ProverInput, deps: ProverDeps, packageDir: string, ranges: readonly LineRange[]): Promise<BreakResult | string> {
  try {
    return await deps.breakFile({
      packageDir,
      file: input.file,
      ranges,
      testRunner: input.testRunner,
      outDir: input.outDir,
      label: input.breakLabel,
      ...(input.log === undefined ? {} : { log: input.log }),
      ...timeout(input.strykerTimeoutMs),
      ...(input.env === undefined ? {} : { env: input.env }),
    });
  } catch (error) {
    return `Stryker failed: ${error instanceof Error ? error.message.split('\n')[0] ?? error.message : String(error)}`;
  }
}

/** The format check's id, for a target that has one. */
function formatIds(input: ProverInput): CheckId[] {
  return input.formatCommand === undefined ? [] : ['formatted'];
}

function diffRules(input: ProverInput, task: WriterTask): DiffRules {
  return {
    task,
    packagePath: input.packagePath,
    allowedPaths: input.allowedPaths,
    targetFile: input.file,
    maxLinesChangedPerFix: input.maxLinesChangedPerFix,
    maxTestLinesPerFile: input.maxTestLinesPerFile,
  };
}

function finish(task: WriterTask, input: ProverInput, list: CheckList, changes: readonly FileChange[], breakResult?: BreakResult): ProverVerdict {
  const failed = list.checks.filter((check) => check.outcome === 'failed');
  const verdict: ProverVerdict = {
    task,
    file: input.file,
    passed: failed.length === 0,
    checks: list.checks,
    reasons: failed.map((check) => `${CHECK_TITLES[check.id]}: ${check.detail}`),
    changes,
    ...(breakResult === undefined ? {} : { breakResult }),
  };
  logVerdict(input.log, verdict);
  return verdict;
}

export function logVerdict(log: NightLog | undefined, verdict: ProverVerdict): void {
  if (log === undefined) return;
  for (const check of verdict.checks) {
    const data: JsonObject = { task: verdict.task, file: verdict.file, check: check.id, outcome: check.outcome, detail: check.detail };
    log.say('prover', `task ${verdict.task}: ${check.outcome} — ${CHECK_TITLES[check.id]} (${check.detail})`, { type: 'prover.check', data });
  }
  const counts = (outcome: CheckOutcome): number => verdict.checks.filter((check) => check.outcome === outcome).length;
  log.say(
    'prover',
    `task ${verdict.task} on ${verdict.file}: ${verdict.passed ? 'PASSED' : 'FAILED'} (${String(counts('passed'))} passed, ` +
      `${String(counts('failed'))} failed, ${String(counts('skipped'))} skipped)`,
    { type: 'prover.verdict', data: { task: verdict.task, file: verdict.file, passed: verdict.passed, reasons: [...verdict.reasons] } },
  );
}

/** Task A's check list. Never throws for a failed check; the verdict says. */
export async function proveTaskA(input: ProveTaskAInput): Promise<ProverVerdict> {
  const deps = depsOf(input);
  const packageDir = join(input.workDir, input.packagePath);
  const list = new CheckList();
  const changes = await deps.collectChanges(input.workDir);
  if (!diffCheck(list, changes, diffRules(input, 'A'))) {
    list.skipRest([...formatIds(input), 'tests_observe_behaviour', 'new_tests_repeat', 'full_suite', 'survivors_killed_by_new_tests'], 'not run: the diff guard failed');
    return finish('A', input, list, changes);
  }
  await formatCheck(list, deps, input, changes);
  const files = changedTestFiles(changes, input.packagePath);
  behaviourCheck(list, changes, files, input.packagePath, overridesOf(packageDir, input.file));
  const repeated = await repeatCheck(list, deps, input, packageDir, files);
  const suite = await suiteCheck(list, deps, input, packageDir);
  if (!repeated || !suite) {
    list.skipRest(['survivors_killed_by_new_tests'], 'not run: the tests fail');
    return finish('A', input, list, changes);
  }
  const result = await rebreak(input, deps, packageDir, input.ranges);
  if (typeof result === 'string') {
    list.add('survivors_killed_by_new_tests', 'failed', result);
    return finish('A', input, list, changes);
  }
  const problems = input.survivors.map((survivor) => survivorProblem(survivor, result.mutants, files)).filter((problem) => problem !== undefined);
  list.add(
    'survivors_killed_by_new_tests',
    problems.length === 0 ? 'passed' : 'failed',
    problems.length === 0 ? `all ${String(input.survivors.length)} killed by the new tests` : problems.join('; '),
  );
  return finish('A', input, list, changes, result);
}

function caughtDetail(result: BreakResult, ranges: readonly LineRange[]): { ok: boolean; detail: string } {
  if (result.notCaught.length > 0) {
    return { ok: false, detail: `the fix adds untested logic: ${result.notCaught.map(describeMutant).join('; ')}` };
  }
  const valid = result.caught.length;
  if (valid === 0) return { ok: true, detail: `no mutants on changed line ${ranges.map(formatRange).join(', ')}` };
  return { ok: true, detail: `all ${String(valid)} mutants on the changed lines caught` };
}

async function changedLinesCheck(list: CheckList, deps: ProverDeps, input: ProverInput, packageDir: string): Promise<BreakResult | undefined> {
  const repoPath = posix.join(packagePrefix(input.packagePath), input.file);
  const ranges = changedLineRanges(await deps.diffText(input.workDir, repoPath));
  if (ranges.length === 0) {
    list.add('changed_lines_caught', 'failed', `git shows no changed lines in ${input.file}`);
    return undefined;
  }
  const result = await rebreak(input, deps, packageDir, ranges);
  if (typeof result === 'string') {
    list.add('changed_lines_caught', 'failed', result);
    return undefined;
  }
  const { ok, detail } = caughtDetail(result, ranges);
  list.add('changed_lines_caught', ok ? 'passed' : 'failed', detail);
  return result;
}

/** Task B's check list. Never throws for a failed check; the verdict says. */
export async function proveTaskB(input: ProveTaskBInput): Promise<ProverVerdict> {
  const deps = depsOf(input);
  const packageDir = join(input.workDir, input.packagePath);
  const list = new CheckList();
  const changes = await deps.collectChanges(input.workDir);
  if (!diffCheck(list, changes, diffRules(input, 'B'))) {
    list.skipRest([...formatIds(input), 'full_suite', 'changed_lines_caught', 'sonar_issues_gone'], 'not run: the diff guard failed');
    return finish('B', input, list, changes);
  }
  await formatCheck(list, deps, input, changes);
  let breakResult: BreakResult | undefined;
  if (await suiteCheck(list, deps, input, packageDir)) {
    breakResult = await changedLinesCheck(list, deps, input, packageDir);
  } else {
    list.skipRest(['changed_lines_caught'], 'not run: the tests fail');
  }
  if (input.issuesGone === undefined) {
    list.add('sonar_issues_gone', 'skipped', 'SonarQube Cloud checks this on the pull request (there is no local analyzer)');
  } else {
    const issues = await input.issuesGone();
    list.add('sonar_issues_gone', issues.gone ? 'passed' : 'failed', issues.detail);
  }
  return finish('B', input, list, changes, breakResult);
}
