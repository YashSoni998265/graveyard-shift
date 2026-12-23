// The four lines Run 3's report (runs/2026-12-22, sent at 06:59) got wrong, read again from Run 3's own records: the
// events of #14 and #15, the two files the clock stopped, the drops at 01:17 and 06:35 and the Reporter's own call
// (test/fixtures/run3/events.jsonl, copied line for line), and #14's real gate (gate-1.json: gate OK, 2 open issues).
// Every time is read in the run's own zone (IST), so these pass the same with TZ=UTC as with TZ=Asia/Kolkata.
import { describe, expect, it } from 'vitest';
import { type RunFacts, checkKey, computeFacts, fileCause, isReady } from '../../src/report/facts.ts';
import { renderReport } from '../../src/report/render.ts';
import { discordText, factsOnlyWords, linkTexts, markdownTop, shortReport, spoken } from '../../src/report/short.ts';
import { wrongPartWay } from '../../src/roles/reporter.ts';
import { hhmmIn } from '../../src/report/when.ts';

const RUN3 = 'test/fixtures/run3';
const CHECK = 'Tests, mutants and SonarQube Cloud';
/** The check's own error annotation on GitHub (check run 157254587690 on 32156d1). */
const WHY = 'Stryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step.';
const WHYS = new Map([[checkKey('https://github.com/YashSoni998265/actual/pull/15', '32156d1453a67a4a4b611dde18d6d4a453577df7', CHECK), WHY]]);

function facts(): RunFacts {
  // 10:40 IST.
  return computeFacts(RUN3, { checkWhys: WHYS, writtenAt: '2026-12-22T05:10:00.000Z' });
}

