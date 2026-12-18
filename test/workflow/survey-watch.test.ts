// The parts of a night after the fixes: the mutation survey, watch mode, the heartbeat and how long a night ran.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type NightEvent, NightLog, readEvents } from '../../src/log.ts';
import { type BreakFileOptions, breakFile } from '../../src/roles/breaker.ts';
import { describeNightTimes, nightTimes } from '../../src/report/night-time.ts';
import { type Mutant, StrykerRunError, groupMutants, mutantKey, verdictOf } from '../../src/tools/stryker.ts';
import { startHeartbeat } from '../../src/workflow/heartbeat.ts';
import { Survey, mutationScore, rankSurvey, renderSurvey, surveyCandidates, weakSpots, writeSurveyPlan } from '../../src/workflow/survey.ts';
import { watchCheck } from '../../src/workflow/watch.ts';
import { FakeGitHub, fakeSonar } from '../helpers/fake-github.ts';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-survey-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const MINUTE = 60_000;

function mutant(file: string, functionName: string, line: number, status: string, index = 0): Mutant {
  const original = `a >= ${String(index)}`;
  return {
    key: mutantKey({ file, functionName, mutator: 'EqualityOperator', original, replacement: 'x' }),
    file,
    functionName,
    mutator: 'EqualityOperator',
    original,
    replacement: 'x',
    status,
    verdict: verdictOf(status),
    start: { line, column: 1 },
    end: { line, column: 2 },
    killedBy: [],
    coveredBy: [],
  };
}

const TARGET = { config: { repo: 'github.com/o/n', package_path: 'packages/core', allowed_paths: ['src/'] }, idPrefix: 'n' };

describe('the survey plan', () => {
  it('takes every measured source file in the package and allowed paths, riskiest first, issues or not', () => {
    const measures = new Map([
      ['packages/core/src/a.ts', { path: 'packages/core/src/a.ts', coverage: 90, cognitiveComplexity: 50 }],
      ['packages/core/src/b.ts', { path: 'packages/core/src/b.ts', coverage: 10, cognitiveComplexity: 20 }],
      ['packages/core/src/c.ts', { path: 'packages/core/src/c.ts' }],
      ['packages/core/src/a.test.ts', { path: 'packages/core/src/a.test.ts', cognitiveComplexity: 99 }],
      ['packages/core/src/types.d.ts', { path: 'packages/core/src/types.d.ts' }],
      ['packages/core/scripts/x.ts', { path: 'packages/core/scripts/x.ts', cognitiveComplexity: 99 }],
      ['packages/web/src/y.ts', { path: 'packages/web/src/y.ts', cognitiveComplexity: 99 }],
      ['packages/core/src/data.json', { path: 'packages/core/src/data.json' }],
    ]);
    const ranked = rankSurvey(surveyCandidates(TARGET, measures, new Map([['packages/core/src/a.ts', 2]])));
    expect(ranked.map((item) => [item.rank, item.file, item.risk, item.issues])).toEqual([
      [1, 'src/b.ts', 18, 0],
      [2, 'src/a.ts', 5, 2],
      [3, 'src/c.ts', 0, 0],
    ]);
    expect(ranked[0]?.fileId).toBe('n-survey-src-b');
  });

  it('finds the weakest spots and the mutation score', () => {
    const mutants = [mutant('a.ts', 'f', 3, 'Survived', 1), mutant('a.ts', 'f', 5, 'NoCoverage', 2), mutant('a.ts', 'g', 9, 'Survived', 3), mutant('a.ts', 'g', 9, 'Killed', 4), mutant('a.ts', 'h', 1, 'CompileError', 5)];
    expect(weakSpots(mutants).map((spot) => [spot.functionName, spot.notCaught, spot.lines])).toEqual([
      ['f', 2, [3, 5]],
      ['g', 1, [9]],
    ]);
    expect(mutationScore(1, 3)).toBe(25);
    expect(mutationScore(0, 0)).toBeNull();
    expect(renderSurvey([], 4)).toContain('0 files surveyed, 0 valid mutants, 0 caught: overall mutation score no valid mutant. 4 ranked files not surveyed yet.');
  });
});

