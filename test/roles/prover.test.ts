import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileChange } from '../../src/guards/diff-guard.ts';
import { GLOBALS_RULE } from '../../src/guards/behaviour-tests.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import type { BreakFileOptions, BreakResult } from '../../src/roles/breaker.ts';
import {
  type ProveTaskAInput,
  type ProveTaskBInput,
  type ProverDeps,
  RUNS_IN_A_ROW,
  changedLineRanges,
  changedTestFiles,
  gitDiffText,
  proveTaskA,
  proveTaskB,
  survivorProblem,
} from '../../src/roles/prover.ts';
import type { FormatCheck, FormatOptions } from '../../src/tools/format.ts';
import type { Mutant } from '../../src/tools/stryker.ts';
import { groupMutants } from '../../src/tools/stryker.ts';
import type { RepeatedRuns, RunRepeatedlyOptions, RunSuiteOptions, TestRun } from '../../src/tools/tests.ts';
import { mutant } from '../helpers/mutants.ts';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-prover-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function change(path: string, status: FileChange['status'] = 'modified', lines = 3): FileChange {
  return { path, status, binary: false, addedLines: Array.from({ length: lines }, (_, i) => `line ${String(i)}`), deletedLineCount: 0 };
}

function testRun(passed: boolean, output = ''): TestRun {
  return { command: ['t'], exitCode: passed ? 0 : 1, signal: null, timedOut: false, durationMs: 1, output, stdout: output, passed };
}

function breakResult(mutants: readonly Mutant[], options: BreakFileOptions): BreakResult {
  return {
    file: options.file,
    label: options.label,
    ranges: options.ranges,
    mutants,
    ...groupMutants(mutants),
    summaryPath: join(options.outDir, `${options.label}.json`),
    reportPath: join(options.outDir, `${options.label}.report.json`),
  };
}

interface Calls {
  suite: RunSuiteOptions[];
  repeated: RunRepeatedlyOptions[];
  breaks: BreakFileOptions[];
  formats: FormatOptions[];
}

interface FakeSpec {
  readonly changes: readonly FileChange[];
  readonly suitePasses?: boolean;
  readonly repeatFailsAt?: number;
  readonly mutants?: readonly Mutant[] | Error;
  readonly diff?: string;
  /** The files the format check finds unformatted. */
  readonly unformatted?: readonly string[];
}

function fakeDeps(spec: FakeSpec): { deps: ProverDeps; calls: Calls } {
  const calls: Calls = { suite: [], repeated: [], breaks: [], formats: [] };
  const deps: ProverDeps = {
    collectChanges: () => Promise.resolve([...spec.changes]),
    diffText: () => Promise.resolve(spec.diff ?? ''),
    runSuite: (options) => {
      calls.suite.push(options);
      return Promise.resolve(testRun(spec.suitePasses ?? true, 'FAIL test/a.test.ts\nexpected 1 to be 2'));
    },
    runTestsRepeatedly: (options) => {
      calls.repeated.push(options);
      const failAt = spec.repeatFailsAt;
      const runs: RepeatedRuns =
        failAt === undefined
          ? { passed: true, times: options.times, runs: [testRun(true)] }
          : { passed: false, times: options.times, runs: Array.from({ length: failAt }, (_, i) => testRun(i < failAt - 1, 'flaky!')), firstFailure: failAt };
      return Promise.resolve(runs);
    },
    breakFile: (options) => {
      calls.breaks.push(options);
      const mutants = spec.mutants ?? [];
      return mutants instanceof Error ? Promise.reject(mutants) : Promise.resolve(breakResult(mutants, options));
    },
    checkFormatted: (options) => {
      calls.formats.push(options);
      const unformatted = [...(spec.unformatted ?? [])];
      const check: FormatCheck =
        unformatted.length === 0
          ? { formatted: true, unformatted, detail: `${String(options.files.length)} file(s) formatted` }
          : { formatted: false, unformatted, detail: `not formatted the project's way: ${unformatted.join(', ')}` };
      return Promise.resolve(check);
    },
  };
  return { deps, calls };
}

