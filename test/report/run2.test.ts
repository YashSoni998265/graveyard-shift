// The morning report of a night shaped like Run 2 (runs/2026-12-20-2245): true numbers, the network said as the
// network, one line per cause, the crew's routine counted apart, and "Needs you" holding only what needs a person.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunFacts, computeFacts, networkError } from '../../src/report/facts.ts';
import { DISCORD_MAX_LINES, VOICE_MAX_WORDS, factsOnlyWords, renderDiscord, renderReport, summaryLines, voiceScript } from '../../src/report/render.ts';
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
    expect(facts.network).toEqual({
      from: new Date(2026, 11, 21, 5, 31).toISOString(),
      to: new Date(2026, 11, 21, 6, 6).toISOString(),
      blips: [{ at: new Date(2026, 11, 20, 2 + 24, 23).toISOString(), error: 'error sending request' }],
      writerRuns: 6,
      writerError: 'host not found',
      agentErrors: 3,
      agentError: 'fetch failed',
      others: ['the pause switch could not be read once'],
      lostFiles: ['src/jsx/dom/render.ts', 'src/server/budget/base.ts'],
      cameBack: true,
    });
  });

  it('says it in one line, and never blames Tirion for the files it lost', () => {
    const wrong = visible(section('## \u26a0\ufe0f What went wrong'));
    expect(wrong).toContain(
      '- **05:31\u201306:06** The network was down for 35 min (and briefly at 02:23, \u201cerror sending request\u201d): Tirion could not start 6 times (\u201chost not found\u201d) ' +
        "and the Prover agent's calls failed 3 times (\u201cfetch failed\u201d). Cost: 2 files: src/jsx/dom/render.ts, src/server/budget/base.ts; fixed: it came back.",
    );
    expect(wrong.match(/network/g)).toHaveLength(1);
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
    expect(facts).toMatchObject({ pullRequests: 2, openedPullRequests: 3, gatesPassed: 2, gatesFailed: [3], fixedIssues: 3 });
    expect(summaryLines(facts)).toEqual([
      'Fixed 3 SonarQube issues in 2 pull requests.',
      'SonarQube quality gate: Passed on 2 of 3 pull requests; failed on #3.',
      'Needs you: 4 things, about 34 minutes.',
      'Ran 8 h 19 min; Tirion, SonarQube and the Omega agents all worked in 0 of 10 hours.',
      'Restarts: 22:46 stopped, 22:48 picked up again from step 1 of 5.',
    ]);
    expect(visible(report)).toContain('- \u274c [#3](https://github.com/o/actual/pull/3) `src/server/importers/ynab5.ts` (actual): 2 issues fixed; gate failed (Needs you).');
  });

  it('marks a failed gate \u274c in the short version, never \u2705', () => {
    const message = renderDiscord(facts);
    expect(message.split('\n').length).toBeLessThanOrEqual(DISCORD_MAX_LINES);
    expect(message).toContain('\u2705 Gate passed: [#4](<https://github.com/o/actual/pull/4>) (actual); [#4](<https://github.com/o/hono/pull/4>) (hono)');
    expect(message).toContain('\u274c [#3](<https://github.com/o/actual/pull/3>) src/server/importers/ynab5.ts: gate failed at 3abcdef, on a planted bug the fix left uncaught');
    expect(message).not.toMatch(/\u2705[^\n]*#3\]/);
    expect(message).toContain('\u26a0\ufe0f **05:31\u201306:06** The network was down for 35 min');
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
  it('says what went wrong one line per cause, the costliest first, at most 8, the rest file by file in the details', () => {
    const lines = visible(section('## \u26a0\ufe0f What went wrong'))
      .split('\n')
      .filter((line) => line.startsWith('- '));
    expect(lines).toHaveLength(9);
    expect(lines[0]).toMatch(/^- \*\*05:31\u201306:06\*\* The network was down/);
    expect(lines.at(-1)).toBe('- \u2026 and 1 smaller cause, in the details below.');
    expect(facts.causes.map((cause) => cause.kind)).toEqual([
      'network',
      'gate_failed',
      'waiting',
      'not_proven',
      'clock',
      'stryker_failed',
      'nothing_to_prove',
      'prover_cut_off',
      'survey_no_tests',
    ]);
    expect(report).toContain('<details><summary>File by file</summary>');
    expect(report).toContain('- **No test reaches 2 survey files**');
  });

  it('counts the crew working as designed in its own section, not as things that went wrong', () => {
    expect(section('## \ud83d\udd01 Working as designed').split('\n').filter((line) => line.startsWith('- '))).toEqual([
      '- 1 hand-back from the Prover ended in a pass (1 more Writer run, $0.10).',
      '- The restart at 22:46 redid nothing (2 min down, picked up from step 1 of 5).',
      '- The survey measured 2 interrupted parts of 1 file again.',
    ]);
    const wrong = visible(section('## \u26a0\ufe0f What went wrong'));
    expect(wrong).not.toMatch(/measured .* again|picked up again|the last try passed/);
  });
});

describe('needs you', () => {
  it('lists only what needs a person, and says in one line what the crew does with the rest next run', () => {
    const needs = section('## \ud83d\ude4b Needs you');
    expect(visible(needs).split('\n').filter((line) => line.startsWith('- '))).toEqual([
      '- Review and merge [#4](https://github.com/o/actual/pull/4) and [#4](https://github.com/o/hono/pull/4); the crew never merges.',
      "- Decide on 2 planted bugs in 1 file that the tests cannot catch (`npm run approve`); the details below give the Prover's reason for every one.",
      '- Close [#3](https://github.com/o/actual/pull/3) (`src/server/importers/ynab5.ts`), or add the test: its SonarQube gate fails on a planted bug the fix left uncaught (line 506: `[latitude, longitude]` \u2192 `[]`).',
    ]);
    expect(needs).toContain(
      'Not for you: of the 6 files left unfinished, the Scout can retry the 1 the clock stopped, the 2 lost to the network and the 2 it gave up on; the 1 with nothing to prove stays refused unless its code changes.',
    );
    // 2 pull requests (10 min each), 1 file of 2 planted bugs (2 min each), 1 failed gate (10 min).
    expect(facts).toMatchObject({ needsYouItems: 4, needsYouMinutes: 34, waitingMutants: 2, waitingFiles: 1 });
    expect(factsOnlyWords(facts).headline).toMatch(/^Good morning\. I fixed 3 SonarQube issues in 2 pull requests, and 4 things need you, about 34 minutes\./);
  });

  it('says the same in the voice note', () => {
    const script = voiceScript(facts);
    expect(script).toMatch(/ Needs you: 2 pull requests to review, 2 planted bugs in 1 file to decide on and pull request 3, whose gate fails, to close or finish\.$/);
    expect(script.split(' ').length).toBeLessThanOrEqual(VOICE_MAX_WORDS);
  });
});
