// A small finished run folder for the morning report's tests, written through the real NightLog with a fixed clock:
// one file fixed in a green pull request, one whose mutants went to the approval inbox (logged "gave_up" the way Run 1
// logged CronField.ts), an hour with nothing in it, and a survey map.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type JsonObject, NightLog, type Role } from '../../src/log.ts';
import type { Mutant } from '../../src/tools/stryker.ts';
import { mutant } from './mutants.ts';

/** Local time on the night of 19 Dec 2026. */
export function at(hours: number, minutes: number): Date {
  return new Date(2026, 11, 19, hours, minutes);
}

export const WAITING: Mutant = mutant({
  line: 95,
  status: 'Survived',
  mutator: 'ObjectLiteral',
  file: 'src/fields/CronField.ts',
  functionName: 'CronField.constructor',
  original: "{ rawValue: '' }",
  replacement: '{}',
});

/**
 * A run with one of every other problem the report knows (a reaper, an unreadable repo and pause switch, the survey's
 * cut-offs, redos, failures and files no test reaches, an unreadable and a pending gate) and files that gave up, were
 * refused, stopped or never finished. Returns `dir`.
 */
export function writeProblemRun(dir: string): string {
  let minute = 0;
  const log = new NightLog({ dir, now: () => new Date(2026, 11, 19, 22, minute) });
  const say = (type: string, message: string, data?: JsonObject): void => {
    minute += 1;
    log.say('night', message, { type, ...(data === undefined ? {} : { data }) });
  };
  say('night.started', 'night started', { night: true });
  say('reaper.killed', 'killed 1 leftover process: 9 (node)');
  say('scout.repo_failed', 'the Scout could not read github.com/o/gone', { repo: 'github.com/o/gone', error: 'not found' });
  say('scout.reasons_failed', 'github.com/o/p: no reason lines (boom)');
  say('pause.unreadable', 'the pause switch could not be read');
  say('pause.unreadable', 'the pause switch could not be read');
  say('survey.cut_off', 'survey: src/big.ts lines 1-90 stopped after 5 min', { fileId: 'o-survey-big' });
  say('survey.file', 'survey: src/big.ts: done', { fileId: 'o-survey-big', status: 'done' });
  say('survey.redone', 'survey: redoing src/x.ts: a crash cut it off', { fileId: 'o-survey-x' });
  say('survey.no_tests', 'survey: src/n1.ts: no test reaches it', { fileId: 'o-survey-n1', file: 'src/n1.ts' });
  say('survey.no_tests', 'survey: src/n2.ts: no test reaches it', { fileId: 'o-survey-n2', file: 'src/n2.ts' });
  say('survey.error', 'survey: could not run while waiting for CI (boom)');
  say('survey.file', 'survey: src/fs.ts: failed after 0 min', { fileId: 'o-survey-fs', status: 'failed' });
  say('scout.file', '#1 src/p.ts', { fileId: 'p', repo: 'github.com/o/p', file: 'src/p.ts', issues: ['P1', 'P2'] });
  say('file.started', 'src/p.ts: started', { fileId: 'p', file: 'src/p.ts' });
  say('file.issue_not_fixed', 'src/p.ts: P2 is not fixed', { key: 'P2', rule: 'typescript:S2', reason: 'unchanged' });
  say('gatekeeper.pr', 'pull request #7', { fileId: 'p', prNumber: 7, url: 'https://github.com/o/p/pull/7' });
  say('gatekeeper.gate', 'pull request #7: pending', { fileId: 'p', prNumber: 7, sha: 'abc1234', state: 'pending', gate: 'NONE', issues: [] });
  say('file.finished', 'src/p.ts: gate_pending', { fileId: 'p', file: 'src/p.ts', status: 'gate_pending' });
  say('watch.pr', '#7: unreadable', { fileId: 'p', prNumber: 7, state: 'unreadable' });
  say('watch.pr', '#7 at def5678: FAILED', { fileId: 'p', prNumber: 7, state: 'failed', headSha: 'def5678' });
  say('gatekeeper.gate', 'pull request #8: pending', { prNumber: 8, state: 'pending' });
  for (const [id, status] of [
    ['g', 'gave_up'],
    ['r', 'refused'],
    ['s', 'stopped'],
    ['u', 'unfinished'],
  ] as const) {
    say('file.started', `src/${id}.ts: started`, { fileId: id, file: `src/${id}.ts` });
    say('file.finished', `src/${id}.ts: ${status}: why ${id}`, { fileId: id, file: `src/${id}.ts`, status });
  }
  say('night.finished', 'night finished');
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({ files: [{ fileId: 'p', issues: [{ key: 'P1', rule: 'typescript:S1', message: 'Fix this.' }, { key: 'P2', rule: 'typescript:S2', message: 'And this.' }] }] }));
  return dir;
}

