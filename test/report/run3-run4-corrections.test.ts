// The lines Claude's second check found untrue in the rewritten reports of Run 3 (runs/2026-12-22) and Run 4
// (runs/2026-12-22-2318), read from those runs' own records and their confirmed.json and found-later.json:
//   1. every opened pull request stands in exactly one group: Needs a look, Merged, Closed, or Checks still running;
//   2. no contributor's email address is kept in a run's records (a gitleaks rule stops one);
//   3. the cause found the next morning comes first; 4. a closed pull request says why; 5. the Tirion runs that stopped
//   early cost what was spent on them; 6. the 04:19 drop is said as it was; 7. a merged pull request whose issue is still
//   open says so; 8. one short line per hand-back; 9. an issue SonarQube closed belongs to one pull request only.
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Opened, type PullRequestState, fixedByWhich } from '../../src/report/confirm.ts';
import { type RunFacts, backLine, backSentence, computeFacts, fixedElsewhereWords } from '../../src/report/facts.ts';
import { causeLine, renderReport } from '../../src/report/render.ts';
import { discordEmbeds, pullRequestSections, shortReport, voiceLines } from '../../src/report/short.ts';

const RUN3 = 'runs/2026-12-22';
const RUN4 = 'runs/2026-12-22-2318';
const haveRun3 = existsSync(join(RUN3, 'confirmed.json'));
const haveRun4 = existsSync(join(RUN4, 'confirmed.json'));

function facts(run: string): RunFacts {
  return computeFacts(run);
}

/** Each opened pull request's group, by `repo #number`. */
function groups(all: RunFacts): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const section of pullRequestSections(shortReport(all))) {
    for (const link of section.links) {
      const key = `${link.repo} #${String(link.number)}`;
      found.set(key, [...(found.get(key) ?? []), section.state]);
    }
  }
  return found;
}

function opened(all: RunFacts): string[] {
  return all.files.filter((file) => file.prNumber !== undefined).map((file) => `${file.repo.split('/').at(-1) ?? ''} #${String(file.prNumber)}`);
}

describe('1. every opened pull request stands in exactly one group', () => {
  it.skipIf(!haveRun3)('Run 3: 2 need a look and 12 are merged, each with what SonarQube confirmed; none is still running', () => {
    const all = facts(RUN3);
    const found = groups(all);
    for (const pr of opened(all)) expect(found.get(pr), pr).toHaveLength(1);
    expect([...found.keys()].sort()).toEqual(opened(all).sort());
    const short = shortReport(all);
    expect([short.look.length, short.merged.length, short.closed.length, short.pending.length, short.ready.length]).toEqual([2, 12, 0, 0, 0]);
    expect(short.merged.find((link) => link.repo === 'hono' && link.number === 10)?.note).toBe('its issue is still open');
    expect(short.merged.find((link) => link.repo === 'hono' && link.number === 7)?.note).toBe('2 issues fixed');
    expect(short.merged.find((link) => link.repo === 'actual' && link.number === 9)?.note).toBe('1 issue fixed');
    expect(discordEmbeds(short)[0]?.fields?.map((field) => field.name)).toEqual(['\u26a0\ufe0f Needs a look', '\ud83d\udfe3 Merged']);
  });

  it.skipIf(!haveRun4)('Run 4: 1 needs a look, 5 are merged and hono #12 is closed', () => {
    const all = facts(RUN4);
    const found = groups(all);
    for (const pr of opened(all)) expect(found.get(pr), pr).toHaveLength(1);
    expect([...found.keys()].sort()).toEqual(opened(all).sort());
    const short = shortReport(all);
    expect([short.look.length, short.merged.length, short.closed.length, short.pending.length, short.ready.length]).toEqual([1, 5, 1, 0, 0]);
    expect(short.closed).toEqual([expect.objectContaining({ repo: 'hono', number: 12, note: 'its new regex was as slow as the old one' })]);
    expect(discordEmbeds(short)[0]?.fields?.map((field) => field.name)).toEqual(['\u26a0\ufe0f Needs a look', '\ud83d\udfe3 Merged', '\u2716\ufe0f Closed']);
  });
});