const SURVIVOR = mutant({ line: 23, functionName: 'discountRate', original: 'total >= 100', replacement: 'total > 100', status: 'Survived' });
const NEW_TEST = 'test/pricing.boundaries.test.ts';

function killedBy(source: Mutant, file: string | undefined, status = 'Killed'): Mutant {
  return {
    ...source,
    status,
    verdict: status === 'Survived' ? 'not_caught' : 'caught',
    killedBy: status === 'Killed' ? [{ id: '9', name: 'boundaries > from exactly 100', ...(file === undefined ? {} : { file }) }] : [],
  };
}

function inputA(deps: ProverDeps, extra: Partial<ProveTaskAInput> = {}): ProveTaskAInput {
  return {
    workDir: '/work/repo',
    packagePath: '.',
    file: 'src/pricing.ts',
    testCommand: 'npx vitest run',
    testRunner: 'vitest',
    allowedPaths: ['src/'],
    maxLinesChangedPerFix: 120,
    maxTestLinesPerFile: 300,
    outDir: join(root, 'files', 'pricing'),
    breakLabel: 'mutants-2',
    ranges: [{ startLine: 23, endLine: 27 }],
    survivors: [SURVIVOR],
    deps,
    ...extra,
  };
}

describe('proveTaskA', () => {
  it('passes when only tests changed, they pass 5 times and the full suite, and a new test kills every survivor', async () => {
    const { deps, calls } = fakeDeps({ changes: [change(NEW_TEST, 'added')], mutants: [killedBy(SURVIVOR, NEW_TEST), mutant({ line: 24 })] });
    const log = new NightLog({ dir: join(root, 'night-a'), now: () => new Date(2026, 11, 18, 2, 30) });
    const verdict = await proveTaskA(inputA(deps, { log, testTimeoutMs: 1_000, strykerTimeoutMs: 2_000 }));
    expect(verdict.passed).toBe(true);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.checks.map((check) => [check.id, check.outcome])).toEqual([
      ['diff_guard', 'passed'],
      ['tests_observe_behaviour', 'passed'],
      ['new_tests_repeat', 'passed'],
      ['full_suite', 'passed'],
      ['survivors_killed_by_new_tests', 'passed'],
    ]);
    expect(calls.repeated).toEqual([{ cwd: '/work/repo', command: 'npx vitest run', selection: { files: [NEW_TEST] }, times: RUNS_IN_A_ROW, timeoutMs: 1_000 }]);
    expect(calls.breaks[0]).toMatchObject({ packageDir: '/work/repo', file: 'src/pricing.ts', ranges: [{ startLine: 23, endLine: 27 }], label: 'mutants-2', timeoutMs: 2_000 });
    expect(verdict.breakResult?.label).toBe('mutants-2');

    const lines = readFileSync(log.logPath, 'utf8').trim().split('\n');
    expect(lines[0]).toBe('02:30  prover      task A: passed — only allowed files changed (1 file(s), 3 lines changed)');
    expect(lines.at(-1)).toBe('02:30  prover      task A on src/pricing.ts: PASSED (5 passed, 0 failed, 0 skipped)');
    expect(readEvents(log.eventsPath).map((event) => event.type)).toEqual(['prover.check', 'prover.check', 'prover.check', 'prover.check', 'prover.check', 'prover.verdict']);
  });

  it('gives the target\u2019s env settings to every test run and to Stryker, on top of the minimal environment', async () => {
    const { deps, calls } = fakeDeps({ changes: [change(NEW_TEST, 'added')], mutants: [killedBy(SURVIVOR, NEW_TEST)] });
    const verdict = await proveTaskA(inputA(deps, { env: { TZ: 'UTC' } }));
    expect(verdict.passed).toBe(true);
    for (const options of [...calls.repeated, ...calls.suite]) {
      expect(options.env).toMatchObject({ TZ: 'UTC', CI: 'true' });
      expect(options.env).not.toHaveProperty('GITHUB_TOKEN');
    }
    expect(calls.repeated).toHaveLength(1);
    expect(calls.suite).toHaveLength(1);
    expect(calls.breaks[0]?.env).toEqual({ TZ: 'UTC' });
  });

  it('stops after the diff guard when task A touches source code', async () => {
    const { deps, calls } = fakeDeps({ changes: [change('src/pricing.ts'), change(NEW_TEST, 'added')] });
    const verdict = await proveTaskA(inputA(deps));
    expect(verdict.passed).toBe(false);
    expect(verdict.checks.map((check) => check.outcome)).toEqual(['failed', 'skipped', 'skipped', 'skipped', 'skipped']);
    expect(verdict.reasons).toEqual(['only allowed files changed: task A may change test files only, not src/pricing.ts']);
    expect(calls.suite).toEqual([]);
  });

  it('runs the full suite but not Stryker when the new tests are flaky', async () => {
    const { deps, calls } = fakeDeps({ changes: [change(NEW_TEST)], repeatFailsAt: 3 });
    const verdict = await proveTaskA(inputA(deps));
    expect(verdict.checks.map((check) => check.outcome)).toEqual(['passed', 'passed', 'failed', 'passed', 'skipped']);
    expect(verdict.reasons[0]).toBe(`new tests pass 5 runs in a row: ${NEW_TEST}: run 3 of 5 failed:\nflaky!`);
    expect(calls.breaks).toEqual([]);
  });

  it("rejects new tests that spy on a global or a built-in, like Run 1's isNaN spy, and says why", async () => {
    const spying: FileChange = {
      path: NEW_TEST,
      status: 'modified',
      binary: false,
      addedLines: ["  test('every range bound is checked with isNaN as written', () => {", "    const spy = jest.spyOn(globalThis, 'isNaN');", '    expect(spy).toHaveBeenCalledWith(7);'],
      deletedLineCount: 0,
    };
    const { deps } = fakeDeps({ changes: [spying], mutants: [killedBy(SURVIVOR, NEW_TEST)] });
    const verdict = await proveTaskA(inputA(deps));
    expect(verdict.passed).toBe(false);
    expect(verdict.checks.find((check) => check.id === 'tests_observe_behaviour')?.outcome).toBe('failed');
    expect(verdict.reasons).toEqual([
      `the new tests check behaviour, not how the code is written: ${NEW_TEST}: \`const spy = jest.spyOn(globalThis, 'isNaN');\` spies on the built-in isNaN. ${GLOBALS_RULE} A test must catch a mutant through the code's inputs and outputs; a mutant no test can catch that way is possibly harmless: leave it, and it goes to a person`,
    ]);
  });

  it("lets a test set the file's own test override (P10c's global.currentWeek), never a mode switch like IS_TESTING", async () => {
    const work = join(root, 'override-work');
    mkdirSync(join(work, 'src'), { recursive: true });
    writeFileSync(
      join(work, 'src', 'pricing.ts'),
      "export function currentWeek() {\n  if (global.IS_TESTING || Platform.isPlaywright) return global.currentWeek || '2017-01-01';\n  return 'now';\n}\n",
    );
    const lines = (...added: string[]): FileChange => ({ path: NEW_TEST, status: 'modified', binary: false, addedLines: added, deletedLineCount: 0 });
    const override = fakeDeps({ changes: [lines("    global.currentWeek = '2020-02-02';", '    const testGlobal = global as unknown as { currentWeek?: string };', "    testGlobal.currentWeek = '2020-02-02';")], mutants: [killedBy(SURVIVOR, NEW_TEST)] });
    const allowed = await proveTaskA(inputA(override.deps, { workDir: work }));
    expect(allowed.checks.find((check) => check.id === 'tests_observe_behaviour')).toEqual({
      id: 'tests_observe_behaviour',
      outcome: 'passed',
      detail: "no new test spies on, stubs or replaces a built-in or switches the code's mode (it may set the file's own test overrides: currentWeek)",
    });

    // Run 1 of P10c: the same check, by any path to the global, refuses the mode switch.
    const mode = fakeDeps({ changes: [lines('    global.IS_TESTING = false;', '    testGlobal.IS_TESTING = false;', "    vi.stubGlobal('IS_TESTING', false);")], mutants: [killedBy(SURVIVOR, NEW_TEST)] });
    const refused = await proveTaskA(inputA(mode.deps, { workDir: work }));
    const check = refused.checks.find((item) => item.id === 'tests_observe_behaviour');
    expect(check?.outcome).toBe('failed');
    expect(check?.detail.match(/switches the code's mode \(sets IS_TESTING\)/g)).toHaveLength(3);
    expect(check?.detail).toContain(GLOBALS_RULE);
  });

  it('checks with the target\u2019s formatter that the changed files are formatted, and only when it has one', async () => {
    const { deps, calls } = fakeDeps({ changes: [change(NEW_TEST, 'added')], mutants: [killedBy(SURVIVOR, NEW_TEST)] });
    const verdict = await proveTaskA(inputA(deps, { formatCommand: 'npx prettier --write --ignore-unknown' }));
    expect(verdict.passed).toBe(true);
    expect(verdict.checks.map((check) => check.id)).toEqual(['diff_guard', 'formatted', 'tests_observe_behaviour', 'new_tests_repeat', 'full_suite', 'survivors_killed_by_new_tests']);
    expect(calls.formats).toEqual([{ workDir: '/work/repo', command: 'npx prettier --write --ignore-unknown', files: [NEW_TEST] }]);

    const without = fakeDeps({ changes: [change(NEW_TEST, 'added')], mutants: [killedBy(SURVIVOR, NEW_TEST)] });
    expect((await proveTaskA(inputA(without.deps))).checks.map((check) => check.id)).not.toContain('formatted');
    expect(without.calls.formats).toEqual([]);
  });

  it('fails task A when its test files are not formatted the project\u2019s way, and still runs the other checks', async () => {
    const { deps, calls } = fakeDeps({ changes: [change(NEW_TEST, 'added')], mutants: [killedBy(SURVIVOR, NEW_TEST)], unformatted: [NEW_TEST] });
    const verdict = await proveTaskA(inputA(deps, { formatCommand: 'npx vp fmt' }));
    expect(verdict.passed).toBe(false);
    expect(verdict.reasons).toEqual([`the changed files are formatted the project's way (format_command): not formatted the project's way: ${NEW_TEST}`]);
    expect(calls.breaks).toHaveLength(1);
  });

  it('fails when the full suite fails', async () => {
    const { deps } = fakeDeps({ changes: [change(NEW_TEST)], suitePasses: false });
    const verdict = await proveTaskA(inputA(deps));
    expect(verdict.reasons).toEqual(['full suite passes: the whole suite failed:\nFAIL test/a.test.ts\nexpected 1 to be 2']);
  });

  it('names each survivor that is still alive or caught by an old test', async () => {
    const other = mutant({ line: 33, functionName: 'shippingCost', original: 'total >= 50', replacement: 'total > 50', status: 'Survived' });
    const { deps } = fakeDeps({ changes: [change(NEW_TEST)], mutants: [killedBy(SURVIVOR, 'test/pricing.test.ts'), other] });
    const verdict = await proveTaskA(inputA(deps, { survivors: [SURVIVOR, other] }));
    expect(verdict.passed).toBe(false);
    expect(verdict.reasons[0]).toContain('caught, but not by a new test (killed by boundaries > from exactly 100)');
    expect(verdict.reasons[0]).toContain('; still not caught (Survived): src/a.ts:33:3 shippingCost');
  });

  it('fails with Stryker\u2019s first error line when the re-break fails', async () => {
    const { deps } = fakeDeps({ changes: [change(NEW_TEST)], mutants: new Error('Stryker failed on src/pricing.ts:23-27 (exit 1)\nlong output') });
    const verdict = await proveTaskA(inputA(deps));
    expect(verdict.reasons).toEqual(['every surviving mutant is killed by a new test: Stryker failed: Stryker failed on src/pricing.ts:23-27 (exit 1)']);
  });
});

describe('survivorProblem', () => {
  it('accepts a kill by a new test, or a timeout', () => {
    expect(survivorProblem(SURVIVOR, [killedBy(SURVIVOR, NEW_TEST)], [NEW_TEST])).toBeUndefined();
    expect(survivorProblem(SURVIVOR, [killedBy(SURVIVOR, `/abs/work/${NEW_TEST}`)], [NEW_TEST])).toBeUndefined();
    expect(survivorProblem(SURVIVOR, [killedBy(SURVIVOR, undefined, 'Timeout')], [NEW_TEST])).toBeUndefined();
  });

  it('refuses a mutant that is gone, or killed by a test it cannot place', () => {
    expect(survivorProblem(SURVIVOR, [], [NEW_TEST])).toMatch(/^no longer in Stryker's report: /);
    expect(survivorProblem(SURVIVOR, [killedBy(SURVIVOR, undefined)], [NEW_TEST])).toMatch(/^caught, but not by a new test/);
    expect(survivorProblem(SURVIVOR, [{ ...killedBy(SURVIVOR, undefined), killedBy: [] }], [NEW_TEST])).toContain('killed by no test named');
  });
});

describe('proveTaskB', () => {
  const FIX = 'diff --git a/src/pricing.ts b/src/pricing.ts\n@@ -33 +33,4 @@ export function shippingCost\n-  return x;\n+  if (a) {\n';

  function inputB(deps: ProverDeps, extra: Partial<ProveTaskBInput> = {}): ProveTaskBInput {
    return { ...inputA(deps), breakLabel: 'b-mutants-1', ...extra };
  }

  it('passes when only the file changed, the suite passes and every mutant on the changed lines is caught', async () => {
    const { deps, calls } = fakeDeps({ changes: [change('src/pricing.ts', 'modified', 6)], mutants: [mutant({ line: 34 })], diff: FIX });
    const verdict = await proveTaskB(inputB(deps));
    expect(verdict.passed).toBe(true);
    expect(verdict.checks.map((check) => [check.id, check.outcome])).toEqual([
      ['diff_guard', 'passed'],
      ['full_suite', 'passed'],
      ['changed_lines_caught', 'passed'],
      ['sonar_issues_gone', 'skipped'],
    ]);
    expect(calls.breaks[0]?.ranges).toEqual([{ startLine: 33, endLine: 36 }]);
    expect(verdict.checks[2]?.detail).toBe('all 1 mutants on the changed lines caught');
  });

  it('fails a fix that adds untested logic, and asks SonarQube when it can', async () => {
    const survivor = mutant({ line: 34, status: 'Survived' });
    const { deps } = fakeDeps({ changes: [change('src/pricing.ts')], mutants: [survivor], diff: FIX });
    const verdict = await proveTaskB(inputB(deps, { issuesGone: () => Promise.resolve({ gone: true, detail: '0 open issues on the PR' }) }));
    expect(verdict.passed).toBe(false);
    expect(verdict.reasons).toEqual(['every mutant on the changed lines is caught: the fix adds untested logic: src/a.ts:34:3 f EqualityOperator: x >= 34 → x > 34']);
    expect(verdict.checks[3]).toEqual({ id: 'sonar_issues_gone', outcome: 'passed', detail: '0 open issues on the PR' });
  });

  it('fails a fix whose file is not formatted the project\u2019s way; the format check is skipped after a failed diff guard', async () => {
    const { deps } = fakeDeps({ changes: [change('src/pricing.ts', 'modified', 6)], mutants: [mutant({ line: 34 })], diff: FIX, unformatted: ['src/pricing.ts'] });
    const verdict = await proveTaskB(inputB(deps, { formatCommand: 'npx vp fmt' }));
    expect(verdict.passed).toBe(false);
    expect(verdict.checks.map((check) => [check.id, check.outcome])).toEqual([
      ['diff_guard', 'passed'],
      ['formatted', 'failed'],
      ['full_suite', 'passed'],
      ['changed_lines_caught', 'passed'],
      ['sonar_issues_gone', 'skipped'],
    ]);

    const guarded = fakeDeps({ changes: [change('src/pricing.ts'), change(NEW_TEST)] });
    const refused = await proveTaskB(inputB(guarded.deps, { formatCommand: 'npx vp fmt' }));
    expect(refused.checks.map((check) => [check.id, check.outcome])).toEqual([
      ['diff_guard', 'failed'],
      ['formatted', 'skipped'],
      ['full_suite', 'skipped'],
      ['changed_lines_caught', 'skipped'],
      ['sonar_issues_gone', 'skipped'],
    ]);
    expect(guarded.calls.formats).toEqual([]);
  });

  it('skips Stryker when the suite fails, and reports issues that remain', async () => {
    const { deps, calls } = fakeDeps({ changes: [change('src/pricing.ts')], suitePasses: false, diff: FIX });
    const verdict = await proveTaskB(inputB(deps, { issuesGone: () => Promise.resolve({ gone: false, detail: 'typescript:S3358 still open on line 33' }) }));
    expect(verdict.checks.map((check) => check.outcome)).toEqual(['passed', 'failed', 'skipped', 'failed']);
    expect(verdict.reasons[1]).toBe('the SonarQube issues are gone: typescript:S3358 still open on line 33');
    expect(calls.breaks).toEqual([]);
  });

  it('stops after the diff guard when task B touches a test', async () => {
    const { deps } = fakeDeps({ changes: [change('src/pricing.ts'), change(NEW_TEST)] });
    const verdict = await proveTaskB(inputB(deps));
    expect(verdict.checks.map((check) => check.outcome)).toEqual(['failed', 'skipped', 'skipped', 'skipped']);
  });

  it('fails when git shows no changed lines or Stryker fails, and passes with no mutants on the changed lines', async () => {
    const none = fakeDeps({ changes: [change('src/pricing.ts')], diff: '' });
    expect((await proveTaskB(inputB(none.deps))).reasons).toEqual(['every mutant on the changed lines is caught: git shows no changed lines in src/pricing.ts']);
    const broken = fakeDeps({ changes: [change('src/pricing.ts')], diff: FIX, mutants: new Error('boom') });
    expect((await proveTaskB(inputB(broken.deps))).reasons).toEqual(['every mutant on the changed lines is caught: Stryker failed: boom']);
    const empty = fakeDeps({ changes: [change('src/pricing.ts')], diff: FIX, mutants: [mutant({ line: 34, status: 'CompileError' })] });
    const verdict = await proveTaskB(inputB(empty.deps));
    expect(verdict.passed).toBe(true);
    expect(verdict.checks[2]?.detail).toBe('no mutants on changed line 33-36');
  });
});

describe('changedLineRanges', () => {
  it('reads the new side of each hunk header', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '@@ -3 +3 @@ function a',
      '@@ -10,2 +10,3 @@',
      '@@ -20,2 +22,0 @@',
      '@@ -1 +0,0 @@',
      '@@ junk',
      '@@ -1 +x,y @@',
      '+@@ -1 +99 @@ an added line, not a header',
    ].join('\n');
    expect(changedLineRanges(diff)).toEqual([
      { startLine: 1, endLine: 1 },
      { startLine: 3, endLine: 3 },
      { startLine: 10, endLine: 12 },
      { startLine: 22, endLine: 23 },
    ]);
  });
});