/** Writes the run into `dir` (created) and returns it. */
export function writeRun(dir: string): string {
  mkdirSync(join(dir, 'files', 'cron-field'), { recursive: true });
  let now = at(7, 3);
  const log = new NightLog({ dir, now: () => now });
  const say = (time: Date, role: Role, message: string, type: string, data?: JsonObject): void => {
    now = time;
    log.say(role, message, { type, ...(data === undefined ? {} : { data }) });
  };
  say(at(7, 3), 'night', 'night started (real night: one pull request per proven file, never merged)', 'night.started', { night: true, commit: 'abc1234', end: at(10, 5).toISOString() });
  say(at(7, 4), 'scout', 'github.com/o/cron: 16 open issues', 'scout.repo', { repo: 'github.com/o/cron', project: 'o_cron', openIssues: 16 });
  say(at(7, 4), 'scout', '#1 src/a.ts', 'scout.file', { fileId: 'cron-a', repo: 'github.com/o/cron', file: 'src/a.ts', issues: ['I1', 'I2'] });
  say(at(7, 4), 'scout', '#2 src/fields/CronField.ts', 'scout.file', { fileId: 'cron-field', repo: 'github.com/o/cron', file: 'src/fields/CronField.ts', issues: ['I3'] });
  say(at(7, 5), 'night', 'src/a.ts: started (2 issues)', 'file.started', { fileId: 'cron-a', file: 'src/a.ts' });
  say(at(7, 5), 'breaker', 'mutants-1: 7 mutants', 'breaker.result', { file: 'src/a.ts', label: 'mutants-1', total: 7, caught: 6, notCaught: ['k1'] });
  say(at(7, 5), 'writer', 'task A run a-1', 'writer.started', { task: 'A', label: 'a-1', file: 'src/a.ts' });
  say(at(7, 15), 'writer', 'task A run a-1: finished', 'writer.finished', { task: 'A', label: 'a-1', costUsdMicros: 400_000, savingsUsdMicros: 250_000 });
  say(at(7, 16), 'prover', 'task A on src/a.ts: FAILED (3 passed, 1 failed, 0 skipped)', 'prover.verdict', { task: 'A', file: 'src/a.ts', passed: false, reasons: ['a mutant still survives on line 3'] });
  say(at(7, 16), 'prover', "the Prover agent was not used for task A on src/a.ts: no price for prover; the code's reasons stand", 'prover.agent_unavailable', { task: 'A', file: 'src/a.ts' });
  say(at(7, 17), 'writer', 'task A run a-2', 'writer.started', { task: 'A', label: 'a-2', file: 'src/a.ts' });
  say(at(7, 20), 'writer', 'task A run a-2: finished', 'writer.finished', { task: 'A', label: 'a-2', costUsdMicros: 100_000, savingsUsdMicros: 50_000 });
  say(at(7, 21), 'prover', 'task A on src/a.ts: PASSED (4 passed, 0 failed, 0 skipped)', 'prover.verdict', { task: 'A', file: 'src/a.ts', passed: true, reasons: [] });
  say(at(7, 21), 'night', 'src/a.ts: task A committed', 'file.committed', { fileId: 'cron-a', file: 'src/a.ts', task: 'A', commit: '26da161aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
  say(at(7, 22), 'writer', 'b-1: SonarQube search', 'writer.sonar_call', { label: 'b-1', tool: 'search_sonar_issues_in_projects' });
  say(at(7, 22), 'writer', 'b-1: SonarQube show_rule', 'writer.sonar_call', {
    label: 'b-1',
    tool: 'show_rule',
    // Only the start of the result is kept, so it is cut off mid-JSON.
    result: '{"key":"typescript:S7773","name":"Number static methods and properties should be preferred over global equivalents","severity":"MINOR","htmlDesc":"<p>This rule',
  });
  say(at(7, 23), 'breaker', 'mutants-b-1: 5 mutants', 'breaker.result', { file: 'src/a.ts', label: 'mutants-b-1', total: 5, caught: 5, notCaught: [] });
  say(at(7, 23), 'prover', 'task B on src/a.ts: PASSED (3 passed, 0 failed, 1 skipped)', 'prover.verdict', { task: 'B', file: 'src/a.ts', passed: true, reasons: [] });
  say(at(7, 23), 'night', 'src/a.ts: task B committed', 'file.committed', { fileId: 'cron-a', file: 'src/a.ts', task: 'B', commit: '88a2a4ebbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
  say(at(7, 24), 'gatekeeper', 'pull request #4', 'gatekeeper.pr', { fileId: 'cron-a', file: 'src/a.ts', prNumber: 4, url: 'https://github.com/o/cron/pull/4' });
  say(at(7, 40), 'gatekeeper', 'pull request #4 at 88a2a4e: PASSED', 'gatekeeper.gate', { fileId: 'cron-a', file: 'src/a.ts', prNumber: 4, sha: '88a2a4ebbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', state: 'passed', gate: 'OK', issues: [] });
  say(at(7, 40), 'prover', 'budget: charged', 'budget.charge', { provider: 'prover-claude-sonnet-5-5', usdMicros: 3_000 });
  say(at(7, 41), 'night', 'src/a.ts: pr_ready', 'file.finished', { fileId: 'cron-a', file: 'src/a.ts', status: 'pr_ready' });
  say(at(7, 42), 'night', 'src/fields/CronField.ts: started (1 issues)', 'file.started', { fileId: 'cron-field', file: 'src/fields/CronField.ts' });
  say(at(7, 50), 'prover', "the Prover agent was not used for task A on src/fields/CronField.ts: no price for prover; the code's reasons stand", 'prover.agent_unavailable', {
    task: 'A',
    file: 'src/fields/CronField.ts',
  });
  say(at(7, 51), 'night', 'src/fields/CronField.ts: 1 possibly harmless mutant(s) went to the morning approval inbox', 'approvals.queued', {
    fileId: 'cron-field',
    file: 'src/fields/CronField.ts',
    keys: [WAITING.key],
    requests: ['perm_req_1'],
  });
  say(at(7, 51), 'night', 'src/fields/CronField.ts: gave_up: task A not proven: still not caught', 'file.finished', { fileId: 'cron-field', file: 'src/fields/CronField.ts', status: 'gave_up' });
  // 08:00-09:00: nothing at all. Then watch mode reads the gate again.
  say(at(9, 10), 'watch', 'watch check 1', 'watch.check', { number: 1 });
  say(at(9, 10), 'watch', '#4 at 88a2a4e: PASSED', 'watch.pr', { fileId: 'cron-a', prNumber: 4, state: 'passed', headSha: '88a2a4ebbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
  say(at(10, 5), 'night', 'night finished', 'night.finished', { runId: 'run-1' });
  writeFileSync(join(dir, 'files', 'cron-field', 'mutants-1.json'), JSON.stringify({ mutants: [WAITING] }));
  // The start-fix decisions of src/a.ts: 6 of 7 planted bugs caught before the Writer's tests, all 7 after.
  mkdirSync(join(dir, 'files', 'cron-a'), { recursive: true });
  const before = Array.from({ length: 7 }, (_, index) => mutant({ line: index + 1, status: index === 0 ? 'Survived' : 'Killed' }));
  writeFileSync(join(dir, 'files', 'cron-a', 'startfix-mutants-1.json'), JSON.stringify({ inScope: before, approved: [] }));
  writeFileSync(join(dir, 'files', 'cron-a', 'startfix-after-task-a.json'), JSON.stringify({ inScope: before.map((item) => ({ ...item, verdict: 'caught' })), approved: [] }));
  // The Scout's plan: each issue's rule, line and message (the report shows these, never the issue keys).
  const issue = (key: string, rule: string, line: number, message: string): JsonObject => ({ key, rule, line, message });
  writeFileSync(
    join(dir, 'plan.json'),
    JSON.stringify({
      files: [
        { fileId: 'cron-a', issues: [issue('I1', 'typescript:S7773', 12, 'Prefer `Number.parseInt` over `parseInt`.'), issue('I2', 'typescript:S7773', 30, 'Prefer `Number.isNaN` over `isNaN`.')] },
        { fileId: 'cron-field', issues: [issue('I3', 'typescript:S7737', 95, 'Do not use an object literal as default for parameter `options`.')] },
      ],
    }),
  );
  writeFileSync(
    join(dir, 'survey.json'),
    JSON.stringify({
      files: [
        { fileId: 'o-survey-src-b', repo: 'github.com/o/cron', file: 'src/b.ts', status: 'done', total: 100, caught: 90, notCaught: 10, score: 90, weakest: [{ functionName: 'b', notCaught: 10, example: 'src/b.ts:3:1 b EqualityOperator: x >= 1 \u2192 x > 1' }] },
        { fileId: 'o-survey-src-c', repo: 'github.com/o/cron', file: 'src/c.ts', status: 'done', total: 50, caught: 10, notCaught: 40, score: 20, weakest: [{ functionName: 'c', notCaught: 40, example: 'src/c.ts:9:1 c BlockStatement: { \u2026 } \u2192 {}' }] },
        { fileId: 'o-survey-src-d', repo: 'github.com/o/cron', file: 'src/d.ts', status: 'failed', total: 0, caught: 0, notCaught: 0, score: null },
      ],
      notSurveyed: 7,
    }),
  );
  return dir;
}
