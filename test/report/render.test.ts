// The morning report's three formats from one set of facts: the full report in its fixed order, short enough for a
// busy person (a headline, a summary of at most 6 lines, plain words, long lists in <details>), the Discord message
// (at most 20 lines) and the voice note's script, which the Reporter reads in one voice (at most 45 seconds).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunFacts, computeFacts } from '../../src/report/facts.ts';
import {
  DISCORD_MAX_LINES,
  NEXT_RUN,
  PLANTED_BUGS,
  SUMMARY_MAX_LINES,
  VOICE_MAX_WORDS,
  VOICE_DROP_ORDER,
  VOICE_OPENING,
  causeLine,
  comicTitle,
  factsOnlyComic,
  factsOnlyWords,
  plainMutant,
  renderDiscord,
  renderReport,
  summaryLines,
  voiceLines,
  voiceScript,
  withoutAsides,
} from '../../src/report/render.ts';
import { numbersIn } from '../../src/roles/reporter.ts';
import { writeProblemRun, writeRun } from '../helpers/run-fixture.ts';

let root: string;
let facts: RunFacts;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-render-'));
  facts = computeFacts(writeRun(join(root, 'run')));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The report without its <details> blocks: what a reader sees before opening anything. */
function visible(report: string): string {
  return report.replaceAll(/<details>[\s\S]*?<\/details>/g, '');
}

const MUTATOR_NAMES = /ConditionalExpression|ObjectLiteral|EqualityOperator|BlockStatement|LogicalOperator|StringLiteral/;
const SECTIONS = [
  '## \u26a0\ufe0f What went wrong',
  '## \ud83d\udd01 Working as designed',
  '## \u2705 What was done',
  '## \ud83d\udd50 The run, hour by hour',
  '## \ud83e\uddea The test-strength map',
  '## \ud83d\ude4b Needs you',
  '## \ud83d\udca1 Suggestions',
  '## \ud83d\udcb8 Cost and time',
];