describe('changedTestFiles', () => {
  it('lists the package\u2019s added or changed test files, relative to the package', () => {
    const changes = [
      change('packages/core/test/a.test.ts'),
      change('packages/core/src/b.spec.ts', 'added'),
      change('packages/core/test/old.test.ts', 'deleted'),
      change('packages/core/src/c.ts'),
      change('other/test/d.test.ts'),
    ];
    expect(changedTestFiles(changes, 'packages/core/')).toEqual(['test/a.test.ts', 'src/b.spec.ts']);
    expect(changedTestFiles([change('test/a.test.ts')], '.')).toEqual(['test/a.test.ts']);
  });
});

describe('gitDiffText', () => {
  it('reads the zero-context diff of one file against HEAD, and throws outside a repo', async () => {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const git = (...args: string[]): void => {
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });
    };
    git('init', '-q');
    writeFileSync(join(repo, 'src', 'a.ts'), 'one\ntwo\nthree\n');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    writeFileSync(join(repo, 'src', 'a.ts'), 'one\nTWO\nthree\nfour\n');
    expect(changedLineRanges(await gitDiffText(repo, 'src/a.ts'))).toEqual([{ startLine: 2, endLine: 2 }, { startLine: 4, endLine: 4 }]);
    mkdirSync(join(root, 'not-a-repo'));
    await expect(gitDiffText(join(root, 'not-a-repo'), 'a.ts')).rejects.toThrow(/git diff a\.ts failed/);
  });
});
