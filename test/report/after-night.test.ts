// What the report learns after the night, and the lines Run 4's report got wrong:
//   1. `npm run confirm`: "fixed" is SonarQube's word, after the merge (confirmed.json); a file already fixed before the
//      run started, by an earlier run's merge, is a cause of its own;
//   2. the report says it that way everywhere, and on a fresh morning never says "fixed";
//   3. causes found after the night (found-later.json), marked "found the next morning";
//   4. the Tirion runs that stopped early, and how many left a command running;
//   5. the longest quiet gap rounded up, and a survey part that ended with "no tests reach it" not called interrupted.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { confirmMain } from '../../src/confirm.ts';
import { type JsonObject, NightLog, type Role } from '../../src/log.ts';
import { CONFIRMED_FILE, type ConfirmSources, type PullRequestState, confirmRun, readConfirmed, writeConfirmed } from '../../src/report/confirm.ts';
import { renderEmail } from '../../src/report/email.ts';
import { type RunFacts, alreadyFixedText, computeFacts, tirionStopText } from '../../src/report/facts.ts';
import { renderReport } from '../../src/report/render.ts';
import { discordText, shortReport, voiceLines } from '../../src/report/short.ts';
import { SurveyHistory } from '../../src/state/survey-history.ts';
import { durationUpText } from '../../src/workflow/clock.ts';
import { repoTempDir } from '../helpers/repo-tmp.ts';

const REPO = 'github.com/o/cron';
const START = Date.parse('2026-12-19T17:30:00.000Z');

let root: string;
let runDir: string;

/** A run folder's logger: each line `seconds` after the run's start. */
function logger(dir: string): (seconds: number, role: Role, type: string, message: string, data?: JsonObject) => void {
  mkdirSync(dir, { recursive: true });
  let now = START;
  const log = new NightLog({ dir, now: () => new Date(now) });
  return (seconds, role, type, message, data) => {
    now = START + seconds * 1000;
    log.say(role, message, { type, ...(data === undefined ? {} : { data }) });
  };
}

/** Another run folder that opened pull request `number` for `file`'s issues. */
function writeOtherRun(dir: string, fileId: string, file: string, issues: string[], number: number): void {
  const say = logger(dir);
  say(0, 'night', 'night.started', 'night started', { night: true, timeZone: 'UTC' });
  say(1, 'scout', 'scout.file', file, { fileId, repo: REPO, file, issues });
  say(2, 'night', 'file.started', `${file}: started`, { fileId, file });
  say(3, 'gatekeeper', 'gatekeeper.pr', `pull request #${String(number)}`, { fileId, prNumber: number, url: `https://github.com/o/cron/pull/${String(number)}` });
  say(4, 'night', 'file.finished', `${file}: pr_ready`, { fileId, file, status: 'pr_ready' });
}

/**
 * The run: 5 pull requests (#4 merged and fixed, one of its issues listed as not fixed; #5 merged, its issue still open;
 * #6 closed; #7 merged, main not analysed since; #8 open and ready), 3 files given up (d.ts already fixed by #2, merged
 * before the run started; e.ts fixed by #9, merged after it; f.ts in a cause found later), and 2 Tirion runs that
 * stopped early, one with a command left running.
 */
