// runs/results.md: one row per repo from every run folder's records, practice runs left out, a run on two repos split
// between their rows, and the runs it read listed under it.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type JsonObject, NightLog, type Role } from '../../src/log.ts';
import { computeFacts } from '../../src/report/facts.ts';
import { collectResults, costByRepo, plantedByRepo, renderResults, writeResults } from '../../src/report/results.ts';
import { resultsMain } from '../../src/results.ts';
import { repoTempDir } from '../helpers/repo-tmp.ts';
import { at, writeRun } from '../helpers/run-fixture.ts';

let root: string;
let runs: string;

function logger(dir: string): (time: Date, role: Role, message: string, type: string, data?: JsonObject) => void {
  let now = at(1, 0);
  const log = new NightLog({ dir, now: () => now });
  return (time, role, message, type, data) => {
    now = time;
    log.say(role, message, { type, ...(data === undefined ? {} : { data }) });
  };
}

/** A night on two repos: a fixed file in github.com/o/cron, and the survey of one file in github.com/o/books. */
function writeTwoRepoRun(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const say = logger(dir);
  say(at(1, 0), 'night', 'night started (real night: one pull request per proven file, never merged)', 'night.started', { night: true });
  say(at(1, 1), 'scout', 'github.com/o/cron', 'scout.repo', { repo: 'github.com/o/cron' });
  say(at(1, 1), 'scout', 'github.com/o/books', 'scout.repo', { repo: 'github.com/o/books' });
  say(at(1, 1), 'scout', '#1 src/x.ts', 'scout.file', { fileId: 'cron-src-x', repo: 'github.com/o/cron', file: 'src/x.ts', issues: ['K1'] });
  say(at(1, 2), 'night', 'src/x.ts: started', 'file.started', { fileId: 'cron-src-x', file: 'src/x.ts' });
  say(at(1, 2), 'breaker', 'mutants-1', 'breaker.result', { file: 'src/x.ts', label: 'mutants-1', total: 4, caught: 4, notCaught: [], summaryPath: join(dir, 'files', 'cron-src-x', 'mutants-1.json') });
  say(at(1, 3), 'writer', 'task B run b-1', 'writer.started', { task: 'B', label: 'b-1', file: 'src/x.ts' });
  say(at(1, 9), 'writer', 'task B run b-1: finished', 'writer.finished', { task: 'B', label: 'b-1', file: 'src/x.ts', costUsdMicros: 500_000 });
  say(at(1, 10), 'gatekeeper', 'pull request #9', 'gatekeeper.pr', { fileId: 'cron-src-x', file: 'src/x.ts', prNumber: 9, url: 'https://github.com/o/cron/pull/9' });
  say(at(1, 20), 'night', 'src/x.ts: pr_ready', 'file.finished', { fileId: 'cron-src-x', file: 'src/x.ts', status: 'pr_ready' });
  say(at(1, 30), 'breaker', 'survey', 'breaker.result', { file: 'src/y.ts', label: 'survey', total: 30, caught: 20, notCaught: [], summaryPath: join(dir, 'survey', 'books-survey-src-y', 'part-1.json') });
  say(at(1, 30), 'breaker', 'survey elsewhere', 'breaker.result', { file: 'src/z.ts', label: 'survey', total: 99, caught: 0, notCaught: [], summaryPath: join(dir, 'survey', 'unknown', 'part-1.json') });
  say(at(1, 31), 'scout', 'budget: charged', 'budget.charge', { provider: 'scout-claude-haiku-5-5', usdMicros: 200_000 });
  say(at(2, 0), 'night', 'night finished', 'night.finished', { runId: 'r' });
  writeFileSync(
    join(dir, 'survey.json'),
    JSON.stringify({ files: [{ fileId: 'books-survey-src-y', repo: 'github.com/o/books', file: 'src/y.ts', status: 'done', total: 30, caught: 20, notCaught: 10, score: 66.7 }] }),
  );
}

