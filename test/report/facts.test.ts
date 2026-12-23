// The morning report's facts: every number from the run's own records (events.jsonl and the files they point to).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type JsonObject, NightLog } from '../../src/log.ts';
import { approvalKeys, computeFacts } from '../../src/report/facts.ts';
import { describeMutant } from '../../src/tools/stryker.ts';
import { mutant } from '../helpers/mutants.ts';
import { WAITING, at, writeProblemRun, writeRun } from '../helpers/run-fixture.ts';

let root: string;


beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-facts-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('computeFacts', () => {
  it("marks the cost when the agents ran on Claude Code: their amounts are Claude Code's estimates, counted the same way", () => {
    const dir = join(root, 'run-claude-code');
    writeRun(dir);
    const before = computeFacts(dir);
    expect(before.cost.agentsOn).toBeUndefined();
    const log = new NightLog({ dir, now: () => at(10, 4) });
    log.say('scout', 'budget: charged', { type: 'budget.charge', data: { provider: 'scout-claude-haiku-5-5', usdMicros: 12_300, via: 'claude_code' } });
    const after = computeFacts(dir);
    expect(after.cost.agentsOn).toBe('claude_code');
    expect(after.cost.agentCalls).toMatchObject({ prover: 1, scout: 1 });
    expect(after.cost.agentUsd).toMatchObject({ scout: 0.0123 });
  });

  it('computes the headline, each file, the cost and the times from events.jsonl', () => {
    const facts = computeFacts(writeRun(join(root, 'run-a')));
    expect(facts).toMatchObject({ run: 'run-a', kind: 'night', repos: ['github.com/o/cron'], crewCommit: 'abc1234', planted: 12, issuesInPullRequests: 2, refusedFiles: 1 });
    expect(facts.ranMs).toBe(at(10, 5).getTime() - at(7, 3).getTime());
    expect(facts.activeMs).toBe(facts.ranMs);
    expect(facts.longestGapMs).toBe(at(9, 10).getTime() - at(7, 51).getTime());

    const [fixed, waiting] = facts.files;
    expect(fixed).toMatchObject({
      fileId: 'cron-a',
      status: 'pr_ready',
      prNumber: 4,
      prUrl: 'https://github.com/o/cron/pull/4',
      afterFix: { caught: 5, total: 5 },
      checks: [
        { task: 'A', passed: 4, failed: 0, skipped: 0 },
        { task: 'B', passed: 3, failed: 0, skipped: 1 },
      ],
      commits: [
        { task: 'A', sha: '26da161aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
        { task: 'B', sha: '88a2a4ebbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
      ],
      gate: { state: 'passed', gate: 'OK', sha: '88a2a4ebbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', issues: 0 },
      handbacks: [{ task: 'A', count: 1, backs: [{ check: 'a mutant still survives on line 3', detail: '' }] }],
      writerRuns: 2,
      // The fixture keeps no Tirion transcript: its Writer runs do not say their provider.
      writerProviders: ['', ''],
      costUsd: 0.5,
      minutes: 36,
    });
    expect(facts.cost).toEqual({ tirionUsd: 0.5, savingsUsd: 0.3, writerRuns: 2, agentUsd: { prover: 0.003 }, agentCalls: { prover: 1 }, totalUsd: 0.503, tirionOn: { '': 2 } });
    // 10 + 2 minutes, rounded to 5: an estimate is never more exact than that.
    expect(facts.needsYouMinutes).toBe(10);
    expect(facts.needsYouTime).toBe('10 min');

    // Logged gave_up while its mutant went to the inbox (Run 1's CronField.ts): it waits for a person.
    expect(waiting?.status).toBe('awaiting_approval');
    expect(waiting?.waiting).toHaveLength(1);
    expect(waiting?.waiting[0]).toMatchObject({ key: WAITING.key, description: describeMutant(WAITING) });
    expect(waiting?.waiting[0]?.noReason).toMatch(/^the Prover agent gave no reason: its model has no price in the budget's price table/);
    expect(approvalKeys(join(root, 'run-a'))).toEqual([WAITING.key]);
  });

  it('shows the run hour by hour, with what Tirion, SonarQube and each Omega agent did, and an idle hour plainly', () => {
    const { hours } = computeFacts(writeRun(join(root, 'run-hours')));
    expect(hours.map((hour) => hour.hour)).toEqual(['07:00', '08:00', '09:00', '10:00']);
    expect(hours[0]).toEqual({
      hour: '07:00',
      tirionRuns: 2,
      tirionMinutes: 13,
      issuesRead: 3,
      rulesRead: 1,
      gatesRead: 1,
      gatesPassed: 1,
      agentCalls: { prover: 1 },
      mutantsPlanted: 12,
      watchChecks: 0,
      idle: false,
    });
    expect(hours[1]).toMatchObject({ hour: '08:00', idle: true, watchChecks: 0 });
    expect(hours[2]).toMatchObject({ hour: '09:00', gatesRead: 1, gatesPassed: 1, watchChecks: 1, idle: false });
  });

  it('groups what went wrong: one line per repeated finding, with its first and last time, what it cost and whether it is fixed', () => {
    const { problems } = computeFacts(writeRun(join(root, 'run-problems')));
    expect(problems).toContainEqual({
      kind: 'prover_agent',
      text: "the Prover agent could not run 2 times, because its model has no price in the budget's price table",
      cost: "the agent's reasons on those hand-backs",
      outcome: 'not fixed in this run',
      cause: 'prover_agent',
      routine: false,
      count: 2,
      first: at(7, 16).toISOString(),
      last: at(7, 50).toISOString(),
      details: [
        "07:16 the Prover agent was not used for task A on src/a.ts: no price for prover; the code's reasons stand",
        "07:50 the Prover agent was not used for task A on src/fields/CronField.ts: no price for prover; the code's reasons stand",
      ],
    });
    expect(problems).toContainEqual(
      expect.objectContaining({
        // A hand-back that ended in a pass is the crew working as designed.
        kind: 'handback_passed',
        routine: true,
        text: 'the Prover sent task A on src/a.ts back to the Writer once',
        // Each hand-back on a line of its own: its time, its check and why.
        lines: [expect.stringMatching(/^\d\d:\d\d \u201ca mutant still survives on line 3\u201d$/) as string],
        cost: '1 more Writer run ($0.10)',
        outcome: 'fixed: the last try passed',
        first: at(7, 17).toISOString(),
      }),
    );
    expect(problems).toContainEqual(
      expect.objectContaining({ kind: 'file', cause: 'waiting', text: 'the tests cannot catch 1 planted bug in src/fields/CronField.ts', outcome: 'not fixed: they wait for you (Needs you)' }),
    );
    // In the order they happened.
    expect(problems.map((problem) => problem.first)).toEqual([...problems.map((problem) => problem.first)].sort());
  });

  it('names the rules of the fixed issues, never their keys, and links the pull request on SonarQube', () => {
    const facts = computeFacts(writeRun(join(root, 'run-rules')));
    const [fixed] = facts.files;
    expect(fixed?.rules).toEqual([{ rule: 'typescript:S7773', name: 'Number static methods and properties should be preferred over global equivalents', count: 2 }]);
    expect(fixed?.issues).toEqual([
      { line: 12, message: 'Prefer `Number.parseInt` over `parseInt`.' },
      { line: 30, message: 'Prefer `Number.isNaN` over `isNaN`.' },
    ]);
    expect(fixed?.sonarUrl).toBe('https://sonarcloud.io/summary/new_code?id=o_cron&pullRequest=4');
    // A rule Tirion never read is named by its first issue's message.
    expect(facts.files[1]?.rules).toEqual([{ rule: 'typescript:S7737', name: 'Do not use an object literal as default for parameter `options`', count: 1 }]);
  });

  it('sums up the run: pull requests, gates, the tests before and after, what needs you, the hours all three worked', () => {
    const facts = computeFacts(writeRun(join(root, 'run-summary')));
    expect(facts).toMatchObject({
      runWord: 'run',
      pullRequests: 1,
      gatesPassed: 1,
      testsBefore: { caught: 6, total: 7 },
      testsAfter: { caught: 7, total: 7 },
      needsYouItems: 2,
      needsYouMinutes: 10,
      hoursAllWorked: 1,
      restarts: [],
    });
    expect(facts.zone).not.toBe('');
  });

  it("says when SonarQube's analysis of main was older than main, and what the Scout left out for it (Run 4)", () => {
    const dir = join(root, 'run-analysis-lag');
    let minute = 0;
    const log = new NightLog({ dir, now: () => new Date(2026, 11, 19, 23, minute) });
    const say = (type: string, message: string, data?: JsonObject): void => {
      minute += 1;
      log.say('scout', message, { type, ...(data === undefined ? {} : { data }) });
    };
    say('night.started', 'night started', { night: true });
    say('scout.analysis_lag', "github.com/o/actual: SonarQube's newest analysis of master is of a1a1a1a, older than its head b2b2b2b", {
      repo: 'github.com/o/actual',
      branch: 'master',
      analysedCommit: 'a1a1a1a',
      headCommit: 'b2b2b2b',
      changedFiles: 9,
      files: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
      issues: 4,
    });
    say('night.finished', 'night finished');
    expect(computeFacts(dir).problems).toContainEqual(
      expect.objectContaining({
        kind: 'analysis_lag',
        text: "SonarQube's newest analysis of o/actual's master was older than its head, so the Scout left out the files that changed since",
        cost: '4 issues in 3 files, which may be fixed already, this run',
        outcome: 'not fixed: the next run plans them from a newer analysis',
      }),
    );
  });

  it('tells a stop and its pick-up: when it stopped, the step it picked up from, what started over, and the time down', () => {
    const dir = join(root, 'run-restart');
    let now = new Date(2026, 11, 19, 23, 0);
    const log = new NightLog({ dir, now: () => now });
    const say = (hours: number, minutes: number, type: string, message: string, data?: JsonObject): void => {
      now = new Date(2026, 11, hours < 12 ? 20 : 19, hours, minutes);
      log.say('night', message, { type, ...(data === undefined ? {} : { data }) });
    };
    say(23, 0, 'night.started', 'night started', { night: true });
    say(23, 1, 'file.started', 'src/x.ts: started', { fileId: 'x', file: 'src/x.ts' });
    say(23, 2, 'writer.started', 'task A run a-1', { task: 'A', label: 'a-1', file: 'src/x.ts' });
    say(23, 10, 'heartbeat', 'still working');
    say(23, 20, 'lock.taken_over', 'took over the lock of pid 4, which is gone', { pid: 4 });
    say(23, 20, 'night.picked_up', 'picked up again: steps done: preflight, scout; next: files', { next: ['files'] });
    say(23, 20, 'file.stage_redone', 'redoing src/x.ts task-a', { fileId: 'x', file: 'src/x.ts', stage: 'task-a' });
    say(0, 40, 'night.redone', 'finished steps redone: 0', { count: 0, stages: [] });
    say(0, 40, 'night.finished', 'night finished');
    const facts = computeFacts(dir);
    expect(facts.runWord).toBe('night');
    expect(facts.restarts).toEqual([
      { stoppedAt: new Date(2026, 11, 19, 23, 10).toISOString(), pickedUpAt: new Date(2026, 11, 19, 23, 20).toISOString(), step: 3, steps: 5, stepName: 'the files', redoneStages: ['task A on src/x.ts'] },
    ]);
    expect(facts.downMs).toBe(10 * 60_000);
    expect(facts.problems).toContainEqual(
      expect.objectContaining({
        kind: 'restart',
        text: 'the run stopped (its last record at 23:10) and picked up again from step 3 of 5 (the files)',
        cost: '10 min down, and task A on src/x.ts started over',
        outcome: 'fixed: it carried on, and no finished step ran twice',
        details: ['23:20 took over the lock of pid 4, which is gone', '23:20 picked up again: steps done: preflight, scout; next: files', '23:20 redoing src/x.ts task-a'],
      }),
    );
  });

  it('says every other kind of problem in plain words, with what it cost and whether a later line fixed it', () => {
    const dir = writeProblemRun(join(root, 'run-every-problem'));
    const facts = computeFacts(dir);
    const byKind = (kind: string): Record<string, unknown>[] => facts.problems.filter((problem) => problem.kind === kind).map((problem) => ({ ...problem }));
    expect(byKind('reaper')).toEqual([expect.objectContaining({ text: 'the run killed processes an earlier run had left behind', outcome: 'fixed: they are gone' })]);
    expect(byKind('scout_repo')).toEqual([expect.objectContaining({ text: 'the Scout could not read github.com/o/gone', cost: 'every file of that repo this run' })]);
    expect(byKind('scout_reasons')).toEqual([expect.objectContaining({ text: 'the Scout agent could not write its reason lines, because of an error (its message is in the details)' })]);
    expect(byKind('pause')).toEqual([expect.objectContaining({ text: 'the pause switch could not be read 2 times', count: 2 })]);
    expect(byKind('survey_cut_off')).toEqual([expect.objectContaining({ text: 'the survey cut src/big.ts off part-way', outcome: 'fixed: it was measured in full later' })]);
    expect(byKind('survey_redone')).toEqual([expect.objectContaining({ text: 'the survey measured a part of src/x.ts again, because the earlier try was interrupted', routine: true })]);
    expect(byKind('survey_no_tests')).toEqual([expect.objectContaining({ text: 'no test reaches 2 survey files', cost: 'their places on the test-strength map' })]);
    expect(byKind('survey_error')).toEqual([expect.objectContaining({ text: 'the survey hit an error once' })]);
    expect(byKind('survey_failed')).toEqual([expect.objectContaining({ text: 'Stryker failed on the survey file src/fs.ts', cost: 'its score on the test-strength map' })]);
    expect(byKind('watch_unreadable')).toEqual([expect.objectContaining({ text: 'watch mode could not read pull request #7 once', outcome: 'fixed: it was read again later' })]);
    expect(byKind('gate_pending')).toEqual([
      expect.objectContaining({ text: 'the checks of pull request #7 had not finished within the wait', outcome: 'fixed: a later read found its gate failed' }),
      expect.objectContaining({ text: 'the checks of pull request #8 had not finished within the wait', outcome: 'not fixed: its gate is still unread' }),
    ]);
    expect(byKind('file').map((problem) => problem.text)).toEqual([
      'pull request p #7 on src/p.ts fails its SonarQube gate',
      'the crew gave up on src/g.ts',
      'the crew refused src/r.ts',
      'the file src/s.ts was stopped part-way',
      'the file src/u.ts never finished',
    ]);
    // An issue the fix changed nothing for is not counted among the fixed ones.
    const pending = facts.files.find((file) => file.file === 'src/p.ts');
    expect(pending).toMatchObject({ notFixed: 1, rules: [{ rule: 'typescript:S1', name: 'Fix this', count: 1 }], gate: { state: 'failed' } });
    expect(facts.gatesPassed).toBe(0);
    // Its gate failed at the last read: no fix to merge, and a person closes it or adds the test.
    expect(facts).toMatchObject({ issuesInPullRequests: 0, pullRequests: 0, openedPullRequests: 1, gatesFailed: [7], needsYouItems: 1, needsYouMinutes: 10 });
    // The other files the crew stopped on are no to-do for a person.
    expect(facts.causes.map((cause) => [cause.kind, cause.files.length])).toEqual(
      expect.arrayContaining([
        ['gate_failed', 1],
        ['gave_up', 1],
        ['refused', 1],
        ['stopped', 1],
        ['unfinished', 1],
      ]),
    );
    expect(facts.routine.map((item) => item.kind)).toEqual(['survey_redone', 'reaper']);
  });

  it('knows a test run that began by starting its thread over, and calls a daytime run a run', () => {
    const dir = join(root, 'run-started-over');
    let now = new Date(2026, 11, 20, 16, 24);
    const log = new NightLog({ dir, now: () => now });
    log.say('night', 'starting thread t again: it has no run to resume', { type: 'night.restarted', data: { threadId: 't' } });
    now = new Date(2026, 11, 20, 16, 25);
    log.say('scout', '--only src/x.ts', { type: 'scout.only' });
    log.say('night', 'night finished', { type: 'night.finished' });
    const facts = computeFacts(dir);
    expect(facts).toMatchObject({ kind: 'test_run', runWord: 'run' });
    expect(facts.restarts).toEqual([{ pickedUpAt: new Date(2026, 11, 20, 16, 24).toISOString(), steps: 5, redoneStages: [] }]);
    expect(facts.problems[0]).toMatchObject({ text: 'the run started over: an earlier start of it had left nothing to pick up', outcome: 'fixed: this start ran to the end' });
  });

  it('reads the test-strength map: the weakest spots, the score, and the bug of the night', () => {
    expect(computeFacts(writeRun(join(root, 'run-survey'))).survey).toEqual({
      filesMeasured: 2,
      mutants: 150,
      caught: 100,
      score: 66.7,
      failed: 1,
      notSurveyed: 7,
      weakest: [
        { repo: 'github.com/o/cron', file: 'src/c.ts', functionName: 'c', notCaught: 40, fileScore: 20, example: 'src/c.ts:9:1 c BlockStatement: { \u2026 } \u2192 {}' },
        { repo: 'github.com/o/cron', file: 'src/b.ts', functionName: 'b', notCaught: 10, fileScore: 90, example: 'src/b.ts:3:1 b EqualityOperator: x >= 1 \u2192 x > 1' },
      ],
      bugOfTheNight: { example: 'src/b.ts:3:1 b EqualityOperator: x >= 1 \u2192 x > 1', file: 'src/b.ts', fileScore: 90 },
    });
  });

  it("finds a weak spot's parts the way the survey names them, in an earlier run's folder, and keeps the line without them", () => {
    // Shaped like Run 2's survey.json: no fileId, the weakest spots, and parts measured by an earlier run.
    const runs = join(root, 'survey-runs');
    const runDir = writeRun(join(runs, '2026-12-20-2245'));
    const parts = join(runs, '2026-12-19', 'survey', 'cron-survey-src-b');
    mkdirSync(parts, { recursive: true });
    const statuses = ['Killed', 'Killed', 'Killed', 'Survived'];
    writeFileSync(join(parts, 'part-1-40.json'), JSON.stringify({ mutants: [...statuses.map((status, index) => mutant({ line: index + 1, status, file: 'src/b.ts', functionName: 'b' })), mutant({ line: 9, status: 'Survived', file: 'src/b.ts', functionName: 'other' })] }));
    const row = (file: string, score: number, functionName: string, notCaught: number, run: string): JsonObject => ({
      repo: 'github.com/o/cron',
      file,
      rank: 1,
      status: 'done',
      commit: 'c0ffee',
      fileLines: 40,
      measuredLines: 40,
      total: 100,
      caught: score,
      notCaught: 100 - score,
      invalid: 0,
      score,
      durationMs: 1000,
      runs: [run],
      measuredBy: [{ run, commit: 'c0ffee' }],
      weakest: [{ functionName, notCaught, lines: [3], example: `${file}:3:1 ${functionName} EqualityOperator: x >= 1 \u2192 x > 1` }],
    });
    writeFileSync(
      join(runDir, 'survey.json'),
      JSON.stringify({ files: [row('src/b.ts', 90, 'b', 10, '2026-12-19'), row('src/c.ts', 20, 'c', 40, '2026-12-20-2245')], notSurveyed: 0, tonight: { parts: 1, filesFinished: 1, durationMs: 1000 } }),
    );
    const facts = computeFacts(runDir);
    expect(facts.unknown).toBeUndefined();
    expect(facts.survey?.weakest).toEqual([
      expect.not.objectContaining({ score: expect.anything() as unknown }),
      expect.objectContaining({ file: 'src/b.ts', functionName: 'b', notCaught: 10, score: 75, fileScore: 90 }),
    ]);
    expect(facts.survey?.weakest[0]).toMatchObject({ file: 'src/c.ts', functionName: 'c', notCaught: 40, fileScore: 20 });
  });

  it('leaves out one part of the facts that cannot be worked out, says why, and keeps the rest', () => {
    const runDir = writeRun(join(root, 'run-bad-survey'));
    writeFileSync(join(runDir, 'survey.json'), '{ "files": [');
    const facts = computeFacts(runDir);
    expect(facts.survey).toBeUndefined();
    expect(facts.unknown).toEqual({ survey: expect.stringMatching(/JSON/) as unknown });
    expect(facts).toMatchObject({ issuesInPullRequests: 2, pullRequests: 1, planted: 12 });
    expect(facts.files).toHaveLength(2);
  });

  it("says who approved a mutant and why, from the inbox's decisions; approved mutants need nobody", () => {
    const dir = writeRun(join(root, 'run-decided'));
    const decisions = new Map([[WAITING.key, { key: WAITING.key, requestId: 'perm_req_1', status: 'approved' as const, requestReason: 'x', reviewer: 'Yash Soni', reason: 'equivalent: line 106 turns a missing rawValue into an empty string anyway', decidedAt: '2026-12-19T11:28:33.201Z' }]]);
    const facts = computeFacts(dir, { decisions });
    expect(facts.files[1]?.waiting[0]?.decision).toEqual({ status: 'approved', reviewer: 'Yash Soni', reason: 'equivalent: line 106 turns a missing rawValue into an empty string anyway', decidedAt: '2026-12-19T11:28:33.201Z' });
    expect(facts.needsYouMinutes).toBe(10);
  });

  it("counts what the start-fix gate approved, with the Prover's reason from the run that filed it", () => {
    const runs = join(root, 'runs');
    const approved = mutant({ line: 147, status: 'Survived', file: 'src/shared/months.ts', functionName: 'currentWeek', mutator: 'ConditionalExpression', original: 'global.IS_TESTING || Platform.isPlaywright', replacement: 'true' });
    // The earlier run filed it, with the Prover agent's words about line 147.
    const earlier = join(runs, '2026-12-19-1949');
    const log = new NightLog({ dir: earlier, now: () => at(19, 49) });
    log.say('night', 'src/shared/months.ts: started', { type: 'file.started', data: { fileId: 'months', file: 'src/shared/months.ts' } });
    log.say('prover', 'reasons', { type: 'prover.agent_reasons', data: { task: 'A', file: 'src/shared/months.ts', reasons: ['Lines 147 and 149 run only when IS_TESTING is false; never replace that global.', 'Line 12 is fine.'] } });
    log.say('night', 'queued', { type: 'approvals.queued', data: { fileId: 'months', file: 'src/shared/months.ts', keys: [approved.key], requests: ['r'] } });
    log.say('night', 'src/shared/months.ts: gave_up: task A not proven', { type: 'file.finished', data: { fileId: 'months', file: 'src/shared/months.ts', status: 'gave_up' } });
    mkdirSync(join(earlier, 'files', 'months'), { recursive: true });
    writeFileSync(join(earlier, 'files', 'months', 'mutants-2.json'), JSON.stringify({ mutants: [approved] }));
    // The later run counted it as approved (an old run: the key is only in its start-fix decision file).
    const later = join(runs, '2026-12-19-2129');
    const next = new NightLog({ dir: later, now: () => at(21, 29) });
    next.say('night', 'src/shared/months.ts: started', { type: 'file.started', data: { fileId: 'months', file: 'src/shared/months.ts' } });
    next.say('night', 'src/shared/months.ts: pr_ready', { type: 'file.finished', data: { fileId: 'months', file: 'src/shared/months.ts', status: 'pr_ready' } });
    mkdirSync(join(later, 'files', 'months'), { recursive: true });
    const caught = mutant({ line: 13, file: 'src/shared/months.ts' });
    writeFileSync(join(later, 'files', 'months', 'startfix-after-task-a.json'), JSON.stringify({ inScope: [caught, approved], approved: [approved] }));

    const [file] = computeFacts(later).files;
    expect(file?.afterTests).toEqual({ caught: 1, total: 2 });
    expect(file?.approved).toEqual([
      { key: approved.key, description: describeMutant(approved), proverWhy: 'Lines 147 and 149 run only when IS_TESTING is false; never replace that global. (the Prover agent in run 2026-12-19-1949, which filed it)' },
    ]);
    expect(approvalKeys(later)).toEqual([approved.key]);
  });

  it('refuses a folder with no events', () => {
    mkdirSync(join(root, 'empty'));
    expect(() => computeFacts(join(root, 'empty'))).toThrow(/has no events: is this a run folder\?/);
  });
});