function writeRunUnderTest(dir: string): void {
  const say = logger(dir);
  let s = 0;
  const next = (): number => (s += 30);
  say(0, 'night', 'night.started', 'night started', { night: true, timeZone: 'UTC' });
  say(next(), 'scout', 'scout.repo', REPO, { repo: REPO, project: 'o_cron' });
  const prs: [string, string, string[], number][] = [
    ['a', 'src/a.ts', ['K4a', 'K4b'], 4],
    ['b', 'src/b.ts', ['K5'], 5],
    ['c', 'src/c.ts', ['K6'], 6],
    ['g', 'src/g.ts', ['K7'], 7],
    ['h', 'src/h.ts', ['K8'], 8],
  ];
  for (const [fileId, file, issues, number] of prs) {
    say(next(), 'scout', 'scout.file', file, { fileId, repo: REPO, file, issues });
    say(next(), 'night', 'file.started', `${file}: started`, { fileId, file });
    if (fileId === 'a') {
      say(next(), 'writer', 'writer.started', 'task B run b-1', { fileId, task: 'B', label: 'b-1' });
      say(next(), 'writer', 'writer.finished', 'task B run b-1: finished', { fileId, task: 'B', label: 'b-1', status: 'succeeded' });
      say(next(), 'night', 'file.issue_not_fixed', 'src/a.ts: K4b is not fixed', { fileId, key: 'K4b' });
    }
    say(next(), 'gatekeeper', 'gatekeeper.pr', `pull request #${String(number)}`, { fileId, prNumber: number, url: `https://github.com/o/cron/pull/${String(number)}` });
    say(next(), 'gatekeeper', 'gatekeeper.gate', `pull request #${String(number)}: passed`, { fileId, prNumber: number, sha: `s${String(number)}`, state: 'passed', gate: 'OK', checks: 'passed', issues: [] });
    say(next(), 'night', 'file.finished', `${file}: pr_ready`, { fileId, file, status: 'pr_ready' });
  }
  for (const [fileId, file, issues, why] of [
    ['d', 'src/d.ts', ['KD'], 'task B not proven: the fix changed nothing'],
    ['e', 'src/e.ts', ['KE'], 'task B not proven: the fix changed nothing'],
    ['f', 'src/f.ts', ['KF'], 'task A not proven: the full suite failed'],
  ] as const) {
    say(next(), 'scout', 'scout.file', file, { fileId, repo: REPO, file, issues: [...issues] });
    say(next(), 'night', 'file.started', `${file}: started`, { fileId, file });
    if (fileId === 'f') {
      for (const label of ['a-1', 'a-2']) {
        say(next(), 'writer', 'writer.started', `task A run ${label}`, { fileId, task: 'A', label });
        say(next(), 'writer', 'writer.finished', `task A run ${label}: Tirion failed`, { fileId, task: 'A', label, status: 'failed', exitCode: 1 });
      }
      // A quiet gap of 5 min 59 s (the next line comes 30 s after this).
      s += 329;
    }
    say(next(), 'night', 'file.finished', `${file}: gave_up: ${why}`, { fileId, file, status: 'gave_up' });
  }
  say(next(), 'night', 'night.finished', 'night finished', { runId: 'r' });
  // The first Tirion run of f.ts left a command running; the second stopped on its own.
  mkdirSync(join(dir, 'files', 'f', 'writer-a-1'), { recursive: true });
  writeFileSync(join(dir, 'files', 'f', 'writer-a-1', 'tirion-1.stderr.txt'), 'warning: 1 background task (#3 shell running) still running after the 60s grace\n');
  mkdirSync(join(dir, 'files', 'f', 'writer-a-2'), { recursive: true });
  writeFileSync(join(dir, 'files', 'f', 'writer-a-2', 'tirion-1.stderr.txt'), 'error: provider stream failed: Claude Code stopped before it answered\n');
  const issue = (key: string, rule: string, message: string, line: number): JsonObject => ({ key, rule, message, line });
  writeFileSync(
    join(dir, 'plan.json'),
    JSON.stringify({
      files: [
        { issues: [issue('K4a', 'typescript:S1', 'Fix a', 2), issue('K4b', 'typescript:S1', 'Fix b', 4)] },
        { issues: [issue('K5', 'typescript:S2', 'Open one', 3)] },
        { issues: [issue('K6', 'typescript:S3', 'Closed one', 5)] },
      ],
    }),
  );
}

const PRS: Readonly<Record<number, PullRequestState>> = {
  2: { state: 'MERGED', mergeCommit: 'mc2', mergedAt: '2026-12-19T10:00:00Z' },
  4: { state: 'MERGED', mergeCommit: 'mc4', mergedAt: '2026-12-20T09:00:00Z' },
  5: { state: 'MERGED', mergeCommit: 'mc5', mergedAt: '2026-12-20T09:01:00Z' },
  6: { state: 'CLOSED' },
  7: { state: 'MERGED', mergeCommit: 'mc7', mergedAt: '2026-12-20T09:02:00Z' },
  8: { state: 'OPEN' },
  9: { state: 'MERGED', mergeCommit: 'mc9', mergedAt: '2026-12-20T10:00:00Z' },
};
const FIXED = new Set(['K4a', 'K4b', 'KD', 'KE']);

/** SonarQube and GitHub as the test has them; `asked` keeps the keys SonarQube was asked for. */
function fakeSources(asked: string[][] = []): ConfirmSources {
  return {
    issues: (keys) => {
      asked.push([...keys]);
      return Promise.resolve(keys.map((key) => (FIXED.has(key) ? { key, status: 'CLOSED', resolution: 'FIXED' } : { key, status: 'OPEN' })));
    },
    mainAnalysis: () => Promise.resolve({ branch: 'main', commit: 'main1', analysedAt: '2026-12-20T09:30:00+0000' }),
    pullRequest: (_repo, number) => Promise.resolve(PRS[number] ?? { state: 'OPEN' }),
    // Main's newest analysis has every merge but #7's.
    contains: (_repo, _commit, ancestor) => Promise.resolve(ancestor !== 'mc7'),
    now: () => new Date('2026-12-20T10:30:00.000Z'),
  };
}