describe('the morning report', () => {
  it('leads with what was fixed and what needs a person, then a summary of at most 6 lines, then its sections in order', () => {
    const report = renderReport(facts);
    expect(report).toMatch(/^# Morning report: run\n\n> I fixed 2 SonarQube issues in 1 pull request, and 2 things need you, about 12 minutes\.\n\n/);
    expect(summaryLines(facts)).toEqual([
      'Fixed 2 SonarQube issues in 1 pull request.',
      'SonarQube quality gate: Passed on 1 of 1 pull request.',
      'Tests: caught 6 of 7 planted bugs before, 7 after.',
      'Needs you: 2 things, about 12 minutes.',
      'Ran 3 h 2 min; Tirion, SonarQube and the Omega agents all worked in 1 of 4 hours.',
      'No restarts.',
    ]);
    expect(report).toContain(`\n\n${summaryLines(facts).map((line) => `- ${line}`).join('\n')}\n\n`);
    const order = SECTIONS.map((title) => report.indexOf(title));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('never leads with planted bugs, explains them once, and calls a daytime run a run', () => {
    const report = renderReport(facts);
    expect(report.split('\n')[2]).not.toMatch(/planted/);
    expect(report.split(PLANTED_BUGS)).toHaveLength(2);
    expect(report).toMatch(/\nA run on cron \u00b7 Sat 19 Dec 2026, 07:03\u201310:05 \S+ \u00b7 \[night\.log\]\(night\.log\) \u00b7 graveyard-shift abc1234\n/);
    expect(report).not.toMatch(/\bnight\b(?!\.log)/i);
    const night: RunFacts = { ...facts, runWord: 'night' };
    expect(factsOnlyWords(night).headline).toMatch(/^Good morning\. I fixed/);
    expect(renderReport(night)).toMatch(/\nA night on cron/);
  });

  it('says it in plain words: rule names with counts, no issue keys, no mutator names, no check counts outside the details', () => {
    const report = renderReport(facts);
    const seen = visible(report);
    // One line per pull request on the page; its rules, proof, gate, issues and commits one click away.
    expect(seen).toContain('- \u2705 [#4](https://github.com/o/cron/pull/4) `src/a.ts`: 2 issues fixed.');
    expect(report).toContain('- **#4** `src/a.ts`: \u201cNumber static methods and properties should be preferred over global equivalents\u201d \u00d72');
    expect(report).toContain("  - Proof: the tests caught 6 of 7 planted bugs before; 7 of 7 after the Writer's tests; 5 of 5 on the changed lines after the fix; the Prover's checks all passed.");
    expect(report).toContain(
      '  - SonarQube quality gate: Passed at `88a2a4e`, 0 open issues ([SonarQube](https://sonarcloud.io/summary/new_code?id=o_cron&pullRequest=4), [checks](https://github.com/o/cron/pull/4/checks)).',
    );
    expect(seen).not.toContain('Proof:');
    expect(report).not.toMatch(/\bI[123]\b/);
    expect(seen).not.toMatch(MUTATOR_NAMES);
    expect(seen).not.toMatch(/checks passed, \d+ failed/);
    // The issues themselves wait in the details, as SonarQube words them.
    expect(report).toContain('  - line 12: Prefer \\`Number.parseInt\\` over \\`parseInt\\`.\n  - line 30: Prefer \\`Number.isNaN\\` over \\`isNaN\\`.\n  - Commits: tests `26da161`, fix `88a2a4e`.');
  });

  it('says what went wrong one line per cause (what, what it cost, fixed or not), and keeps the file-by-file lines in the details', () => {
    const report = renderReport(facts);
    const wrong = report.slice(report.indexOf(SECTIONS[0] ?? ''), report.indexOf(SECTIONS[1] ?? ''));
    const lines = visible(wrong)
      .split('\n')
      .filter((line) => line.startsWith('- '));
    expect(lines).toEqual(facts.causes.map(causeLine));
    for (const line of lines) expect(line).toMatch(/^- (?:\*\*[\d:\u2013]+\*\* )?[A-Z#\d][^\n]*\. Cost: [^\n]+; [^\n]+\.$/);
    expect(lines).toEqual([
      '- The tests could not catch 1 planted bug in 1 file. Cost: 1 pull request; it waits for you.',
      "- The Prover agent could not run 2 times, because its model has no price in the budget's price table. Cost: the agent's reasons on those hand-backs; not fixed in this run.",
    ]);
    expect(wrong).toContain(
      "<details><summary>File by file</summary>\n\n- **The tests could not catch 1 planted bug in 1 file**\n  - 07:51 The tests cannot catch 1 planted bug in src/fields/CronField.ts; not fixed: they wait for you (Needs you).",
    );
    expect(wrong).toContain("    - 07:16 the Prover agent was not used for task A on src/a.ts: no price for prover; the code's reasons stand\n    - \u2026 and 1 more like it in [night.log](night.log)");
  });

  it('keeps one raw message per finding in the details, and points to night.log for the rest', () => {
    const problem = facts.problems.find((item) => item.cause === 'prover_agent');
    if (problem === undefined) throw new Error('the fixture has a Prover agent problem');
    const many = { ...problem, details: Array.from({ length: 12 }, (_, index) => `07:${String(10 + index)} the same error again`) };
    const report = renderReport({ ...facts, problems: [many] });
    expect(report.match(/the same error again/g)).toHaveLength(1);
    expect(report).toContain('    - \u2026 and 11 more like it in [night.log](night.log)');
  });

  it('shows at most 8 causes, the rest in the details', () => {
    const [cause] = facts.causes;
    if (cause === undefined) throw new Error('the fixture has causes');
    const many = Array.from({ length: 11 }, (_, index) => ({ ...cause, kind: `kind_${String(index)}`, text: `cause number ${String(index)}` }));
    const seen = visible(renderReport({ ...facts, causes: many }));
    expect(seen.match(/^- Cause number/gm)).toHaveLength(8);
    expect(seen).toContain('- \u2026 and 3 smaller causes, in the details below.');
  });

  it('shows the run hour by hour in the details, an idle hour plainly', () => {
    const report = renderReport(facts);
    expect(report).toContain('\n\nNothing ran in 2 hours: the table has each one.\n');
    expect(report).toContain('| 07:00 | 2 | 13 | 3 | 1 | 1 | 1 | 0 \u00b7 1 \u00b7 0 | 12 |  |');
    expect(report).toContain('| 08:00 | 0 | 0 | 0 | 0 | 0 | 0 | 0 \u00b7 0 \u00b7 0 | 0 | **idle: nothing ran** |');
    expect(visible(report)).not.toContain('| 07:00 |');
  });

  it('says what needs a person once, with the time given once and no "each" for one pull request', () => {
    const report = renderReport(facts);
    const needs = report.slice(report.indexOf(SECTIONS[5] ?? ''), report.indexOf(SECTIONS[6] ?? ''));
    expect(needs).toContain('2 things, about 12 minutes in all:\n\n- Review and merge [#4](https://github.com/o/cron/pull/4); the crew never merges.\n');
    expect(needs).not.toMatch(/each|about 10 min/);
    expect(needs.match(/minutes/g)).toHaveLength(1);
    expect(needs).toContain("- Decide on 1 planted bug in 1 file that the tests cannot catch (`npm run approve`); the details below give the Prover's reason for every one.");
    expect(needs).toContain(
      "<details><summary>The 1 planted bug waiting for you, with the Prover's reasons</summary>\n\n- **`src/fields/CronField.ts`** (o/cron): 1 planted bug; the Prover agent gave no reason: its model has no price in the budget's price table; " +
        `its check only says the tests still miss it\n  - \`src/fields/CronField.ts:95:3 CronField.constructor ObjectLiteral: { rawValue: '' } \u2192 {}\``,
    );
    expect(needs).not.toMatch(/CronField\.ts.*gave up/);
  });

  it('says a mutant was approved by a person, with their reason, never "approved as harmless"', () => {
    const decided: RunFacts = {
      ...facts,
      files: facts.files.map((file) => ({
        ...file,
        waiting: file.waiting.map((note) => ({
          ...note,
          proverWhy: 'out of the tests\u2019 reach: only IS_TESTING switches to it',
          decision: { status: 'approved' as const, reviewer: 'yash', reason: 'not equivalent, but unreachable in tests' },
        })),
      })),
    };
    const report = renderReport(decided);
    expect(report).toContain('<details><summary>Decided since the run: 1 planted bug in src/fields/CronField.ts</summary>');
    expect(report).toContain('the Prover: out of the tests\u2019 reach: only IS\\_TESTING switches to it \u2014 approved by a person (yash): \u201cnot equivalent, but unreachable in tests\u201d');
    expect(report).not.toContain('harmless');
  });

  it('gives the reason the approved mutants share once, and lists them in the details', () => {
    const notes = [3, 5, 7, 9].map((line) => ({
      key: `k${String(line)}`,
      description: `src/shared/months.ts:${String(line)}:7 currentWeek StringLiteral: 'a' \u2192 ""`,
      proverWhy: 'the real-date branch only runs when IS_TESTING is false',
      decision: { status: 'approved' as const, reviewer: 'yash', reason: 'unreachable in tests', decidedAt: '2026-12-19T15:06:00.000Z' },
    }));
    const [fixed] = facts.files;
    if (fixed === undefined) throw new Error('the fixture has a fixed file');
    const report = renderReport({ ...facts, files: [{ ...fixed, approved: notes }] });
    const seen = visible(report);
    expect(seen).toContain('- \u2705 [#4](https://github.com/o/cron/pull/4) `src/a.ts`: 2 issues fixed; 4 planted bugs approved by a person.');
    expect(report.split('the real-date branch only runs when IS_TESTING is false')).toHaveLength(2);
    expect(report).toContain('    - 4 planted bugs the tests cannot reach count as caught, because a person approved them: approved by a person (yash, 2026-12-19 ');
    expect(seen).not.toMatch(MUTATOR_NAMES);
    expect(report.match(/currentWeek StringLiteral/g)).toHaveLength(4);
  });

  it('keeps suggestions in their own section, and ends the footer with when the next run starts', () => {
    const report = renderReport(facts);
    expect(report).toContain("- Get the Prover agent running again: without it the hand-backs carry only the code's own check results (its error is under What went wrong).");
    expect(report).toContain('- Write tests for c in src/c.ts: 40 planted bugs there went unnoticed.');
    expect(report).toContain("- Cost: $0.50 in all: Tirion $0.50 (2 Writer runs), the Prover agent $0.00 (1 call). Tirion's own savings: $0.30.");
    expect(report).toContain('- Active 3 h 2 min of the 3 h 2 min it ran unattended; longest quiet gap 1 h 19 min (from 07:51).');
    expect(report.trimEnd().endsWith(`- ${NEXT_RUN}`)).toBe(true);
    expect(report).toContain('**Bug of the run:** in `b` (src/b.ts, line 3), turning `x >= 1` into `x > 1` went unnoticed, in the best-tested file of the map (90%).');
  });

  it("uses the Reporter's words when given, around the same facts", () => {
    const report = renderReport(facts, { headline: 'Morning! 2 issues fixed, 2 things for you.', wentWrong: 'Two things went sideways.', signoff: 'Back tonight.' });
    expect(report).toContain('> Morning! 2 issues fixed, 2 things for you.');
    expect(report).toContain('## \u26a0\ufe0f What went wrong\n\nTwo things went sideways.\n');
    expect(report).toContain('_Back tonight._\n\n## \ud83d\udcb8 Cost and time');
  });

  it('keeps the summary to 6 lines and says the restarts plainly', () => {
    const restarted: RunFacts = {
      ...facts,
      restarts: [
        { stoppedAt: new Date(2026, 11, 19, 3, 12).toISOString(), pickedUpAt: new Date(2026, 11, 19, 3, 13).toISOString(), step: 4, steps: 6, stepName: 'x', redoneStages: [] },
        { pickedUpAt: new Date(2026, 11, 19, 4, 0).toISOString(), steps: 6, redoneStages: [] },
      ],
    };
    const lines = summaryLines(restarted);
    expect(lines.length).toBeLessThanOrEqual(SUMMARY_MAX_LINES);
    expect(lines.at(-1)).toBe('Restarts: 03:12 stopped, 03:13 picked up again from step 4 of 6; 04:00 started over (an earlier start had left nothing to pick up).');
    const untested: RunFacts = { ...facts, pullRequests: 0, openedPullRequests: 0, fixedIssues: 0 };
    delete (untested as { testsBefore?: unknown }).testsBefore;
    expect(summaryLines(untested)[0]).toBe('Fixed: nothing this run, so no pull requests.');
    expect(summaryLines(untested).some((line) => line.startsWith('Tests:'))).toBe(false);
  });

  it('renders a run where little went right: a failed gate, files to look at, no survey, nothing fixed', () => {
    const rough = computeFacts(writeProblemRun(join(root, 'rough')));
    const report = renderReport(rough);
    expect(rough.runWord).toBe('night');
    // Its one pull request's gate failed at the last read: nothing can be merged, and a person closes it or adds the test.
    expect(report).toMatch(/^# Morning report: rough\n\n> Good morning\. Not my best night: I fixed no SonarQube issues this night, and 1 thing needs you, about 10 minutes\.\n/);
    expect(report).toContain('- Fixed: nothing this night that can be merged.\n- SonarQube quality gate: Passed on 0 of 1 pull request; failed on #7.');
    expect(report).toContain('- \u274c [#7](https://github.com/o/p/pull/7) `src/p.ts`: 1 issue fixed; gate failed (Needs you).');
    expect(report).toContain('  - Proof: no planted bugs recorded.');
    expect(report).toContain('  - SonarQube quality gate: Failed at `def5678`, 0 open issues ([checks](https://github.com/o/p/pull/7/checks)).');
    expect(report).toContain('- Close [#7](https://github.com/o/p/pull/7) (`src/p.ts`), or add the test: its SonarQube gate fails.');
    // The files it stopped on are no to-do: one line says what the crew does with them next run.
    expect(report).toContain('Not for you: of the 4 files left unfinished, the Scout can retry the 1 it gave up on and the 3 others.');
    expect(visible(report)).not.toContain('src/g.ts');
    expect(report).toContain('  - 22:24 The crew gave up on src/g.ts; not fixed: the Scout can plan it again next run.\n    - 22:24 why g');
    expect(report).toContain('No survey ran in this night, so there is no new test-strength map.');
    expect(report).toContain('None this night.');
    expect(report).toContain("Tirion's own savings: not reported.");
    expect(renderDiscord(rough).split('\n').length).toBeLessThanOrEqual(DISCORD_MAX_LINES);
    expect(renderDiscord(rough)).toContain('\u274c [#7](<https://github.com/o/p/pull/7>) src/p.ts: gate failed at def5678');
    expect(renderDiscord(rough)).not.toContain('\u2705');
    expect(voiceScript(rough)).toContain(" SonarQube's quality gate passed on 0 of 1 pull request, and failed on pull request 7. ");
    expect(voiceScript(rough)).toContain(' 1 thing needs you, about 10 minutes. That is pull request 7, whose gate fails, to close or finish. ');
    expect(voiceScript({ ...rough, needsYouItems: 0 })).toContain(' Nothing needs you this morning.');
    expect(factsOnlyComic(rough)).toMatchObject({ bestFix: 'No fix made it through the gate this night.', handover: expect.stringMatching(/1 thing needs you, about 10 minutes\.$/) as unknown });
    // Nothing fixed and a file refused: the headline says so.
    const none: RunFacts = { ...rough, fixedIssues: 0, pullRequests: 0 };
    expect(factsOnlyWords(none).headline).toBe('Good morning. Not my best night: I fixed no SonarQube issues this night, and 1 thing needs you, about 10 minutes.');
    expect(factsOnlyWords({ ...none, needsYouItems: 0 }).headline).toMatch(/, and nothing needs you\.$/);
    expect(summaryLines({ ...none, needsYouItems: 0 })).toContain('Needs you: nothing.');
  });

  it('drops the plain ` (…)` asides of a cause for the comic strip and the voice, in one pass', () => {
    expect(withoutAsides('Stryker failed on 3 files (no test reaches 2 of them)')).toBe('Stryker failed on 3 files');
    expect(withoutAsides('a (b (c) d) e (f)')).toBe('a (b d) e');
    expect(withoutAsides('open (never closed')).toBe('open (never closed');
    expect(withoutAsides(' ('.repeat(5000))).toBe(' ('.repeat(5000));
  });

  it('says a planted bug in plain words, without its mutator name', () => {
    expect(plainMutant('src/b.ts:3:1 b EqualityOperator: x >= 1 \u2192 x > 1')).toBe('in `b` (src/b.ts, line 3), turning `x >= 1` into `x > 1`');
    expect(plainMutant('not a mutant')).toBeUndefined();
  });

  it('says in one line which section could not be written and why, and writes the rest', () => {
    // A file whose rules are missing makes "What was done" throw.
    const broken: RunFacts = { ...facts, files: facts.files.map((file, index) => (index === 0 ? ({ ...file, rules: undefined } as unknown as RunFacts['files'][number]) : file)) };
    const report = renderReport(broken);
    const done = report.slice(report.indexOf('## \u2705 What was done'), report.indexOf('## \ud83d\udd50'));
    expect(done.trim().split('\n')).toEqual(['## \u2705 What was done', '', expect.stringMatching(/^Could not write this section: .+\.$/) as unknown]);
    for (const title of SECTIONS) expect(report).toContain(title);
    expect(report).toContain('Needs you: 2 things, about 12 minutes.');
    expect(report).toContain('**Bug of the run:**');
    expect(report).toContain(`- ${NEXT_RUN}`);
  });

  it('says in one line which part of the facts could not be worked out, in each section that needs it', () => {
    const partial: RunFacts = { ...facts, hours: [], files: [], unknown: { hours: 'boom: no clock', files: 'plan.json is not JSON' } };
    const report = renderReport(partial);
    const hours = report.slice(report.indexOf('## \ud83d\udd50'), report.indexOf('## \ud83e\uddea'));
    expect(hours.trim().split('\n')).toEqual(['## \ud83d\udd50 The run, hour by hour', '', "Could not work out the hours (boom: no clock); [night.log](night.log) has the run's own lines."]);
    expect(report).toContain('- Could not work out the files the crew worked on (plan.json is not JSON) and the hours (boom: no clock);');
    expect(report).toMatch(/## \u2705 What was done\n\nCould not work out the files the crew worked on \(plan\.json is not JSON\);/);
    expect(report).toMatch(/## \ud83d\ude4b Needs you\n\nCould not work out the files the crew worked on/);
    expect(report).toContain('**Bug of the run:**');
    expect(factsOnlyWords(partial).headline).toBe('I could not work out what this run fixed or what needs you: the report says why below.');
    expect(voiceLines(partial).filter((line) => line.keep).map((line) => line.text)).toEqual([
      "Hello, this is the Graveyard Shift's Reporter.",
      'I could not work out the files the crew worked on: the written report says why.',
      'What needs you could not be worked out either: the written report says why.',
    ]);
    expect(factsOnlyComic(partial)).toMatchObject({ bestFix: 'Could not work out the best fix: the report says why below.' });
    expect(renderDiscord(partial)).toContain('\u2022 Could not work out the files the crew worked on');
  });
});

describe('the short versions', () => {
  it('fits the Discord message in 20 lines, the comic strip under the headline', () => {
    const message = renderDiscord(facts);
    expect(message.split('\n').length).toBeLessThanOrEqual(DISCORD_MAX_LINES);
    expect(message.split('\n')[1]).toBe(factsOnlyWords(facts).headline);
    expect(message.split('\n').slice(2, 7)).toEqual([
      '**The run in 4 panels**',
      '\ud83c\udf19 **The start:** 07:03: I clocked in on cron with 2 files on the list.',
      "\u26c8\ufe0f **The hardest moment:** The Prover agent could not run 2 times, because its model has no price in the budget's price table.",
      '\ud83d\udee0\ufe0f **The best fix:** #4: 2 SonarQube issues fixed in `a.ts`; the tests went from catching 6 of 7 planted bugs to 7, and the gate passed.',
      '\u2615 **The handover:** 10:05: 2 things need you, about 12 minutes; I never merge, so the pull requests wait for you.',
    ]);
    expect(message).toContain('\u2022 Needs you: 2 things, about 12 minutes.');
    expect(message).toContain('\u2705 Gate passed: [#4](<https://github.com/o/cron/pull/4>) (cron)');
    expect(message).toContain('\ud83d\ude4b 1 planted bug in 1 file waits for your decision (npm run approve)');
    expect(message).toContain("\u26a0\ufe0f The Prover agent could not run 2 times, because its model has no price in the budget's price table. Cost: the agent's reasons on those hand-backs.");
    const failed = { ...facts.files[0], gate: { state: 'failed', gate: 'ERROR', sha: 'abc', issues: 1, at: '' } };
    const many: RunFacts = { ...facts, files: Array.from({ length: 30 }, (_, index) => ({ ...failed, prNumber: index }) as RunFacts['files'][number]) };
    const cut = renderDiscord(many).split('\n');
    expect(cut).toHaveLength(DISCORD_MAX_LINES);
    expect(cut.at(-1)).toMatch(/^\u2026 and \d+ more lines in morning-report\.md$/);
  });

  it('has the Reporter read one script, with the numbers of the short version, the fixes and what needs you never left out', () => {
    const lines = voiceLines(facts);
    expect(lines.map((line) => line.text)).toEqual([
      // A daytime run: only a night says good morning.
      "Hello, this is the Graveyard Shift's Reporter.",
      'The crew clocked in at 07:03 on cron.',
      'The crew fixed 2 SonarQube issues in 1 pull request.',
      "The tests caught 6 of 7 planted bugs before the crew's new tests, and 7 after.",
      "SonarQube's quality gate passed on 1 of 1 pull request.",
      "The hard part: the Prover agent could not run 2 times, because its model has no price in the budget's price table.",
      '2 things need you, about 12 minutes.',
      'That is 1 pull request to review and merge and 1 planted bug in 1 file to decide on.',
      'The written report has every detail. Have a good day.',
    ]);
    expect(lines.filter((line) => line.keep).map((line) => line.topic)).toEqual(['opening', 'fixes', 'needs']);
    // The sign-off goes first, then when the crew started, then the details of what needs you, the tests, the gates.
    expect([...lines].sort((a, b) => b.drop - a.drop).map((line) => line.topic).slice(0, 6)).toEqual([...VOICE_DROP_ORDER]);
    const short = new Set(numbersIn(renderDiscord(facts)));
    for (const line of lines) for (const number of numbersIn(line.text)) expect(short).toContain(number);
    expect(voiceScript(facts).split(' ').length).toBeLessThanOrEqual(VOICE_MAX_WORDS);
    // Too many words: the least important lines go first; the opening, the fixes and what needs you stay.
    const wordy: RunFacts = { ...facts, repos: Array.from({ length: 60 }, (_, index) => `github.com/o/repo${String(index)}`) };
    expect(voiceLines(wordy).map((line) => line.topic)).toEqual(['opening', 'fixes', 'tests', 'gates', 'hardest', 'needs', 'needsDetail']);
    const endless: RunFacts = { ...wordy, needsYouItems: 3, causes: [{ ...(facts.causes[0] as RunFacts['causes'][number]), timed: false, text: 'word '.repeat(200) }] };
    expect(voiceLines(endless).map((line) => line.topic)).toEqual(['opening', 'fixes', 'needs']);
    expect(voiceScript({ ...facts, runWord: 'night' })).toMatch(new RegExp(`^${VOICE_OPENING} .* Have a good morning\\.$`));
  });

  it("puts the comic strip under the headline of the full report, and uses the Reporter's panels when given", () => {
    const comic = { start: 'We clocked in.', hardest: 'The Prover agent could not run 2 times.', bestFix: '#4 got its fix.', handover: 'Coffee, then 2 things.' };
    const report = renderReport(facts, { headline: 'Hi.', comic });
    expect(report).toContain(
      '> Hi.\n\n**The run in 4 panels**\n\n1. \ud83c\udf19 **The start:** We clocked in.\n2. \u26c8\ufe0f **The hardest moment:** The Prover agent could not run 2 times.\n3. \ud83d\udee0\ufe0f **The best fix:** #4 got its fix.\n4. \u2615 **The handover:** Coffee, then 2 things.\n\n- Fixed 2 SonarQube issues',
    );
    expect(renderDiscord(facts, { headline: 'Hi.', comic })).toContain('\u2615 **The handover:** Coffee, then 2 things.');
    expect(comicTitle(facts)).toBe('The run in 4 panels');
  });
});
