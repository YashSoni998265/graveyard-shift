// The four lines Run 3's report (runs/2026-12-22, sent at 06:59) got wrong, read again from Run 3's own records: the
// events of #14 and #15, the two files the clock stopped, the drops at 01:17 and 06:35 and the Reporter's own call
// (test/fixtures/run3/events.jsonl, copied line for line), and #14's real gate (gate-1.json: gate OK, 2 open issues).
import { describe, expect, it } from 'vitest';
import { type RunFacts, checkKey, computeFacts, fileCause, isReady } from '../../src/report/facts.ts';
import { renderReport } from '../../src/report/render.ts';
import { discordText, shortReport } from '../../src/report/short.ts';

const RUN3 = 'test/fixtures/run3';
const CHECK = 'Tests, mutants and SonarQube Cloud';
/** The check's own error annotation on GitHub (check run 157254587690 on 32156d1). */
const WHY = 'Stryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step.';
const WHYS = new Map([[checkKey('https://github.com/YashSoni998265/actual/pull/15', '32156d1453a67a4a4b611dde18d6d4a453577df7', CHECK), WHY]]);

function facts(): RunFacts {
  return computeFacts(RUN3, { checkWhys: WHYS, writtenAt: new Date(2026, 11, 22, 10, 40).toISOString() });
}

function pr(all: RunFacts, number: number): RunFacts['files'][number] {
  const file = all.files.find((item) => item.prNumber === number);
  if (file === undefined) throw new Error(`no #${String(number)}`);
  return file;
}

describe("Run 3's four wrong lines", () => {
  it('1. "#15: gate not read" — takes the newest reading, by watch mode at 06:51: gate OK, 0 open issues, a check failed', () => {
    const all = facts();
    const fifteen = pr(all, 15);
    expect(fifteen.gate).toMatchObject({ by: 'watch', gate: 'OK', issues: 0, checks: 'failed', failedChecks: [{ name: CHECK, why: WHY }], sha: '32156d1453a67a4a4b611dde18d6d4a453577df7' });
    expect(new Date(fifteen.gate?.at ?? '').getHours()).toBe(6);
    expect(new Date(fifteen.gate?.at ?? '').getMinutes()).toBe(51);
    const report = renderReport(all);
    expect(report).not.toContain('gate not read');
    expect(report).toContain(`Newest reading (watch mode at 06:51, at \`32156d1\`): CI checks failed: the check \u201c${CHECK}\u201d failed: \u201c${WHY.replace(/\.$/, '')}\u201d; SonarQube quality gate: Passed; 0 open issues`);
  });

  it('2. "Passed on 13 of 14" — keeps the quality gate and the CI checks apart, and names the failed check in its own words', () => {
    const all = facts();
    expect(all).toMatchObject({ openedPullRequests: 2, gatesPassed: 2, gatesFailed: [], needsLook: [14, 15] });
    const text = discordText(shortReport(all));
    expect(text).toContain("- SonarQube's quality gate passed on both pull requests\n");
    expect(text).toContain(`- [#15](<https://github.com/YashSoni998265/actual/pull/15>): the check \u201c${CHECK}\u201d failed: \u201c${WHY.replace(/\.$/, '')}\u201d\n`);
    expect(fileCause(pr(all, 15))).toBe('check_failed');
  });

  it("3. reads #14's real gate (gate OK, 2 open issues) as not ready: never ready, never the best fix", () => {
    const all = facts();
    const fourteen = pr(all, 14);
    // The Gatekeeper's own reading, and watch mode's after it, said PASSED: the gate was OK, with 2 open issues.
    expect(fourteen.status).toBe('pr_ready');
    expect(fourteen.gate).toMatchObject({ gate: 'OK', checks: 'passed', issues: 2 });
    expect(fourteen.gate?.issueList).toEqual([
      { rule: 'typescript:S2310', line: 55, message: 'Remove this assignment of "i".' },
      { rule: 'typescript:S2310', line: 56, message: 'Remove this assignment of "i".' },
    ]);
    expect(isReady(fourteen)).toBe(false);
    expect(fourteen.ready).toBe(false);
    expect(fileCause(fourteen)).toBe('new_issues');
    expect(all.readyPullRequests).toBe(0);
    expect(all.bestFix).toBeUndefined();
    const short = shortReport(all);
    expect(short.wentWrong[0]?.md).toBe(
      '[#14](https://github.com/YashSoni998265/actual/pull/14) fixed 1 issue, but SonarQube found 2 new ones in the fix (S2310, \u201cRemove this assignment of "i"\u201d, lines 55 and 56)',
    );
    expect(short.needs.map((item) => item.md)).toEqual(['Fix or close actual #14 \u00b7 re-run or close actual #15']);
    expect(short.ready).toEqual([]);
    expect(short.look.map((link) => `#${String(link.number)} ${link.note ?? ''}`)).toEqual(['#14 2 new SonarQube issues', '#15 a CI check failed']);
    expect(short.panels[2]?.text).toBe('No pull request is ready to merge this night, so no best fix.');
  });

  it('4. "10 files part-way" — part-way means started: schema-diff.ts got its tests proven, ofx2json.ts never started', () => {
    const all = facts();
    const clock = all.causes.find((cause) => cause.kind === 'clock');
    expect(clock?.text).toBe('time ran out at 06:55 with 1 file part-way and 1 not started');
    const report = renderReport(all);
    expect(report).toContain('Stopped part-way: src/server/migrate/schema-diff.ts (its tests were proven; time is up: the night ended at 06:55)');
    expect(report).toContain('Not started: src/server/transactions/import/ofx2json.ts (time is up: the night ended at 06:55)');
    expect(report).not.toMatch(/\d+ files part-way(?! and)/);
  });
});