describe('2. no contributor email address in a run folder', () => {
  const config = readFileSync('.gitleaks.toml', 'utf8');
  const source = /^regex = '''(.+)'''$/m.exec(config.slice(config.indexOf('id = "contributor-email-in-author"')))?.[1] ?? '';
  const rule = new RegExp(source, 'g');

  it('gitleaks finds an address in an author field, at any level of JSON escaping, and never "(author)"', () => {
    expect(source).not.toBe('');
    // The sample address is built from parts, so this file holds none for the rule to find.
    const address = ['jane', 'example.com'].join('@');
    expect(`"author":"${address}"`.match(rule)).toHaveLength(1);
    expect(String.raw`{\"author\":\"${address}\",\"x\":1}`.match(rule)).toHaveLength(1);
    expect(String.raw`\\\"author\\\":\\\"${address}\\\"`.match(rule)).toHaveLength(1);
    expect(String.raw`\"author\":\"(author)\"`.match(rule)).toBeNull();
  });

  it.skipIf(!haveRun4)("Run 4's files hold \"(author)\", never an address", () => {
    const files = execFileSync('git', ['ls-files', RUN4], { encoding: 'utf8' }).split('\n').filter((path) => /\.(jsonl?|md|txt|html)$/.test(path));
    expect(files.length).toBeGreaterThan(0);
    for (const path of files) expect(readFileSync(path, 'utf8').match(rule), path).toBeNull();
  });
});

