// The morning report's formats from one set of facts. One short version, in one order (the greeting, ✅ Done, ⚠️ What
// went wrong, 🙋 Needs you, 🕐 Every hour, 🎞️ the 4 panels, a small footer), at most 3 bullets a section, each one line,
// the same in Discord, at the top of morning-report.md and in the voice note; then the full report's details, each part
// in its own fold.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunFacts, computeFacts } from '../../src/report/facts.ts';
import { NEXT_RUN, PLANTED_BUGS, VOICE_MAX_WORDS, VOICE_OPENING, causeLine, comicTitle, factsOnlyComic, factsOnlyWords, plainMutant, renderDiscord, renderReport, withoutAsides } from '../../src/report/render.ts';
import { SHORT_MAX_BULLETS, bestFixStands, discordEmbeds, discordText, panelWords, shortReport, voiceLines, voiceScript } from '../../src/report/short.ts';
import { numbersIn } from '../../src/roles/reporter.ts';
import { discordLimits, discordPayload } from '../../src/tools/discord.ts';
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

/** The lines of one `##` (markdown) or `###` (Discord) section, up to the next heading. */
function sectionOf(text: string, title: string): string[] {
  const start = text.indexOf(title);
  if (start < 0) throw new Error(`no ${title}`);
  const rest = text.slice(start + title.length);
  const next = rest.search(/\n#{2,3} /);
  return (next < 0 ? rest : rest.slice(0, next)).split('\n');
}

const MUTATOR_NAMES = /ConditionalExpression|ObjectLiteral|EqualityOperator|BlockStatement|LogicalOperator|StringLiteral/;
const TOP = ['## \u2705 Done', '## \u26a0\ufe0f What went wrong', '## \ud83d\ude4b Needs you', '## \ud83d\udd50 Every hour', '## \ud83c\udf9e\ufe0f The run in 4 panels', '---', '## \ud83d\udd0e The details'];
const FOLDS = [
  '\u26a0\ufe0f What went wrong, file by file',
  '\u2705 Each pull request',
  '\ud83d\udd50 The run hour by hour',
  '\ud83e\uddea The test-strength map',
  '\ud83d\ude4b Needs you, in full',
  '\ud83d\udca1 Suggestions',
  '\ud83d\udcb8 Cost and time',
];

describe('the short version on top of morning-report.md', () => {
  it('greets, then says Done, What went wrong, Needs you, Every hour and the 4 panels in that order, then the details', () => {
    const report = renderReport(facts);
    expect(report).toMatch(/^# \u2600\ufe0f Morning report \u00b7 Sat 19 Dec 2026\n\n\*\*Hello\. Here is what happened during the run\.\*\*\n\n<sub>Sat 19 Dec 2026 \u00b7 07:03\u201310:05 \S+ \u00b7 cron \u00b7 \[night\.log\]\(night\.log\)<\/sub>\n/);
    const order = TOP.map((title) => report.indexOf(`\n${title}`));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const folds = FOLDS.map((title) => report.indexOf(`<details><summary>${title}`));
    expect(folds.every((index) => index > (order.at(-1) ?? Number.POSITIVE_INFINITY))).toBe(true);
    expect([...folds].sort((a, b) => a - b)).toEqual(folds);
    // Every heading has a blank line before and after it.
    for (const title of TOP.slice(0, 5)) expect(report).toMatch(new RegExp(`\\n\\n${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\n]*\\n\\n`));
  });

  it('keeps each section to at most 3 bullets, each on one line, and What went wrong is never cut', () => {
    const report = visible(renderReport(facts));
    for (const title of ['## \u2705 Done', '## \u26a0\ufe0f What went wrong', '## \ud83d\ude4b Needs you']) {
      const bullets = sectionOf(report, title).filter((line) => line.startsWith('- '));
      expect(bullets.length).toBeGreaterThan(0);
      expect(bullets.length).toBeLessThanOrEqual(SHORT_MAX_BULLETS);
    }
    expect(sectionOf(report, '## \u2705 Done').filter((line) => line.startsWith('- '))).toEqual([
      '- **1 pull request ready to merge**, for 2 SonarQube issues; SonarQube confirms a fix after the merge',
      "- SonarQube's quality gate passed on the 1 pull request",
      '- Tests: 6 of 7 planted bugs caught before, **7 of 7** after',
    ]);
    expect(sectionOf(report, '## \u26a0\ufe0f What went wrong').filter((line) => line.startsWith('- '))).toEqual([
      '- The tests could not catch 1 planted bug in 1 file',
      "- The Prover agent could not run 2 times, because its model has no price in the budget's price table",
    ]);
    expect(report).toContain('## \ud83d\ude4b Needs you \u00b7 about 10 min\n\n- Review and merge 1 pull request: cron [#4](https://github.com/o/cron/pull/4)\n- Decide on 1 planted bug in 1 file: `npm run approve`\n');
    // Eleven causes: the 3 costliest on top, every one of them in the details.
    const [cause] = facts.causes;
    if (cause === undefined) throw new Error('the fixture has causes');
    const many = Array.from({ length: 11 }, (_, index) => ({ ...cause, kind: `kind_${String(index)}`, text: `cause number ${String(index)}` }));
    const full = renderReport({ ...facts, causes: many });
    expect(visible(full).match(/^- Cause number/gm)).toHaveLength(3);
    expect(visible(full)).toContain('<sub>8 more causes in the details below.</sub>');
    expect(full.match(/^- Cause number \d+\. Cost:/gm)).toHaveLength(11);
  });

  it('shows one row of squares per tool, one square per hour: green when it worked, white when idle', () => {
    const report = renderReport(facts);
    expect(sectionOf(report, '## \ud83d\udd50 Every hour').filter((line) => line !== '')).toEqual([
      '\ud83d\udfe9\u2b1c\u2b1c\u2b1c Tirion \u00b7 2 runs<br>',
      '\ud83d\udfe9\u2b1c\ud83d\udfe9\u2b1c SonarQube \u00b7 2 gate reads<br>',
      '\ud83d\udfe9\u2b1c\u2b1c\u2b1c Omega agents \u00b7 1 call<br>',
      '<sub>One square per hour, 07:00\u201310:05; \u2b1c means the tool sat idle that hour.</sub>',
    ]);
    // Counted the same way as the hour-by-hour table in the details.
    expect(report).toContain('| 07:00 | 2 | 13 | 3 | 1 | 1 | 1 | 0 \u00b7 1 \u00b7 0 | 12 |  |');
    expect(report).toContain('| 08:00 | 0 | 0 | 0 | 0 | 0 | 0 | 0 \u00b7 0 \u00b7 0 | 0 | **idle: nothing ran** |');
    expect(visible(report)).not.toContain('| 07:00 |');
  });

  it('puts the 4 panels in a 4-column table, each with its time or pull request, and a small footer', () => {
    const report = renderReport(facts);
    expect(report).toContain(
      '| \ud83c\udf19 The start | \u26c8\ufe0f The hardest moment | \ud83d\udee0\ufe0f The best fix | \u2615 The handover |\n| --- | --- | --- | --- |\n| **07:03** I clocked in on cron with 2 files on the list. |',
    );
    expect(report).toContain('| **#4** A fix for 2 SonarQube issues in `a.ts`; the tests went from catching 6 of 7 planted bugs to 7, and it is ready to merge. |');
    expect(report).toContain('\u00b7 no restarts \u00b7 cost $0.50</sub>');
    expect(comicTitle(facts)).toBe('The run in 4 panels');
  });

  it('never leads with planted bugs, explains them once, says it in plain words, and calls a daytime run a run', () => {
    const report = renderReport(facts);
    expect(report.split(PLANTED_BUGS)).toHaveLength(2);
    const seen = visible(report);
    expect(seen).not.toMatch(MUTATOR_NAMES);
    expect(report).not.toMatch(/\bI[123]\b/);
    expect(seen).not.toMatch(/checks passed, \d+ failed/);
    expect(seen).not.toMatch(/\bnight\b(?!\.log)/i);
    const night: RunFacts = { ...facts, runWord: 'night' };
    expect(factsOnlyWords(night).headline).toMatch(/^Good morning\. I opened 1 pull request for 2 SonarQube issues; SonarQube confirms a fix after the merge/);
    expect(renderReport(night)).toContain('**Good morning. Here is what happened while you were asleep.**');
  });
});

describe('the details, each part in its own fold', () => {
  it('says what went wrong cause by cause (what, what it cost, fixed or not), then file by file, then the routine', () => {
    const report = renderReport(facts);
    for (const line of facts.causes.map((cause) => causeLine(cause, facts.timeZone))) expect(report).toContain(`${line}\n`);
    expect(report).toContain('**File by file**\n\n- **The tests could not catch 1 planted bug in 1 file**\n  - 07:51 The tests cannot catch 1 planted bug in src/fields/CronField.ts; not fixed: they wait for you (Needs you).');
    expect(report).toContain("    - 07:16 the Prover agent was not used for task A on src/a.ts: no price for prover; the code's reasons stand\n    - \u2026 and 1 more like it in [night.log](night.log)");
    const problem = facts.problems.find((item) => item.cause === 'prover_agent');
    if (problem === undefined) throw new Error('the fixture has a Prover agent problem');
    const many = { ...problem, details: Array.from({ length: 12 }, (_, index) => `07:${String(10 + index)} the same error again`) };
    const once = renderReport({ ...facts, problems: [many] });
    expect(once.match(/the same error again/g)).toHaveLength(1);
    expect(once).toContain('    - \u2026 and 11 more like it in [night.log](night.log)');
  });

  it('gives each pull request its proof, its newest reading (checks and gate apart), its issues and its commits', () => {
    const report = renderReport(facts);
    expect(report).toContain('- \u2705 [#4](https://github.com/o/cron/pull/4) `src/a.ts`: a fix for 2 issues.');
    expect(report).toContain('- **#4** `src/a.ts`: \u201cNumber static methods and properties should be preferred over global equivalents\u201d \u00d72');
    expect(report).toContain("  - Proof: the tests caught 6 of 7 planted bugs before; 7 of 7 after the Writer's tests; 5 of 5 on the changed lines after the fix; the Prover's checks all passed.");
    expect(report).toContain(
      '  - Newest reading (watch mode at 09:10, at `88a2a4e`): CI checks passed; SonarQube quality gate: Passed; 0 open issues; ready to merge ([SonarQube](https://sonarcloud.io/summary/new_code?id=o_cron&pullRequest=4), [checks](https://github.com/o/cron/pull/4/checks)).',
    );
    expect(report).toContain('  - line 12: Prefer \\`Number.parseInt\\` over \\`parseInt\\`.\n  - line 30: Prefer \\`Number.isNaN\\` over \\`isNaN\\`.\n  - Commits: tests `26da161`, fix `88a2a4e`.');
  });

  it('says what needs a person in full, with the time given once and the Prover reason of each planted bug', () => {
    const report = renderReport(facts);
    const needs = report.slice(report.indexOf('<details><summary>\ud83d\ude4b Needs you, in full'));
    expect(needs).toContain("Needs you, in full: the 1 planted bug waiting for you, with the Prover's reasons</summary>\n\n2 things, about 10 min in all:\n\n- Review and merge [#4](https://github.com/o/cron/pull/4); the crew never merges.\n");
    expect(needs.slice(0, needs.indexOf('</details>'))).not.toMatch(/each|about 12/);
    expect(needs).toContain(
      "- **`src/fields/CronField.ts`** (o/cron): 1 planted bug; the Prover agent gave no reason: its model has no price in the budget's price table; " +
        `its check only says the tests still miss it\n  - \`src/fields/CronField.ts:95:3 CronField.constructor ObjectLiteral: { rawValue: '' } \u2192 {}\``,
    );
    expect(needs).not.toMatch(/CronField\.ts.*gave up/);
  });

  it('says a mutant was approved by a person, with their reason, never "approved as harmless", and a shared reason once', () => {
    const decided: RunFacts = {
      ...facts,
      files: facts.files.map((file) => ({
        ...file,
        waiting: file.waiting.map((note) => ({ ...note, proverWhy: 'out of the tests\u2019 reach: only IS_TESTING switches to it', decision: { status: 'approved' as const, reviewer: 'yash', reason: 'not equivalent, but unreachable in tests' } })),
      })),
    };
    const report = renderReport(decided);
    expect(report).toContain('**Decided since the run: 1 planted bug in src/fields/CronField.ts**');
    expect(report).toContain('the Prover: out of the tests\u2019 reach: only IS\\_TESTING switches to it \u2014 approved by a person (yash): \u201cnot equivalent, but unreachable in tests\u201d');
    expect(report).not.toContain('harmless');
    const notes = [3, 5, 7, 9].map((line) => ({
      key: `k${String(line)}`,
      description: `src/shared/months.ts:${String(line)}:7 currentWeek StringLiteral: 'a' \u2192 ""`,
      proverWhy: 'the real-date branch only runs when IS_TESTING is false',
      decision: { status: 'approved' as const, reviewer: 'yash', reason: 'unreachable in tests', decidedAt: '2026-12-19T15:06:00.000Z' },
    }));
    const [fixed] = facts.files;
    if (fixed === undefined) throw new Error('the fixture has a fixed file');
    const approved = renderReport({ ...facts, files: [{ ...fixed, approved: notes }] });
    expect(approved).toContain('- \u2705 [#4](https://github.com/o/cron/pull/4) `src/a.ts`: a fix for 2 issues; 4 planted bugs approved by a person.');
    expect(approved.split('the real-date branch only runs when IS_TESTING is false')).toHaveLength(2);
    expect(approved.match(/currentWeek StringLiteral/g)).toHaveLength(4);
  });

  it('keeps suggestions in their own fold, and ends with cost, time, restarts and when the next run starts', () => {
    const report = renderReport(facts);
    expect(report).toContain("- Get the Prover agent running again: without it the hand-backs carry only the code's own check results (its error is under What went wrong).");
    expect(report).toContain('- Write tests for c in src/c.ts: 40 planted bugs there went unnoticed.');
    expect(report).toContain('<details><summary>\ud83d\udcb8 Cost and time: $0.50 \u00b7 no restarts</summary>');
    expect(report).toContain("- Cost: $0.50 in all: Tirion $0.50 (2 Writer runs), the Prover agent $0.00 (1 call). Tirion's own savings: $0.30.");
    // The agents on Claude Code, Tirion's runs not saying their provider: words that hold either way.
    const onClaudeCode: RunFacts = { ...facts, cost: { ...facts.cost, agentsOn: 'claude_code' } };
    expect(renderReport(onClaudeCode)).toContain(
      "- Cost: $0.50 in all: Tirion $0.50 (2 Writer runs), the Prover agent $0.00 (1 call). Tirion's own savings: $0.30. All of it is estimates: the agents ran on our Team plan through Claude Code, and Tirion's amounts are its own estimates (its runs did not say which provider they used).",
    );
    expect(shortReport(onClaudeCode).footer.cost).toBe("$0.50, all of it estimates: the agents ran on our Team plan, and Tirion's runs did not say which provider they used");
    // Tirion said it ran on its Claude Code provider too.
    const allOnPlan: RunFacts = { ...facts, cost: { ...facts.cost, agentsOn: 'claude_code', tirionOn: { claude_code: 2 } } };
    expect(shortReport(allOnPlan).footer.cost).toBe('$0.50, all of it estimates: Tirion and the agents ran on our Team plan');
    expect(shortReport(facts).footer.cost).toBe('$0.50');
    expect(report).toContain('- Active 3 h 2 min of the 3 h 2 min it ran unattended; longest quiet gap 1 h 19 min (from 07:51).');
    expect(report).toContain(`- ${NEXT_RUN}\n- A run on cron \u00b7 Sat 19 Dec 2026, 07:03\u201310:05`);
    expect(report).toContain('**Bug of the run:** in `b` (src/b.ts, line 3), turning `x >= 1` into `x > 1` went unnoticed, in the best-tested file of the map (90%).');
    const restarted: RunFacts = {
      ...facts,
      restarts: [
        { stoppedAt: new Date(2026, 11, 19, 3, 12).toISOString(), pickedUpAt: new Date(2026, 11, 19, 3, 13).toISOString(), step: 4, steps: 6, stepName: 'x', redoneStages: [] },
        { pickedUpAt: new Date(2026, 11, 19, 4, 0).toISOString(), steps: 6, redoneStages: [] },
      ],
    };
    expect(renderReport(restarted)).toContain('- Restarts: 03:12 stopped, 03:13 picked up again from step 4 of 6; 04:00 started over (an earlier start had left nothing to pick up).');
    expect(shortReport(restarted).footer.restarts).toBe('2 restarts (03:12, 04:00)');
  });

  it("uses the Reporter's words when given, around the same facts", () => {
    const report = renderReport(facts, { headline: 'Morning! 2 issues fixed, 2 things for you.', wentWrong: 'Two things went sideways.', signoff: 'Back tonight.' });
    expect(report).toContain('> Morning! 2 issues fixed, 2 things for you.\n\nTwo things went sideways.\n');
    expect(report).toContain('_Back tonight._\n\n</details>');
  });

  it('says in one line which part could not be worked out, in each place that needs it, and writes the rest', () => {
    const broken: RunFacts = { ...facts, files: facts.files.map((file, index) => (index === 0 ? ({ ...file, rules: undefined } as unknown as RunFacts['files'][number]) : file)) };
    const report = renderReport(broken);
    expect(report).toMatch(/<summary>\u2705 Each pull request[^<]*<\/summary>\n\nCould not write this section: .+\.\n/);
    expect(report).toContain('**Bug of the run:**');
    const partial: RunFacts = { ...facts, hours: [], files: [], unknown: { hours: 'boom: no clock', files: 'plan.json is not JSON' } };
    const rough = renderReport(partial);
    expect(rough).toContain("<summary>\ud83d\udd50 The run hour by hour: Tirion, SonarQube and the Omega agents</summary>\n\nCould not work out the hours (boom: no clock); [night.log](night.log) has the run's own lines.");
    expect(rough).toContain('- Could not work out the files the crew worked on: the details say why.');
    expect(rough).toContain('The hours could not be worked out.');
    expect(factsOnlyWords(partial).headline).toBe('I could not work out what this run fixed or what needs you: the report says why below.');
    expect(factsOnlyComic(partial)).toMatchObject({ bestFix: 'Could not work out the best fix: the report says why below.' });
    expect(renderDiscord(partial)).toContain('- Could not work out the files the crew worked on: the details say why.');
  });

  it('renders a run where little went right: a failed gate, files to look at, no survey, nothing ready', () => {
    const rough = computeFacts(writeProblemRun(join(root, 'rough')));
    const report = renderReport(rough);
    expect(rough.runWord).toBe('night');
    expect(report).toContain('- No pull request this night is ready to merge\n- SonarQube\'s quality gate passed on 0 of 1 pull request\n');
    expect(report).toContain('- [p #7](https://github.com/o/p/pull/7) fails its SonarQube gate\n');
    expect(report).toContain('- \u26a0\ufe0f [#7](https://github.com/o/p/pull/7) `src/p.ts`: a fix for 1 issue; its quality gate failed (Needs you).');
    expect(report).toContain('- Close [#7](https://github.com/o/p/pull/7) (`src/p.ts`), or add the test: its SonarQube gate fails.');
    expect(report).toContain('Not for you: of the 4 files left unfinished, the Scout can retry the 1 it gave up on and the 3 others.');
    expect(report).toContain('No survey ran in this night, so there is no new test-strength map.');
    expect(report).toContain("Tirion's own savings: not reported.");
    // The hardest moment keeps the pull request it is about.
    expect(shortReport(rough).panels[1]?.text).toBe('p #7 fails its SonarQube gate.');
    expect(factsOnlyComic(rough)).toMatchObject({ bestFix: 'No pull request is ready to merge this night, so no best fix.', handover: '1 thing needs you, about 10 min.' });
    expect(discordText(shortReport(rough))).not.toContain('\u2705 Ready');
    expect(discordEmbeds(shortReport(rough))[0]?.fields?.map((field) => field.name)).toEqual(['\u26a0\ufe0f Needs a look']);
    const none: RunFacts = { ...rough, issuesInPullRequests: 0, pullRequests: 0 };
    expect(factsOnlyWords(none).headline).toBe('Good morning. Not my best night: I have no pull request ready for you this night, and 1 thing needs you, about 10 min.');
    expect(factsOnlyWords({ ...none, needsYouItems: 0 }).headline).toMatch(/, and nothing needs you\.$/);
  });

  it('drops the plain ` (…)` asides of a cause for the short lines and the voice, in one pass', () => {
    expect(withoutAsides('Stryker failed on 3 files (no test reaches 2 of them)')).toBe('Stryker failed on 3 files');
    expect(withoutAsides('a (b (c) d) e (f)')).toBe('a (b d) e');
    expect(withoutAsides('open (never closed')).toBe('open (never closed');
    expect(withoutAsides(' ('.repeat(5000))).toBe(' ('.repeat(5000));
  });

  it('says a planted bug in plain words, without its mutator name', () => {
    expect(plainMutant('src/b.ts:3:1 b EqualityOperator: x >= 1 \u2192 x > 1')).toBe('in `b` (src/b.ts, line 3), turning `x >= 1` into `x > 1`');
    expect(plainMutant('not a mutant')).toBeUndefined();
  });
});

describe('Discord', () => {
  it("speaks Discord's own markdown: ## and ### headings, -# small lines, a blank line between sections, under 2,000 characters", () => {
    const message = renderDiscord(facts);
    expect(message.length).toBeLessThan(2000);
    expect(message.split('\n').slice(0, 4)).toEqual(['## \u2600\ufe0f Hello', 'Here is what happened during the run.', '-# Sat 19 Dec 2026 \u00b7 07:03\u201310:05 ' + facts.zone + ' \u00b7 cron', '']);
    for (const heading of ['### \u2705 Done', '### \u26a0\ufe0f What went wrong', '### \ud83d\ude4b Needs you \u00b7 about 10 min', '### \ud83d\udd50 Every hour', '### \ud83c\udf9e\ufe0f The run in 4 panels']) {
      expect(message).toContain(`\n\n${heading}\n`);
    }
    expect(message).toContain('- Review and merge 1 pull request (links in the card below)');
    expect(message).toContain('\n\n-# \ud83c\udfa7 Voice note attached \u00b7 \ud83d\udcc4 Full report: runs/run/morning-report.md \u00b7 no restarts \u00b7 cost $0.50');
    expect(message).toContain('\ud83d\udee0\ufe0f **#4** A fix for 2 SonarQube issues in `a.ts`');
  });

  it('puts every pull request link in a card under it, Ready to merge and Needs a look, grouped by repo, within the limits', () => {
    const short = shortReport(facts);
    expect(discordEmbeds(short)).toEqual([{ title: '\ud83d\udd17 This run\u2019s pull requests', color: 0x23a55a, fields: [{ name: '\u2705 Ready to merge', value: '**cron** [#4](https://github.com/o/cron/pull/4)' }] }]);
    // 30 ready and 30 failing pull requests across 3 repos still fit, text and card.
    const [file] = facts.files;
    if (file === undefined) throw new Error('the fixture has a file');
    const many: RunFacts['files'] = Array.from({ length: 60 }, (_, index) => {
      const repo = `github.com/o/repo-with-a-long-name-${String(index % 3)}`;
      const prUrl = `https://${repo}/pull/${String(1000 + index)}`;
      const gate = { ...(file.gate as NonNullable<typeof file.gate>), issues: index < 30 ? 0 : 2 };
      return { ...file, repo, prNumber: 1000 + index, prUrl, file: `src/a${String(index)}.ts`, gate, ready: index < 30 };
    });
    const busy: RunFacts = { ...facts, files: many, repos: [0, 1, 2].map((index) => `github.com/o/repo-with-a-long-name-${String(index)}`), readyPullRequests: 30, openedPullRequests: 60, gatesPassed: 60 };
    const big = shortReport(busy);
    const text = discordText(big);
    const embeds = discordEmbeds(big);
    expect(discordLimits(discordPayload(text, embeds))).toEqual([]);
    const linked = JSON.stringify(embeds).match(/\]\(https:\/\/github\.com\/o\/repo-with-a-long-name-\d\/pull\/\d+\)/g) ?? [];
    const more = /and (\d+) more pull requests? in morning-report\.md/.exec(JSON.stringify(embeds));
    expect(linked.length + Number(more?.[1] ?? 0)).toBe(60);
    expect(embeds[0]?.fields?.some((field) => field.name.startsWith('\u26a0\ufe0f Needs a look'))).toBe(true);
    expect(embeds[0]?.color).toBe(0xe3a008);
  });

  it('checks a message against every Discord limit', () => {
    expect(discordLimits({ content: 'x'.repeat(2001) })).toEqual(['the text has 2001 characters, over 2000']);
    const field = { name: 'n', value: 'v'.repeat(1025) };
    expect(discordLimits({ content: '', embeds: [{ title: 't', fields: [field] }] })).toEqual(['embed 1: a field value of 1025 characters']);
    expect(discordLimits({ content: '', embeds: [{ fields: Array.from({ length: 26 }, () => ({ name: 'n', value: 'v' })) }] })).toEqual(['embed 1: 26 fields, over 25']);
    expect(discordLimits({ content: '', embeds: Array.from({ length: 7 }, () => ({ description: 'd'.repeat(1000) })) })).toEqual(['the embeds hold 7000 characters, over 6000']);
  });
});

describe('the comic strip', () => {
  it("uses the Reporter's panels when given, without the time or pull request they start with", () => {
    const comic = { start: '07:03: We clocked in.', hardest: 'The Prover agent could not run 2 times.', bestFix: '#4: got its fix.', handover: 'Coffee, then 2 things.' };
    const short = shortReport(facts, { headline: 'Hi.', comic });
    expect(short.panels.map((panel) => `${panel.tag} ${panel.text}`)).toEqual([
      '07:03 We clocked in.',
      '07:16\u201307:50 The Prover agent could not run 2 times.',
      '#4 Got its fix.',
      '10:05 Coffee, then 2 things.',
    ]);
    expect(panelWords('00:12\u201300:15: x')).toBe('X');
    expect(panelWords('#6 in hono: y')).toBe('Y');
    expect(panelWords('#7 fails its gate.')).toBe('#7 fails its gate.');
    // Words that only repeat the panel's tag lose it: `Actual #6 got …` under `actual #6` (Run 2).
    const repeated = shortReport(facts, { headline: 'Hi.', comic: { ...comic, bestFix: '#4 got 2 issues out.' } });
    expect(repeated.panels[2]?.text).toBe('Got 2 issues out.');
  });

  it('only ever picks a ready pull request for the best fix: a panel about another gives way to the facts', () => {
    expect(bestFixStands(facts, '#4 got its fix for a.ts')).toBe(true);
    expect(bestFixStands(facts, '#14 got its fix for xlsx2csv.ts')).toBe(false);
    // Before SonarQube confirmed it after the merge, nothing is "fixed".
    expect(bestFixStands(facts, '#4 fixed a.ts')).toBe(false);
    const notReady: RunFacts = { ...facts, files: facts.files.map((file) => ({ ...file, ready: false })) };
    const { bestFix, ...rest } = notReady;
    expect(bestFix).toBeDefined();
    expect(bestFixStands(rest, 'a.ts got its fix')).toBe(true);
    expect(bestFixStands(rest, '#4 got its fix, and it is ready')).toBe(false);
    const short = shortReport(facts, { headline: 'Hi.', comic: { start: 's', hardest: 'h', bestFix: '#9 the best of all', handover: 'h' } });
    expect(short.panels[2]?.text).toBe(factsOnlyComic(facts).bestFix);
  });
});

describe('the voice note', () => {
  it('reads the short version in its order: what was done, what went wrong, what needs you, with its numbers', () => {
    const short = shortReport(facts);
    const lines = voiceLines(short);
    expect(lines.map((line) => line.text)).toEqual([
      // A daytime run: only a night says good morning.
      "Hello, this is the Graveyard Shift's Reporter.",
      'Done: 1 pull request ready to merge, for 2 SonarQube issues; SonarQube confirms a fix after the merge.',
      "SonarQube's quality gate passed on the 1 pull request.",
      'The tests caught 6 of 7 planted bugs before, and 7 of 7 after.',
      'What went wrong: the tests could not catch 1 planted bug in 1 file.',
      "The Prover agent could not run 2 times, because its model has no price in the budget's price table.",
      'Needs you, about 10 minutes: review and merge 1 pull request; decide on 1 planted bug in 1 file.',
      'The written report has every detail. Have a good day.',
    ]);
    expect(lines.filter((line) => line.keep).map((line) => line.topic)).toEqual(['opening', 'done', 'wrong', 'needs']);
    const numbers = new Set(numbersIn(discordText(short)));
    for (const line of lines) for (const number of numbersIn(line.text)) expect(numbers).toContain(number);
    expect(voiceScript(short).split(' ').length).toBeLessThanOrEqual(VOICE_MAX_WORDS);
    expect(voiceScript(shortReport({ ...facts, runWord: 'night' }))).toMatch(new RegExp(`^${VOICE_OPENING} .* Have a good morning\\.$`));
  });

  it('leaves out the sign-off first, then the rest of the good news, then the later bad news; never the first of each or what needs you', () => {
    const short = shortReport(facts);
    const long = { ...short, needs: [{ md: 'x', say: `Review ${'word '.repeat(60)}` }] };
    expect(voiceLines(long).map((line) => line.topic)).toEqual(['opening', 'done', 'wrong', 'wrong', 'needs']);
    const endless = { ...short, needs: [{ md: 'x', say: `Review ${'word '.repeat(200)}` }] };
    expect(voiceLines(endless).map((line) => line.topic)).toEqual(['opening', 'done', 'wrong', 'needs']);
  });
});