beforeAll(() => {
  // Inside the repo (git-ignored .test-tmp/): npm run results reads only folders inside it.
  root = repoTempDir('graveyard-results-');
  runs = join(root, 'runs');
  writeRun(join(runs, '2026-12-19'));
  writeTwoRepoRun(join(runs, '2026-12-20'));
  // A test run on one file, from before the first line said so.
  const only = join(runs, '2026-12-18-one-file-test');
  mkdirSync(only, { recursive: true });
  const say = logger(only);
  say(at(3, 0), 'night', 'night started (real night: one pull request per proven file, never merged; github.com/o/cron; only src/a.ts)', 'night.started', {});
  say(at(3, 1), 'scout', 'github.com/o/cron', 'scout.repo', { repo: 'github.com/o/cron' });
  // A dry run from before runs had a first line.
  const dry = join(runs, '2026-12-17-dry-run');
  mkdirSync(dry, { recursive: true });
  logger(dry)(at(4, 0), 'scout', 'github.com/o/books', 'scout.repo', { repo: 'github.com/o/books' });
  // Practice runs are not a repo's results.
  const practice = join(runs, 'practice');
  mkdirSync(practice, { recursive: true });
  logger(practice)(at(5, 0), 'night', 'night started (practice mode: GitHub and SonarQube projects skipped)', 'night.started', {});
  // A folder whose records cannot be read, and one that is not a run folder at all.
  mkdirSync(join(runs, 'broken'), { recursive: true });
  writeFileSync(join(runs, 'broken', 'events.jsonl'), '');
  mkdirSync(join(runs, 'notes'), { recursive: true });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('collectResults', () => {
  it('makes one row per repo and one per run, without practice runs', () => {
    const results = collectResults(runs);
    expect(results.repos.map((row) => row.repo)).toEqual(['github.com/o/books', 'github.com/o/cron']);
    expect(results.runs.map((run) => [run.run, run.kind])).toEqual([
      ['2026-12-17-dry-run', 'dry_run'],
      ['2026-12-18-one-file-test', 'test_run'],
      ['2026-12-19', 'night'],
      ['2026-12-20', 'night'],
    ]);
    expect(results.unreadable).toEqual([{ run: 'broken', why: expect.stringContaining('has no events') as string }]);
  });

  it('adds up each repo\'s runs: pull requests once each, the green ones, issues fixed, files not fixed, the newest survey', () => {
    const cron = collectResults(runs).repos.find((row) => row.repo === 'github.com/o/cron');
    expect(cron).toMatchObject({
      runs: { night: 2, test_run: 1 },
      files: 3,
      pullRequests: [{ number: 4, url: 'https://github.com/o/cron/pull/4' }, { number: 9, url: 'https://github.com/o/cron/pull/9' }],
      green: [{ number: 4 }, { number: 9 }],
      // "Fixed" is SonarQube's word: neither run with pull requests was confirmed (no confirmed.json), so none counts.
      issuesFixed: 0,
      unconfirmedRuns: 2,
      notFixed: 1,
      // 12 in 2026-12-19 (one repo: all of it), 4 in 2026-12-20's cron file.
      planted: 16,
      survey: { run: '2026-12-19', files: 2, mutants: 150, caught: 100, score: 66.7 },
    });
    const books = collectResults(runs).repos.find((row) => row.repo === 'github.com/o/books');
    expect(books).toMatchObject({ runs: { night: 1, dry_run: 1 }, files: 0, pullRequests: [], planted: 30, survey: { run: '2026-12-20', files: 1, score: 66.7 } });
  });

  it('splits a two-repo run: planted bugs by the folder they went to, spend by file with the rest shared', () => {
    const dir = join(runs, '2026-12-20');
    const facts = computeFacts(dir);
    expect(plantedByRepo(facts, dir)).toEqual(new Map([['github.com/o/cron', 4], ['github.com/o/books', 30]]));
    const cost = costByRepo(facts);
    const total = [...cost.values()].reduce((sum, value) => sum + value, 0);
    expect(total).toBeCloseTo(facts.cost.totalUsd, 6);
    expect(cost.get('github.com/o/cron') ?? 0).toBeGreaterThan(cost.get('github.com/o/books') ?? 0);
  });

  it('reads nothing from a folder that does not exist', () => {
    expect(collectResults(join(root, 'nowhere'))).toEqual({ repos: [], runs: [], unreadable: [] });
  });
});

describe('renderResults and npm run results', () => {
  it('writes the table with links to each repo, pull request and run folder', () => {
    const text = renderResults(collectResults(runs));
    expect(text).toContain('| [o/cron](https://github.com/o/cron) | 2 nights, 1 test run |');
    expect(text).toContain('[#9](https://github.com/o/cron/pull/9)');
    expect(text).toContain('1 files, 66.7 % (20 of 30 caught; 2026-12-20)');
    expect(text).toContain('| [2026-12-17-dry-run](2026-12-17-dry-run/) | dry run |');
    expect(text).toContain('## Not read');
    expect(text).not.toContain('[practice]');
    // No machine's folders in a committed file.
    expect(text).toContain('- broken: broken/events.jsonl has no events');
    expect(text).not.toContain(root);
  });

  it('writes runs/results.md and says what it read', () => {
    const out: string[] = [];
    const err: string[] = [];
    expect(resultsMain(['--runs', runs], { out: (line) => out.push(line), err: (line) => err.push(line) })).toBe(0);
    expect(out).toEqual([`wrote ${join(realpathSync(runs), 'results.md')}: 2 repos from 4 runs`]);
    expect(err).toEqual([expect.stringContaining('not read: broken')]);
    expect(readFileSync(join(runs, 'results.md'), 'utf8')).toContain('# Results');
    expect(resultsMain(['--nope'], { out: () => undefined, err: (line) => err.push(line) })).toBe(2);
    const other = join(root, 'other.md');
    expect(writeResults(runs, other).path).toBe(other);
  });

  it('reads only a runs folder inside the repository', () => {
    const outside = mkdtempSync(join(tmpdir(), 'graveyard-results-outside-'));
    try {
      const err: string[] = [];
      expect(resultsMain(['--runs', outside], { out: () => undefined, err: (line) => err.push(line) })).toBe(2);
      expect(err.join('\n')).toContain('is outside the repository');
      expect(resultsMain(['--runs', join(root, 'missing')], { out: () => undefined, err: (line) => err.push(line) })).toBe(2);
      expect(err.join('\n')).toContain('ENOENT');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
