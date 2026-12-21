// The parts of the night around the workflow: the drill's countdown, preflight's Tirion checks, the practice Scout
// and fileJob's edge cases.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NightLog, readEvents } from '../../src/log.ts';
import { RedoCounter, openFileJournal } from '../../src/state/file-journal.ts';
import { prepareWorkFolder } from '../../src/state/workdir.ts';
import { commitAll, diffAgainstHead, discardChanges, git, headSha, resetBranch } from '../../src/tools/git.ts';
import { readIssuesFile } from '../../src/tools/issues.ts';
import { formatFiles } from '../../src/tools/format.ts';
import type { ProcessResult } from '../../src/tools/process.ts';
import { countdownMarks, drillPause } from '../../src/workflow/drill.ts';
import { InMemoryOmegaDurableTaskJournalStore } from '@future-agi/omega-core';
import { IntentJournal } from '../../src/state/journal.ts';
import { ApprovalInbox } from '../../src/state/approvals.ts';
import type { ProveTaskAInput } from '../../src/roles/prover.ts';
import type { Mutant } from '../../src/tools/stryker.ts';
import { type FileJobInput, type GateContext, fileJob } from '../../src/workflow/file-job.ts';
import { fileIdFor, planFiles, readPlan, scoutPractice } from '../../src/workflow/practice-scout.ts';
import { PreflightError, permissionDecision, tirionChecks, tirionErrorText } from '../../src/workflow/preflight.ts';
import { FakeGitHub, fakeSonar } from '../helpers/fake-github.ts';
import { SURVIVING_MUTANT_RULE } from '../../src/roles/gatekeeper.ts';
import { NetworkGuard } from '../../src/workflow/network.ts';
import { type FakeBehaviour, effectCounts, fakeNightDeps } from '../helpers/night-fakes.ts';

