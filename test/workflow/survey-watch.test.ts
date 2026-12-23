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
import { SurveyHistory, importRunSurvey } from '../../src/state/survey-history.ts';
import { splitIntoParts } from '../../src/tools/source.ts';
import { Survey, isTestSupportFile, mutationScore, rankSurvey, renderSurvey, surveyCandidates, weakSpots, writeSurveyPlan } from '../../src/workflow/survey.ts';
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

  it('leaves out files in excluded_paths', () => {
    const measures = new Map(
      ['src/helper/adapter/index.ts', 'src/helper/adapters.ts', 'src/legacy.ts', 'src/hono.ts'].map((path) => [`packages/core/${path}`, { path: `packages/core/${path}`, cognitiveComplexity: 9 }]),
    );
    const excluding = { ...TARGET, config: { ...TARGET.config, excluded_paths: ['src/helper/adapter', 'src/legacy.ts'] } };
    expect(surveyCandidates(excluding, measures).map((item) => item.file).sort()).toEqual(['src/helper/adapters.ts', 'src/hono.ts']);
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

  it("leaves test-support code out: it is not product code (14 of Actual's 299 ranked files)", () => {
    const measures = new Map(
      ['src/mocks/budget.ts', 'src/platform/server/fetch/__mocks__/index.ts', 'src/shared/test-helpers.ts', 'src/server/aql/schema-helpers.ts', 'src/server/budget/base.ts'].map((path) => [
        `packages/core/${path}`,
        { path: `packages/core/${path}`, cognitiveComplexity: 9 },
      ]),
    );
    expect(surveyCandidates({ ...TARGET, config: { ...TARGET.config, allowed_paths: ['src/'] } }, measures).map((item) => item.file).sort()).toEqual([
      'src/server/aql/schema-helpers.ts',
      'src/server/budget/base.ts',
    ]);
    expect([isTestSupportFile('src/mocks/util.ts'), isTestSupportFile('src/platform/server/sqlite/storage/test-helpers.ts'), isTestSupportFile('src/server/rules/handlebars-helpers.ts')]).toEqual([true, true, false]);
  });
});

