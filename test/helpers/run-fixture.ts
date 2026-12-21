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

/** Tirion's stderr when the network was down (Run 2, 05:31 to 06:06) and in its short drop at 02:23. */
export const HOST_NOT_FOUND =
  "tirion: session sess_1\nerror: Couldn't start the turn \u00b7 the required MCP server sonarqube isn't ready \u00b7 your prompt is kept \u00b7 check it in /mcp: required MCP server(s) not ready: sonarqube: stale after failure: couldn't connect to https://api.sonarcloud.io/mcp \u00b7 host not found\n";
export const SENDING_REQUEST =
  "tirion: session sess_2\nerror: Couldn't start the turn \u00b7 the required MCP server sonarqube isn't ready \u00b7 required MCP server(s) not ready: sonarqube: stale after failure: Client error: error sending request for url (https://api.sonarcloud.io/mcp)\n";

/**
 * A night shaped like Run 2 (runs/2026-12-20-2245): a restart that redid nothing, two green pull requests, #3 whose gate
 * fails on a planted bug the fix left uncaught, a hand-back that ended in a pass, a short network drop at 02:23 and the
 * internet down from 05:31 to 06:06 (Tirion could not start: "host not found"; the Prover agent: "fetch failed"), which
 * lost two files the Prover then logged as "only allowed files changed", Prover answers cut off at max_tokens, planted
 * bugs waiting for a person, files Stryker failed on, refused with nothing to prove and stopped by the clock, a survey
 * file no test reaches said three times, and survey parts measured again. Returns `dir`.
 */