describe.skipIf(!haveRun4)("Run 4's What went wrong", () => {
  it('3. puts the cause found the next morning first everywhere, with a small letter after the colon', () => {
    const all = facts(RUN4);
    const line = "Found the next morning: our own survey broke Actual's test run, so 6 files were given up";
    expect(all.causes[0]?.kind).toBe('found_later:0');
    const short = shortReport(all);
    expect(short.wentWrong[0]?.md).toBe(line);
    expect(voiceLines(short).find((entry) => entry.topic === 'wrong')?.text).toBe(`What went wrong: found the next morning: our own survey broke Actual's test run, so 6 files were given up.`);
    expect(all.causes[0]?.text).toBe("found the next morning: our own survey broke Actual's test run, so 6 files were given up");
    expect(renderReport(all)).toContain(`\n\n- ${line}. Cost: 6 pull requests`);
  });

  it('4. says why hono #12 was closed without merging', () => {
    expect(facts(RUN4).causes.map((cause) => cause.text)).toContain('hono #12 was closed without merging: its new regex was as slow as the old one');
  });

  it('5. says what the stopped Tirion runs cost, and that the Prover checked what each one left', () => {
    const all = facts(RUN4);
    const stopped = all.causes.find((cause) => cause.kind === 'tirion_stopped');
    expect(stopped === undefined ? '' : causeLine(stopped, all.timeZone)).toBe(
      '- 22 of 55 Tirion runs stopped early; 20 of them had left a command running in the background. Cost: $11.36 was spent on them; the Prover checked what each one left.',
    );
  });

  it('8. gives each hand-back one line of at most 160 characters: its time, its check and one short sentence', () => {
    const report = renderReport(facts(RUN4));
    const byFile = report.slice(report.indexOf('**File by file**'), report.indexOf('Working as designed'));
    const lines = byFile.split('\n').filter((line) => line !== '');
    for (const line of lines.slice(1, -1)) expect(line, line.slice(0, 80)).toMatch(/^(?: {2}| {4})?- /);
    const backs = lines.filter((line) => /^ {4}- \d\d:\d\d \u201c/.test(line));
    expect(backs.length).toBeGreaterThan(10);
    // The line as written, before markdown escaping (`&gt;`, `\_`), is at most 160 characters.
    const unescaped = (line: string): string => line.slice(6).replaceAll(/\\([\\`*_[\]|])/g, '$1').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
    for (const line of backs) expect(unescaped(line).length, line).toBeLessThanOrEqual(160);
    expect(backs).toContain('    - 00:39 \u201cfull suite passes\u201d: 110 test files and 1396 tests failed');
    expect(backs).toContain('    - 01:44 \u201cfull suite passes\u201d: the whole suite timed out');
  });
});

describe.skipIf(!haveRun3)("Run 3's lines", () => {
  it('6. says the 04:19 drop as it was: once, and watch mode could not read any of its 15 pull requests', () => {
    const all = facts(RUN3);
    const panel = 'The network dropped, and watch mode could not read any of its 15 pull requests; I stared at the wall until it came back.';
    // The Reporter's own panel gives way to it.
    const short = shortReport(all, { headline: 'Hi.', comic: { start: 's', hardest: 'The network kept dropping.', bestFix: 'b', handover: 'h' } });
    expect(short.panels[1]).toMatchObject({ tag: '04:19', text: panel });
    const network = all.causes.find((cause) => cause.kind === 'network');
    expect(network?.text).toContain(': watch mode could not read any of its 15 pull requests');
    expect(renderReport(all)).not.toContain('could not read a pull request 15 times');
  });

  it('7. says of hono #10 that it was merged and its issue is still open on main, and nothing about 0 fixed', () => {
    const report = renderReport(facts(RUN3));
    expect(report).toMatch(/\[#10\]\([^)]*\/hono\/pull\/10\) `[^`]+` \(hono\): merged; its issue is still open on main\./);
    expect(report).not.toContain('0 issues fixed');
  });
});

describe('8. one short sentence for what a check said', () => {
  it("says Vitest's summary, a timeout, or the first line", () => {
    expect(backSentence('the whole suite failed:\n · A 1\n Test Files  110 failed | 242 passed (355)\n      Tests  1396 failed | 4232 passed (5658)')).toBe('110 test files and 1396 tests failed');
    expect(backSentence('the whole suite failed (timed out): \u2713 a.test.ts (3 tests)')).toBe('the whole suite timed out');
    expect(backSentence('task A changed nothing\nmore')).toBe('task A changed nothing');
    const line = backLine({ at: '2026-12-22T18:00:00.000Z', check: 'every mutant on the changed lines is caught', detail: `the fix adds untested logic: ${'x'.repeat(300)}` }, 'UTC');
    expect(line.length).toBeLessThanOrEqual(160);
    expect(line).toMatch(/^18:00 \u201cevery mutant on the changed lines is caught\u201d: the fix adds untested logic: x+\u2026$/);
  });
});

describe('9. an issue SonarQube closed belongs to one pull request only', () => {
  const repo = 'github.com/YashSoni998265/cron-parser';
  const states: Readonly<Record<number, PullRequestState>> = {
    5: { state: 'MERGED', mergedAt: '2026-12-19T10:00:00Z' },
    8: { state: 'MERGED', mergedAt: '2026-12-22T12:05:00Z' },
    9: { state: 'MERGED', mergedAt: '2026-12-22T13:00:00Z' },
  };
  const state = (_repo: string, number: number): Promise<PullRequestState> => Promise.resolve(states[number] ?? { state: 'OPEN' });
  const runOf = (number: number, run: string): Opened => ({ repo, number, run });
  const opened = new Map([['K', [runOf(5, '2026-12-19'), runOf(8, '2026-12-22'), runOf(9, '2026-12-23')]]]);

  it('gives it to the last one merged before SonarQube closed it, and says so for the earlier one', async () => {
    // Run 1's #5 planned it too; SonarQube closed it at 12:08 on 22 Dec, right after Run 3's #8.
    const owner = await fixedByWhich('K', { repo, number: 5, run: '' }, opened, '2026-12-22T12:08:55+0000', state);
    expect(owner).toEqual({ repo, number: 8, mergedAt: '2026-12-22T12:05:00Z', run: '2026-12-22' });
    if (owner === undefined) throw new Error('no owner');
    expect(fixedElsewhereWords('2026-12-19T10:00:00Z', owner)).toBe('still open after this merge, fixed later by cron-parser #8');
    // #8's own answer: it is the owner.
    expect(await fixedByWhich('K', { repo, number: 8, run: '' }, opened, '2026-12-22T12:08:55+0000', state)).toMatchObject({ number: 8 });
    // A merge after SonarQube closed it did not fix it.
    expect(fixedElsewhereWords('2026-12-22T13:00:00Z', owner)).toBe('fixed before this merge, by cron-parser #8');
    // No close date: the issue's own pull request keeps it.
    expect(await fixedByWhich('K', { repo, number: 5, run: '' }, opened, undefined, state)).toBeUndefined();
  });

  it.skipIf(!existsSync('runs/2026-12-19/confirmed.json'))("Run 1's cron-parser #5 fixed neither of the two issues #8 fixed", () => {
    const confirmed = JSON.parse(readFileSync('runs/2026-12-19/confirmed.json', 'utf8')) as { issues: { key: string; answer: string; fixedBy?: { number: number } }[] };
    for (const key of ['AaKAKGHhi1fEi6AzsH-C', 'AaKAKGHhi1fEi6AzsH-D']) expect(confirmed.issues.find((issue) => issue.key === key)).toMatchObject({ answer: 'fixed elsewhere', fixedBy: { number: 8 } });
    expect(confirmed.issues.filter((issue) => issue.answer === 'fixed')).toHaveLength(13);
  });
});

// The third check: the repo before every pull request number, the Prover agent's one missing answer, the times of a
// merge and a close after the night, and a best-fix panel that does not say its pull request twice.
describe('the third check', () => {
  /** Every `#N` in a text that has no repo name before it. */
  const bare = (text: string): string[] => [...text.matchAll(/(?:([\w.-]{1,100}) )?#(\d{1,6})\b/g)].filter((match) => !['actual', 'hono', 'cron-parser'].includes((match[1] ?? '').toLowerCase())).map((match) => match[0]);

  it.skipIf(!haveRun3 || !haveRun4)('1. names every pull request with its repo: the short versions, the voice notes, the cards, the boards and the causes', () => {
    for (const run of [RUN3, RUN4]) {
      const all = facts(run);
      const short = shortReport(all);
      const words = [...short.done, ...short.wentWrong, ...short.needs].map((entry) => `${entry.md}\n${entry.say}`).join('\n');
      expect(bare(words.replaceAll(/number (\d+)/g, '#$1')), run).toEqual([]);
      expect(bare(all.causes.map((cause) => `${cause.text} ${cause.cost}`).join('\n')), run).toEqual([]);
      for (const section of pullRequestSections(short)) for (const link of section.links) expect(link.repo, run).not.toBe('');
      for (const field of discordEmbeds(short)[0]?.fields ?? []) expect(field.value).toMatch(/^\*\*(actual|hono|cron-parser)\*\*/);
    }
    expect(shortReport(facts(RUN4)).wentWrong[1]?.say).toBe('Actual number 16 fails its SonarQube gate.');
    expect(shortReport(facts(RUN3)).needs[0]?.md).toBe('Fix or close actual #14 \u00b7 re-run or close actual #15');
  });

  it.skipIf(!haveRun4)('2. says the Prover agent gave no answer once, at 00:48, and answered again at 00:56; and suggests nothing about it', () => {
    const all = facts(RUN4);
    const cause = all.causes.find((item) => item.kind === 'prover_agent');
    expect(cause === undefined ? '' : causeLine(cause, all.timeZone)).toBe(
      '- The Prover agent gave no answer once, at 00:48. Cost: its reason on one hand-back; fixed: it answered again at 00:56.',
    );
    expect(renderReport(all)).not.toContain('Get the Prover agent running again');
    expect(renderReport(all, { headline: 'Hi.', suggestions: ['Get the Prover agent running again: it could not run once.', 'Write tests for x.'] })).not.toContain('Get the Prover agent running again');
  });

  it.skipIf(!haveRun3 || !haveRun4)('3. gives a merge or a close after the night its own time, with its date, as GitHub says', () => {
    expect(renderReport(facts(RUN3))).toContain('  - 22 Dec 17:37 hono #10 on src/router/reg-exp-router/trie.ts was merged, but SonarQube still shows 1 issue open on main;');
    expect(renderReport(facts(RUN4))).toContain('  - 23 Dec 08:21 hono #12 on src/router/reg-exp-router/trie.ts was closed without merging: its new regex was as slow as the old one;');
  });

  it.skipIf(!haveRun4)('4. never says the best fix\'s pull request twice: the tag stands before the words', () => {
    const all = facts(RUN4);
    const panel = (bestFix: string): string => shortReport(all, { headline: 'Hi.', comic: { start: 's', hardest: 'h', bestFix, handover: 'h' } }).panels[2]?.text ?? '';
    expect(shortReport(all).panels[2]?.tag).toBe('hono #13');
    expect(panel('In hono #13, node.ts lost a loop that could only ever go round once.')).toBe('node.ts lost a loop that could only ever go round once.');
    expect(panel('In node.ts on hono #13, a loop that could only ever go round once stopped pretending.')).toBe('In node.ts, a loop that could only ever go round once stopped pretending.');
    // A panel cut short at its limit gives way to the facts-only one.
    expect(panel(`node.ts lost a loop ${'x'.repeat(170)}\u2026`)).not.toMatch(/\u2026$/);
    // A time inside a sentence stays.
    const handover = shortReport(all, { headline: 'Hi.', comic: { start: 's', hardest: 'h', bestFix: 'b', handover: 'Time ran out at 06:55 with 6 files not started.' } }).panels[3]?.text;
    expect(handover).toBe('Time ran out at 06:55 with 6 files not started.');
  });
});