describe('the survey', () => {
  function repo(name: string): string {
    const workDir = join(dir, name);
    mkdirSync(join(workDir, 'src'), { recursive: true });
    const source = [1, 2, 3].map((n) => `export function f${String(n)}(a: number) {\n  return a >= ${String(n)};\n}\n`).join('\n');
    for (const file of ['a', 'b']) writeFileSync(join(workDir, 'src', `${file}.ts`), source);
    execFileSync('git', ['-C', workDir, 'init', '-q', '-b', 'graveyard-base']);
    execFileSync('git', ['-C', workDir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base']);
    return workDir;
  }

  type Fake = (options: BreakFileOptions) => Promise<Awaited<ReturnType<typeof breakFile>>>;

  /** A survey of `src/a.ts` and `src/b.ts` (three functions each, 12 lines) in parts of 5 lines; `run` names the run's folder. */
  function setup(
    name: string,
    fake: Fake,
    t: { value: number },
    run = '2026-12-19',
    commit = 'c0ffee1',
    partLines: number | null = 5,
    commitOf: () => Promise<string> = () => Promise.resolve(commit),
  ): { survey: () => Survey; runDir: string; log: NightLog; historyPath: string; workDir: string } {
    const workDir = repo(name);
    const runDir = join(dir, name, run);
    mkdirSync(runDir, { recursive: true });
    const now = (): Date => new Date(t.value);
    const log = new NightLog({ dir: runDir, now });
    const measures = new Map([
      ['src/a.ts', { path: 'src/a.ts', coverage: 0, cognitiveComplexity: 9 }],
      ['src/b.ts', { path: 'src/b.ts', coverage: 0, cognitiveComplexity: 3 }],
    ]);
    const planPath = writeSurveyPlan(runDir, rankSurvey(surveyCandidates({ config: { repo: 'github.com/o/n', package_path: '.', allowed_paths: ['src/'] }, idPrefix: 'n' }, measures)));
    const historyPath = join(dir, name, 'state', 'survey-history.jsonl');
    const survey = (): Survey =>
      new Survey({
        planPath,
        targets: [{ repo: 'github.com/o/n', workDir, packagePath: '.', testRunner: 'vitest', testCommand: 'npx vitest run', baseSha: commit }],
        runDir,
        historyPath,
        log,
        now,
        breakFile: fake,
        commitOf,
        ...(partLines === null ? {} : { partLines }),
      });
    return { survey, runDir, log, historyPath, workDir };
  }

  /** A fake Breaker: each part takes `minutes`, with one caught and one surviving mutant per function in it. */
  function parts(t: { value: number }, calls: BreakFileOptions[], minutes = 2): Fake {
    return async (options) => {
      calls.push(options);
      const range = options.ranges[0] ?? { startLine: 1, endLine: 1 };
      t.value += minutes * MINUTE;
      options.onProgress?.({ tested: 2, total: 2, survived: 1, timedOut: 0 });
      const fn = `f${String(Math.ceil(range.startLine / 4))}`;
      const mutants = [mutant(options.file, fn, range.startLine + 1, 'Killed', range.startLine), mutant(options.file, fn, range.startLine + 1, 'Survived', range.startLine + 100)];
      return breakFile({ ...options, stryker: () => Promise.resolve({ mutants, ...groupMutants(mutants), reportPath: 'r', durationMs: 1, mutate: options.file }) });
    };
  }

  function timedOut(output = ''): StrykerRunError {
    return new StrykerRunError('Stryker timed out', { command: [], exitCode: null, signal: 'SIGTERM', timedOut: true, durationMs: 1, output, stdout: '' });
  }

  function stoppedRun(): StrykerRunError {
    return new StrykerRunError('Stryker was stopped', { command: [], exitCode: null, signal: 'SIGTERM', timedOut: false, stopped: true, durationMs: 1, output: '', stdout: '' });
  }

  /** A fake Stryker run that tests mutants until it is stopped (its signal), a minute after it starts. */
  function untilStopped(t: { value: number }, calls: BreakFileOptions[]): Fake {
    return (options) =>
      new Promise((_resolve, reject) => {
        calls.push(options);
        options.signal?.addEventListener('abort', () => {
          reject(stoppedRun());
        });
        t.value += MINUTE;
        options.onProgress?.({ tested: 3, total: 40, survived: 1, timedOut: 0 });
      });
  }

  function messages(log: NightLog, type: string): (string | undefined)[] {
    return readEvents(log.eventsPath).filter((event) => event.type === type).map((event) => event.message);
  }

  it('surveys each file in line-range parts, keeps every finished part, and a later run carries on at the same commit', async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const calls: BreakFileOptions[] = [];
    const first = setup('parts', parts(t, calls), t);
    const s = first.survey();
    expect(await s.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/a.ts', part: { startLine: 1, endLine: 4 }, status: 'done', caught: 1, notCaught: 1, fileDone: false });
    expect(await s.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ part: { startLine: 5, endLine: 8 }, fileDone: false });
    expect(await s.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ part: { startLine: 9, endLine: 12 }, fileDone: true });
    expect(calls.map((call) => call.ranges)).toEqual([[{ startLine: 1, endLine: 4 }], [{ startLine: 5, endLine: 8 }], [{ startLine: 9, endLine: 12 }]]);
    expect(messages(first.log, 'survey.file')).toEqual([
      'survey: src/a.ts: 6 mutants, 3 caught, 3 not caught, 0 invalid: mutation score 50% in 6 min (run 2026-12-19); weakest: f1 (1 not caught, e.g. src/a.ts:2:1 f1 EqualityOperator: a >= 101 → x)',
    ]);
    expect(s.remaining().map((item) => item.file)).toEqual(['src/b.ts']);

    // Another run at the same commit, in its own folder: src/a.ts is not measured again, and the map says which run did it.
    const second = setup('parts', parts(t, calls), t, '2026-12-19-2300');
    const s2 = second.survey();
    // Until the files' blobs are loaded, every file counts as left; ready() loads them (runNext does too).
    expect(s2.remaining().map((item) => item.file)).toEqual(['src/a.ts', 'src/b.ts']);
    await s2.ready();
    expect(s2.remaining().map((item) => item.file)).toEqual(['src/b.ts']);
    await s2.runNext({ limitMs: 60 * MINUTE });
    expect(calls.at(-1)).toMatchObject({ file: 'src/b.ts', ranges: [{ startLine: 1, endLine: 4 }] });
    const map = readFileSync(join(second.runDir, 'survey.md'), 'utf8');
    expect(map).toContain('| 1 | o/n: src/a.ts | 12 of 12 | 6 | 3 | 3 | 50% | f1 (1, lines 2); f2 (1, lines 6); f3 (1, lines 10) | 2026-12-19 at c0ffee1 | 6 min |');
    expect(map).toContain('| 2 | o/n: src/b.ts | 4 of 12 | 2 | 1 | 1 | — | f1 (1, lines 2) (so far) | 2026-12-19-2300 at c0ffee1 | 2 min |');
  });

  it("keys every part by the file's content: a commit that does not change a file keeps its parts, a change measures it again", async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const calls: BreakFileOptions[] = [];
    const first = setup('blobs', parts(t, calls), t);
    const s = first.survey();
    for (let part = 0; part < 3; part += 1) await s.runNext({ limitMs: 60 * MINUTE });
    const [entry] = new SurveyHistory(first.historyPath).all();
    // The blob is git's own hash of the file, and the commit is kept beside it.
    const blob = execFileSync('git', ['-C', first.workDir, 'hash-object', 'src/a.ts'], { encoding: 'utf8' }).trim();
    expect(entry).toMatchObject({ event: 'started', file: 'src/a.ts', commit: 'c0ffee1', blob });
    expect(blob).toMatch(/^[0-9a-f]{40}$/);

    // The next night is at another commit (a CI pull request merged): src/a.ts did not change, so it keeps its parts.
    const merged = setup('blobs', parts(t, calls), t, '2026-12-20-2300', 'd00d002');
    const tonight = merged.survey();
    await tonight.ready();
    expect(tonight.remaining().map((item) => item.file)).toEqual(['src/b.ts']);
    tonight.writeMap();
    expect(readFileSync(join(merged.runDir, 'survey.md'), 'utf8')).toContain('| 1 | o/n: src/a.ts | 12 of 12 | 6 | 3 | 3 | 50% | f1 (1, lines 2); f2 (1, lines 6); f3 (1, lines 10) | 2026-12-19 at c0ffee1 | 6 min |');

    // A fix changes src/a.ts: it is measured again from the top, and the map says which run measured it, at which commit.
    const fixed = setup('blobs', parts(t, calls), t, '2026-12-21-2300', 'f1xed03');
    writeFileSync(join(fixed.workDir, 'src', 'a.ts'), `${readFileSync(join(fixed.workDir, 'src', 'a.ts'), 'utf8')}// changed\n`);
    const after = fixed.survey();
    await after.ready();
    expect(after.remaining().map((item) => item.file)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(await after.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/a.ts', part: { startLine: 1, endLine: 4 }, commit: 'f1xed03' });
    expect(after.results().find((row) => row.file === 'src/a.ts')).toMatchObject({ status: 'partial', measuredLines: 4, measuredBy: [{ run: '2026-12-21-2300', commit: 'f1xed03' }] });
  });

  it("re-keys entries from before blobs by their file's content at their commit, and leaves the ones it cannot find", () => {
    const historyPath = join(dir, 'rekey', 'survey-history.jsonl');
    mkdirSync(join(dir, 'rekey'), { recursive: true });
    const old = { event: 'done', repo: 'github.com/o/n', startLine: 1, endLine: 12, run: '2026-12-19', fileLines: 12, at: '2026-12-19T12:00:00Z', total: 2, caught: 1, notCaught: 1, invalid: 0, durationMs: 60_000, functions: [] };
    writeFileSync(historyPath, [{ ...old, file: 'src/a.ts', commit: 'c0ffee1' }, { ...old, file: 'src/gone.ts', commit: 'c0ffee1' }, { ...old, file: 'src/b.ts', commit: 'c0ffee1', blob: 'kept' }].map((entry) => JSON.stringify(entry)).join('\n'));
    const history = new SurveyHistory(historyPath);
    const asked: string[] = [];
    expect(history.rekey((entry) => (asked.push(`${entry.file}@${entry.commit}`), entry.file === 'src/a.ts' ? 'abc123' : undefined))).toBe(1);
    expect(asked).toEqual(['src/a.ts@c0ffee1', 'src/gone.ts@c0ffee1']);
    expect(history.doneRanges('github.com/o/n', 'src/a.ts', 'abc123')).toEqual([{ startLine: 1, endLine: 12 }]);
    // Written to disk: a new reader sees the keys, and a second re-key has nothing to do.
    const again = new SurveyHistory(historyPath);
    expect(again.all().map((entry) => entry.blob)).toEqual(['abc123', undefined, 'kept']);
    expect(again.rekey(() => 'abc123')).toBe(1);
    expect(again.rekey(() => 'abc123')).toBe(0);
    expect(existsSync(`${historyPath}.rekey`)).toBe(false);
  });

  it('loses only the part in progress to a gate, the end of a run or a crash, and says why it measures it again', async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const calls: BreakFileOptions[] = [];
    const ok = parts(t, calls);
    let stop: 'none' | 'gate' | 'timeout' | 'crash' = 'none';
    const gate = untilStopped(t, []);
    const fake: Fake = (options) => {
      if (stop === 'gate') return gate(options);
      if (stop === 'timeout') {
        t.value += options.timeoutMs ?? 0;
        return Promise.reject(timedOut());
      }
      if (stop === 'crash') return new Promise(() => undefined);
      return ok(options);
    };
    const { survey, log } = setup('redo', fake, t);
    const s = survey();
    expect(await s.runNext({ limitMs: 2 * MINUTE })).toBe('none');
    await s.runNext({ limitMs: 60 * MINUTE });
    stop = 'gate';
    const gateIn = (): Promise<boolean> => Promise.resolve(true);
    expect(await s.runNext({ limitMs: 4 * MINUTE, inGateWait: true, stopWhen: gateIn })).toMatchObject({
      part: { startLine: 5, endLine: 8 },
      status: 'interrupted',
      reason: "the gate's result is in (or its wait is over), so the Gatekeeper reads it now",
    });
    expect(messages(log, 'survey.paused_for_gate')).toEqual([
      "survey: src/a.ts lines 5-8 stopped after 1 min: the gate's result is in (or its wait is over), so the Gatekeeper reads it now (3/40 mutants tested (1 survived)); only this part is measured again later, the parts before it are kept",
    ]);
    stop = 'none';
    expect(await s.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ part: { startLine: 5, endLine: 8 }, status: 'done' });
    stop = 'timeout';
    expect(await s.runNext({ limitMs: 5 * MINUTE })).toMatchObject({ part: { startLine: 9, endLine: 12 }, status: 'interrupted', reason: "the run's time ran out (5 min left)" });
    // The next run: lines 9-12 again, "cut off at the end"; then a crash in the middle of them.
    stop = 'crash';
    const next = setup('redo', fake, t, '2026-12-19-2300');
    void next.survey().runNext({ limitMs: 60 * MINUTE });
    // Wait until the part has started (git hashes the files first), then "crash".
    const historyPath = join(dir, 'redo', 'state', 'survey-history.jsonl');
    for (let waited = 0; waited < 5_000 && new SurveyHistory(historyPath).all().at(-1)?.run !== '2026-12-19-2300'; waited += 10) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    stop = 'none';
    const third = setup('redo', fake, t, '2026-12-20');
    await third.survey().runNext({ limitMs: 60 * MINUTE });
    expect([...messages(log, 'survey.redone'), ...messages(next.log, 'survey.redone'), ...messages(third.log, 'survey.redone')]).toEqual([
      'survey: measuring lines 5-8 of src/a.ts again: it was paused for a gate earlier in this run',
      'survey: measuring lines 9-12 of src/a.ts again: the end of the run cut it off in run 2026-12-19',
      'survey: measuring lines 9-12 of src/a.ts again: a crash cut it off in run 2026-12-19-2300',
    ]);
    expect(calls.filter((call) => call.file === 'src/a.ts').map((call) => call.ranges[0]?.startLine)).toEqual([1, 5, 9]);
  });

  it("says plainly when no test reaches a file with the target's test command, and does not try it again at that commit", async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const output = 'WARN VitestTestRunner Vitest failed to find test files related to mutated files.\nERROR Stryker No tests were executed. Stryker will exit prematurely.';
    let tries = 0;
    const fake: Fake = () => {
      tries += 1;
      return Promise.reject(new StrykerRunError('Stryker failed on src/a.ts:1-4 (exit 1)', { command: [], exitCode: 1, signal: null, timedOut: false, durationMs: 1, output, stdout: '' }));
    };
    const { survey, runDir, log } = setup('no-tests', fake, t);
    expect(await survey().runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/a.ts', status: 'no_tests', fileDone: true });
    expect(messages(log, 'survey.no_tests')).toEqual([
      "survey: src/a.ts: no tests reach it with this target's test command (npx vitest run): Stryker's test run found no test that imports it; it is not tried again tonight, nor later at c0ffee1",
    ]);
    const again = survey();
    await again.ready();
    expect(again.remaining().map((item) => item.file)).toEqual(['src/b.ts']);
    expect(await again.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/b.ts', status: 'no_tests' });
    expect(await again.runNext({ limitMs: 60 * MINUTE })).toBe('none');
    expect(tries).toBe(2);
    expect(readFileSync(join(runDir, 'survey.md'), 'utf8')).toContain("| 1 | o/n: src/a.ts | 0 of 12 | 0 | 0 | 0 | — | no tests reach it with this target's test command (npx vitest run)");
  });

  it("stops a part as soon as the gate's result is in, and gives a part at most 5 minutes in a gate wait", async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const calls: BreakFileOptions[] = [];
    const gate = untilStopped(t, calls);
    const ok = parts(t, calls);
    let waiting = true;
    const { survey, log, historyPath } = setup('gate-result', (options) => (waiting ? gate(options) : ok(options)), t);
    const s = survey();
    // The gate's result is in at the first look, a minute in: the part stops then, not at its limit.
    let looks = 0;
    const gateIn = (): Promise<boolean> => Promise.resolve(++looks >= 1);
    const result = await s.runNext({ limitMs: 20 * MINUTE, inGateWait: true, stopWhen: gateIn });
    expect(result).toMatchObject({ file: 'src/a.ts', part: { startLine: 1, endLine: 4 }, status: 'interrupted', durationMs: MINUTE });
    expect(looks).toBe(1);
    // Run 4 gave a part up to 19 minutes in a 20-minute gate wait: now at most 5.
    expect(calls[0]?.timeoutMs).toBe(5 * MINUTE);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(messages(log, 'survey.started')[0]).toContain('at most 5 min while the Gatekeeper waits for CI');
    expect(new SurveyHistory(historyPath).all().at(-1)).toMatchObject({ event: 'interrupted', why: 'gate', startLine: 1, endLine: 4 });
    expect(new SurveyHistory(historyPath).all().at(-1)).not.toHaveProperty('hitLimit');
    // Stopped for the gate, not by its limit: the same night measures it again.
    waiting = false;
    expect(await s.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/a.ts', part: { startLine: 1, endLine: 4 }, status: 'done' });
    expect(messages(log, 'survey.redone')).toEqual(['survey: measuring lines 1-4 of src/a.ts again: it was paused for a gate earlier in this run']);
    // Outside a gate wait the 5-minute cap does not apply.
    expect(calls.at(-1)?.timeoutMs).toBe(45 * MINUTE);
  });

  it('never starts a part again in the same night after it hit its limit, not even after a restart', async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const calls: BreakFileOptions[] = [];
    const ok = parts(t, calls);
    const fake: Fake = (options) => {
      if (options.file === 'src/a.ts' && options.ranges[0]?.startLine === 1) {
        calls.push(options);
        t.value += options.timeoutMs ?? 0;
        return Promise.reject(timedOut());
      }
      return ok(options);
    };
    const { survey, log, historyPath } = setup('limit', fake, t);
    const s = survey();
    expect(await s.runNext({ limitMs: 20 * MINUTE, inGateWait: true, stopWhen: () => Promise.resolve(false) })).toMatchObject({
      file: 'src/a.ts',
      status: 'interrupted',
      reason: 'it hit its limit of 5 min in a gate wait',
    });
    expect(messages(log, 'survey.paused_for_gate')).toEqual([
      'survey: src/a.ts lines 1-4 stopped after 5 min: it hit its limit of 5 min in a gate wait (no mutant tested yet); it is not started again tonight, the parts before it are kept',
    ]);
    expect(new SurveyHistory(historyPath).all().at(-1)).toMatchObject({ event: 'interrupted', why: 'gate', hitLimit: true });
    expect(s.remaining().map((item) => item.file)).toEqual(['src/b.ts']);
    // The next parts of the night go to src/b.ts, in a gate wait or not.
    expect(await s.runNext({ limitMs: 20 * MINUTE, inGateWait: true })).toMatchObject({ file: 'src/b.ts' });
    expect(await s.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/b.ts' });
    // The night restarts after a crash: the same run's history still says so.
    const restarted = survey();
    await restarted.ready();
    expect(restarted.remaining().map((item) => item.file)).toEqual(['src/b.ts']);
    expect(await restarted.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/b.ts' });
    expect(calls.filter((call) => call.file === 'src/a.ts')).toHaveLength(1);
    // The next night tries it again.
    const next = setup('limit', fake, t, '2026-12-20');
    expect(await next.survey().runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/a.ts', part: { startLine: 1, endLine: 4 } });
    expect(calls.filter((call) => call.file === 'src/a.ts')).toHaveLength(2);
  });

  it('measures a file no test reaches once in a night, even when the work folder moves to another commit', async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const output = 'ERROR Stryker No tests were executed. Stryker will exit prematurely.';
    const calls: BreakFileOptions[] = [];
    const ok = parts(t, calls);
    let tries = 0;
    const fake: Fake = (options) => {
      if (options.file !== 'src/a.ts') return ok(options);
      tries += 1;
      return Promise.reject(new StrykerRunError('Stryker failed on src/a.ts:1-4 (exit 1)', { command: [], exitCode: 1, signal: null, timedOut: false, durationMs: 1, output, stdout: '' }));
    };
    // In a gate wait the work folder stands on the commit of the pull request being gated: a new one each time.
    let commit = 'c0ffee1';
    const { survey, log } = setup('no-tests-night', fake, t, '2026-12-19', 'c0ffee1', 5, () => Promise.resolve(commit));
    const s = survey();
    expect(await s.runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/a.ts', status: 'no_tests' });
    for (const next of ['beef002', 'cafe003', 'face004']) {
      commit = next;
      expect(await s.runNext({ limitMs: 20 * MINUTE, inGateWait: true })).toMatchObject({ file: 'src/b.ts', commit: next });
    }
    // After a restart of the same night, at yet another commit.
    commit = 'dead005';
    const restarted = survey();
    await restarted.ready();
    expect(restarted.remaining().map((item) => item.file)).not.toContain('src/a.ts');
    expect(tries).toBe(1);
    expect(messages(log, 'survey.no_tests')).toHaveLength(1);
    // The next night, at a new commit, tries it again: a new test elsewhere may reach it now.
    const next = setup('no-tests-night', fake, t, '2026-12-20', 'dead005', 5, () => Promise.resolve('dead005'));
    expect(await next.survey().runNext({ limitMs: 60 * MINUTE })).toMatchObject({ file: 'src/a.ts', status: 'no_tests' });
    expect(tries).toBe(2);
  });

  it("keeps the last lines of Stryker's output when it fails for another reason", async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const output = Array.from({ length: 20 }, (_, index) => `line ${String(index + 1)}`).join('\n');
    const fake: Fake = () => Promise.reject(new StrykerRunError('Stryker failed on src/a.ts:1-4 (exit 1)', { command: [], exitCode: 1, signal: null, timedOut: false, durationMs: 1, output, stdout: '' }));
    const { survey, runDir, log } = setup('fail', fake, t);
    const s = survey();
    expect(await s.runNext({ limitMs: 20 * MINUTE })).toMatchObject({ status: 'failed', reason: 'Stryker failed on src/a.ts:1-4 (exit 1)' });
    expect(s.remaining().map((item) => item.file)).toEqual(['src/b.ts']);
    expect(messages(log, 'survey.failed')[0]).toContain("Stryker's last lines: line 6 / line 7 /");
    const json = JSON.parse(readFileSync(join(runDir, 'survey.json'), 'utf8')) as { files: { file: string; status: string; outputTail?: string }[] };
    expect(json.files[0]).toMatchObject({ file: 'src/a.ts', status: 'failed' });
    expect(json.files[0]?.outputTail?.split('\n')).toHaveLength(15);
  });

  it('sizes parts from earlier timings: about four minutes each', async () => {
    const t = { value: Date.parse('2026-12-19T02:00:00Z') };
    const calls: BreakFileOptions[] = [];
    const { historyPath, survey, workDir } = setup('sizes', parts(t, calls), t, '2026-12-19', 'c0ffee1', null);
    survey();
    // 100 lines took 10 minutes: 6 s a line, so a 4-minute part is 40 lines.
    writeFileSync(historyPath, `${JSON.stringify({ event: 'done', repo: 'github.com/o/n', file: 'src/z.ts', startLine: 1, endLine: 100, commit: 'old', run: 'r', fileLines: 100, at: '2026-12-18T00:00:00Z', total: 9, caught: 9, notCaught: 0, invalid: 0, durationMs: 10 * MINUTE, functions: [] })}\n`);
    const history = new SurveyHistory(historyPath);
    expect(history.msPerLine('github.com/o/n')).toBe(6_000);
    writeFileSync(join(workDir, 'src', 'a.ts'), Array.from({ length: 100 }, (_, index) => `export const v${String(index)} = ${String(index)};`).join('\n'));
    await survey().runNext({ limitMs: 60 * MINUTE });
    expect(calls[0]?.ranges).toEqual([{ startLine: 1, endLine: 40 }]);
    // That part took 2 minutes: 140 lines in 12 minutes now. With 4 minutes left, a part fits in four fifths of them:
    // 192 s at 5.14 s a line is 37 lines.
    await survey().runNext({ limitMs: 4 * MINUTE });
    expect(calls[1]?.ranges).toEqual([{ startLine: 41, endLine: 77 }]);
    expect(splitIntoParts('const a = 1;\nconst b = 2;\n', 'x.ts', { startLine: 1, endLine: 3 }, 40)).toEqual([{ startLine: 1, endLine: 3 }]);
  });

  it("takes in Run 1's whole files, so tonight does not measure them again at the same commit", async () => {
    const t = { value: Date.parse('2026-12-19T23:00:00Z') };
    const calls: BreakFileOptions[] = [];
    const { survey, historyPath, workDir } = setup('import', parts(t, calls), t, '2026-12-19-2300');
    survey();
    const blob = execFileSync('git', ['-C', workDir, 'hash-object', 'src/a.ts'], { encoding: 'utf8' }).trim();
    const fileAt = (): { lines: number; blob: string } => ({ lines: 12, blob });
    const run1 = {
      files: [
        { repo: 'github.com/o/n', file: 'src/a.ts', status: 'done', commit: 'c0ffee1', total: 10, caught: 7, notCaught: 3, invalid: 0, durationMs: 60_000, weakest: [{ functionName: 'f2', notCaught: 3, lines: [6], example: 'x' }] },
        { repo: 'github.com/o/n', file: 'src/b.ts', status: 'cut_off', commit: 'c0ffee1', total: 0 },
      ],
    };
    const history = new SurveyHistory(historyPath);
    expect(importRunSurvey(history, run1, '2026-12-19', fileAt)).toBe(1);
    expect(importRunSurvey(history, run1, '2026-12-19', fileAt)).toBe(0);
    expect(history.all()[0]).toMatchObject({ commit: 'c0ffee1', blob: fileAt().blob });
    const tonight = survey();
    await tonight.ready();
    expect(tonight.remaining().map((item) => item.file)).toEqual(['src/b.ts']);
    await tonight.runNext({ limitMs: 60 * MINUTE });
    expect(calls.map((call) => call.file)).toEqual(['src/b.ts']);
    expect(tonight.results()[0]).toMatchObject({ file: 'src/a.ts', status: 'done', score: 70, runs: ['2026-12-19'] });
  });

  it('splits a long function between its statements, not in the middle of one', () => {
    const body = Array.from({ length: 12 }, (_, index) => `  const v${String(index)} = ${String(index)};`).join('\n');
    const source = `export function long() {\n${body}\n}\nexport const z = 1;\n`;
    expect(splitIntoParts(source, 'x.ts', { startLine: 1, endLine: 16 }, 5)).toEqual([
      { startLine: 1, endLine: 5 },
      { startLine: 6, endLine: 10 },
      { startLine: 11, endLine: 14 },
      { startLine: 15, endLine: 16 },
    ]);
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
      'watch check 3: 1 pull request from tonight, 1 base branch upstream and 1 main-branch quality gate in SonarQube (every 15 min, no model calls)',
      '#7 (src/a.ts) at abcdef1: FAILED (1 of 2 checks passed; "SonarCloud Code Analysis" failure; SonarQube gate ERROR; 1 open issue); 2 comments by people',
      'github.com/o/n master upstream: unchanged at base since the night began',
      'github.com/o/n main branch in SonarQube: quality gate ERROR (new_reliability_rating is 3 (fails when above 1)); 1 open issue (the first look tonight)',
    ]);
  });

  it("also reads the crew's open pull requests from earlier runs, every check", async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'watch-earlier-')) });
    const github = new FakeGitHub();
    github.pullRequestState = () => Promise.resolve({ state: 'OPEN', headSha: '7654321bb', labels: [], reviewComments: 0, changesRequested: false });
    const target = { repo: 'github.com/o/n', baseBranch: 'master', baseSha: 'b', sonarProject: 'o_n', github, sonar: fakeSonar(github) };
    const findings = await watchCheck({ prs: [{ fileId: 'n-src-old', file: 'src/old.ts', repo: 'github.com/o/n', prNumber: 4, status: 'waiting' }], targets: [target], log, number: 1 });
    expect(findings[0]).toMatchObject({ state: 'passed', labelled: false, pr: { status: 'waiting' } });
    expect(readEvents(log.eventsPath)[0]?.message).toBe('watch check 1: 0 pull requests from tonight, 1 pull request from earlier runs, 1 base branch upstream and 1 main-branch quality gate in SonarQube (every 15 min, no model calls)');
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