beforeAll(() => {
  root = repoTempDir('graveyard-after-night-');
  writeOtherRun(join(root, 'runs', '2026-12-18'), 'd', 'src/d.ts', ['KD'], 2);
  writeOtherRun(join(root, 'runs', '2026-12-20'), 'e', 'src/e.ts', ['KE'], 9);
  runDir = join(root, 'runs', '2026-12-19');
  writeRunUnderTest(runDir);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The facts with confirmed.json and found-later.json, as `npm run confirm` and a person left them. */
async function confirmedFacts(): Promise<RunFacts> {
  writeConfirmed(runDir, await confirmRun(runDir, fakeSources()));
  writeFileSync(
    join(runDir, 'found-later.json'),
    JSON.stringify({ causes: [{ title: 'Our own survey broke the test run, so 1 file was given up', whatHappened: 'Each stopped survey left a copy of the project.', repo: 'cron', files: ['src/f.ts'] }] }),
  );
  return computeFacts(runDir);
}

describe('1. npm run confirm: "fixed" is SonarQube\'s word, after the merge', () => {
  it('asks SonarQube for every issue of each pull request by its key, the ones listed as not fixed too, and answers each', async () => {
    const asked: string[][] = [];
    const confirmed = await confirmRun(runDir, fakeSources(asked));
    expect(asked[0]).toEqual(expect.arrayContaining(['K4a', 'K4b', 'K5', 'K6', 'K7', 'K8']));
    expect(confirmed).toMatchObject({ at: '2026-12-20T10:30:00.000Z', run: '2026-12-19', runStartedAt: new Date(START).toISOString() });
    expect(confirmed.issues.map((issue) => [issue.key, issue.answer])).toEqual([
      // K4b is listed under "Not fixed", but SonarQube closed it as FIXED (Run 3's hono #7).
      ['K4a', 'fixed'],
      ['K4b', 'fixed'],
      // Merged, main's newest analysis has the merge, and the issue is open (Run 3's hono #10).
      ['K5', 'still open'],
      ['K6', 'not merged'],
      // Merged, but main's newest analysis is older than the merge.
      ['K7', 'waiting'],
      ['K8', 'not merged'],
    ]);
    expect(confirmed.pullRequests.map((pr) => [pr.number, pr.state, pr.analysed])).toEqual([
      [4, 'MERGED', true],
      [5, 'MERGED', true],
      [6, 'CLOSED', undefined],
      [7, 'MERGED', false],
      [8, 'OPEN', undefined],
    ]);
  });

  it('counts a given-up file as already fixed only when the pull request that fixed it was merged before the run started', async () => {
    const confirmed = await confirmRun(runDir, fakeSources());
    // d.ts: fixed by #2 (run 2026-12-18), merged before the run. e.ts: fixed by #9 (run 2026-12-20), merged after it.
    expect(confirmed.alreadyFixed).toEqual([
      { repo: REPO, file: 'src/d.ts', issues: ['KD'], fixedBy: [{ repo: REPO, number: 2, url: 'https://github.com/o/cron/pull/2', run: '2026-12-18', mergedAt: '2026-12-19T10:00:00Z' }] },
    ]);
  });

  it('npm run confirm saves confirmed.json for each run folder named, and reads it back', async () => {
    const out: string[] = [];
    const err: string[] = [];
    expect(await confirmMain([runDir], { out: (line) => out.push(line), err: (line) => err.push(line), sources: fakeSources() })).toBe(0);
    expect(err).toEqual([]);
    expect(out[0]).toContain('6 issues of 5 pull requests: 2 fixed, 1 still open, 1 waiting');
    expect(readConfirmed(runDir)?.issues).toHaveLength(6);
    expect(await confirmMain([], { out: () => undefined, err: (line) => err.push(line) })).toBe(2);
    expect(CONFIRMED_FILE).toBe('confirmed.json');
  });
});

describe('2. the report says "fixed" only as SonarQube confirmed it', () => {
  it('on a fresh morning: pull requests ready to merge, for their issues, and SonarQube confirms a fix after the merge', () => {
    rmSync(join(runDir, CONFIRMED_FILE), { force: true });
    rmSync(join(runDir, 'found-later.json'), { force: true });
    const facts = computeFacts(runDir);
    expect(facts.confirmed).toBeUndefined();
    const short = shortReport(facts);
    // K4b is listed as not fixed by its pull request: 5 of the plan's 6 issues.
    expect(short.done[0]?.md).toBe('**5 pull requests ready to merge**, for 5 SonarQube issues; SonarQube confirms a fix after the merge');
    const top = [...short.done.map((entry) => entry.md), ...short.panels.map((panel) => panel.text), ...short.tiles.map((tile) => tile.label)].join('\n');
    expect(top).not.toMatch(/\bfixed\b/i);
    expect(voiceLines(short)[1]?.text).toBe('Done: 5 pull requests ready to merge, for 5 SonarQube issues; SonarQube confirms a fix after the merge.');
    expect(short.tiles.map((tile) => tile.label)).toEqual(['pull requests ready to merge', 'SonarQube issues they are for; SonarQube confirms a fix after the merge', 'quality gates passed']);
  });

  it('with confirmed.json: the issues SonarQube confirmed, everywhere, and a line for each issue still open and each closed pull request', async () => {
    const facts = await confirmedFacts();
    expect(facts.confirmed).toMatchObject({ fixed: 2, stillOpen: 1, waiting: 1, notMerged: 2, merged: 3, closed: 1, alreadyFixed: 1 });
    const short = shortReport(facts);
    const done = "**2 SonarQube issues fixed**, confirmed by SonarQube after the merge; 1 more waits for SonarQube's next analysis of main";
    expect(short.done[0]?.md).toBe(done);
    expect(discordText(short)).toContain(`- ${done}`);
    expect(voiceLines(short)[1]?.text).toBe("Done: 2 SonarQube issues fixed, confirmed by SonarQube after the merge; 1 more waits for SonarQube's next analysis of main.");
    expect(short.tiles.slice(0, 2)).toEqual([
      { value: '2', label: 'SonarQube issues fixed, confirmed by SonarQube after the merge' },
      { value: '3', label: 'pull requests merged' },
    ]);
    expect(renderEmail(facts, short, discordText(short)).html).toContain('SonarQube issues fixed, confirmed by SonarQube after the merge');
    const texts = facts.causes.map((cause) => cause.text);
    expect(texts).toContain('cron #5 was merged, but SonarQube still shows its issue open on main (S2, \u201cOpen one\u201d, line 3)');
    expect(texts).toContain('cron #6 was closed without merging');
    // The repo keeps its own lower case at the start of a line.
    expect(short.wentWrong.map((entry) => entry.md)).toContain('cron #5 was merged, but SonarQube still shows its issue open on main');
    const report = renderReport(facts);
    expect(report).toContain('- \u2705 [#4](https://github.com/o/cron/pull/4) `src/a.ts`: merged; 2 issues fixed, confirmed by SonarQube after the merge.');
    expect(report).toContain("`src/g.ts`: merged; 1 waiting for SonarQube's next analysis of main.");
  });

  it('gives files already fixed their own cause, not "could not prove", and never "the Scout can plan it again"', async () => {
    const facts = await confirmedFacts();
    const already = facts.causes.find((cause) => cause.kind === 'already_fixed');
    expect(already).toMatchObject({ text: "1 file was already fixed: SonarQube's analysis of main was older than the merge", files: ['src/d.ts'], outcome: 'nothing to fix' });
    expect(facts.causes.find((cause) => cause.kind === 'not_proven')?.files).toEqual(['src/e.ts']);
    const report = renderReport(facts);
    expect(report).toContain("d.ts was already fixed by cron #2, but SonarQube's analysis of main was older than that merge; nothing to fix.");
    expect(alreadyFixedText({ file: 'src/server/transactions/import/qif2json.ts', alreadyFixedBy: [{ repo: 'github.com/YashSoni998265/actual', number: 11, run: '2026-12-22', mergedAt: '2026-12-22T12:04:57Z' }] })).toBe(
      "qif2json.ts was already fixed by actual #11, but SonarQube's analysis of main was older than that merge",
    );
    const lines = report.split('\n').filter((line) => line.includes('already fixed'));
    for (const line of lines) expect(line).not.toContain('plan it again');
    expect(facts.refusedFiles).toBe(2);
  });

  it("lists only what is still open under Needs you, and the comic's best fix is a confirmed one", async () => {
    const facts = await confirmedFacts();
    const short = shortReport(facts);
    expect(facts.pullRequests).toBe(1);
    expect(short.needs[0]?.md).toBe('Review and merge 1 pull request');
    expect(short.ready.map((link) => link.number)).toEqual([8]);
    expect(short.look).toEqual([]);
    expect(facts.bestFix?.prNumber).toBe(4);
    expect(short.panels[2]).toMatchObject({ tag: '#4', text: '2 SonarQube issues fixed in `a.ts`, confirmed by SonarQube after the merge.' });
  });
});

describe('3. causes found after the night', () => {
  it('shows each one under What went wrong, marked "found the next morning", and takes its files out of their cause', async () => {
    const facts = await confirmedFacts();
    const later = facts.causes.find((cause) => cause.kind === 'found_later:0');
    expect(later).toMatchObject({ text: 'found the next morning: our own survey broke the test run, so 1 file was given up', files: ['src/f.ts'] });
    expect(later?.outcome).toBe('what happened: each stopped survey left a copy of the project');
    expect(facts.causes.filter((cause) => cause.kind !== 'found_later:0').flatMap((cause) => cause.files)).not.toContain('src/f.ts');
    // The biggest loss comes first, with a small letter after the colon.
    expect(facts.causes[0]?.kind).toBe('found_later:0');
    expect(shortReport(facts).wentWrong[0]?.md).toBe('Found the next morning: our own survey broke the test run, so 1 file was given up');
  });
});

describe('4. the Tirion runs that stopped early', () => {
  it('counts them, and how many had left a command running in the background', async () => {
    const facts = await confirmedFacts();
    expect(facts.causes.find((cause) => cause.kind === 'tirion_stopped')?.text).toBe('2 of 3 Tirion runs stopped early; 1 of them had left a command running in the background');
    expect(tirionStopText(22, 55, 20)).toBe('22 of 55 Tirion runs stopped early; 20 of them had left a command running in the background');
  });
});

describe('5. the longest quiet gap, and a survey part no test reaches', () => {
  it('rounds the longest quiet gap up: 5 min 59 s is 6 min', () => {
    expect(durationUpText(359_000)).toBe('6 min');
    expect(durationUpText(300_000)).toBe('5 min');
    expect(computeFacts(runDir).longestGapMs).toBe(359_000);
    expect(renderReport(computeFacts(runDir))).toContain('longest quiet gap 6 min');
  });

  it('never says a part that ended with "no tests reach it" was cut off, and never counts it as interrupted', () => {
    const history = new SurveyHistory(join(root, 'state', 'survey-history.jsonl'));
    const key = { repo: REPO, file: 'src/n.ts', startLine: 1, endLine: 40, commit: 'c1', blob: 'b1', run: '2026-12-19', fileLines: 80 };
    history.add({ ...key, event: 'started', at: '2026-12-19T17:40:00.000Z' });
    // A start with nothing after it: the part did not finish.
    expect(history.redoReason(REPO, 'src/n.ts', 'b1', { startLine: 1, endLine: 40 })).toEqual({ why: 'crash', run: '2026-12-19' });
    history.add({ ...key, startLine: 1, endLine: 80, event: 'no_tests', at: '2026-12-19T17:41:00.000Z', detail: 'no tests reach it' });
    expect(history.redoReason(REPO, 'src/n.ts', 'b1', { startLine: 1, endLine: 40 })).toBeUndefined();
    // The report's own count: a survey.redone after a survey.no_tests of the same file is no interrupted part.
    const dir = join(root, 'runs', 'survey-only');
    const say = logger(dir);
    say(0, 'night', 'night.started', 'night started', { night: true, timeZone: 'UTC' });
    say(10, 'breaker', 'survey.no_tests', 'survey: src/n.ts: no tests reach it', { fileId: 'o-survey-n', file: 'src/n.ts' });
    say(20, 'breaker', 'survey.redone', 'survey: measuring lines 1-40 of src/n.ts again: a crash cut it off earlier in this run', { fileId: 'o-survey-n', why: 'crash', run: 'survey-only' });
    say(30, 'breaker', 'survey.redone', 'survey: measuring lines 1-40 of src/m.ts again: it was paused for a gate earlier in this run', { fileId: 'o-survey-m', why: 'gate', run: 'survey-only' });
    const facts = computeFacts(dir);
    expect(facts.routine.find((entry) => entry.kind === 'survey_redone')?.text).toBe('the survey measured 1 interrupted part of 1 file again');
  });
});
