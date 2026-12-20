// The morning report's facts: every number from the run's own records (events.jsonl and the files they point to).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NightLog } from '../../src/log.ts';
import { approvalKeys, computeFacts } from '../../src/report/facts.ts';
import { describeMutant } from '../../src/tools/stryker.ts';
import { mutant } from '../helpers/mutants.ts';
import { WAITING, at, writeRun } from '../helpers/run-fixture.ts';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-facts-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('computeFacts', () => {
  it('computes the headline, each file, the cost and the times from events.jsonl', () => {
    const facts = computeFacts(writeRun(join(root, 'run-a')));
    expect(facts).toMatchObject({ run: 'run-a', kind: 'night', repos: ['github.com/o/cron'], crewCommit: 'abc1234', planted: 12, fixedIssues: 2, refusedFiles: 1 });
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
      handbacks: [{ task: 'A', count: 1, reason: 'a mutant still survives on line 3' }],
      writerRuns: 2,
      costUsd: 0.5,
      minutes: 36,
    });
    expect(facts.cost).toEqual({ tirionUsd: 0.5, savingsUsd: 0.3, writerRuns: 2, agentUsd: { prover: 0.003 }, agentCalls: { prover: 1 }, totalUsd: 0.503 });
    expect(facts.needsYouMinutes).toBe(10 + 2);

    // Logged gave_up while its mutant went to the inbox (Run 1's CronField.ts): it waits for a person.
    expect(waiting?.status).toBe('awaiting_approval');
    expect(waiting?.waiting).toHaveLength(1);
    expect(waiting?.waiting[0]).toMatchObject({ key: WAITING.key, description: describeMutant(WAITING) });
    expect(waiting?.waiting[0]?.noReason).toMatch(/^the Prover agent could not run for this file, so it gave no reason/);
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

  it('groups what went wrong: one line per repeated finding, with its first and last time', () => {
    const { problems } = computeFacts(writeRun(join(root, 'run-problems')));
    expect(problems).toContainEqual({
      text: "the Prover agent could not run, so the code's own reasons stood: no price for prover",
      count: 2,
      first: at(7, 16).toISOString(),
      last: at(7, 50).toISOString(),
    });
    expect(problems).toContainEqual(expect.objectContaining({ text: 'the Prover sent task A on src/a.ts back to the Writer 1 time: a mutant still survives on line 3', first: at(7, 41).toISOString() }));
    expect(problems).toContainEqual(expect.objectContaining({ text: 'src/fields/CronField.ts waits for a person: task A not proven: still not caught' }));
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
