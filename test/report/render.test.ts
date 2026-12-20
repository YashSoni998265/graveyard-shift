// The morning report's three formats from one set of facts: the full report in its fixed order, the Discord message
// (at most 15 lines) and the voice note's script (about 30 seconds).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunFacts, computeFacts } from '../../src/report/facts.ts';
import { DISCORD_MAX_LINES, VOICE_MAX_WORDS, factsOnlyWords, renderDiscord, renderReport, voiceScript } from '../../src/report/render.ts';
import { writeRun } from '../helpers/run-fixture.ts';

let root: string;
let facts: RunFacts;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-render-'));
  facts = computeFacts(writeRun(join(root, 'run')));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the morning report', () => {
  it('opens with the three numbers and how long it ran, then keeps its sections in order, what went wrong second', () => {
    const report = renderReport(facts);
    expect(report).toMatch(
      /^# Morning report: run\n\n> Good morning\. I planted 12 bugs in your code, fixed 2 SonarQube issues, and refused to touch 1 file\. I worked 3 h 2 min without anyone touching me\.\n/,
    );
    const order = ['What went wrong', 'What was done', 'hour by hour', 'The test-strength map', 'Needs you', 'Suggestions', 'Cost', 'Time'].map((title) => report.indexOf(title));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('gives each pull request its proof, its gate status next to the commit SHA, and a link to the checks', () => {
    const report = renderReport(facts);
    expect(report).toContain(
      '- [#4](https://github.com/o/cron/pull/4) `src/a.ts` (o/cron): fixes 2 SonarQube issues (I1, I2); green; gate PASSED (SonarQube OK, 0 open issues) at `88a2a4e` ' +
        '([checks](https://github.com/o/cron/pull/4/checks)); commits tests `26da161`, fix `88a2a4e`.',
    );
    expect(report).toContain('  - Proof: after the fix: 5 of 5 on the changed lines; Prover task A: 4 checks passed, 0 failed, 0 skipped; Prover task B: 3 checks passed, 0 failed, 1 skipped.');
  });

  it('shows the run hour by hour, an idle hour plainly', () => {
    const report = renderReport(facts);
    expect(report).toContain('| 07:00 | 2 | 13 | 3 | 1 | 1 | 1 | 0 \u00b7 1 \u00b7 0 | 12 |  |');
    expect(report).toContain('| 08:00 | 0 | 0 | 0 | 0 | 0 | 0 | 0 \u00b7 0 \u00b7 0 | 0 | **idle: nothing ran** |');
    expect(report).toContain('| 09:00 | 0 | 0 | 1 | 0 | 1 | 1 | 0 \u00b7 0 \u00b7 0 | 0 |  |');
  });

  it('says what a waiting file waits for, with the reason for each mutant, never "gave up"', () => {
    const report = renderReport(facts);
    expect(report).toContain('- `src/fields/CronField.ts` (o/cron): waiting for you: approve 1 mutant (npm run approve), about 2 min each.');
    expect(report).toContain(`  - \`src/fields/CronField.ts:95:3 CronField.constructor ObjectLiteral: { rawValue: '' } \u2192 {}\` \u2014 the Prover agent could not run for this file, so it gave no reason`);
    expect(report).toContain('About 12 minutes in all:');
    expect(report).not.toMatch(/CronField\.ts.*gave up/);
  });

  it('says a mutant was approved by a person, with their reason, never "approved as harmless"', () => {
    const decided: RunFacts = {
      ...facts,
      files: facts.files.map((file) => ({
        ...file,
        waiting: file.waiting.map((note) => ({ ...note, proverWhy: 'out of the tests\u2019 reach: only IS_TESTING switches to it', decision: { status: 'approved' as const, reviewer: 'yash', reason: 'not equivalent, but unreachable in tests' } })),
      })),
    };
    const report = renderReport(decided);
    expect(report).toContain('its 1 mutant waited for you; since then a person decided:');
    expect(report).toContain('the Prover: out of the tests\u2019 reach: only IS_TESTING switches to it \u2014 approved by a person (yash): \u201cnot equivalent, but unreachable in tests\u201d');
    expect(report).not.toContain('harmless');
  });

  it('keeps suggestions in their own section, and cost, savings and times from the records', () => {
    const report = renderReport(facts);
    expect(report).toContain("- Get the Prover agent running again: without it the hand-backs carry the code's bare check results (no price for prover).");
    expect(report).toContain('- Write tests for c in src/c.ts: 40 planted bugs there went unnoticed.');
    expect(report).toContain('- Tirion: $0.50 for 2 Writer runs (its own reported cost).');
    expect(report).toContain("- Tirion's own savings: $0.30.");
    expect(report).toContain('Ran 3 h 2 min unattended, 07:03 to 10:05; active 3 h 2 min; longest quiet gap 1 h 19 min (from 07:51).');
    expect(report).toContain('**Bug of the night:** `src/b.ts:3:1 b EqualityOperator: x >= 1 \u2192 x > 1`: it slipped past the best-tested file of the map, src/b.ts (90%).');
  });

  it("uses the Reporter's words when given, around the same facts", () => {
    const report = renderReport(facts, { headline: 'Morning! 12 bugs planted, 2 issues fixed, 1 file left for you.', wentWrong: 'Two things went sideways.', signoff: 'Back tonight.' });
    expect(report).toContain('> Morning! 12 bugs planted, 2 issues fixed, 1 file left for you.');
    expect(report).toContain('## \u26a0\ufe0f What went wrong\n\nTwo things went sideways.\n');
    expect(report).toMatch(/_Back tonight\._\n$/);
  });
});

describe('the short versions', () => {
  it('fits the Discord message in 15 lines', () => {
    const message = renderDiscord(facts);
    expect(message.split('\n').length).toBeLessThanOrEqual(DISCORD_MAX_LINES);
    expect(message).toContain('\u2705 #4 src/a.ts: gate passed at 88a2a4e https://github.com/o/cron/pull/4');
    expect(message).toContain('\ud83d\ude4b src/fields/CronField.ts: waiting for you: approve 1 mutant (npm run approve)');
    const many: RunFacts = { ...facts, files: Array.from({ length: 30 }, (_, index) => ({ ...facts.files[0], prNumber: index }) as RunFacts['files'][number]) };
    const cut = renderDiscord(many).split('\n');
    expect(cut).toHaveLength(DISCORD_MAX_LINES);
    expect(cut.at(-1)).toMatch(/^\u2026 and \d+ more lines in morning-report\.md$/);
  });

  it('reads the headline and what needs a person in about 30 seconds', () => {
    const script = voiceScript(facts);
    expect(script).toBe(`${factsOnlyWords(facts).headline} Needs you: 1 pull request to review and 1 mutant to decide on.`);
    expect(voiceScript(facts, { headline: 'word '.repeat(200) }).split(' ').length).toBeLessThanOrEqual(VOICE_MAX_WORDS);
  });
});
