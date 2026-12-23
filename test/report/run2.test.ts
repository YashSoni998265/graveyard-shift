// The morning report of a night shaped like Run 2 (runs/2026-12-20-2245): true numbers, the network said as the
// network, one line per cause, the crew's routine counted apart, and "Needs you" holding only what needs a person.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunFacts, computeFacts, networkError } from '../../src/report/facts.ts';
import { type JsonObject, NightLog } from '../../src/log.ts';
import { VOICE_MAX_WORDS, factsOnlyComic, factsOnlyWords, renderDiscord, renderReport } from '../../src/report/render.ts';
import { shortReport, voiceScript } from '../../src/report/short.ts';
import { allowedFacts, numbersIn, unknownNumbers } from '../../src/roles/reporter.ts';
import { writeNetworkRun } from '../helpers/run-fixture.ts';

let root: string;
let facts: RunFacts;
let report: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-run2-'));
  facts = computeFacts(writeNetworkRun(join(root, 'net')));
  report = renderReport(facts);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The report without its <details> blocks. */
function visible(text: string): string {
  return text.replaceAll(/<details>[\s\S]*?<\/details>/g, '');
}

function section(title: string): string {
  const start = report.indexOf(title);
  const next = report.indexOf('\n## ', start + title.length);
  return report.slice(start, next < 0 ? undefined : next);
}

describe('the network', () => {
  it('knows a network error in a tool or an agent message, and nothing else', () => {
    expect(networkError("couldn't connect to https://api.sonarcloud.io/mcp \u00b7 host not found")).toBe('host not found');
    expect(networkError('Client error: error sending request for url (https://api.sonarcloud.io/mcp)')).toBe('error sending request');
    expect(networkError("the Prover agent was not used for task A on src/x.ts: fetch failed; the code's reasons stand")).toBe('fetch failed');
    expect(networkError('getaddrinfo ENOTFOUND api.anthropic.com')).toBe('getaddrinfo');
    expect(networkError('The provider ended it with "max_tokens".')).toBeUndefined();
    expect(networkError('only allowed files changed: task B changed nothing')).toBeUndefined();
  });

  it("reads the Writer runs' stderr and the agents' errors: when it dropped, for how long, and the files it lost", () => {
    const blip = new Date(2026, 11, 20, 2 + 24, 23).toISOString();
    expect(facts.network).toEqual({
      from: new Date(2026, 11, 21, 5, 31).toISOString(),
      to: new Date(2026, 11, 21, 6, 6).toISOString(),
      // Each drop counts its own: the Writer run at 02:23 is the short drop's, not the long one's.
      blips: [{ at: blip, to: blip, error: 'error sending request', writerRuns: 1, agentErrors: 0, others: [], gaveUp: [] }],
      writerRuns: 5,
      writerError: 'host not found',
      agentErrors: 3,
      agentError: 'fetch failed',
      others: ['the pause switch could not be read once'],
      lostFiles: ['src/jsx/dom/render.ts', 'src/server/budget/base.ts'],
      gaveUp: [],
      cameBack: true,
    });
  });

  it('says it in one line, and never blames Tirion for the files it lost', () => {
    const wrong = visible(section('## \u26a0\ufe0f What went wrong'));
    expect(wrong).toContain("- **05:31\u201306:06** The network was down for 35 min: Tirion could not start 5 times and the Prover agent's calls failed 3 times\n");
    expect(wrong.match(/network/g)).toHaveLength(1);
    expect(report).toContain(
      '- **05:31\u201306:06** The network was down for 35 min (and briefly at 02:23, \u201cerror sending request\u201d, when Tirion could not start once): Tirion could not start 5 times (\u201chost not found\u201d) ' +
        "and the Prover agent's calls failed 3 times (\u201cfetch failed\u201d). Cost: 2 files: src/jsx/dom/render.ts, src/server/budget/base.ts; fixed: it came back.",
    );
    expect(visible(report)).not.toContain('only allowed files changed');
    // The file-by-file details say what the network did to each.
    expect(report).toContain('Task B on src/jsx/dom/render.ts: Tirion could not start 3 times (\u201chost not found\u201d), so the Prover\'s check \u201conly allowed files changed\u201d failed');
    expect(report).toContain('Lost to the network: src/server/budget/base.ts (Tirion could not start 2 times, \u201chost not found\u201d)');
    // The 02:23 drop cost a Writer run, not a hand-back that ended in a pass.
    expect(facts.routine.find((item) => item.kind === 'handback_passed')?.count).toBe(1);
    expect(factsOnlyWords(facts).headline).toMatch(/ The network was down for 35 min and cost 2 files\.$/);
  });
});

