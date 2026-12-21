// The Reporter agent writes the words around the facts; a checker rejects words holding a number (or a commit SHA) that
// is not in the facts, and the report keeps its facts-only wording then.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secrets } from '../../src/env.ts';
import { NightLog } from '../../src/log.ts';
import { type RunFacts, computeFacts } from '../../src/report/facts.ts';
import { factsOnlyWords, renderReport } from '../../src/report/render.ts';
import { allowedFacts, numbersIn, parseWords, reporterWords, unknownNumbers } from '../../src/roles/reporter.ts';
import { NightBudget } from '../../src/state/budget.ts';
import { writeRun } from '../helpers/run-fixture.ts';

let root: string;
let facts: RunFacts;
let factsText: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-reporter-'));
  facts = computeFacts(writeRun(join(root, 'run')));
  factsText = renderReport(facts);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const SECRETS = new Secrets({});

function answering(text: string): ReturnType<typeof scriptedModel> {
  return scriptedModel({ id: 'claude-opus-5-5', turns: [{ content: text }] });
}

describe('the number checker', () => {
  it('reads numbers as the facts write them, and leaves URLs and commit SHAs out', () => {
    expect(numbersIn('I planted 1,234 bugs for $0.480 at 07:03 (50.8%) in 6 h 1 min')).toEqual(['1234', '0.48', '07:03', '50.8', '6', '1']);
    expect(numbersIn('see https://github.com/o/cron/pull/4 at 88a2a4e')).toEqual([]);
  });

  it('rejects a number or a SHA that is not in the facts, and accepts the facts as written', () => {
    const allowed = allowedFacts(facts, factsText);
    expect(unknownNumbers({ headline: 'I planted 12 bugs, fixed 2 issues and refused 1 file in 3 h 2 min; #4 is green at 88a2a4e.' }, allowed)).toEqual([]);
    expect(unknownNumbers({ headline: 'I planted 4242 bugs.', suggestions: ['Merge 88a2a4e and deadbee1.', 'Save $0.51.'] }, allowed)).toEqual(['4242', 'deadbee1', '0.51']);
  });

  it('reads the agent answer, and needs a headline', () => {
    expect(parseWords('```json\n{"headline": " Hi ", "suggestions": ["a", 2, ""], "signoff": "bye"}\n```')).toEqual({ headline: 'Hi', suggestions: ['a'], signoff: 'bye' });
    expect(parseWords('{"wentWrong": "x"}')).toBeUndefined();
    expect(parseWords('no json')).toBeUndefined();
  });

  it('reads the comic strip only when all 4 panels are there, each one short line', () => {
    const comic = { start: ' We\nclocked in. ', hardest: 'Rain.', bestFix: 'x'.repeat(300), handover: 'Coffee.' };
    const words = parseWords(JSON.stringify({ headline: 'Hi', comic }));
    expect(words?.comic).toMatchObject({ start: 'We clocked in.', hardest: 'Rain.', handover: 'Coffee.' });
    expect(words?.comic?.bestFix).toHaveLength(200);
    expect(parseWords(JSON.stringify({ headline: 'Hi', comic: { start: 'a', hardest: 'b', bestFix: 'c' } }))?.comic).toBeUndefined();
    expect(parseWords(JSON.stringify({ headline: 'Hi', comic: 'four panels' }))?.comic).toBeUndefined();
  });

  it('checks the comic strip number by number like the rest', () => {
    const allowed = allowedFacts(facts, factsText);
    const comic = { start: '07:03: clocked in.', hardest: 'The Prover could not run 2 times.', bestFix: '#4 fixed 2 issues.', handover: '2 things, about 12 minutes.' };
    expect(unknownNumbers({ headline: 'Hi', comic }, allowed)).toEqual([]);
    expect(unknownNumbers({ headline: 'Hi', comic: { ...comic, bestFix: '#4 fixed 99 issues.' } }, allowed)).toEqual(['99']);
  });
});

describe('reporterWords', () => {
  it("uses the Reporter's words when every number is in the facts", async () => {
    const answer = JSON.stringify({ headline: 'Morning! I planted 12 bugs, fixed 2 SonarQube issues and refused 1 file, in 3 h 2 min.', needsYou: 'One pull request and one mutant.', suggestions: ['Give the Prover a price.'] });
    const result = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering(answer) });
    // "Needs you" says its count and time once, in the report's own line: a sentence of the agent's there is dropped.
    expect(result).toEqual({ by: 'agent', words: { headline: 'Morning! I planted 12 bugs, fixed 2 SonarQube issues and refused 1 file, in 3 h 2 min.', suggestions: ['Give the Prover a price.'] } });
  });

  it("uses the Reporter's comic strip when it passes the check, and drops all its words when a panel invents a number", async () => {
    const comic = { start: 'Clocked in at 07:03.', hardest: 'The Prover could not run 2 times.', bestFix: '#4 went green.', handover: '2 things for you.' };
    const good = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering(JSON.stringify({ headline: 'Hi', comic })) });
    expect(good).toMatchObject({ by: 'agent', words: { headline: 'Hi', comic } });
    const invented = JSON.stringify({ headline: 'Hi', comic: { ...comic, hardest: 'It rained 400 times.' } });
    const bad = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering(invented) });
    expect(bad).toEqual({ by: 'facts', words: factsOnlyWords(facts), why: "the Reporter's words hold numbers that are not in the facts: 400" });
  });

  it('keeps the facts-only wording when the words hold an invented number', async () => {
    const result = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering('{"headline": "I fixed 977 issues tonight!"}') });
    expect(result).toEqual({ by: 'facts', words: factsOnlyWords(facts), why: "the Reporter's words hold numbers that are not in the facts: 977" });
  });

  it('keeps the facts-only wording when the model cannot run or the budget is spent', async () => {
    const noKey = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS });
    expect(noKey.by).toBe('facts');
    expect(noKey.why).toMatch(/^the Reporter agent could not run: ANTHROPIC_API_KEY is not set/);
    const silent = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering('nothing useful') });
    expect(silent).toMatchObject({ by: 'facts', why: 'the Reporter agent gave no headline' });

    const night = new NightLog({ dir: join(root, 'budget') });
    night.record('writer', 'writer.finished', { costUsdMicros: 15_000_000 });
    const budget = new NightBudget({ budgetUsd: 15, eventsPath: night.eventsPath, since: '1970-01-01T00:00:00.000Z', id: 'n' });
    const spent = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, budget, provider: answering('{"headline": "x"}') });
    expect(spent.by).toBe('facts');
  });
});