describe("Run 3's other numbers", () => {
  it("counts the Reporter's own call ($0.27) in the cost and in its hour", () => {
    const all = facts();
    expect(all.cost.agentUsd.reporter).toBe(0.2706);
    expect(all.cost.agentCalls.reporter).toBe(1);
    expect(all.hours.find((hour) => hour.hour === '06:00')?.agentCalls.reporter).toBe(1);
  });

  it('rounds the estimate to 5 minutes and says it in hours and minutes', () => {
    const all = facts();
    // 2 pull requests to look at, 10 minutes each.
    expect(all).toMatchObject({ needsYouMinutes: 20, needsYouTime: '20 min' });
    expect(discordText(shortReport(all))).toContain('### \ud83d\ude4b Needs you \u00b7 about 20 min\n');
  });

  it('says the network dropped at 01:17 and 06:35, from the full line and from the one the log cut short', () => {
    const all = facts();
    expect(all.network?.blips.map((blip) => blip.error)).toEqual(['read tcp']);
    expect(all.network?.gaveUp).toEqual(['#15 (src/server/spreadsheet/globals.ts)']);
    const network = all.causes.find((cause) => cause.kind === 'network');
    // 01:17 (watch mode's read, the full line) and 06:35 (the Gatekeeper's, cut short in the log).
    expect(new Date(network?.first ?? '').getHours()).toBe(1);
    expect(new Date(network?.first ?? '').getMinutes()).toBe(17);
    expect(network?.text).toBe(
      'the network dropped (and briefly at 06:35, \u201cread tcp\u201d): watch mode could not read a pull request once and the crew gave up on #15 (src/server/spreadsheet/globals.ts) instead of waiting for it',
    );
    expect(network?.cost).toBe("#15's wait for its checks");
  });

  it('says at the bottom when the report was written again, and when it was first sent', () => {
    const text = discordText(shortReport(facts()));
    expect(text.trimEnd().split('\n').at(-1)).toBe("-# Written again at 10:40 from the night's records; first sent at 06:59.");
    expect(discordText(shortReport(computeFacts(RUN3)))).not.toContain('Written again');
  });
});