describe('true numbers', () => {
  it('counts every pull request and names the one whose gate failed', () => {
    expect(facts).toMatchObject({ pullRequests: 2, openedPullRequests: 3, readyPullRequests: 2, gatesPassed: 2, gatesFailed: [3], needsLook: [3], issuesInPullRequests: 3 });
    expect(shortReport(facts).done.map((item) => item.md)).toEqual([
      '**2 pull requests ready to merge**, for 3 SonarQube issues; SonarQube confirms a fix after the merge',
      "SonarQube's quality gate passed on 2 of 3 pull requests",
    ]);
    expect(report).toContain('- \u26a0\ufe0f [#3](https://github.com/o/actual/pull/3) `src/server/importers/ynab5.ts` (actual): a fix for 2 issues; its quality gate failed (Needs you).');
    expect(report).toContain('- Restarts: 22:46 stopped, 22:48 picked up again from step 1 of 5.');
  });

  it('names a failed gate under What went wrong and Needs a look, never as ready', () => {
    const message = renderDiscord(facts);
    expect(message.length).toBeLessThanOrEqual(2000);
    expect(message).toContain('- [actual #3](<https://github.com/o/actual/pull/3>) fails its SonarQube gate on a planted bug the fix left uncaught\n');
    const short = shortReport(facts);
    expect(short.ready.map((link) => `${link.repo} #${String(link.number)}`)).toEqual(['actual #4', 'hono #4']);
    expect(short.look).toEqual([{ repo: 'actual', number: 3, url: 'https://github.com/o/actual/pull/3', note: 'its quality gate failed' }]);
  });

  it('counts a survey file no test reaches once, however often the log says it', () => {
    const cause = facts.causes.find((item) => item.kind === 'survey_no_tests');
    expect(cause).toMatchObject({ text: 'no test reaches 2 survey files', count: 3 });
  });

  it("says each cause of the Prover agent's failures: answers cut off at max_tokens apart from the network's", () => {
    expect(facts.causes.find((item) => item.kind === 'prover_cut_off')).toMatchObject({ text: "the Prover agent's answer was cut off at max_tokens 2 times", count: 2 });
    expect(facts.causes.some((item) => item.kind === 'prover_agent')).toBe(false);
    expect(report).toContain('- Give the Prover agent a larger max_tokens: its answer was cut off 2 times.');
    // Why the waiting planted bugs carry no reason of the agent's.
    expect(facts.files.find((file) => file.file === 'src/shared/util.ts')?.waiting[0]?.noReason).toBe(
      'the Prover agent gave no reason: its answer was cut off at max_tokens; its check only says the tests still miss it',
    );
  });
});