describe('the survey', () => {
  function repo(name: string): string {
    const workDir = join(dir, name);
    mkdirSync(join(workDir, 'src'), { recursive: true });
    for (const file of ['a', 'b']) writeFileSync(join(workDir, 'src', `${file}.ts`), 'export function f(a: number) {\n  return a >= 1;\n}\n');
    execFileSync('git', ['-C', workDir, 'init', '-q', '-b', 'graveyard-base']);
    execFileSync('git', ['-C', workDir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base']);
    return workDir;
  }

  function setup(name: string, fake: (options: BreakFileOptions) => Promise<Awaited<ReturnType<typeof breakFile>>>, t: { value: number }): { survey: () => Survey; runDir: string; log: NightLog } {
    const workDir = repo(name);
    const runDir = join(dir, `${name}-run`);
    mkdirSync(runDir, { recursive: true });
    const now = (): Date => new Date(t.value);
    const log = new NightLog({ dir: runDir, now });
    const measures = new Map([
      ['src/a.ts', { path: 'src/a.ts', coverage: 0, cognitiveComplexity: 9 }],
      ['src/b.ts', { path: 'src/b.ts', coverage: 0, cognitiveComplexity: 3 }],
    ]);
    const planPath = writeSurveyPlan(runDir, rankSurvey(surveyCandidates({ config: { repo: 'github.com/o/n', package_path: '.', allowed_paths: ['src/'] }, idPrefix: 'n' }, measures)));
    const survey = (): Survey =>
      new Survey({ planPath, targets: [{ repo: 'github.com/o/n', workDir, packagePath: '.', testRunner: 'vitest' }], runDir, journalDir: join(runDir, 'journal'), log, now, breakFile: fake });
    return { survey, runDir, log };
  }

  it('surveys whole files down the list, logs Stryker\u2019s progress every 5 minutes, and a new process skips what finished', async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const calls: BreakFileOptions[] = [];
    const fake = async (options: BreakFileOptions): Promise<Awaited<ReturnType<typeof breakFile>>> => {
      calls.push(options);
      for (let step = 1; step <= 4; step += 1) {
        t.value += 3 * MINUTE;
        options.onProgress?.({ tested: step * 5, total: 20, survived: 1, timedOut: 0 });
      }
      const mutants = [mutant(options.file, 'f', 2, 'Killed', 1), mutant(options.file, 'f', 2, 'Survived', 2)];
      return breakFile({ ...options, stryker: () => Promise.resolve({ mutants, ...groupMutants(mutants), reportPath: 'r', durationMs: 1, mutate: options.file }) });
    };
    const { survey, runDir, log } = setup('resume', fake, t);
    const first = survey();
    const result = await first.runNext({ limitMs: 60 * MINUTE });
    expect(result).toMatchObject({ file: 'src/a.ts', status: 'done', caught: 1, notCaught: 1, score: 50, durationMs: 12 * MINUTE });
    expect(calls[0]?.ranges).toEqual([{ startLine: 1, endLine: 4 }]);
    expect(calls[0]?.timeoutMs).toBe(60 * MINUTE);
    const progress = readEvents(log.eventsPath).filter((event) => event.type === 'survey.progress').map((event) => event.message);
    expect(progress).toEqual(['survey: src/a.ts: 10/20 mutants tested (1 survived), 6 min so far', 'survey: src/a.ts: 20/20 mutants tested (1 survived), 12 min so far']);
    expect(readFileSync(join(runDir, 'survey.md'), 'utf8')).toContain('| 1 | o/n: src/a.ts | 2 | 1 | 1 | 50% | f (1, lines 2) | 12 min |');

    const second = survey();
    expect(second.remaining().map((item) => item.file)).toEqual(['src/b.ts']);
    expect(second.results().map((item) => item.file)).toEqual(['src/a.ts']);
    await second.runNext({ limitMs: 60 * MINUTE });
    expect(await second.runNext({ limitMs: 60 * MINUTE })).toBe('none');
    expect(calls.map((call) => call.file)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(JSON.parse(readFileSync(join(runDir, 'survey.json'), 'utf8'))).toMatchObject({ notSurveyed: 0 });
  });

  it('gives a file back when a gate wait ends it, and keeps it for after the fixes; never starts with too little time', async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const fake = (options: BreakFileOptions): Promise<Awaited<ReturnType<typeof breakFile>>> => {
      t.value += options.timeoutMs ?? 0;
      return Promise.reject(new StrykerRunError('Stryker timed out', { command: [], exitCode: null, signal: 'SIGTERM', timedOut: true, durationMs: 1, output: '', stdout: '' }));
    };
    const { survey, log } = setup('gate', fake, t);
    const s = survey();
    expect(await s.runNext({ limitMs: 2 * MINUTE })).toBe('none');
    const cut = await s.runNext({ limitMs: 10 * MINUTE, inGateWait: true });
    expect(cut).toMatchObject({ file: 'src/a.ts', status: 'cut_off', reason: 'stopped to read the gate' });
    expect(s.remaining().map((item) => item.file)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(s.remaining(true).map((item) => item.file)).toEqual(['src/b.ts']);
    expect(readEvents(log.eventsPath).find((event) => event.type === 'survey.paused_for_gate')?.message).toBe(
      'survey: src/a.ts stopped after 10 min to read the gate (no mutant tested yet); it runs again after the fixes, with more time',
    );
    const ended = await s.runNext({ limitMs: 20 * MINUTE, onBase: true });
    expect(ended).toMatchObject({ file: 'src/a.ts', status: 'cut_off', reason: 'its time limit ran out (20 min: what was left of the night)' });
    const failing = setup('fail', () => Promise.reject(new Error('Stryker could not compile src/a.ts\nmore')), t).survey();
    expect(await failing.runNext({ limitMs: 20 * MINUTE })).toMatchObject({ status: 'failed', reason: 'Stryker could not compile src/a.ts' });
  });
});

describe('watch mode', () => {
  it('logs each pull request and the base branch upstream, and reads the gate of the head commit', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'watch-')) });
    const github = new FakeGitHub({ rounds: ['failure'] });
    await github.createPullRequest({ head: 'graveyard/n-src-a', base: 'master', title: 't', bodyFile: 'x' });
    github.heads.set('graveyard/n-src-a', 'abcdef1234');
    github.comments.set(7, 2);
    const findings = await watchCheck({
      prs: [{ fileId: 'n-src-a', file: 'src/a.ts', repo: 'github.com/o/n', prNumber: 7, status: 'gate_pending' }],
      targets: [{ repo: 'github.com/o/n', baseBranch: 'master', baseSha: 'base', sonarProject: 'o_n', github, sonar: fakeSonar(github) }],
      log,
      number: 3,
    });
    expect(findings[0]).toMatchObject({ state: 'failed', headSha: 'abcdef1234', labelled: false, reviewComments: 2 });
    expect(readEvents(log.eventsPath).map((event) => event.message)).toEqual([
      'watch check 3: 1 pull request from tonight and 1 base branch upstream (every 15 min, no model calls)',
      '#7 (src/a.ts) at abcdef1: FAILED (1 of 2 checks passed; "SonarCloud Code Analysis" failure; SonarQube gate ERROR; 1 open issue); 2 comments by people',
      'github.com/o/n master upstream: unchanged at base since the night began',
    ]);
  });

  it('says when a pull request was merged, or cannot be read', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'watch-merged-')) });
    const github = new FakeGitHub();
    github.pullRequestState = (number: number) =>
      number === 1 ? Promise.resolve({ state: 'MERGED', headSha: '1234567aa', labels: ['graveyard:ready'], reviewComments: 1, changesRequested: false }) : Promise.reject(new Error('HTTP 502'));
    github.branchHeadSha = () => Promise.reject(new Error('offline'));
    const target = { repo: 'github.com/o/n', baseBranch: 'master', baseSha: 'b', sonarProject: 'o_n', github, sonar: fakeSonar(github) };
    const prs = [1, 2].map((prNumber) => ({ fileId: `f${String(prNumber)}`, file: `src/${String(prNumber)}.ts`, repo: 'github.com/o/n', prNumber, status: 'pr_ready' as const }));
    const findings = await watchCheck({ prs, targets: [target], log, number: 1 });
    expect(findings.map((finding) => finding.state)).toEqual(['merged', 'unreadable']);
    const lines = readEvents(log.eventsPath).map((event) => event.message);
    expect(lines).toContain('#1 (src/1.ts) at 1234567: merged by a person; 1 comment by people');
    expect(lines).toContain('#2 (src/2.ts): could not be read (HTTP 502); next check in 15 min');
    expect(lines).toContain('github.com/o/n master upstream: could not be read (offline)');
  });
});