const PRACTICE = join(import.meta.dirname, '..', '..', 'practice');
const ISSUES = readIssuesFile(join(PRACTICE, 'issues.json'));

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-parts-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function fresh(): string {
  counter += 1;
  const dir = join(root, `case-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe('the drill', () => {
  it('counts down every 5 s, then each of the last 5', () => {
    expect(countdownMarks(30)).toEqual([30, 25, 20, 15, 10, 5, 4, 3, 2, 1]);
    expect(countdownMarks(3)).toEqual([3, 2, 1]);
    expect(countdownMarks(0)).toEqual([]);
  });

  it('logs the pause and sleeps a second per step of the countdown', async () => {
    const log = new NightLog({ dir: fresh() });
    const written: string[] = [];
    const slept: number[] = [];
    const pause = drillPause({ log, seconds: 6, write: (text) => written.push(text), sleep: (ms) => Promise.resolve(void slept.push(ms)) });
    await pause('scout');
    expect(readFileSync(log.logPath, 'utf8')).toContain('drill: scout saved; pull the plug now (6 s)');
    expect(written).toEqual(['drill: 5…\n', 'drill: 4…\n', 'drill: 3…\n', 'drill: 2…\n', 'drill: 1…\n', 'drill: carrying on\n']);
    expect(slept).toEqual([1000, 1000, 1000, 1000, 1000, 1000]);
  });

  it('pauses only after the steps it is told to, when told', async () => {
    const log = new NightLog({ dir: fresh() });
    const written: string[] = [];
    const pause = drillPause({ log, seconds: 2, at: ['src/pricing.ts task-a'], write: (text) => written.push(text), sleep: () => Promise.resolve() });
    await pause('scout');
    await pause('src/pricing.ts break-1');
    expect(written).toEqual([]);
    await pause('src/pricing.ts task-a');
    expect(written).toEqual(['drill: 2…\n', 'drill: 1…\n', 'drill: carrying on\n']);
    const log2 = readFileSync(log.logPath, 'utf8');
    expect(log2).toContain('drill: src/pricing.ts task-a saved; pull the plug now (2 s)');
    expect(log2).not.toContain('scout saved');
  });
});

function result(exitCode: number | null, stdout: string, stderr = '', timedOut = false): ProcessResult {
  return { command: ['tirion'], exitCode, signal: exitCode === null ? 'SIGTERM' : null, timedOut, durationMs: 1, output: stdout + stderr, stdout };
}

describe("preflight's Tirion checks", () => {
  it('reads Tirion\'s JSON error, else the last line of output', () => {
    expect(tirionErrorText('noise\n{"schema":1,"error":{"message":"HTTP 401"}}\n')).toBe('HTTP 401');
    expect(tirionErrorText('first\nlast line\n\n')).toBe('last line');
    expect(tirionErrorText('')).toBe('(no output)');
  });

  it("reads the permission check's decision", () => {
    expect(permissionDecision('{"data":{"decision":"Allow"}}')).toBe('Allow');
    expect(permissionDecision('{"data":{}}')).toBeUndefined();
    expect(permissionDecision('✖ multiple live Sessions')).toBeUndefined();
  });

  it('passes when both commands say so, running them in the work folder', async () => {
    const calls: string[] = [];
    const checks = await tirionChecks({
      cwd: '/work',
      command: '/bin/tirion',
      run: (command, options) => {
        calls.push(`${options.cwd}: ${command.join(' ')}`);
        return Promise.resolve(result(0, command.includes('permissions') ? '{"data":{"decision":"Allow"}}' : ''));
      },
    });
    expect(checks.every((check) => check.ok)).toBe(true);
    expect(calls).toEqual([
      '/work: /bin/tirion mcp test sonarqube --json',
      '/work: /bin/tirion permissions check mcp --target mcp__sonarqube__show_rule --json',
    ]);
  });

  it('says why each check failed', async () => {
    const failing = await tirionChecks({
      cwd: '/work',
      run: (command) =>
        Promise.resolve(
          command.includes('permissions')
            ? result(1, '', '✖ multiple live Sessions in this workspace\n')
            : result(null, '', '', true),
        ),
    });
    expect(failing.map((check) => [check.ok, check.detail])).toEqual([
      [false, 'timed out: (no output)'],
      [false, 'exit 1: ✖ multiple live Sessions in this workspace'],
    ]);
    const killed = await tirionChecks({ cwd: '/w', run: () => Promise.resolve(result(null, '{"data":{"decision":"Deny"}}')) });
    expect(killed.map((check) => check.detail)).toEqual(['ended by SIGTERM: {"data":{"decision":"Deny"}}', 'says Deny, not Allow']);
    const missing = await tirionChecks({ cwd: '/w', run: () => Promise.reject(new Error('could not start tirion: ENOENT')) });
    expect(missing.map((check) => check.detail)).toEqual(['could not start tirion: ENOENT', 'could not start tirion: ENOENT']);
    const odd = await tirionChecks({ cwd: '/w', run: () => Promise.reject(new Error('x')) });
    expect(new PreflightError(odd).message).toBe(
      'preflight failed: tirion mcp test sonarqube: x; tirion permissions check mcp --target mcp__sonarqube__show_rule: x',
    );
  });
});

describe('the practice Scout', () => {
  it('names files after their path', () => {
    expect(fileIdFor('practice', 'src/pricing.ts')).toBe('practice-src-pricing');
    expect(fileIdFor('fork', 'packages/Loot-Core/src/a.b.test.tsx')).toBe('fork-packages-loot-core-src-a-b-test');
  });

  it('groups issues by file in order, and leaves out SECURITY, other paths and files over the cap', () => {
    const first = ISSUES[0];
    if (first === undefined) throw new Error('practice/issues.json has no issues');
    const security = { ...first, key: 'SEC-1', impacts: [{ softwareQuality: 'SECURITY' as const, severity: 'HIGH' }, ...first.impacts] };
    const outside = { ...first, key: 'OUT-1', component: 'graveyard-practice:scripts/x.ts' };
    const plan = planFiles({ issues: [...ISSUES, security, outside], allowedPaths: ['src'], maxFiles: 1, idPrefix: 'practice', source: 'test' });
    expect(plan.files.map((item) => [item.fileId, item.issues.map((issue) => issue.key)])).toEqual([
      ['practice-src-pricing', ['PRACTICE-0001', 'PRACTICE-0002', 'PRACTICE-0003']],
    ]);
    expect(plan.skipped).toEqual([
      { key: 'SEC-1', file: 'src/pricing.ts', why: 'has a SECURITY impact: a person handles it' },
      { key: 'OUT-1', file: 'scripts/x.ts', why: 'outside allowed_paths' },
      { key: 'PRACTICE-0004', file: 'src/text.ts', why: 'over max_prs_per_night' },
      { key: 'PRACTICE-0005', file: 'src/text.ts', why: 'over max_prs_per_night' },
    ]);
  });

  it('plans only the --only file, even past the cap', () => {
    const dir = fresh();
    const log = new NightLog({ dir });
    const { plan } = scoutPractice({ workDir: PRACTICE, runDir: dir, allowedPaths: ['src/'], maxFiles: 1, log, only: './src/text.ts' });
    expect(plan.files.map((item) => item.file)).toEqual(['src/text.ts']);
    expect(readFileSync(log.logPath, 'utf8')).toMatch(/--only src\/text\.ts: kept \d of 5 issues/);
  });

  it('saves plan.json and logs a line per file and per issue left out', () => {
    const dir = fresh();
    const log = new NightLog({ dir });
    const { planPath, plan } = scoutPractice({ workDir: PRACTICE, runDir: dir, allowedPaths: ['src/'], maxFiles: 1, log });
    expect(readPlan(planPath)).toEqual(JSON.parse(JSON.stringify(plan)));
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toContain('1 files tonight, 2 issues left out');
    expect(text).toContain('src/pricing.ts: 3 issues (PRACTICE-0001, PRACTICE-0002, PRACTICE-0003)');
    expect(text).toContain('left out PRACTICE-0004 in src/text.ts: over max_prs_per_night');
  });
});

describe('the git helpers', () => {
  it('commit, diff, reset and discard in the work folder', async () => {
    const dir = fresh();
    const source = join(dir, 'source');
    mkdirSync(source);
    writeFileSync(join(source, 'a.txt'), 'a\n');
    const workDir = join(dir, 'work');
    const base = await prepareWorkFolder({ sourceDir: source, workDir, tempRoots: [] });
    expect(await commitAll(workDir, 'nothing')).toBeUndefined();
    writeFileSync(join(workDir, 'b.txt'), 'b\n');
    expect(await diffAgainstHead(workDir)).toContain('+b');
    const sha = await commitAll(workDir, 'add b');
    expect(sha).toBe(await headSha(workDir));
    writeFileSync(join(workDir, 'c.txt'), 'c\n');
    await discardChanges(workDir);
    expect((await git(workDir, ['status', '--porcelain'])).trim()).toBe('');
    await resetBranch(workDir, 'graveyard/x', base);
    expect((await git(workDir, ['log', '--format=%s'])).trim()).toBe('Graveyard Shift: base');
    await expect(git(workDir, ['rev-parse', 'no-such-ref'])).rejects.toThrow(/git rev-parse no-such-ref failed \(exit 128\)/);
  });
});

describe('fileJob', () => {
  async function jobInput(extra: Partial<FileJobInput> = {}): Promise<{ input: FileJobInput; effects: string; log: NightLog }> {
    const dir = fresh();
    const workDir = join(dir, 'work');
    const baseSha = await prepareWorkFolder({ sourceDir: PRACTICE, workDir, tempRoots: [] });
    const effects = join(dir, 'effects.jsonl');
    const log = new NightLog({ dir: join(dir, 'runs') });
    const item = { fileId: 'practice-src-pricing', file: 'src/pricing.ts', issues: ISSUES.slice(0, 3) };
    const input: FileJobInput = {
      item,
      workDir,
      baseSha,
      runDir: join(dir, 'runs'),
      journalDir: join(dir, 'journal'),
      settings: {
        packagePath: '.',
        testCommand: 'npx vitest run',
        testRunner: 'vitest',
        allowedPaths: ['src/'],
        maxLinesChangedPerFix: 120,
        maxTestLinesPerFile: 300,
        writerModel: 'claude-sonnet-5-5',
      },
      log,
      practice: true,
      deps: fakeNightDeps(effects),
      ...extra,
    };
    return { input, effects, log };
  }

  it('returns a finished file from the journal without redoing anything', async () => {
    const { input, effects, log } = await jobInput();
    const journal = openFileJournal(input.journalDir, input.item.fileId);
    journal.begin('result');
    journal.finish('result', { fileId: input.item.fileId, status: 'fixed' });
    expect(await fileJob(input)).toEqual({ fileId: 'practice-src-pricing', status: 'fixed' });
    expect(effectCounts(effects)).toEqual({});
    expect(readFileSync(log.logPath, 'utf8')).toContain('src/pricing.ts: already finished (fixed), nothing to redo');
  });

  it('redoes a stage a crash cut off, and says so', async () => {
    const redo = new RedoCounter();
    const { input, effects, log } = await jobInput({ redo });
    openFileJournal(input.journalDir, input.item.fileId).begin('break-1');
    expect((await fileJob(input)).status).toBe('fixed');
    expect(effectCounts(effects)['break:mutants-1:src/pricing.ts']).toBe(1);
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toContain('redoing src/pricing.ts break-1: a crash cut it off before it finished');
    expect(text).toContain('src/pricing.ts: started (3 issues)');
    expect(redo.count).toBe(0);
  });

  it('gives the target\u2019s env settings to Stryker and the Prover, and shows them in the Writer\u2019s test command', async () => {
    const { input, effects } = await jobInput();
    const deps = fakeNightDeps(effects);
    const seen: { breaks: unknown[]; proofs: unknown[]; prompts: string[] } = { breaks: [], proofs: [], prompts: [] };
    const outcome = await fileJob({
      ...input,
      settings: { ...input.settings, env: { TZ: 'UTC' } },
      deps: {
        ...deps,
        breakFile: (options) => {
          seen.breaks.push(options.env);
          return deps.breakFile(options);
        },
        runWriter: (options) => {
          seen.prompts.push(options.prompt);
          return deps.runWriter(options);
        },
        proveTaskA: (prove) => {
          seen.proofs.push(prove.env);
          return deps.proveTaskA(prove);
        },
        proveTaskB: (prove) => {
          seen.proofs.push(prove.env);
          return deps.proveTaskB(prove);
        },
      },
    });
    expect(outcome.status).toBe('fixed');
    expect(seen.breaks.length).toBeGreaterThan(0);
    expect(seen.breaks.every((env) => JSON.stringify(env) === '{"TZ":"UTC"}')).toBe(true);
    expect(seen.proofs).toEqual([{ TZ: 'UTC' }, { TZ: 'UTC' }]);
    expect(seen.prompts).toHaveLength(2);
    for (const prompt of seen.prompts) expect(prompt).toContain('TZ=UTC npx vitest run');
  });

  it('gives up when the gate still refuses after task A', async () => {
    const { input, effects } = await jobInput();
    const deps = fakeNightDeps(effects);
    const outcome = await fileJob({
      ...input,
      deps: {
        ...deps,
        // Task A "passes", but its re-break still has a mutant that is not caught.
        proveTaskA: async (prove) => {
          const verdict = await deps.proveTaskA(prove);
          const summaryPath = verdict.breakResult?.summaryPath ?? '';
          const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as { mutants: { status: string; verdict: string }[] };
          summary.mutants[0] = { ...summary.mutants[0], status: 'Survived', verdict: 'not_caught' };
          writeFileSync(summaryPath, JSON.stringify(summary));
          return verdict;
        },
      },
    });
    expect(outcome.status).toBe('gave_up');
    expect(outcome.reason).toMatch(/^the tests still miss 1 of \d+ planted bugs \(mutants\) on line .* of src\/pricing\.ts after task A: task B may not start/);
    // Break #1's survivors are task A's work, not a refusal.
    const lines = readFileSync(input.log.logPath, 'utf8');
    expect(lines).toMatch(/night +the tests miss \d+ of \d+ planted bugs \(mutants\) on line .* of src\/pricing\.ts, so Writer A writes tests that catch them first: /);
    expect(lines).not.toMatch(/refused src\/pricing\.ts/);
  });

  it('commits the fix for the issues whose lines it changed only, and says which issue it did not fix and why', async () => {
    const { input, effects, log } = await jobInput();
    const deps = fakeNightDeps(effects);
    let seen = 0;
    // This Writer B fixes the first issue's line only (the fake edits the lines its prompt names).
    const firstOnly = (prompt: string): string => prompt.replaceAll(/, line (\d+)(-\d+)?: /g, (match) => (seen++ === 0 ? match : ', on the same lines: '));
    const outcome = await fileJob({ ...input, deps: { ...deps, runWriter: (options) => deps.runWriter(options.task === 'B' ? { ...options, prompt: firstOnly(options.prompt) } : options) } });
    expect(outcome.status).toBe('fixed');
    const [first, ...rest] = input.item.issues;
    const subject = execFileSync('git', ['-C', input.workDir, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).trim();
    expect(subject).toBe(`fix(src/pricing.ts): SonarQube issues ${first?.key ?? ''}`);
    const text = readFileSync(log.logPath, 'utf8');
    for (const other of rest) expect(text).toMatch(new RegExp(`src/pricing\\.ts: ${other.key} \\(${other.rule}\\) is not fixed: the fix did not change line[s]? [\\d-]+; the pull request lists it under "Not fixed" and does not count it`));
    expect(openFileJournal(input.journalDir, input.item.fileId).finished('task-b')).toMatchObject({ fixed: [first?.key], notFixed: rest.map((other) => ({ key: other.key })) });
  });

  it("has Writer A replace the crew's own spy test a fix fails, files what only it caught, and fixes once that is approved", async () => {
    const SPY = { file: 'test/pricing.test.ts', name: 'discountRate > checks with isNaN as written', title: 'checks with isNaN as written', line: 12, what: 'spies on the built-in isNaN' };
    const inbox = new ApprovalInbox(join(fresh(), 'approvals.json'));
    const run = async (approved: boolean): Promise<{ outcome: Awaited<ReturnType<typeof fileJob>>; text: string; effects: string; journalDir: string }> => {
      const { input, effects, log } = await jobInput();
      const deps = fakeNightDeps(effects);
      let fixes = 0;
      const summaries: (string | undefined)[] = [];
      const outcome = await fileJob({
        ...input,
        approvals: inbox,
        repo: 'github.com/o/n',
        deps: {
          ...deps,
          brokenCrewTests: () => Promise.resolve(fixes === 1 ? [SPY] : []),
          // The first fix fails the whole suite (the spy test); after the replacement it passes.
          proveTaskB: async (prove) => {
            fixes += 1;
            const verdict = await deps.proveTaskB(prove);
            return fixes === 1 ? { ...verdict, passed: false, checks: [{ id: 'full_suite', outcome: 'failed', detail: 'FAIL test/pricing.test.ts > checks with isNaN as written' }], reasons: ['full suite passes: failed'] } : verdict;
          },
          // Without the spy test, the boundary mutants are not caught any more (unless a person approved them).
          proveTaskA: async (prove) => {
            summaries.push(prove.writerSummary);
            const verdict = await deps.proveTaskA(prove);
            if (!prove.breakLabel.startsWith('mutants-r-') || verdict.breakResult === undefined) return verdict;
            const mutants = verdict.breakResult.mutants.map((mutant) => (mutant.original.includes('>=') ? { ...mutant, status: 'Survived', verdict: 'not_caught' as const } : mutant));
            const summaryPath = verdict.breakResult.summaryPath;
            writeFileSync(summaryPath, JSON.stringify({ mutants }));
            return { ...verdict, breakResult: { ...verdict.breakResult, mutants } };
          },
        },
      });
      if (approved) expect(fixes).toBe(2);
      // The Prover gets each Writer A run's own account (the replacement's, and task A's when it runs), for the agent's
      // review of the tests it added and removed.
      expect(summaries).toContain('fake Writer, run r-1: what I changed and why');
      expect(summaries.every((summary) => summary?.startsWith('fake Writer, run ') === true)).toBe(true);
      return { outcome, text: readFileSync(log.logPath, 'utf8'), effects, journalDir: input.journalDir };
    };

    const first = await run(false);
    expect(first.outcome.status).toBe('awaiting_approval');
    expect(first.outcome.reason).toMatch(/^waiting for you: approve 2 mutants \(npm run approve\); without the replaced tests, the tests miss 2 of \d+ planted bugs \(mutants\) on line .* of src\/pricing\.ts: they wait in the morning approval inbox \(npm run approve\)/);
    expect(first.text).toContain('src/pricing.ts: the fix fails "discountRate > checks with isNaN as written" (test/pricing.test.ts), a test the crew added earlier that spies on the built-in isNaN: it observes how the code is written, not what it does; Writer A replaces it');
    expect(first.text).toContain("src/pricing.ts: 2 mutant(s) that only the replaced tests caught (no input or output tells them apart) went to the morning approval inbox, each with the Prover's reason");
    // Writer B was not handed back for a failure only Writer A may fix.
    expect(effectCounts(first.effects)['writer:b-2:src/pricing.ts']).toBeUndefined();
    expect(effectCounts(first.effects)['writer:r-1:src/pricing.ts']).toBe(1);

    for (const item of await inbox.pending()) await inbox.approve(item.id, 'yash', 'equivalent: no input tells them apart');
    const second = await run(true);
    expect(second.outcome.status).toBe('fixed');
    expect(effectCounts(second.effects)['writer:b2-1:src/pricing.ts']).toBe(1);
    expect(openFileJournal(second.journalDir, 'practice-src-pricing').finishedStages()).toEqual(['break-1', 'task-b', 'replace-tests', 'start-fix-replaced', 'task-b-2', 'result']);
  });

  it('files the mutants task A could not kill for the morning, and lets task B start once a person approved them', async () => {
    const { input, effects, log } = await jobInput();
    const inbox = new ApprovalInbox(join(fresh(), 'approvals.json'));
    const deps = fakeNightDeps(effects, { proveA: [false] });
    const keepSurvivors = {
      ...deps,
      // Task A fails, and its re-break still shows the boundary mutants alive; the Prover agent says why for one.
      proveTaskA: async (prove: ProveTaskAInput) => {
        const verdict = await deps.proveTaskA(prove);
        const mutants = (verdict.breakResult?.mutants ?? []).map((mutant) => (mutant.original.includes('>=') ? { ...mutant, status: 'Survived', verdict: 'not_caught' as const } : mutant));
        const mutantReasons = { 'src/pricing.ts:23:1': 'no total reaches exactly 100 through the public API' };
        return verdict.breakResult === undefined ? verdict : { ...verdict, mutantReasons, breakResult: { ...verdict.breakResult, mutants } };
      },
    };
    const outcome = await fileJob({ ...input, approvals: inbox, repo: 'github.com/o/n', deps: keepSurvivors });
    // Not "gave up": the file waits for a person.
    expect(outcome.status).toBe('awaiting_approval');
    expect(outcome.reason).toMatch(/^waiting for you: approve 2 mutants \(npm run approve\); task A not proven/);
    const pending = await inbox.pending();
    expect(pending).toHaveLength(2);
    expect(pending[0]?.reason).toMatch(/^mutant no test catches in github\.com\/o\/n: src\/pricing\.ts:23:1 discountRate EqualityOperator: .* \u2014 the Prover: no total reaches exactly 100 through the public API$/);
    expect(readFileSync(log.logPath, 'utf8')).toContain("src/pricing.ts: 2 mutant(s) the new tests could not kill went to the morning approval inbox, each with the Prover's reason (npm run approve)");
    const queued = readEvents(log.eventsPath).find((event) => event.type === 'approvals.queued');
    expect(queued?.data?.mutants).toEqual([
      expect.objectContaining({ why: 'no total reaches exactly 100 through the public API' }),
      expect.objectContaining({ why: null }),
    ]);
    expect(readFileSync(log.logPath, 'utf8')).toContain('src/pricing.ts: awaiting_approval: waiting for you: approve 2 mutants (npm run approve)');

    for (const item of pending) await inbox.approve(item.id, 'yash', 'equivalent');
    const next = await jobInput();
    const again = await fileJob({ ...next.input, approvals: inbox, repo: 'github.com/o/n' });
    expect(again.status).toBe('fixed');
    expect(effectCounts(next.effects)['writer:a-1:src/pricing.ts']).toBeUndefined();
    expect(readFileSync(next.log.logPath, 'utf8')).toMatch(/task B may start on src\/pricing\.ts: \d+ of \d+ mutants on line .* caught, and 2 the tests miss approved by a person/);
    const decided = readEvents(next.log.eventsPath).findLast((event) => event.type === 'startfix.decision');
    expect(decided?.data?.approved).toHaveLength(2);
  });

  it('counts a mutant a person approved even when only the widened break finds it: never in task A\'s prompt or survivors', async () => {
    const { input, effects, log } = await jobInput();
    const inbox = new ApprovalInbox(join(fresh(), 'approvals.json'));
    await inbox.ask([{ key: 'approved-widened-only', description: 'src/pricing.ts discountRate StringLiteral: "approved" → ""', repo: 'github.com/o/n' }]);
    for (const item of await inbox.pending()) await inbox.approve(item.id, 'yash', 'only reachable by replacing a global');
    const deps = fakeNightDeps(effects);
    const survivors: string[][] = [];
    let missed: readonly Mutant[] = [];
    const outcome = await fileJob({
      ...input,
      approvals: inbox,
      repo: 'github.com/o/n',
      deps: {
        ...deps,
        // Break #1 finds nothing on the issues' lines, so start-fix widens them; only the widened break has the approved mutant.
        // The widened break has the mutants the tests miss on the issues' lines (task A's work) and the approved one.
        breakFile: async (options) => {
          const result = await deps.breakFile(options);
          if (options.label === 'mutants-1') {
            missed = result.notCaught;
            return { ...result, mutants: [], caught: [], notCaught: [], invalid: [] };
          }
          if (options.label !== 'mutants-1-widened') return result;
          const [first] = result.mutants;
          if (first === undefined) throw new Error('the fake Breaker found no mutant');
          const approved = { ...first, key: 'approved-widened-only', original: '"approved"', replacement: '""', mutator: 'StringLiteral', status: 'Survived', verdict: 'not_caught' as const };
          return { ...result, mutants: [...result.mutants, ...missed, approved], notCaught: [...result.notCaught, ...missed, approved] };
        },
        proveTaskA: (prove) => {
          survivors.push(prove.survivors.map((mutant) => mutant.key));
          return deps.proveTaskA(prove);
        },
      },
    });
    expect(outcome.status).toBe('fixed');
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toMatch(/the tests miss \d+ of \d+ planted bugs \(mutants\) on line .* of src\/pricing\.ts \(1 approved by a person\)/);
    expect(survivors.length).toBeGreaterThan(0);
    expect(survivors.flat()).not.toContain('approved-widened-only');
    const taskA = readFileSync(join(input.runDir, 'files', 'practice-src-pricing', 'writer-a-1', 'task.md'), 'utf8');
    expect(taskA).not.toContain('"approved"');
    expect(await inbox.pending()).toEqual([]);
  });

  it('pauses before a stage, and stops the file when the night ended while paused', async () => {
    const asked: string[] = [];
    const { input } = await jobInput({
      waitIfPaused: (next) => {
        asked.push(next);
        return Promise.resolve(asked.length < 2 ? 'go' : 'ended');
      },
    });
    const outcome = await fileJob(input);
    expect(outcome).toEqual({ fileId: 'practice-src-pricing', status: 'stopped', reason: 'paused (the pause switch) until the night ended, before task-a' });
    expect(asked).toEqual(['src/pricing.ts break-1', 'src/pricing.ts task-a']);
  });

  it('gives up when task A passes without a Stryker run, or changes nothing', async () => {
    const { input, effects } = await jobInput();
    const deps = fakeNightDeps(effects);
    const noBreak = await fileJob({
      ...input,
      deps: { ...deps, proveTaskA: async (prove) => ({ ...(await deps.proveTaskA(prove)), breakResult: undefined }) as never },
    });
    expect(noBreak).toEqual({ fileId: 'practice-src-pricing', status: 'gave_up', reason: 'task A passed without a Stryker run to check the gate against' });

    const second = await jobInput();
    const quiet = await fileJob({
      ...second.input,
      deps: { ...second.input.deps, runWriter: (options) => Promise.resolve({ status: 'succeeded', exitCode: 0, attempts: [], savingsSource: 'not_reported', sonarCalls: [], task: options.task, label: options.label, promptPath: '', resultPath: '' }) },
    });
    expect(quiet).toEqual({ fileId: 'practice-src-pricing', status: 'gave_up', reason: 'task A changed nothing' });
  });

  it('turns a broken work folder into gave_up, with a log line', async () => {
    const { input, log } = await jobInput();
    const outcome = await fileJob({ ...input, baseSha: '0000000000000000000000000000000000000000' });
    expect(outcome.status).toBe('gave_up');
    expect(outcome.reason).toMatch(/^unexpected error: git checkout/);
    expect(readEvents(log.eventsPath).at(-1)?.data).toMatchObject({ status: 'gave_up', error: true });
  });

  it('cuts a long reason to one short line, and still answers when even the log fails', async () => {
    const { input } = await jobInput();
    const say = (): never => {
      throw new Error(`disk full ${'x'.repeat(400)}`);
    };
    const outcome = await fileJob({ ...input, log: { say } as unknown as NightLog });
    expect(outcome.status).toBe('gave_up');
    expect(outcome.reason?.length).toBe(300);
    expect(outcome.reason?.endsWith('…')).toBe(true);
  });

  /** A file job outside practice mode, with a bare repo as the work folder's origin and the fake GitHub. */
  async function realJob(behaviour: FakeBehaviour): Promise<{ input: FileJobInput; effects: string; log: NightLog; origin: string; github: FakeGitHub }> {
    const { input, effects, log } = await jobInput({ practice: false });
    const origin = join(fresh(), 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', origin]);
    await git(input.workDir, ['remote', 'add', 'origin', origin]);
    const github = new FakeGitHub({ effects, rounds: behaviour.gate ?? ['success'], readBody: (path) => readFileSync(path, 'utf8') });
    const gate: GateContext = {
      baseBranch: 'master',
      sonarProject: 'p',
      github,
      sonar: fakeSonar(github),
      journal: new IntentJournal(new InMemoryOmegaDurableTaskJournalStore()),
      waitMs: 0,
      pollMs: 0,
    };
    return { input: { ...input, gate, deps: fakeNightDeps(effects, { ...behaviour, github }) }, effects, log, origin, github };
  }

  it('takes a proven file to a green pull request, handing a failing gate back to the same Writer B session', async () => {
    const { input, effects, log, origin, github } = await realJob({ gate: ['failure', 'success'] });
    const outcome = await fileJob(input);
    expect(outcome).toEqual({ fileId: 'practice-src-pricing', status: 'pr_ready', prNumber: 7 });
    const subjects = execFileSync('git', ['-C', origin, 'log', '--format=%s', 'graveyard/practice-src-pricing'], { encoding: 'utf8' }).trim().split('\n');
    expect(subjects).toEqual([
      'fix(src/pricing.ts): address SonarQube findings on pull request #7',
      'fix(src/pricing.ts): SonarQube issues PRACTICE-0001, PRACTICE-0002, PRACTICE-0003',
      'test(src/pricing.ts): catch 2 surviving mutants',
      'Graveyard Shift: base',
    ]);
    expect(effectCounts(effects)).toMatchObject({ 'gatekeep:src/pricing.ts': 1, 'writer:g-1:src/pricing.ts': 1, 'prove:B:mutants-g-1:src/pricing.ts': 1, 'gh:pr-create:graveyard/practice-src-pricing': 1, 'gh:label-add:7:graveyard:ready': 1 });
    expect(github.prs[0]?.body).toContain('| Before (the tests as they were) |');
    expect(github.prs[0]?.body).toContain('### Check it yourself in 30 seconds');
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toContain('hand-back, resuming sess_fake');
    expect(text).toContain('pull request #7: the gate failed; handing 3 findings back to Writer B (hand-back 1)');
    const prompt = readFileSync(join(input.runDir, 'files', 'practice-src-pricing', 'writer-g-1', 'handback.md'), 'utf8');
    expect(prompt).toContain('# Hand-back 1 of 2: task B on `src/pricing.ts` is not done yet');
    expect(prompt).toContain('Call `get_project_quality_gate_status` with `projectKey: "p"` and `pullRequest: "7"`');
    expect(prompt).toContain('SonarQube issue AX1 (graveyard-shift:surviving-mutant) on line 3 of src/pricing.ts');

    // Run again: the file's journal returns the result, and nothing outside happens twice.
    expect(await fileJob(input)).toEqual(outcome);
    expect(effectCounts(effects)['gh:pr-create:graveyard/practice-src-pricing']).toBe(1);
  });

  it('shares one budget of 2 hand-backs between the Prover and the Gatekeeper', async () => {
    // Tasks A and B use one hand-back each, so the failing gate has none left.
    const { input, effects } = await realJob({ proveA: [false, true], proveB: [false, true], gate: ['failure'] });
    const outcome = await fileJob(input);
    expect(outcome.status).toBe('gave_up');
    expect(outcome.prNumber).toBe(7);
    expect(outcome.reason).toMatch(/^pull request #7: the gate still fails and the file has no hand-backs left: the check "SonarCloud Code Analysis" ended failure/);
    expect(effectCounts(effects)['writer:g-1:src/pricing.ts']).toBeUndefined();
    expect(effectCounts(effects)['gh:label-add:7:graveyard:ready']).toBeUndefined();
  });

  it('hands surviving mutants a failed gate found to Writer A, whose fix is a test, not to Writer B (Run 2: pull request #3)', async () => {
    const { input, effects, log, origin, github } = await realJob({ gate: ['failure', 'success'] });
    const plain = fakeSonar(github);
    // As Actual's CI files them: an external Stryker issue on the line the fix changed, and the gate it fails.
    const sonar = {
      qualityGate: plain.qualityGate,
      openIssues: async (project: string, scope?: { pullRequest?: string }) =>
        (await plain.openIssues(project, scope)).map((issue) => ({ ...issue, key: 'AaKUg2', rule: SURVIVING_MUTANT_RULE, message: 'The tests miss a planted bug: changing `a >= b` to `a > b` fails no test. Add a test that catches it.' })),
    };
    const outcome = await fileJob({ ...input, gate: { ...(input.gate as GateContext), sonar } });
    expect(outcome).toEqual({ fileId: 'practice-src-pricing', status: 'pr_ready', prNumber: 7 });
    const counts = effectCounts(effects);
    expect(counts).toMatchObject({ 'break:mutants-t-1-before:src/pricing.ts': 1, 'writer:t-1:src/pricing.ts': 1, 'prove:A:mutants-t-1:src/pricing.ts': 1 });
    expect(counts['writer:g-1:src/pricing.ts']).toBeUndefined();
    const subjects = execFileSync('git', ['-C', origin, 'log', '--format=%s', 'graveyard/practice-src-pricing'], { encoding: 'utf8' }).trim().split('\n');
    expect(subjects[0]).toBe('test(src/pricing.ts): catch the surviving mutants SonarQube found on pull request #7');
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toContain('pull request #7: the gate failed; handing 3 findings back to Writer A (surviving mutants: the fix is a test) (hand-back 1)');
    // Writer A resumes its own task A session, with the gate's findings.
    const prompt = readFileSync(join(input.runDir, 'files', 'practice-src-pricing', 'writer-t-1', 'handback.md'), 'utf8');
    expect(prompt).toContain('# Hand-back 1 of 2: task A on `src/pricing.ts` is not done yet');
    expect(prompt).toContain('SonarQube issue AaKUg2 (external_stryker:surviving-mutant) on line 3 of src/pricing.ts');
  });

  it('waits for the network when Tirion cannot start (“host not found”), then runs the same Writer run again without using a try', async () => {
    const { input, effects, log } = await jobInput();
    const deps = fakeNightDeps(effects);
    let offline = 1;
    const runWriter: typeof deps.runWriter = async (options) => {
      if (offline > 0) {
        offline -= 1;
        mkdirSync(join(options.outDir, `writer-${options.label}`), { recursive: true });
        return {
          status: 'failed',
          exitCode: 1,
          attempts: [{ status: 'failed', exitCode: 1, durationMs: 1, transcriptPath: '', stream: { sonarCalls: [], toolCalls: 0, malformedLines: 0 }, stderrTail: "error: Couldn't start the turn · the required MCP server sonarqube isn't ready · couldn't connect to https://api.sonarcloud.io/mcp · host not found" }],
          savingsSource: 'not_reported',
          sonarCalls: [],
          task: options.task,
          label: options.label,
          promptPath: '',
          resultPath: '',
        };
      }
      return deps.runWriter(options);
    };
    let looks = 0;
    const network = new NetworkGuard({ log, now: () => new Date(), sleep: () => Promise.resolve(), probe: () => Promise.resolve((looks += 1) < 3 ? 'https://api.sonarcloud.io: fetch failed' : undefined) });
    const outcome = await fileJob({ ...input, network, deps: { ...deps, runWriter } });
    expect(outcome.status).toBe('fixed');
    // Task A's first run failed offline; once the network was back (the third look), the same run a-1 ran again and
    // passed: no hand-back was used, and the failed run's folder was kept beside it.
    expect(existsSync(join(input.runDir, 'files', 'practice-src-pricing', 'writer-a-1.offline-1'))).toBe(true);
    expect(effectCounts(effects)['writer:a-2:src/pricing.ts']).toBeUndefined();
    const text = readFileSync(log.logPath, 'utf8');
    expect(text.match(/network: src\/pricing\.ts: Writer A \(a-1\) failed \(“host not found”\): the network is down; waiting for it/g)).toHaveLength(1);
    expect(text).toContain('network: back after');
    expect(network.waits).toBe(1);
  });

  it('runs a stage again once the network is back when GitHub could not be reached (“fetch failed”)', async () => {
    const { input, effects, log } = await realJob({ gate: ['success'] });
    const deps = input.deps ?? {};
    let failures = 1;
    const gatekeep: NonNullable<typeof deps.gatekeep> = (gateInput) => {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('gh pr create failed: error connecting to api.github.com: fetch failed'));
      }
      return (deps.gatekeep as NonNullable<typeof deps.gatekeep>)(gateInput);
    };
    const network = new NetworkGuard({ log, now: () => new Date(), sleep: () => Promise.resolve(), probe: () => Promise.resolve(undefined) });
    const outcome = await fileJob({ ...input, network, deps: { ...deps, gatekeep } });
    expect(outcome).toEqual({ fileId: 'practice-src-pricing', status: 'pr_ready', prNumber: 7 });
    expect(effectCounts(effects)['gh:pr-create:graveyard/practice-src-pricing']).toBe(1);
    expect(readFileSync(log.logPath, 'utf8')).toContain('network: src/pricing.ts gatekeeper failed (“fetch failed”): the network is down');
  });

  it("formats what each Writer run changed with the target's own formatter before the Prover checks it, and commits it formatted", async () => {
    const { input, origin, log } = await realJob({ gate: ['failure', 'success'] });
    // Like the projects' formatters: two spaces before a line comment, and a capital in task A's comment. Idempotent.
    const script = join(fresh(), 'fmt.mjs');
    writeFileSync(
      script,
      [
        "import { readFileSync, writeFileSync } from 'node:fs';",
        'for (const file of process.argv.slice(2)) {',
        "  const text = readFileSync(file, 'utf8');",
        "  const formatted = text.replace(/(\\S) \\/\\/ task/g, '$1  // task').replaceAll('// task A', '// Task A');",
        '  if (formatted !== text) writeFileSync(file, formatted);',
        '}',
        '',
      ].join('\n'),
    );
    const formatCommand = `${process.execPath} ${script}`;
    const deps = input.deps ?? {};
    const proved: string[] = [];
    const changedText = (workDir: string): string => {
      const files = execFileSync('git', ['-C', workDir, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' })
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => line.slice(3));
      return files.map((file) => readFileSync(join(workDir, file), 'utf8')).join('');
    };
    const outcome = await fileJob({
      ...input,
      settings: { ...input.settings, formatCommand },
      deps: {
        ...deps,
        formatFiles,
        proveTaskA: (prove) => {
          proved.push(`A ${String(prove.formatCommand === formatCommand)} ${changedText(prove.workDir).includes('// Task A run a-1') ? 'formatted' : 'raw'}`);
          return deps.proveTaskA?.(prove) ?? Promise.reject(new Error('no Prover'));
        },
        proveTaskB: (prove) => {
          const text = changedText(prove.workDir);
          proved.push(`B ${String(prove.formatCommand === formatCommand)} ${/\S \/\/ task/.test(text) ? 'raw' : 'formatted'}`);
          return deps.proveTaskB?.(prove) ?? Promise.reject(new Error('no Prover'));
        },
      },
    });
    expect(outcome.status).toBe('pr_ready');
    expect(proved).toEqual(['A true formatted', 'B true formatted', 'B true formatted']);
    const formatted = readEvents(log.eventsPath).filter((event) => event.type === 'file.formatted');
    expect(formatted.map((event) => [event.data?.label, event.data?.ok])).toEqual([
      ['a-1', true],
      ['b-1', true],
      ['g-1', true],
    ]);
    expect(formatted[0]?.data?.changed).toEqual(['test/graveyard-a-1.test.ts']);
    expect(formatted[1]?.data?.changed).toEqual(['src/pricing.ts']);
    const show = (path: string): string => execFileSync('git', ['-C', origin, 'show', `graveyard/practice-src-pricing:${path}`], { encoding: 'utf8' });
    expect(show('test/graveyard-a-1.test.ts')).toBe('// Task A run a-1\n');
    expect(show('src/pricing.ts')).toContain('  // task B run b-1');
    expect(show('src/pricing.ts')).not.toMatch(/\S \/\/ task/);
    expect(readFileSync(log.logPath, 'utf8')).toContain(`src/pricing.ts: after Writer B (b-1): ${formatCommand}: 1 file(s), formatted src/pricing.ts`);
  });

  it('logs a formatter that fails after a Writer run, and leaves the verdict to the Prover', async () => {
    const { input, log } = await jobInput();
    const outcome = await fileJob({
      ...input,
      settings: { ...input.settings, formatCommand: 'graveyard-no-such-formatter --write' },
      deps: { ...input.deps, formatFiles },
    });
    expect(outcome.status).toBe('fixed');
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toMatch(/src\/pricing\.ts: after Writer A \(a-1\): graveyard-no-such-formatter --write could not start: .*ENOENT; the Prover's format check fails the change/);
  });

  it('keeps a gate-pending pull request as gate_pending', async () => {
    const { input } = await realJob({ gate: ['pending'] });
    expect(await fileJob(input)).toMatchObject({ status: 'gate_pending', prNumber: 7, reason: expect.stringMatching(/^gate pending: the checks on [0-9a-f]{7} did not finish within 0 minutes/) as string });
  });

  it('needs the Gatekeeper\u2019s context outside practice mode, and keeps the proven work committed', async () => {
    const { input } = await jobInput({ practice: false });
    const outcome = await fileJob(input);
    expect(outcome).toMatchObject({ status: 'gave_up', reason: 'unexpected error: outside practice mode the file job needs the Gatekeeper\u2019s GitHub and SonarQube context' });
    const subjects = execFileSync('git', ['-C', input.workDir, 'log', '--format=%s'], { encoding: 'utf8' });
    expect(subjects).toContain('fix(src/pricing.ts)');
  });
});
