// The tests line never says more than the records: when a pull request's newest reading shows surviving-mutant issues
// (planted bugs on its changed lines that no test catches, which is why its gate fails, like Run 2's #3 on line 506),
// the line says so in the same sentence, from the same facts on every surface: the report, Discord, the email, the
// voice note and the Night Board.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { saveNightBoard } from '../../src/board/page.ts';
import { BoardReader } from '../../src/board/read.ts';
import { Secrets } from '../../src/env.ts';
import { NightLog } from '../../src/log.ts';
import { renderEmail } from '../../src/report/email.ts';
import { computeFacts, isSurvivingMutant, missedByCi } from '../../src/report/facts.ts';
import { spokenLines, writeMorningReport } from '../../src/report/morning-report.ts';
import { renderReport } from '../../src/report/render.ts';
import { discordText, missedWords, shortReport } from '../../src/report/short.ts';
import { at, writeRun } from '../helpers/run-fixture.ts';

const PR = 'https://github.com/o/cron/pull/4';
const LINE = `Tests: 6 of 7 planted bugs caught before, **7 of 7** after; then CI found 1 more on [cron #4](${PR})'s changed lines that no test catches`;
const SAID = "The tests caught 6 of 7 planted bugs before, and 7 of 7 after; then CI found 1 more on cron number 4's changed lines that no test catches.";

let root: string;
let runDir: string;

/** Watch mode's newest reading of #4: its checks passed, but its gate fails on a planted bug no test catches. */
function addSurvivor(dir: string): void {
  new NightLog({ dir, now: () => at(10, 6) }).say('watch', '#4 (src/a.ts) at 88a2a4e: FAILED (1 of 1 checks passed; SonarQube gate ERROR; 1 open issue)', {
    type: 'watch.pr',
    data: {
      fileId: 'cron-a',
      prNumber: 4,
      state: 'failed',
      headSha: '88a2a4ebbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      checks: 'passed',
      gate: 'ERROR',
      issues: 1,
      issueDetails: [{ rule: 'external_stryker:surviving-mutant', line: 12, message: 'The tests miss a planted bug: changing `a` to `b` (EqualityOperator) fails no test. Add a test that catches it.' }],
    },
  });
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-missed-'));
  runDir = writeRun(join(root, 'run'));
  addSurvivor(runDir);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('planted bugs CI found on the changed lines that no test catches', () => {
  it("are a fact: each pull request's newest reading's surviving-mutant issues", () => {
    const facts = computeFacts(runDir);
    expect(facts.testsAfter).toEqual({ caught: 7, total: 7 });
    expect(facts.testsMissedByCi).toEqual({ count: 1, prs: [{ prNumber: 4, repo: 'github.com/o/cron', prUrl: PR, count: 1 }] });
    expect(isSurvivingMutant({ rule: 'external_stryker:surviving-mutant' })).toBe(true);
    expect(isSurvivingMutant({ rule: 'surviving-mutant' })).toBe(true);
    expect(isSurvivingMutant({ rule: 'typescript:S2310' })).toBe(false);
    // A run whose newest readings show none says nothing more.
    const clean = computeFacts(writeRun(join(root, 'clean')));
    expect(clean.testsMissedByCi).toBeUndefined();
    expect(missedWords(clean, true)).toBe('');
    expect(shortReport(clean).testsLine).toBe('Tests: 6 of 7 planted bugs caught before, **7 of 7** after.');
  });

  it('names each pull request, linked, and counts them all', () => {
    const two = { testsMissedByCi: { count: 3, prs: [{ prNumber: 3, repo: 'a', prUrl: 'https://github.com/o/a/pull/3', count: 1 }, { prNumber: 5, repo: 'a', count: 2 }] } };
    // The repo before every number: numbers repeat across repos.
    expect(missedWords(two, true)).toBe('; then CI found 3 more on the changed lines of [a #3](https://github.com/o/a/pull/3) and a #5 that no test catches');
    expect(missedWords(two, false)).toBe('; then CI found 3 more on the changed lines of a #3 and a #5 that no test catches');
    expect(missedByCi([{ repo: 'a' }])).toEqual([]);
  });

  it('are said in the same sentence as the tests line on every surface: the report, Discord, the email and the voice note', () => {
    const facts = computeFacts(runDir);
    const short = shortReport(facts);
    const tests = short.done.find((item) => item.md.startsWith('Tests:'));
    expect(tests).toEqual({ md: LINE, say: SAID });
    expect(short.testsLine).toBe(`${LINE}.`);
    expect(renderReport(facts)).toContain(`- ${LINE}\n`);
    const discord = discordText(short);
    expect(discord).toContain(`- ${LINE.replace(`(${PR})`, `(<${PR}>)`)}\n`);
    const { html } = renderEmail(facts, short, discord);
    expect(html).toContain(`>cron #4</a>'s changed lines that no test catches.`);
    expect(spokenLines(short, discord).map((line) => line.text)).toContain(SAID);
  });

  it('and on the Night Board, which reads the report back', async () => {
    await writeMorningReport({
      runDir,
      secrets: new Secrets({}),
      model: 'claude-opus-5-5',
      webhookEnv: 'DISCORD_WEBHOOK_URL',
      useModel: false,
      post: false,
      makeVoiceNote: (voice) => {
        const path = join(voice.dir, 'morning-report.m4a');
        writeFileSync(path, 'audio');
        return Promise.resolve({ made: true, path });
      },
    });
    const reader = new BoardReader(runDir);
    expect(reader.board({ at: reader.end() }).top?.top.done).toContain(LINE);
    expect(readFileSync(saveNightBoard(runDir), 'utf8')).toContain(`<a href="${PR}">cron #4</a>'s changed lines that no test catches`);
  });

  it.skipIf(!existsSync('runs/2026-12-20-2245/events.jsonl'))("on Run 2 itself: #3's planted bug on line 506", () => {
    const facts = computeFacts('runs/2026-12-20-2245');
    expect(facts.testsMissedByCi).toEqual({ count: 1, prs: [{ prNumber: 3, repo: 'github.com/YashSoni998265/actual', prUrl: 'https://github.com/YashSoni998265/actual/pull/3', count: 1 }] });
    expect(shortReport(facts).done.map((item) => item.md)).toContain(
      "Tests: 51 of 59 planted bugs caught before, **59 of 59** after; then CI found 1 more on [actual #3](https://github.com/YashSoni998265/actual/pull/3)'s changed lines that no test catches",
    );
  });
});