describe('the heartbeat', () => {
  it('writes a "still working" line when night.log has been quiet for 5 minutes, and runs its beat work', async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'beat-')), now: () => new Date(t.value) });
    let beats = 0;
    const heartbeat = startHeartbeat({ log, role: 'writer', now: () => new Date(t.value), what: () => 'task B run b-1 on src/a.ts', onBeat: () => Promise.resolve(void (beats += 1)) });
    try {
      t.value += 4 * MINUTE;
      await heartbeat.beat();
      t.value += 2 * MINUTE;
      await heartbeat.beat();
      t.value += MINUTE;
      await heartbeat.beat();
    } finally {
      heartbeat.stop();
    }
    expect(readEvents(log.eventsPath).map((event) => event.message)).toEqual(['still working: task B run b-1 on src/a.ts (6 min so far)']);
    expect(beats).toBe(3);
  });
});

describe('how long a night ran', () => {
  function event(at: string, type: string, message?: string): NightEvent {
    return { at: new Date(`2026-12-19T${at}:00`).toISOString(), role: 'night', type, ...(message === undefined ? {} : { message }) };
  }

  it('counts idle waits and the time before a restart out of the active time, and finds the longest quiet gap', () => {
    const events = [
      event('23:00', 'night.started', 'started'),
      event('23:10', 'log.line', 'work'),
      event('23:24', 'log.line', 'work'),
      event('23:30', 'night.idle'),
      event('23:45', 'watch.check', 'check'),
      event('23:50', 'log.line', 'work'),
      event('23:58', 'night.picked_up', 'picked up'),
    ];
    const times = nightTimes(events, new Date('2026-12-19T23:00:00'), new Date('2026-12-20T00:10:00'));
    expect(times).toMatchObject({ ranMs: 70 * MINUTE, idleMs: 15 * MINUTE, downMs: 8 * MINUTE, activeMs: 47 * MINUTE, longestGapMs: 21 * MINUTE });
    expect(describeNightTimes(times)).toBe('ran 1 h 10 min unattended (23:00 to 00:10); active 47 min; longest quiet gap 21 min (from 23:24); down 8 min between a crash and the restart');
    expect(existsSync(dir)).toBe(true);
  });
});