describe('short', () => {
  it('says the 3 costliest causes on top, one line each, the rest every one in the details', () => {
    const lines = visible(section('## \u26a0\ufe0f What went wrong'))
      .split('\n')
      .filter((line) => line.startsWith('- '));
    expect(lines).toHaveLength(3);
    // A pull request that cannot merge costs the most: its work is done.
    expect(lines[0]).toMatch(/^- \[actual #3\]\(.+\) fails its SonarQube gate/);
    expect(lines[1]).toMatch(/^- \*\*05:31\u201306:06\*\* The network was down/);
    // The Tirion runs that stopped early (here, on the network) are a cause of their own.
    expect(section('## \u26a0\ufe0f What went wrong')).toContain('<sub>7 more causes in the details below.</sub>');
    expect(facts.causes.map((cause) => cause.kind)).toEqual([
      'gate_failed',
      'network',
      'waiting',
      'not_proven',
      'clock',
      'stryker_failed',
      'nothing_to_prove',
      'prover_cut_off',
      'tirion_stopped',
      'survey_no_tests',
    ]);
    expect(report).toContain('<details><summary>\u26a0\ufe0f What went wrong, file by file</summary>');
    expect(report).toContain('- **No test reaches 2 survey files**');
  });

  it('counts the crew working as designed apart, not as things that went wrong', () => {
    const routine = report.slice(report.indexOf('**\ud83d\udd01 Working as designed**'), report.indexOf('</details>', report.indexOf('Working as designed')));
    expect(routine.split('\n').filter((line) => line.startsWith('- '))).toEqual([
      '- 1 hand-back from the Prover ended in a pass (1 more Writer run, $0.10).',
      '- The restart at 22:46 redid nothing (2 min down, picked up from step 1 of 5).',
      // Its two parts measured again had ended with "no tests reach it": they were not interrupted.
    ]);
    const wrong = visible(section('## \u26a0\ufe0f What went wrong'));
    expect(wrong).not.toMatch(/measured .* again|picked up again|the last try passed/);
  });
});

describe('needs you', () => {
  it('lists only what needs a person, and says in one line what the crew does with the rest next run', () => {
    expect(visible(section('## \ud83d\ude4b Needs you')).split('\n').filter((line) => line.startsWith('- '))).toEqual([
      '- Review and merge 2 pull requests: actual [#4](https://github.com/o/actual/pull/4) \u00b7 hono [#4](https://github.com/o/hono/pull/4)',
      '- Add the test or close actual [#3](https://github.com/o/actual/pull/3)',
      '- Decide on 2 planted bugs in 1 file: `npm run approve`',
    ]);
    expect(report).toContain('## \ud83d\ude4b Needs you \u00b7 about 35 min\n');
    expect(report).toContain(
      '- Close [#3](https://github.com/o/actual/pull/3) (`src/server/importers/ynab5.ts`), or add the test: its SonarQube gate fails on a planted bug the fix left uncaught (line 506: `[latitude, longitude]` \u2192 `[]`).',
    );
    expect(report).toContain(
      'Not for you: of the 6 files left unfinished, the Scout can retry the 1 the clock stopped, the 2 lost to the network and the 2 it gave up on; the 1 with nothing to prove stays refused unless its code changes.',
    );
    // 2 pull requests (10 min each), 1 file of 2 planted bugs (2 min each), 1 failed gate (10 min): 34, rounded to 35.
    expect(facts).toMatchObject({ needsYouItems: 4, needsYouMinutes: 35, needsYouTime: '35 min', waitingMutants: 2, waitingFiles: 1 });
    // The clock's line is in the headline too (P16: part-way means started).
    expect(factsOnlyWords(facts).headline).toMatch(
      /^Good morning\. I opened 2 pull requests for 3 SonarQube issues; SonarQube confirms a fix after the merge, and 4 things need you, about 35 min; time ran out at 06:55 with 1 file part-way\./,
    );
  });

  it('says the same in the voice note, in the same order, with the numbers of the short version', () => {
    const script = voiceScript(shortReport(facts));
    expect(script.startsWith("Good morning, this is the Graveyard Shift's Reporter. Done: 2 pull requests ready to merge, for 3 SonarQube issues; SonarQube confirms a fix after the merge. ")).toBe(true);
    expect(script).toContain(' What went wrong: actual number 3 fails its SonarQube gate on a planted bug the fix left uncaught. The network was down for 35 minutes: ');
    expect(script).toContain(' Needs you, about 35 minutes: review and merge 2 pull requests; add the test or close actual number 3; decide on 2 planted bugs in 1 file.');
    expect(script.indexOf('Done:')).toBeLessThan(script.indexOf('What went wrong:'));
    expect(script.indexOf('What went wrong:')).toBeLessThan(script.indexOf('Needs you'));
    expect(script.split(' ').length).toBeLessThanOrEqual(VOICE_MAX_WORDS);
    const short = new Set(numbersIn(renderDiscord(facts)));
    for (const number of numbersIn(script)) expect(short).toContain(number);
  });
});

describe('the comic strip', () => {
  it('draws the night in 4 panels from the facts: the start, the network drop, the best green fix, the handover', () => {
    expect(factsOnlyComic(facts)).toEqual({
      start: 'I clocked in on actual and hono with 10 files on the list.',
      hardest: 'The network went dark for 35 min and took 2 files with it; I stared at the wall until it came back.',
      // No ready pull request's tests gained: the one for the most issues.
      bestFix: 'A fix for 2 SonarQube issues in `base.ts`, and it is ready to merge.',
      handover: '2 pull requests are ready. I never merge, so the button is yours; 4 things need you, about 35 min.',
    });
    expect(shortReport(facts).panels.map((panel) => panel.tag)).toEqual(['22:46', '05:31\u201306:06', 'hono #4', '07:05']);
    // Every number in the panels is one of the facts, like the Reporter's own panels must be.
    expect(unknownNumbers({ headline: 'x', comic: factsOnlyComic(facts) }, allowedFacts(facts, report))).toEqual([]);
  });
});

describe('Stryker', () => {
  /** A run whose files Stryker failed on: one Vitest names, one whose message the log cut short, one with neither. */
  function strykerRun(dir: string, withThird: boolean): RunFacts {
    let minute = 0;
    const log = new NightLog({ dir, now: () => new Date(2026, 11, 20, 23, minute) });
    const say = (type: string, message: string, data: JsonObject): void => {
      minute += 1;
      log.say('night', message, { type, data });
    };
    say('night.started', 'night started', { night: true });
    say('survey.no_tests', 'survey: src/opfs.ts: no tests reach it', { fileId: 'actual-survey-src-opfs', file: 'src/opfs.ts' });
    const files: [string, string, string][] = [
      ['actual-src-fs', 'src/fs.ts', 'unexpected error: Stryker failed on src/fs.ts:1-1 (exit 1) WARN VitestTestRunner Vitest failed to find test files related to mutated files.'],
      ['actual-src-opfs', 'src/opfs.ts', 'unexpected error: Stryker failed on src/opfs.ts:129-129,src/opfs.ts:401-401,src/opfs.ts:446-446,src/\u2026'],
      ...(withThird ? [['actual-src-odd', 'src/odd.ts', 'unexpected error: Stryker failed on src/odd.ts:1-1 (exit 1) out of memory'] as [string, string, string]] : []),
    ];
    for (const [fileId, file, reason] of files) {
      say('scout.file', file, { fileId, repo: 'github.com/o/actual', file, issues: ['I1'] });
      say('file.started', `${file}: started`, { fileId, file });
      say('file.finished', `${file}: gave_up: ${reason}`, { fileId, file, status: 'gave_up' });
    }
    return computeFacts(dir);
  }

  it("says no test reaches a file the survey's records say none reaches, even when its own message was cut short", () => {
    const all = strykerRun(join(root, 'stryker-all'), false);
    expect(all.causes.find((cause) => cause.kind === 'stryker_failed')).toMatchObject({ text: 'Stryker failed on 2 files: no test reaches any of the 2', unreached: 2 });
    expect(renderReport(all)).toContain('- Write a first test for the 2 files Stryker failed on: no test reaches them yet, so nothing there can be proven.');
    const some = strykerRun(join(root, 'stryker-some'), true);
    expect(some.causes.find((cause) => cause.kind === 'stryker_failed')).toMatchObject({ text: 'Stryker failed on 3 files (no test reaches 2 of them)', unreached: 2 });
    expect(renderReport(some)).toContain('- Look at why Stryker failed on 3 files: each error is in the details under What went wrong.');
  });
});
