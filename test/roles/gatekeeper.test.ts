// The Gatekeeper: its pure parts (judging checks, reasons, the proof and the PR body), then whole runs against a real
// git remote (a bare repo on disk) and the in-memory GitHub and SonarQube of test/helpers/fake-github.ts.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryOmegaDurableTaskJournalStore } from '@future-agi/omega-core';
import { afterAll, describe, expect, it } from 'vitest';
import { NightLog, readEvents } from '../../src/log.ts';
import {
  type GateHandback,
  type GatekeeperInput,
  type Proof,
  READY_LABEL,
  diffStats,
  SURVIVING_MUTANT_RULE,
  describeFindings,
  gateReasons,
  splitFindings,
  withProverReasons,
  gatekeep,
  judgeChecks,
  locate,
  prTitle,
  readGateDetails,
  readProof,
  readingData,
  renderPrBody,
  thirtySecondCheck,
} from '../../src/roles/gatekeeper.ts';
import { IntentJournal } from '../../src/state/journal.ts';
import type { CommitCheck } from '../../src/tools/github.ts';
import type { SonarIssue } from '../../src/tools/issues.ts';
import type { Mutant } from '../../src/tools/stryker.ts';
import { FakeGitHub, REQUIRED_CHECKS, fakeSonar } from '../helpers/fake-github.ts';
import { effectCounts } from '../helpers/night-fakes.ts';