export function writeNetworkRun(dir: string): string {
  let now = new Date(2026, 11, 20, 22, 46);
  const log = new NightLog({ dir, now: () => now });
  const say = (hours: number, minutes: number, role: Role, type: string, message: string, data?: JsonObject): void => {
    now = new Date(2026, 11, hours < 12 ? 21 : 20, hours, minutes);
    log.say(role, message, { type, ...(data === undefined ? {} : { data }) });
  };
  const start = (hours: number, minutes: number, fileId: string, repo: string, file: string, issues: string[]): void => {
    say(hours, minutes, 'scout', 'scout.file', file, { fileId, repo: `github.com/o/${repo}`, file, issues });
    say(hours, minutes, 'night', 'file.started', `${file}: started`, { fileId, file });
  };
  const finish = (hours: number, minutes: number, fileId: string, file: string, status: string, reason = ''): void => {
    say(hours, minutes, 'night', 'file.finished', `${file}: ${status}${reason === '' ? '' : `: ${reason}`}`, { fileId, file, status });
  };
  const writer = (hours: number, minutes: number, fileId: string, task: string, label: string, stderr?: string): void => {
    say(hours, minutes, 'writer', 'writer.started', `task ${task} run ${label}`, { task, label });
    if (stderr !== undefined) {
      const folder = join(dir, 'files', fileId, `writer-${label}`);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'tirion-1.stderr.txt'), stderr);
      writeFileSync(join(folder, 'result.json'), JSON.stringify({ status: 'failed', exitCode: 1, attempts: [{ status: 'failed', exitCode: 1, stderrTail: stderr }] }));
    }
    const ok = stderr === undefined;
    say(hours, minutes, 'writer', 'writer.finished', `task ${task} run ${label}: Tirion ${ok ? 'finished (exit 0)' : 'failed (exit 1)'}`, {
      task,
      label,
      status: ok ? 'succeeded' : 'failed',
      exitCode: ok ? 0 : 1,
      costUsdMicros: ok ? 100_000 : null,
    });
  };
  const verdict = (hours: number, minutes: number, task: string, file: string, passed: boolean, reasons: string[] = []): void => {
    say(hours, minutes, 'prover', 'prover.verdict', `task ${task} on ${file}: ${passed ? 'PASSED' : 'FAILED'} (3 passed, ${passed ? '0' : '1'} failed, 0 skipped)`, { task, file, passed, reasons });
  };
  const agentDown = (hours: number, minutes: number, file: string, why: string): void => {
    say(hours, minutes, 'prover', 'prover.agent_unavailable', `the Prover agent (claude-sonnet-5-5) was not used for task A on ${file}: ${why}; the code's reasons stand`, { task: 'A', file });
  };
  const gate = (hours: number, minutes: number, fileId: string, file: string, prNumber: number, repo: string, state: string): void => {
    say(hours, minutes, 'gatekeeper', 'gatekeeper.pr', `pull request #${String(prNumber)}`, { fileId, file, prNumber, url: `https://github.com/o/${repo}/pull/${String(prNumber)}` });
    say(hours, minutes, 'gatekeeper', 'gatekeeper.gate', `pull request #${String(prNumber)}: ${state}`, { fileId, file, prNumber, sha: `${String(prNumber)}abcdef0123`, state, gate: state === 'passed' ? 'OK' : 'ERROR', issues: [] });
  };
  const MAX_TOKENS = 'The model returned no user-visible content during turn 4. The provider ended it with "max_tokens".';

  say(22, 46, 'night', 'night.started', 'night started (real night)', { night: true, commit: 'd6d8ea1' });
  say(22, 46, 'night', 'heartbeat', 'still working');
  say(22, 48, 'night', 'lock.taken_over', 'took over the lock of pid 1294, which is gone', { pid: 1294 });
  say(22, 48, 'night', 'night.picked_up', 'picked up again: next: preflight', { next: ['preflight'] });
  say(22, 49, 'scout', 'scout.repo', 'github.com/o/actual: 40 open issues', { repo: 'github.com/o/actual', project: 'o_actual', openIssues: 40 });
  say(22, 49, 'scout', 'scout.repo', 'github.com/o/hono: 10 open issues', { repo: 'github.com/o/hono', project: 'o_hono', openIssues: 10 });
  say(22, 55, 'breaker', 'survey.no_tests', 'survey: src/fs.legacy.ts: no tests reach it', { fileId: 'actual-survey-src-fs-legacy', file: 'src/fs.legacy.ts' });
  say(22, 56, 'breaker', 'survey.no_tests', 'survey: src/fs.legacy.ts: no tests reach it', { fileId: 'actual-survey-src-fs-legacy', file: 'src/fs.legacy.ts' });
  say(22, 57, 'breaker', 'survey.no_tests', 'survey: src/opfs.ts: no tests reach it', { fileId: 'actual-survey-src-opfs', file: 'src/opfs.ts' });
  say(22, 58, 'breaker', 'survey.redone', 'survey: redoing src/opfs.ts lines 1-40: a crash cut it off', { fileId: 'actual-survey-src-opfs' });
  say(22, 59, 'breaker', 'survey.redone', 'survey: redoing src/opfs.ts lines 41-80: a crash cut it off', { fileId: 'actual-survey-src-opfs' });

  // #3: its gate fails on a planted bug the fix left uncaught, after both hand-backs.
  start(23, 0, 'actual-ynab5', 'actual', 'src/server/importers/ynab5.ts', ['Y1', 'Y2']);
  writer(23, 1, 'actual-ynab5', 'B', 'b-1');
  gate(23, 5, 'actual-ynab5', 'src/server/importers/ynab5.ts', 3, 'actual', 'failed');
  say(23, 15, 'gatekeeper', 'gatekeeper.handback', 'pull request #3: the gate failed; handing 3 findings back to the Writer (hand-back 2)', {
    fileId: 'actual-ynab5',
    prNumber: 3,
    reasons: [
      'the check "SonarCloud Code Analysis" ended failure: Quality Gate failed',
      "SonarQube's quality gate: new_reliability_rating is 3 (fails when above 1)",
      'SonarQube issue AaKUju8QRcO1fDCArrM_ (external_stryker:surviving-mutant) on line 506 of packages/loot-core/src/server/importers/ynab5.ts: The tests miss a planted bug: changing `[latitude, longitude]` to `[]` (ArrayDeclaration) fails no test. Add a test that catches it.',
    ],
  });
  finish(23, 16, 'actual-ynab5', 'src/server/importers/ynab5.ts', 'gave_up', 'pull request #3: the gate still fails and the file has no hand-backs left');
  // Two green pull requests, one with a hand-back that ended in a pass.
  start(23, 20, 'actual-compiler', 'actual', 'src/server/aql/compiler.ts', ['C1']);
  writer(23, 21, 'actual-compiler', 'A', 'a-1');
  verdict(23, 22, 'A', 'src/server/aql/compiler.ts', false, ['the new tests need a revision: test 3 asserts nothing']);
  writer(23, 23, 'actual-compiler', 'A', 'a-2');
  verdict(23, 24, 'A', 'src/server/aql/compiler.ts', true);
  writer(23, 25, 'actual-compiler', 'B', 'b-1');
  verdict(23, 26, 'B', 'src/server/aql/compiler.ts', true);
  gate(23, 30, 'actual-compiler', 'src/server/aql/compiler.ts', 4, 'actual', 'passed');
  finish(23, 31, 'actual-compiler', 'src/server/aql/compiler.ts', 'pr_ready');
  start(23, 40, 'hono-base', 'hono', 'src/jsx/base.ts', ['H1', 'H2']);
  writer(23, 41, 'hono-base', 'B', 'b-1');
  verdict(23, 42, 'B', 'src/jsx/base.ts', true);
  gate(23, 50, 'hono-base', 'src/jsx/base.ts', 4, 'hono', 'passed');
  finish(23, 51, 'hono-base', 'src/jsx/base.ts', 'pr_ready');
  // Planted bugs the tests cannot catch: the Prover agent's answers were cut off at max_tokens.
  start(0, 0, 'actual-util', 'actual', 'src/shared/util.ts', ['U1']);
  writer(0, 1, 'actual-util', 'A', 'a-1');
  agentDown(0, 2, 'src/shared/util.ts', MAX_TOKENS);
  verdict(0, 2, 'A', 'src/shared/util.ts', false, ['every surviving mutant is killed by a new test: still not caught']);
  agentDown(0, 3, 'src/shared/util.ts', MAX_TOKENS);
  say(0, 4, 'night', 'approvals.queued', 'src/shared/util.ts: 2 mutants went to the inbox', { fileId: 'actual-util', file: 'src/shared/util.ts', keys: ['u1', 'u2'], requests: ['r1', 'r2'] });
  finish(0, 4, 'actual-util', 'src/shared/util.ts', 'gave_up', 'task A not proven: still not caught');
  start(0, 10, 'actual-fs', 'actual', 'src/platform/fs.ts', ['F1']);
  finish(0, 11, 'actual-fs', 'src/platform/fs.ts', 'gave_up', 'unexpected error: Stryker failed on src/platform/fs.ts:1-1 (exit 1) WARN VitestTestRunner Vitest failed to find test files related to mutated files.');
  start(0, 20, 'actual-main', 'actual', 'src/server/main.ts', ['M1']);
  finish(0, 21, 'actual-main', 'src/server/main.ts', 'refused', 'nothing to prove on line 53 (no mutants, outside every function)');
  // 02:23: a short network drop; the next try passed, but the file gave up for its own reason.
  start(2, 20, 'actual-prefs', 'actual', 'src/server/preferences/app.ts', ['P1']);
  writer(2, 23, 'actual-prefs', 'B', 'b-1', SENDING_REQUEST);
  verdict(2, 23, 'B', 'src/server/preferences/app.ts', false, ['only allowed files changed: task B changed nothing']);
  writer(2, 25, 'actual-prefs', 'B', 'b-2');
  verdict(2, 26, 'B', 'src/server/preferences/app.ts', true);
  finish(2, 28, 'actual-prefs', 'src/server/preferences/app.ts', 'gave_up', "task B not proven: the fix changed none of the issues' lines");
  // 05:31 to 06:06: the internet is down.
  start(5, 30, 'hono-render', 'hono', 'src/jsx/dom/render.ts', ['R1']);
  agentDown(5, 31, 'src/jsx/dom/render.ts', 'fetch failed');
  say(5, 44, 'night', 'pause.unreadable', 'pause switch: GitHub could not be read (gh api graphql failed: check your internet connection or https://githubstatus.com)');
  writer(5, 45, 'hono-render', 'B', 'b-1', HOST_NOT_FOUND);
  agentDown(5, 45, 'src/jsx/dom/render.ts', 'fetch failed');
  writer(5, 45, 'hono-render', 'B', 'b-2', HOST_NOT_FOUND);
  writer(5, 46, 'hono-render', 'B', 'b-3', HOST_NOT_FOUND);
  verdict(5, 46, 'B', 'src/jsx/dom/render.ts', false, ['only allowed files changed: task B changed nothing']);
  finish(5, 46, 'hono-render', 'src/jsx/dom/render.ts', 'gave_up', 'task B not proven: only allowed files changed: task B changed nothing');
  start(5, 57, 'actual-base', 'actual', 'src/server/budget/base.ts', ['B1']);
  writer(5, 58, 'actual-base', 'B', 'b-1', HOST_NOT_FOUND);
  agentDown(6, 2, 'src/server/budget/base.ts', 'fetch failed');
  writer(6, 6, 'actual-base', 'B', 'b-2', HOST_NOT_FOUND);
  verdict(6, 6, 'B', 'src/server/budget/base.ts', false, ['only allowed files changed: task B changed nothing']);
  finish(6, 6, 'actual-base', 'src/server/budget/base.ts', 'gave_up', 'task B not proven: only allowed files changed: task B changed nothing');
  // The network is back; the clock stops the last file.
  start(6, 30, 'hono-utils', 'hono', 'src/jsx/utils.ts', ['J1']);
  writer(6, 31, 'hono-utils', 'A', 'a-1');
  say(6, 32, 'prover', 'budget.charge', 'budget: charged', { provider: 'prover-claude-sonnet-5-5', usdMicros: 3_000 });
  finish(7, 5, 'hono-utils', 'src/jsx/utils.ts', 'stopped', 'time is up: the night ended at 06:55');
  say(7, 5, 'night', 'night.redone', 'finished steps redone: 0', { count: 0, stages: [] });
  say(7, 5, 'night', 'night.finished', 'night finished');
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