/** `HH:MM` of an instant in India, where Run 3's clock was. */
function ist(iso: string | undefined): string {
  return hhmmIn(new Date(iso ?? ''), 'Asia/Kolkata');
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
    expect(ist(fifteen.gate?.at)).toBe('06:51');
    const report = renderReport(all);
    expect(report).not.toContain('gate not read');
    expect(report).toContain(`Newest reading (watch mode at 06:51, at \`32156d1\`): CI checks failed: the check \u201c${CHECK}\u201d failed: \u201c${WHY.replace(/\.$/, '')}\u201d; SonarQube quality gate: Passed; 0 open issues`);
  });

  it('2. "Passed on 13 of 14" — keeps the quality gate and the CI checks apart, and names the failed check in its own words', () => {
    const all = facts();
    expect(all).toMatchObject({ openedPullRequests: 2, gatesPassed: 2, gatesFailed: [], needsLook: [14, 15] });
    const text = discordText(shortReport(all));
    expect(text).toContain("- SonarQube's quality gate passed on both pull requests\n");
    expect(text).toContain(`- [actual #15](<https://github.com/YashSoni998265/actual/pull/15>): the check \u201c${CHECK}\u201d failed: \u201c${WHY.replace(/\.$/, '')}\u201d\n`);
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
      '[actual #14](https://github.com/YashSoni998265/actual/pull/14): a fix for 1 issue, but SonarQube found 2 new ones in it (S2310, \u201cRemove this assignment of "i"\u201d, lines 55 and 56)',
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
    // In the headline too, and the Reporter's own words may never count a file that never started.
    expect(factsOnlyWords(all).headline).toMatch(/; time ran out at 06:55 with 1 file part-way and 1 not started\.$/);
    expect(wrongPartWay({ headline: 'Good morning: time ran out at 06:55 with 2 files part-way.' }, all)).toEqual(['2 part-way (1 started)']);
    expect(wrongPartWay({ headline: 'Hi', wentWrong: 'the clock stopped 2 files part-way' }, all)).toEqual(['2 part-way (1 started)']);
    expect(wrongPartWay({ headline: 'Time ran out at 06:55 with 1 file part-way and 1 not started.' }, all)).toEqual([]);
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

  it('reads the night in its own zone, IST, whatever zone the machine is in', () => {
    const all = facts();
    // The night recorded no zone; its end on its own clock ("the night ends at 06:55", 01:25 UTC) says +05:30.
    expect(all).toMatchObject({ timeZone: 'Asia/Kolkata', zone: 'IST', runWord: 'night' });
    expect(all.hours.map((hour) => hour.hour)).toEqual(['00:00', '01:00', '02:00', '03:00', '04:00', '05:00', '06:00']);
    const text = discordText(shortReport(all));
    expect(text).toContain('-# Tue 22 Dec 2026 \u00b7 00:12\u201306:59 IST \u00b7 cron-parser, actual and hono\n');
    expect(text).toContain('\ud83c\udf19 **00:12** ');
    expect(text).toContain('\u2615 **06:59** ');
  });

  it('gives each network drop its own count: 15 reads at 04:19, 1 at 01:17, and #15 at 06:35', () => {
    const all = facts();
    const network = all.network;
    // The longest drop, at 04:19: watch mode's 15 reads of a pull request ("check your internet connection").
    expect(ist(network?.from)).toBe('04:19');
    expect(network).toMatchObject({ writerRuns: 0, agentErrors: 0, others: ['watch mode could not read a pull request 15 times'], gaveUp: [] });
    // The shorter drops, each with its own count: 01:17 (watch mode's read, the full line) and 06:35 (the Gatekeeper's,
    // cut short in the log).
    expect(network?.blips.map((blip) => ({ at: ist(blip.at), error: blip.error, others: blip.others, gaveUp: blip.gaveUp }))).toEqual([
      { at: '01:17', error: 'read tcp', others: ['watch mode could not read a pull request once'], gaveUp: [] },
      { at: '06:35', error: 'read tcp', others: [], gaveUp: ['actual #15 (src/server/spreadsheet/globals.ts)'] },
    ]);
    const cause = all.causes.find((item) => item.kind === 'network');
    expect(ist(cause?.first)).toBe('04:19');
    expect(cause?.text).toBe(
      'the network dropped (and briefly at 01:17, \u201cread tcp\u201d, when watch mode could not read a pull request once; at 06:35, \u201cread tcp\u201d, when the crew gave up on actual #15 instead of waiting for it): watch mode could not read a pull request 15 times',
    );
    expect(cause?.text).not.toContain('16 times');
    expect(cause?.cost).toBe("actual #15's wait for its checks");
    // The line beside 04:19 says 04:19's own number, in the full report and in the short version.
    expect(renderReport(all)).toContain('- **04:19** The network dropped (and briefly at 01:17');
    const panel = shortReport(all).panels[1];
    expect(panel?.tag).toBe('04:19');
    expect(panel?.text).not.toMatch(/16|times/);
  });

  it("says each pull request watch mode could not read once, apart from another repo's with the same number", () => {
    const report = renderReport(facts());
    // hono #5 and actual #5 are two pull requests, each read once at 04:19, never "#5 2 times".
    expect(report).toContain('04:19 Watch mode could not read pull request #5 on src/jsx/dom/render.ts once;');
    expect(report).toContain('04:19 Watch mode could not read pull request #5 on src/server/budget/actions.ts once;');
    expect(report).not.toMatch(/pull request #\d+ 2 times/);
    // actual #8 could not be read at 01:17 and again at 04:19: one pull request, twice.
    expect(report).toContain('01:17\u201304:19 Watch mode could not read pull request #8 on src/server/models.ts 2 times;');
  });

  it('reads links, pull requests and part-way counts in one pass, however long or odd the text (SonarQube S8786)', () => {
    expect(linkTexts('[#14](https://github.com/o/actual/pull/14) and [#15](<https://x/15>) stay [as] (they are)')).toBe('#14 and #15 stay [as] (they are)');
    expect(spoken('[#14](https://github.com/o/actual/pull/14) took about 2 h 30 min')).toBe('number 14 took about 2 hours 30 minutes');
    expect(wrongPartWay({ headline: 'with 1234 files part-way' }, facts())).toEqual(['1234 part-way (1 started)']);
    // Text built to make a backtracking pattern slow: each still reads it in well under a second.
    const hostile = ['['.repeat(50_000), '[a]('.repeat(20_000), 'a'.repeat(50_000), '1'.repeat(50_000)];
    const started = Date.now();
    for (const text of hostile) {
      linkTexts(text);
      wrongPartWay({ headline: text }, { files: [] });
      markdownTop({ ...shortReport(facts()), needs: [{ md: `Fix or close ${text} #14`, say: '' }] }, 'T');
    }
    expect(Date.now() - started).toBeLessThan(1000);
    const top = markdownTop(shortReport(facts()), 'T').join('\n');
    expect(top).toContain('- Fix or close actual [#14](https://github.com/YashSoni998265/actual/pull/14) \u00b7 re-run or close actual [#15](https://github.com/YashSoni998265/actual/pull/15)');
  });

  it('says at the bottom when the report was written again, and when it was first sent', () => {
    const text = discordText(shortReport(facts()));
    expect(text.trimEnd().split('\n').at(-1)).toBe("-# Written again at 10:40 from the night's records; first sent at 06:59.");
    expect(discordText(shortReport(computeFacts(RUN3)))).not.toContain('Written again');
  });
});