const root = mkdtempSync(join(tmpdir(), 'graveyard-gatekeeper-'));
let counter = 0;

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function fresh(): string {
  counter += 1;
  const dir = join(root, `g-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function check(name: string, conclusion: string | null, status = 'completed'): CommitCheck {
  return { name, status, conclusion };
}

function mutant(extra: Partial<Mutant> & Pick<Mutant, 'key' | 'status' | 'verdict'>): Mutant {
  return {
    file: 'src/pricing.ts',
    functionName: 'discountRate',
    mutator: 'EqualityOperator',
    original: 'total >= 100',
    replacement: 'total > 100',
    start: { line: 3, column: 7 },
    end: { line: 3, column: 19 },
    killedBy: [],
    coveredBy: [],
    ...extra,
  };
}

const ISSUE: SonarIssue = {
  key: 'AX-1',
  rule: 'typescript:S3358',
  component: 'o_n:src/pricing.ts',
  message: 'Extract this nested ternary operation into an independent statement.',
  line: 3,
  impacts: [{ softwareQuality: 'MAINTAINABILITY', severity: 'MEDIUM' }],
};

describe('judgeChecks', () => {
  it('waits for every required check, and fails on any required one that failed', () => {
    const required = REQUIRED_CHECKS;
    expect(judgeChecks([check('Tests, mutants and SonarQube Cloud', 'success')], required)).toMatchObject({ state: 'pending', pending: ['SonarCloud Code Analysis'] });
    expect(judgeChecks([check(REQUIRED_CHECKS[0] ?? '', 'success'), check(REQUIRED_CHECKS[1] ?? '', null, 'in_progress')], required).state).toBe('pending');
    expect(judgeChecks([check(REQUIRED_CHECKS[0] ?? '', 'success'), check(REQUIRED_CHECKS[1] ?? '', 'neutral'), check('lint', 'failure')], required)).toMatchObject({
      state: 'passed',
      passed: required,
    });
    const failed = judgeChecks([check(REQUIRED_CHECKS[0] ?? '', 'failure'), check(REQUIRED_CHECKS[1] ?? '', null, 'queued')], required);
    expect(failed.state).toBe('failed');
    expect(failed.failed.map((item) => item.name)).toEqual([REQUIRED_CHECKS[0]]);
  });

  it('without required checks, waits for every check on the commit, and for at least one', () => {
    expect(judgeChecks([]).state).toBe('pending');
    expect(judgeChecks([check('a', 'success'), check('b', 'skipped')]).state).toBe('passed');
    expect(judgeChecks([check('a', 'success'), check('b', 'cancelled')]).state).toBe('failed');
  });
});

describe('gateReasons', () => {
  it('names the failed checks, the failed gate conditions and the open issues', () => {
    const reasons = gateReasons({
      round: 1,
      sha: 'abc',
      state: 'failed',
      checks: judgeChecks([{ name: 'SonarCloud Code Analysis', status: 'completed', conclusion: 'failure', summary: 'Quality Gate failed' }], ['SonarCloud Code Analysis']),
      gate: {
        status: 'ERROR',
        conditions: [
          { status: 'ERROR', metricKey: 'new_coverage', comparator: 'LT', errorThreshold: '80', actualValue: '61.5' },
          { status: 'OK', metricKey: 'new_violations', comparator: 'GT', errorThreshold: '0', actualValue: '0' },
        ],
      },
      issues: [ISSUE],
    });
    expect(reasons).toEqual([
      'the check "SonarCloud Code Analysis" ended failure: Quality Gate failed',
      "SonarQube's quality gate: new_coverage is 61.5 (fails when below 80)",
      'SonarQube issue AX-1 (typescript:S3358) on line 3 of src/pricing.ts: Extract this nested ternary operation into an independent statement.',
    ]);
  });
});

describe('splitFindings', () => {
  const failed = judgeChecks(
    [
      { name: 'Tests, mutants and SonarQube Cloud', status: 'completed', conclusion: 'failure' },
      { name: 'SonarCloud Code Analysis', status: 'completed', conclusion: 'failure', summary: 'Quality Gate failed' },
    ],
    ['Tests, mutants and SonarQube Cloud', 'SonarCloud Code Analysis'],
  );
  const gate = { status: 'ERROR', conditions: [{ status: 'ERROR', metricKey: 'new_reliability_rating', comparator: 'GT', errorThreshold: '1', actualValue: '3' }] };
  // Actual's pull request #3 in Run 2: one external Stryker issue on line 506 of ynab5.ts.
  const MUTANT: SonarIssue = {
    key: 'AX-506',
    rule: SURVIVING_MUTANT_RULE,
    component: 'YashSoni998265_actual:packages/loot-core/src/server/importers/ynab5.ts',
    message: 'The tests miss a planted bug: changing `Number.isNaN(latitude) || Number.isNaN(longitude)` to `Number.isNaN(latitude) && Number.isNaN(longitude)` (LogicalOperator) fails no test. Add a test that catches it.',
    line: 506,
    textRange: { startLine: 506, endLine: 506, startOffset: 4, endOffset: 60 },
    impacts: [{ softwareQuality: 'RELIABILITY', severity: 'HIGH' }],
  };

  it('hands surviving mutants, and the checks they fail, to Writer A: the fix is a test (Run 2, pull request #3)', () => {
    expect(SURVIVING_MUTANT_RULE).toBe('external_stryker:surviving-mutant');
    const findings = splitFindings({ round: 1, sha: 'abc', state: 'failed', checks: failed, gate, issues: [MUTANT] });
    expect(findings.fix).toEqual([]);
    expect(findings.tests.ranges).toEqual([{ startLine: 506, endLine: 506 }]);
    expect(findings.tests.reasons).toEqual([
      'the check "Tests, mutants and SonarQube Cloud" ended failure',
      'the check "SonarCloud Code Analysis" ended failure: Quality Gate failed',
      "SonarQube's quality gate: new_reliability_rating is 3 (fails when above 1)",
      `SonarQube issue AX-506 (external_stryker:surviving-mutant) on line 506 of packages/loot-core/src/server/importers/ynab5.ts: ${MUTANT.message}`,
    ]);
    expect(describeFindings(findings)).toBe('4 findings back to Writer A (surviving mutants: the fix is a test)');
  });

  it('hands every other finding to Writer B, and the mutants alone to Writer A when both are there', () => {
    const onlyFix = splitFindings({ round: 1, sha: 'abc', state: 'failed', checks: failed, gate, issues: [ISSUE] });
    expect(onlyFix.tests).toEqual({ reasons: [], ranges: [] });
    expect(onlyFix.fix).toHaveLength(4);
    const both = splitFindings({ round: 1, sha: 'abc', state: 'failed', checks: failed, gate, issues: [MUTANT, ISSUE] });
    expect(both.tests.reasons).toEqual([expect.stringContaining('AX-506')]);
    expect(both.fix).toEqual([
      'the check "Tests, mutants and SonarQube Cloud" ended failure',
      'the check "SonarCloud Code Analysis" ended failure: Quality Gate failed',
      "SonarQube's quality gate: new_reliability_rating is 3 (fails when above 1)",
      'SonarQube issue AX-1 (typescript:S3358) on line 3 of src/pricing.ts: Extract this nested ternary operation into an independent statement.',
    ]);
    expect(describeFindings(both)).toBe('1 finding back to Writer A (surviving mutants: the fix is a test) and 4 findings back to Writer B');
    // A part that was not proven gets the Prover's reasons on the next try; the other part is as it was.
    const again = withProverReasons(both, { passed: false, task: 'A', reasons: ['a test still misses line 506'] });
    expect(again.tests.reasons[0]).toBe('a test still misses line 506');
    expect(again.fix).toEqual(both.fix);
    expect(withProverReasons(both, { passed: false, reasons: ['the diff guard failed'] }).fix[0]).toBe('the diff guard failed');
  });
});

describe('the proof', () => {
  it('counts the lines a diff adds and removes per file', () => {
    const diff = ['diff --git a/test/a.test.ts b/test/a.test.ts', '--- a/test/a.test.ts', '+++ b/test/a.test.ts', '@@ -1 +1,2 @@', '-old', '+new', '+more'].join('\n');
    expect(diffStats(diff)).toEqual([{ file: 'test/a.test.ts', added: 2, removed: 1 }]);
  });

  it('finds a line again by its text, nearest to where it was', () => {
    expect(locate('a\nx >= 1\nb\nx >= 1\n', 'x >= 1', 4)).toBe(4);
    expect(locate('a\nx >= 1\n', 'x >= 1', 9)).toBe(2);
    expect(locate('a\n', 'x >= 1', 1)).toBeUndefined();
  });

  it('picks a bug the old tests missed and a new test catches, as a one-line edit with one command', () => {
    const survivor = mutant({ key: 'm1', status: 'Survived', verdict: 'not_caught' });
    const caughtNow = mutant({ key: 'm1', status: 'Killed', verdict: 'caught', killedBy: [{ id: '1', name: 'old test', file: 'test/old.test.ts' }, { id: '2', name: 'discountRate > 100 exactly', file: 'test/pricing.test.ts' }] });
    const multiLine = mutant({ key: 'm2', status: 'Killed', verdict: 'caught', original: '{\n  return 1;\n}', replacement: '{}', killedBy: [{ id: '1', name: 't', file: 'test/old.test.ts' }] });
    const result = thirtySecondCheck({
      file: 'src/pricing.ts',
      source: 'export function discountRate(total: number) {\n  // moved down by the fix\n  if (total >= 100) return 0.1;\n  return 0;\n}\n',
      before: [survivor],
      afterTests: [multiLine, caughtNow],
      afterFix: [],
      newTestFiles: ['test/pricing.test.ts'],
      packagePath: '.',
      testCommand: 'npx jest',
      env: { TZ: 'UTC' },
    });
    expect(result).toEqual({
      file: 'src/pricing.ts',
      line: 3,
      original: 'total >= 100',
      replacement: 'total > 100',
      testFile: 'test/pricing.test.ts',
      testName: 'discountRate > 100 exactly',
      command: 'TZ=UTC npx jest test/pricing.test.ts',
      caughtByNewTests: true,
    });
    expect(thirtySecondCheck({ file: 'src/pricing.ts', source: '', before: [], afterTests: [multiLine], afterFix: [], newTestFiles: [], packagePath: 'pkg', testCommand: 'npx jest' })).toBeUndefined();

    // Within a group the shortest edit wins; a package folder puts `cd` in front.
    const killedBy = [{ id: '1', name: 't', file: 'test/a.test.ts' }];
    const whole = mutant({ key: 'w', status: 'Killed', verdict: 'caught', original: '!(total >= 100)', replacement: 'total >= 100', killedBy });
    const small = mutant({ key: 's', status: 'Killed', verdict: 'caught', killedBy });
    const picked = thirtySecondCheck({ file: 'src/pricing.ts', source: 'if (!(total >= 100)) x();\n', before: [], afterTests: [], afterFix: [whole, small], newTestFiles: [], packagePath: 'pkg', testCommand: 'npx jest' });
    expect(picked).toMatchObject({ original: 'total >= 100', replacement: 'total > 100', line: 1, command: 'cd pkg && npx jest test/a.test.ts', caughtByNewTests: false });
  });

  it('reads the run folder into tallies, the tests added and the check, and renders the body', () => {
    const dir = fresh();
    const caught = mutant({ key: 'm1', status: 'Killed', verdict: 'caught', killedBy: [{ id: '2', name: 'catches the boundary', file: 'test/pricing.test.ts' }] });
    writeFileSync(join(dir, 'before.json'), JSON.stringify({ ranges: [{ startLine: 3, endLine: 3 }], inScope: [mutant({ key: 'm1', status: 'Survived', verdict: 'not_caught' }), mutant({ key: 'm3', status: 'Killed', verdict: 'caught', original: 'return 0', replacement: 'return 1' })] }));
    writeFileSync(join(dir, 'after.json'), JSON.stringify({ ranges: [{ startLine: 2, endLine: 4 }], inScope: [caught, mutant({ key: 'm3', status: 'Killed', verdict: 'caught' }), mutant({ key: 'm4', status: 'CompileError', verdict: 'invalid' })] }));
    writeFileSync(join(dir, 'fix.json'), JSON.stringify({ mutants: [mutant({ key: 'm5', status: 'Timeout', verdict: 'caught' })] }));
    writeFileSync(join(dir, 'task-a.diff'), 'diff --git a/test/pricing.test.ts b/test/pricing.test.ts\n+++ b/test/pricing.test.ts\n+it()\n+it()\n');
    const proof = readProof(
      { issues: [ISSUE], beforePath: join(dir, 'before.json'), afterTestsPath: join(dir, 'after.json'), testsDiffPath: join(dir, 'task-a.diff'), afterFixPath: join(dir, 'fix.json'), testCommand: 'npx jest' },
      { file: 'src/pricing.ts', source: 'a\nb\nif (total >= 100) x();\n', packagePath: '.' },
    );
    expect(proof).toMatchObject({
      ranges: [{ startLine: 2, endLine: 4 }],
      before: { caught: 1, total: 2 },
      afterTests: { caught: 2, total: 2 },
      afterFix: { caught: 1, total: 1 },
      tests: [{ file: 'test/pricing.test.ts', added: 2, removed: 0 }],
      check: { line: 3, command: 'npx jest test/pricing.test.ts', caughtByNewTests: true },
    });
    const body = renderPrBody({ repoPath: 'src/pricing.ts', issues: [ISSUE], proof, commits: ['`abc1234` test: tests', '`def5678` fix: fix'] });
    expect(body).toContain('- `AX-1` typescript:S3358, line 3: Extract this nested ternary');
    expect(body).toContain('| Before (the tests as they were) | **1 of 2** |');
    expect(body).toContain('| After the new tests (commit 1) | **2 of 2** |');
    expect(body).toContain('| After the fix, on the lines it changed | **1 of 1** |');
    expect(body).toContain('- `test/pricing.test.ts`: +2 / -0 lines');
    expect(body).toContain('1. In `src/pricing.ts`, line 3, change `total >= 100` to `total > 100`.');
    expect(body).toContain('2. Run `npx jest test/pricing.test.ts`: it fails (the old tests missed this bug; a new test catches it), because `catches the boundary` catches the bug.');
    expect(body).toContain('- `abc1234` test: tests');
    expect(body).toContain('It never merges');
    expect(prTitle('src/pricing.ts', 1)).toBe('Graveyard Shift: fix 1 SonarQube issue in src/pricing.ts');

    const alone = renderPrBody({ repoPath: 'src/pricing.ts', issues: [ISSUE, ISSUE], proof: { ranges: [{ startLine: 3, endLine: 3 }], before: { caught: 2, total: 2 }, tests: [] }, commits: [] });
    expect(alone).toContain('| After the new tests (commit 1) | no new tests needed |');
    expect(alone).toContain('None: the tests already caught every planted bug');
    expect(alone).toContain('No planted bug here makes a one-line edit');
    expect(() => readProof({ issues: [], beforePath: join(dir, 'missing.json'), testCommand: 'x' }, { file: 'f', source: '', packagePath: '.' })).toThrow('the proof needs');
  });
});

/** A work folder with a base commit and the file's branch (tests, then fix), and a bare repo as its origin. */
function workFolder(): { dir: string; workDir: string; origin: string; baseSha: string } {
  const dir = fresh();
  const origin = join(dir, 'origin.git');
  const workDir = join(dir, 'work');
  const git = (cwd: string, args: string[]): string =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin]);
  mkdirSync(join(workDir, 'src'), { recursive: true });
  git(workDir, ['init', '-q', '-b', 'master']);
  writeFileSync(join(workDir, 'src', 'pricing.ts'), 'export const a = 1;\n');
  git(workDir, ['add', '-A']);
  git(workDir, ['commit', '-q', '-m', 'base']);
  git(workDir, ['remote', 'add', 'origin', origin]);
  git(workDir, ['push', '-q', 'origin', 'master']);
  const baseSha = git(workDir, ['rev-parse', 'HEAD']);
  git(workDir, ['checkout', '-q', '-b', 'graveyard/n-src-pricing']);
  mkdirSync(join(workDir, 'test'));
  writeFileSync(join(workDir, 'test', 'pricing.test.ts'), '// tests\n');
  git(workDir, ['add', '-A']);
  git(workDir, ['commit', '-q', '-m', 'test(src/pricing.ts): catch 1 surviving mutant']);
  writeFileSync(join(workDir, 'src', 'pricing.ts'), 'export const a = 2;\n');
  git(workDir, ['commit', '-q', '-am', 'fix(src/pricing.ts): SonarQube issues AX-1']);
  return { dir, workDir, origin, baseSha };
}

const PROOF: Proof = { ranges: [{ startLine: 1, endLine: 1 }], before: { caught: 0, total: 1 }, afterTests: { caught: 1, total: 1 }, tests: [{ file: 'test/pricing.test.ts', added: 1, removed: 0 }] };

function input(folder: ReturnType<typeof workFolder>, github: FakeGitHub, journal: IntentJournal, extra: Partial<GatekeeperInput> = {}): GatekeeperInput {
  return {
    fileId: 'n-src-pricing',
    file: 'src/pricing.ts',
    packagePath: '.',
    baseBranch: 'master',
    baseSha: folder.baseSha,
    sonarProject: 'o_n',
    workDir: folder.workDir,
    outDir: folder.dir,
    branch: 'graveyard/n-src-pricing',
    proof: PROOF,
    issues: [ISSUE],
    github,
    sonar: fakeSonar(github),
    journal,
    log: new NightLog({ dir: folder.dir }),
    handbacksLeft: 2,
    handBack: () => Promise.reject(new Error('no hand-back expected')),
    waitMs: 0,
    pollMs: 0,
    sleep: () => Promise.resolve(),
    ...extra,
  };
}

function originSha(origin: string, branch: string): string {
  return execFileSync('git', ['-C', origin, 'rev-parse', branch], { encoding: 'utf8' }).trim();
}

describe('gatekeep', () => {
  it('pushes, opens one pull request with the proof, and labels it when green; a second run repeats nothing', async () => {
    const folder = workFolder();
    const effects = join(folder.dir, 'effects.jsonl');
    const github = new FakeGitHub({ effects, readBody: (path) => readFileSync(path, 'utf8') });
    const journal = new IntentJournal(new InMemoryOmegaDurableTaskJournalStore());
    const head = execFileSync('git', ['-C', folder.workDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

    const result = await gatekeep(input(folder, github, journal));
    expect(result).toEqual({ status: 'pr_ready', prNumber: 7, url: 'https://github.com/o/n/pull/7', headSha: head, handbacks: 0 });
    expect(originSha(folder.origin, 'graveyard/n-src-pricing')).toBe(head);
    const [pr] = github.prs;
    expect(pr).toMatchObject({ head: 'graveyard/n-src-pricing', base: 'master', title: 'Graveyard Shift: fix 1 SonarQube issue in src/pricing.ts' });
    expect(pr?.body).toContain('test(src/pricing.ts): catch 1 surviving mutant');
    expect(pr?.body).toContain('fix(src/pricing.ts): SonarQube issues AX-1');
    expect(github.prLabels.get(7)).toEqual([READY_LABEL]);
    const log = readFileSync(join(folder.dir, 'night.log'), 'utf8');
    expect(log).toContain('waiting for "Tests, mutants and SonarQube Cloud" and "SonarCloud Code Analysis" on');
    expect(log).toMatch(/pull request #7 at [0-9a-f]{7}: PASSED \(2 of 2 checks passed; SonarQube gate OK; 0 open issues\)/);
    expect(log).toContain('pull request #7 is green and labelled graveyard:ready');

    expect((await gatekeep(input(folder, github, journal))).status).toBe('pr_ready');
    expect(effectCounts(effects)).toEqual({ 'gh:pr-create:graveyard/n-src-pricing': 1, 'gh:label-create:graveyard:ready': 1, 'gh:label-add:7:graveyard:ready': 1 });
    expect(readFileSync(join(folder.dir, 'gate-1.json'), 'utf8')).toContain('"state": "passed"');
  });

  it("tells the survey the gate's result is in as soon as CI finishes, reading the checks once per poll, so a part never holds up the gate", async () => {
    const folder = workFolder();
    let reads = 0;
    // CI is still running for the first three reads of the checks.
    class SlowChecks extends FakeGitHub {
      override commitChecks(sha: string): Promise<CommitCheck[]> {
        reads += 1;
        return reads <= 3 ? Promise.resolve(REQUIRED_CHECKS.map((name) => check(name, null, 'in_progress'))) : super.commitChecks(sha);
      }
    }
    let clock = 0;
    const answers: boolean[] = [];
    const result = await gatekeep(
      input(folder, new SlowChecks(), new IntentJournal(new InMemoryOmegaDurableTaskJournalStore()), {
        waitMs: 20 * 60_000,
        pollMs: 30_000,
        now: () => clock,
        // A survey part: Stryker's progress every 10 s asks whether to stop.
        idle: async (_leftMs, gateIn) => {
          for (let beat = 0; beat < 200; beat += 1) {
            clock += 10_000;
            const done = await gateIn();
            answers.push(done);
            if (done) return true;
          }
          return true;
        },
      }),
    );
    expect(result.status).toBe('pr_ready');
    // Read at 30 s and 60 s (still running), and at 90 s (done): the part stops 90 s in, not at the 20-minute end.
    expect(answers).toEqual([false, false, false, false, false, false, false, false, true]);
    expect(clock).toBe(90_000);

    // A wait that runs out stops the part too.
    clock = 0;
    reads = -1_000;
    let stoppedAt: number | undefined;
    await gatekeep(
      input(workFolder(), new SlowChecks(), new IntentJournal(new InMemoryOmegaDurableTaskJournalStore()), {
        waitMs: 60_000,
        pollMs: 30_000,
        now: () => clock,
        idle: async (_leftMs, gateIn) => {
          while (!(await gateIn())) clock += 10_000;
          stoppedAt ??= clock;
          return true;
        },
      }),
    );
    expect(stoppedAt).toBe(60_000);
  });

  it('after a crash, finds on GitHub what the journal never heard back about', async () => {
    const folder = workFolder();
    const effects = join(folder.dir, 'effects.jsonl');
    const github = new FakeGitHub({ effects });
    // Everything happened on GitHub, but this journal is new (the old one was lost with the crash).
    await gatekeep(input(folder, github, new IntentJournal(new InMemoryOmegaDurableTaskJournalStore())));
    const journal = new IntentJournal(new InMemoryOmegaDurableTaskJournalStore(), { log: new NightLog({ dir: folder.dir }) });
    const again = await gatekeep(input(folder, github, journal));
    expect(again.status).toBe('pr_ready');
    expect(effectCounts(effects)).toEqual({ 'gh:pr-create:graveyard/n-src-pricing': 1, 'gh:label-create:graveyard:ready': 1, 'gh:label-add:7:graveyard:ready': 1 });
    const log = readFileSync(join(folder.dir, 'night.log'), 'utf8');
    expect(log).toMatch(/push graveyard\/n-src-pricing at [0-9a-f]{7}: already on GitHub, so not repeated/);
    expect(log).toContain('open a pull request from graveyard/n-src-pricing into master: already on GitHub, so not repeated');
  });

  it('hands a failing gate back to the Writer and pushes its proven commit on top', async () => {
    const folder = workFolder();
    const github = new FakeGitHub({ rounds: ['failure', 'success'] });
    const journal = new IntentJournal(new InMemoryOmegaDurableTaskJournalStore());
    const requests: GateHandback[] = [];
    const result = await gatekeep(
      input(folder, github, journal, {
        handBack: (request) => {
          requests.push(request);
          writeFileSync(join(folder.workDir, 'src', 'pricing.ts'), 'export const a = 3;\n');
          execFileSync('git', ['-C', folder.workDir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-am', 'fix: address SonarQube findings']);
          return Promise.resolve({ passed: true, commit: execFileSync('git', ['-C', folder.workDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() });
        },
      }),
    );
    expect(result).toMatchObject({ status: 'pr_ready', handbacks: 1 });
    const reasons = [
      'the check "SonarCloud Code Analysis" ended failure: Quality Gate failed',
      "SonarQube's quality gate: new_reliability_rating is 3 (fails when above 1)",
      'SonarQube issue AX1 (graveyard-shift:surviving-mutant) on line 3 of src/pricing.ts: A planted bug survived',
    ];
    // Not the Stryker rule the target's CI files (external_stryker:surviving-mutant): all of it goes to Writer B.
    expect(requests).toEqual([{ attempt: 1, prNumber: 7, reasons, findings: { tests: { reasons: [], ranges: [] }, fix: reasons } }]);
    expect(originSha(folder.origin, 'graveyard/n-src-pricing')).toBe(result.headSha);
    expect(execFileSync('git', ['-C', folder.origin, 'log', '--format=%s', 'graveyard/n-src-pricing'], { encoding: 'utf8' }).split('\n')[0]).toBe('fix: address SonarQube findings');
    expect(github.prs).toHaveLength(1);
  });

  it('never labels a fix ready while SonarQube shows a new issue in it, though the gate passed: it goes back to Writer B (Run 3, #14)', async () => {
    const folder = workFolder();
    const github = new FakeGitHub();
    const journal = new IntentJournal(new InMemoryOmegaDurableTaskJournalStore());
    // Run 3's #14: the checks passed and the gate said OK, with 2 new issues in the fix's loop.
    const s2310 = (key: string, line: number): SonarIssue => ({
      key,
      rule: 'typescript:S2310',
      component: 'YashSoni998265_actual:packages/loot-core/src/server/transactions/import/xlsx2csv.ts',
      message: 'Remove this assignment of "i".',
      line,
      textRange: { startLine: line, endLine: line, startOffset: 22, endOffset: 23 },
      impacts: [{ softwareQuality: 'RELIABILITY', severity: 'MEDIUM' }],
    });
    let open = [s2310('S2310-55', 55), s2310('S2310-56', 56)];
    const sonar = { ...fakeSonar(github), openIssues: () => Promise.resolve(open) };
    const requests: GateHandback[] = [];
    const result = await gatekeep(
      input(folder, github, journal, {
        sonar,
        handBack: (request) => {
          requests.push(request);
          // Before the Writer's answer the reading is not ready: no label yet.
          expect(github.prLabels.get(7)).toBeUndefined();
          writeFileSync(join(folder.workDir, 'src', 'pricing.ts'), 'export const a = 4;\n');
          execFileSync('git', ['-C', folder.workDir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-am', 'fix: address SonarQube findings']);
          open = [];
          return Promise.resolve({ passed: true, commit: execFileSync('git', ['-C', folder.workDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() });
        },
      }),
    );
    expect(result).toMatchObject({ status: 'pr_ready', handbacks: 1 });
    const fix = [
      'SonarQube issue S2310-55 (typescript:S2310) on line 55 of packages/loot-core/src/server/transactions/import/xlsx2csv.ts: Remove this assignment of "i".',
      'SonarQube issue S2310-56 (typescript:S2310) on line 56 of packages/loot-core/src/server/transactions/import/xlsx2csv.ts: Remove this assignment of "i".',
    ];
    expect(requests).toEqual([{ attempt: 1, prNumber: 7, reasons: fix, findings: { tests: { reasons: [], ranges: [] }, fix } }]);
    const log = readFileSync(join(folder.dir, 'night.log'), 'utf8');
    expect(log).toMatch(/pull request #7 at [0-9a-f]{7}: FAILED \(2 of 2 checks passed; SonarQube gate OK; 2 open issues\)/);
    expect(github.prLabels.get(7)).toEqual([READY_LABEL]);
    // The records keep the checks, the gate and each open issue apart, for the morning report.
    const gate = readEvents(join(folder.dir, 'events.jsonl')).find((event) => event.type === 'gatekeeper.gate');
    expect(gate?.data).toMatchObject({
      state: 'failed',
      checks: 'passed',
      failed: [],
      gate: 'OK',
      issueDetails: [
        { key: 'S2310-55', rule: 'typescript:S2310', line: 55, message: 'Remove this assignment of "i".' },
        { key: 'S2310-56', rule: 'typescript:S2310', line: 56, message: 'Remove this assignment of "i".' },
      ],
    });
  });

  it('says why a failed check failed, in its own words, and hands that on (Run 3, #15)', async () => {
    const checks = judgeChecks(
      [
        { name: 'Tests, mutants and SonarQube Cloud', status: 'completed', conclusion: 'failure', id: 157254587690 },
        { name: 'SonarCloud Code Analysis', status: 'completed', conclusion: 'success' },
      ],
      ['Tests, mutants and SonarQube Cloud', 'SonarCloud Code Analysis'],
    );
    const why = 'Stryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step.';
    const sonar = { qualityGate: () => Promise.resolve({ status: 'OK', conditions: [] }), openIssues: () => Promise.resolve([]) };
    const reading = await readGateDetails({ sonar, sonarProject: 'o_n', github: { checkWhy: (check) => Promise.resolve(check.id === 157254587690 ? why : undefined) } }, 15, { round: 0, sha: 'abc', state: 'failed', checks, issues: [] });
    expect(reading.state).toBe('failed');
    expect(gateReasons(reading)).toEqual([`the check "Tests, mutants and SonarQube Cloud" ended failure: ${why}`]);
    expect(readingData(reading)).toMatchObject({ checks: 'failed', gate: 'OK', failedChecks: [{ name: 'Tests, mutants and SonarQube Cloud', conclusion: 'failure', why }] });
    // GitHub that cannot say why leaves the check named alone.
    const quiet = await readGateDetails({ sonar, sonarProject: 'o_n', github: { checkWhy: () => Promise.reject(new Error('read tcp: connection reset by peer')) } }, 15, { round: 0, sha: 'abc', state: 'failed', checks, issues: [] });
    expect(quiet.checks.failed[0]?.why).toBeUndefined();
  });

  it('gives the gate up when the hand-backs run out, and passes the Prover\u2019s reasons on', async () => {
    const folder = workFolder();
    const github = new FakeGitHub({ rounds: ['failure'] });
    const journal = new IntentJournal(new InMemoryOmegaDurableTaskJournalStore());
    const requests: GateHandback[] = [];
    const result = await gatekeep(
      input(folder, github, journal, {
        handbacksLeft: 2,
        handBack: (request) => {
          requests.push(request);
          return Promise.resolve({ passed: false, reasons: ['task B not proven: the suite fails'] });
        },
      }),
    );
    expect(result.status).toBe('gate_failed');
    expect(result.reason).toMatch(/^pull request #7: the gate still fails and the file has no hand-backs left: task B not proven: the suite fails/);
    expect(requests.map((request) => request.attempt)).toEqual([1, 2]);
    expect(requests[1]?.reasons[0]).toBe('task B not proven: the suite fails');
    expect(github.prLabels.get(7)).toBeUndefined();

    const none = await gatekeep(input(workFolder(), new FakeGitHub({ rounds: ['failure'] }), new IntentJournal(new InMemoryOmegaDurableTaskJournalStore()), { handbacksLeft: 0 }));
    expect(none.status).toBe('gate_failed');
  });

  it('marks the gate pending when the checks do not finish in time', async () => {
    const folder = workFolder();
    let clock = 0;
    const sleeps: number[] = [];
    const result = await gatekeep(
      input(folder, new FakeGitHub({ rounds: ['pending'] }), new IntentJournal(new InMemoryOmegaDurableTaskJournalStore()), {
        waitMs: 20 * 60_000,
        pollMs: 30_000,
        now: () => clock,
        sleep: (ms) => {
          sleeps.push(ms);
          clock += ms;
          return Promise.resolve();
        },
      }),
    );
    expect(result.status).toBe('gate_pending');
    expect(result.reason).toMatch(/^gate pending: the checks on [0-9a-f]{7} did not finish within 20 minutes \(Tests, mutants and SonarQube Cloud, SonarCloud Code Analysis\)$/);
    expect(sleeps).toHaveLength(40);
  });

  it('never force-pushes over a branch that went elsewhere on GitHub', async () => {
    const folder = workFolder();
    // Someone pushed a different commit to the crew's branch.
    const other = join(folder.dir, 'other');
    execFileSync('git', ['clone', '-q', folder.origin, other]);
    execFileSync('git', ['-C', other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'someone else']);
    execFileSync('git', ['-C', other, 'push', '-q', 'origin', 'HEAD:refs/heads/graveyard/n-src-pricing']);
    const before = originSha(folder.origin, 'graveyard/n-src-pricing');
    await expect(gatekeep(input(folder, new FakeGitHub(), new IntentJournal(new InMemoryOmegaDurableTaskJournalStore())))).rejects.toThrow(
      /which our branch does not include; the crew never force-pushes/,
    );
    expect(originSha(folder.origin, 'graveyard/n-src-pricing')).toBe(before);
  });
});
