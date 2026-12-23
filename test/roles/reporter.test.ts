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
import { REPORTER_MAX_OUTPUT_TOKENS, allowedFacts, cutOffReason, numbersIn, parseWords, reporterWords, unconfirmedFixed, unknownNumbers } from '../../src/roles/reporter.ts';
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

/** A model that answers each call with the next of `replies`. */
function turns(replies: Parameters<typeof scriptedModel>[0]['turns']): ReturnType<typeof scriptedModel> {
  return scriptedModel({ id: 'claude-opus-5-5', turns: replies });
}

const GOOD = JSON.stringify({ headline: 'Hi' });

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
    const headline = 'Morning! I planted 12 bugs, opened 1 pull request for 2 SonarQube issues and refused 1 file, in 3 h 2 min.';
    const answer = JSON.stringify({ headline, needsYou: 'One pull request and one mutant.', suggestions: ['Give the Prover a price.'] });
    const result = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering(answer) });
    // "Needs you" says its count and time once, in the report's own line: a sentence of the agent's there is dropped.
    expect(result).toEqual({ by: 'agent', tries: 1, words: { headline, suggestions: ['Give the Prover a price.'] } });
  });

  it('turns down words that call something fixed before SonarQube confirmed it after the merge, and allows them once it did', async () => {
    const answer = JSON.stringify({ headline: 'Morning! I fixed 2 SonarQube issues in 1 pull request.' });
    const fresh = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering(answer) });
    expect(fresh).toMatchObject({ by: 'facts', why: expect.stringContaining('SonarQube has not confirmed after the merge') as string });
    expect(unconfirmedFixed({ headline: 'I fixed 2 SonarQube issues.' }, {})).toEqual(['I fixed 2 SonarQube issues.']);
    expect(unconfirmedFixed({ headline: 'I opened 1 pull request.' }, {})).toEqual([]);
    const confirmed = { at: '2026-12-20T10:00:00.000Z', fixed: 2, stillOpen: 0, waiting: 0, notMerged: 0, merged: 1, closed: 0, alreadyFixed: 0 };
    expect(unconfirmedFixed({ headline: 'I fixed 2 SonarQube issues.' }, { confirmed })).toEqual([]);
  });

  it("uses the Reporter's comic strip when it passes the check, and drops all its words when a panel invents a number", async () => {
    const comic = { start: 'Clocked in at 07:03.', hardest: 'The Prover could not run 2 times.', bestFix: '#4 went green.', handover: '2 things for you.' };
    const good = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering(JSON.stringify({ headline: 'Hi', comic })) });
    expect(good).toMatchObject({ by: 'agent', words: { headline: 'Hi', comic } });
    const invented = JSON.stringify({ headline: 'Hi', comic: { ...comic, hardest: 'It rained 400 times.' } });
    const bad = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering(invented) });
    expect(bad).toEqual({ by: 'facts', tries: 1, words: factsOnlyWords(facts), why: "the Reporter's words hold numbers that are not in the facts: 400" });
  });

  it('keeps the facts-only wording when the words hold an invented number', async () => {
    const result = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: answering('{"headline": "I fixed 977 issues tonight!"}') });
    expect(result).toEqual({ by: 'facts', tries: 1, words: factsOnlyWords(facts), why: "the Reporter's words hold numbers that are not in the facts: 977" });
  });

  it('keeps the facts-only wording when the model cannot run or the budget is spent', async () => {
    const noKey = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS });
    expect(noKey.by).toBe('facts');
    expect(noKey.why).toMatch(/^the Reporter agent could not run: ANTHROPIC_API_KEY is not set/);
    const silent = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: turns(['nothing useful', 'still nothing']) });
    expect(silent).toMatchObject({ by: 'facts', tries: 2, why: "the Reporter agent's answer could not be read 2 times: it gave no headline; it gave no headline" });

    const night = new NightLog({ dir: join(root, 'budget') });
    night.record('writer', 'writer.finished', { costUsdMicros: 15_000_000 });
    const budget = new NightBudget({ budgetUsd: 15, eventsPath: night.eventsPath, since: '1970-01-01T00:00:00.000Z', id: 'n' });
    const spent = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, budget, provider: answering('{"headline": "x"}') });
    expect(spent.by).toBe('facts');
  });

  it('asks once more when the answer cannot be read, and uses the second answer', async () => {
    const provider = turns(['nothing useful', GOOD]);
    expect(await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider })).toMatchObject({ by: 'agent', tries: 2, words: { headline: 'Hi' } });
    expect(provider.requests).toHaveLength(2);
  });

  it('asks once more when the answer was cut off at its output limit, and names the stop reason when it falls back', async () => {
    // Cut off at the output limit: the provider's own stop reason, as Anthropic's answer carries it.
    const cut = { content: '{"headline": "Good mor', raw: { stop_reason: 'max_tokens' } };
    const recovered = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: turns([cut, GOOD]) });
    expect(recovered).toMatchObject({ by: 'agent', tries: 2 });
    const lost = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: turns([cut, cut]) });
    expect(lost).toEqual({
      by: 'facts',
      words: factsOnlyWords(facts),
      tries: 2,
      stopReason: 'max_tokens',
      why: "the Reporter agent's answer could not be read 2 times: it was cut off at its output limit (stop reason: max_tokens); it was cut off at its output limit (stop reason: max_tokens)",
    });
    // Cut off with nothing to show: the runtime throws, and that is an answer that could not be read too.
    const empty = new Error('The model returned no user-visible content during turn 1. The provider ended it with "max_tokens".');
    expect(await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, provider: turns([empty, GOOD]) })).toMatchObject({ by: 'agent', tries: 2 });
  });

  it('waits for the network when the call fails because it is down, and asks again without using up a try', async () => {
    const waits: string[][] = [];
    const network = { waitForNetwork: (what: string, error: string) => (waits.push([what, error]), Promise.resolve(true)) };
    const back = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, network, provider: turns([new Error('fetch failed'), 'nothing useful', GOOD]) });
    expect(back).toMatchObject({ by: 'agent', tries: 2 });
    expect(waits).toEqual([['the Reporter agent', 'fetch failed']]);
    const down = { waitForNetwork: () => Promise.resolve(false) };
    const stillDown = await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets: SECRETS, network: down, provider: turns([new Error('fetch failed')]) });
    expect(stillDown).toMatchObject({ by: 'facts', tries: 1 });
    expect(stillDown.why).toMatch(/^the Reporter agent could not run: .*fetch failed/);
  });

  it(`gives the agent ${String(REPORTER_MAX_OUTPUT_TOKENS)} output tokens, with a night's budget too`, async () => {
    const bodies: { max_tokens?: number }[] = [];
    // Anthropic's streamed answer, as the Prover agent's test fakes it.
    const sse = (events: readonly object[]): string => events.map((event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
    const anthropic = ((_url: unknown, init?: { body?: unknown }) => {
      bodies.push(JSON.parse(String(init?.body)) as { max_tokens?: number });
      const body = sse([
        { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: GOOD } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
        { type: 'message_stop' },
      ]);
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    }) as typeof fetch;
    const secrets = new Secrets({ ANTHROPIC_API_KEY: 'not-a-real-key' });
    const night = new NightLog({ dir: join(root, 'room') });
    const budget = new NightBudget({ budgetUsd: 15, eventsPath: night.eventsPath, since: '1970-01-01T00:00:00.000Z', id: 'room' });
    expect(await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets, fetch: anthropic })).toMatchObject({ by: 'agent' });
    expect(await reporterWords(facts, factsText, { model: 'claude-opus-5-5', secrets, fetch: anthropic, budget })).toMatchObject({ by: 'agent' });
    expect(bodies.map((body) => body.max_tokens)).toEqual([REPORTER_MAX_OUTPUT_TOKENS, REPORTER_MAX_OUTPUT_TOKENS]);
    expect(REPORTER_MAX_OUTPUT_TOKENS).toBeGreaterThanOrEqual(8_000);
  });

  it('reads a cut-off stop reason from the run, wherever Omega puts it', () => {
    expect(cutOffReason({ truncation: { kind: 'max_tokens', providerReason: 'max_tokens' } })).toBe('max_tokens');
    expect(cutOffReason({ outputTruncation: { reason: 'output_limit', providerStopReason: 'length' } })).toBe('length');
    expect(cutOffReason({ outputTruncation: { reason: 'byte_limit', limitBytes: 1, keptBytes: 1, originalBytes: 2 } })).toBeUndefined();
    expect(cutOffReason({})).toBeUndefined();
  });
});
