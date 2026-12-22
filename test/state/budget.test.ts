import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OmegaSpendBudgetExceededError, type ModelProvider, runAgent } from '@future-agi/omega-core';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import { AGENTS, CHARGE_EVENT, NightBudget, PRICE_TABLE, anthropicModel, ledgerPriceTable, priceOf, spentSince } from '../../src/state/budget.ts';
import { Secrets } from '../../src/env.ts';
import { omegaReasonWriter } from '../../src/roles/scout.ts';
import { proverAgent } from '../../src/roles/prover-agent.ts';
import { readFileSync } from 'node:fs';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-budget-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A scripted model under the name of a priced Claude model, declaring what a hard budget needs. */
function claude(id: string): ModelProvider {
  const scripted = scriptedModel({ id, turns: [{ content: 'ok', usage: { inputTokens: 1_000, outputTokens: 200 } }] });
  return { id, supports: scripted.supports, honorsMaxOutputTokens: true, hardBudget: { estimateInputTokens: () => 2_000 }, generate: (request) => scripted.generate(request) };
}

describe('the night budget', () => {
  it('has a price for every model graveyard.yml and the targets name', () => {
    for (const path of ['graveyard.yml', 'targets/cron-parser.yml', 'targets/actual.yml', 'targets/hono.yml']) {
      const config = parseConfig(readFileSync(path, 'utf8'), path);
      const models = Object.entries(config.models).filter(([role]) => role !== 'provider').map(([, model]) => model);
      for (const model of models) expect(PRICE_TABLE[model], `${path}: ${model}`).toBeDefined();
    }
  });

  it("carries Tirion's reported cost and earlier agent calls into one ledger, and writes each new agent call back", async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'ledger-')), now: () => new Date('2026-12-19T01:00:00Z') });
    log.say('writer', 'task B run b-1 finished', { type: 'writer.finished', data: { costUsdMicros: 2_500_000 } });
    log.record('scout', CHARGE_EVENT, { usdMicros: 500_000 });
    const budget = new NightBudget({ budgetUsd: 15, eventsPath: log.eventsPath, since: '2026-12-19T00:00:00.000Z', id: 'night-x', log });
    expect(budget.spentUsd()).toBe(3);
    expect(budget.ledger().snapshot().usd).toBe(3);
    expect(budget.check()).toEqual({ ok: true });

    const provider = budget.budgeted(claude('claude-haiku-5-5'), 'prover');
    await runAgent({ name: 'Prover', instructions: 'Check.', model: provider.id }, 'go', { providers: [provider] });
    const charge = readEvents(log.eventsPath).filter((event) => event.type === CHARGE_EVENT).at(-1);
    // 1 000 input tokens at $0.10/M and 200 output tokens at $0.50/M.
    expect(charge).toMatchObject({ role: 'prover', data: { usdMicros: 200, inputTokens: 1_000, outputTokens: 200 } });
    expect(spentSince(log.eventsPath, '2026-12-19T00:00:00.000Z')).toBeCloseTo(3.0002, 6);
  });

  it('refuses the next agent call once Tirion spent the budget, and says no more model work may start', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'spent-')), now: () => new Date('2026-12-19T01:00:00Z') });
    log.say('writer', 'task A run a-1 finished', { type: 'writer.finished', data: { costUsdMicros: 15_000_000 } });
    const budget = new NightBudget({ budgetUsd: 15, eventsPath: log.eventsPath, since: '2026-12-19T00:00:00.000Z', id: 'night-y', log });
    expect(budget.check()).toEqual({ ok: false, reason: 'budget_spent', message: 'budget spent: $15.00 of $15.00' });
    const provider = budget.budgeted(claude('claude-sonnet-5-5'), 'scout');
    await expect(runAgent({ name: 'Scout', instructions: 'Rank.', model: provider.id }, 'go', { providers: [provider] })).rejects.toBeInstanceOf(OmegaSpendBudgetExceededError);
  });

  it('counts only spend since the night started', () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'since-')), now: () => new Date('2026-12-18T01:00:00Z') });
    log.record('writer', 'writer.finished', { costUsdMicros: 9_000_000 });
    expect(spentSince(log.eventsPath, '2026-12-19T00:00:00.000Z')).toBe(0);
  });

  it("uses Anthropic's list prices, in US dollars per million tokens", () => {
    expect(PRICE_TABLE).toEqual({
      'claude-opus-5-5': { inputPerMillionUsd: 4, outputPerMillionUsd: 20, cacheReadPerMillionUsd: 0.2 },
      'claude-sonnet-5-5': { inputPerMillionUsd: 2, outputPerMillionUsd: 10, cacheReadPerMillionUsd: 0.1 },
      'claude-haiku-5-5': { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5, cacheReadPerMillionUsd: 0.01 },
    });
  });

  it("finds every agent's provider's price, whichever model graveyard.yml gives it", () => {
    for (const model of Object.keys(PRICE_TABLE)) {
      for (const agent of AGENTS) {
        const id = anthropicModel({ secrets: new Secrets({ ANTHROPIC_API_KEY: 'k' }), model, agent }).id;
        expect(priceOf(id), id).toEqual(PRICE_TABLE[model]);
        expect(ledgerPriceTable()[id], id).toEqual(PRICE_TABLE[model]);
      }
    }
    expect(priceOf('writer-claude-opus-5-5')).toEqual(PRICE_TABLE['claude-opus-5-5']);
    expect(priceOf('scout-gpt-9')).toBeUndefined();
  });

  it('charges the real Scout and Prover providers through the real NightBudget (a fake HTTP answer), and logs each charge', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'real-')), now: () => new Date('2026-12-19T23:10:00Z') });
    const budget = new NightBudget({ budgetUsd: 15, eventsPath: log.eventsPath, since: '2026-12-19T23:00:00.000Z', id: 'night-real', log });
    const secrets = new Secrets({ ANTHROPIC_API_KEY: 'sk-ant-test' });
    const sent: { url: string; model: unknown }[] = [];
    const answer = (text: string): typeof fetch =>
      (url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { model?: unknown };
        sent.push({ url: url instanceof Request ? url.url : url.toString(), model: body.model });
        // Anthropic's streamed answer (server-sent events), as the Messages API sends it.
        const events: [string, object][] = [
          ['message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1_200, output_tokens: 1 } } }],
          ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
          ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 80 } }],
          ['message_stop', { type: 'message_stop' }],
        ];
        const sse = events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
        return Promise.resolve(new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
      };

    const writeReasons = omegaReasonWriter(secrets, { budget, fetch: answer('{"reasons": {"cron-parser-src-a": "Two isNaN calls on a fully covered line."}}') });
    const text = await writeReasons({
      model: 'claude-haiku-5-5',
      repo: 'github.com/o/cron-parser',
      files: [{ repo: 'github.com/o/cron-parser', fileId: 'cron-parser-src-a', file: 'src/a.ts', projectPath: 'src/a.ts', issues: [], coverage: 100, cognitiveComplexity: 10, risk: 0 }],
    });
    expect(text).toContain('Two isNaN calls');

    const prover = proverAgent({
      model: 'claude-sonnet-5-5',
      secrets,
      budget,
      log,
      fetch: answer('{"reasons": [], "review": {"verdict": "ok", "notes": ["each test asserts a parse result"]}}'),
      checks: { proveTaskA: () => Promise.resolve({ task: 'A', file: 'src/a.ts', passed: true, checks: [], reasons: [], changes: [] }) },
    });
    const verdict = await prover.proveTaskA({
      workDir: '/w', packagePath: '.', file: 'src/a.ts', testCommand: 'npx jest', testRunner: 'jest', allowedPaths: ['src/'],
      maxLinesChangedPerFix: 120, maxTestLinesPerFile: 300, outDir: '/o', breakLabel: 'mutants-2', ranges: [], survivors: [],
    });
    expect(verdict.checks.at(-1)).toEqual({ id: 'tests_review', outcome: 'passed', detail: 'each test asserts a parse result' });

    expect(sent.map((call) => call.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    const charges = readEvents(log.eventsPath).filter((event) => event.type === CHARGE_EVENT);
    // Haiku: 1 200 × $0.10/M + 80 × $0.50/M = $0.00016. Sonnet: 1 200 × $2/M + 80 × $10/M = $0.0032.
    expect(charges.map((event) => [event.role, event.data?.provider, event.data?.usdMicros])).toEqual([
      ['scout', 'scout-claude-haiku-5-5', 160],
      ['prover', 'prover-claude-sonnet-5-5', 3_200],
    ]);
    expect(readFileSync(log.logPath, 'utf8')).toContain('budget: charged $0.000160 for one scout-claude-haiku-5-5 call (1200 input, 80 output tokens)');
    expect(readEvents(log.eventsPath).some((event) => event.type === 'prover.agent_unavailable')).toBe(false);
    expect(budget.spentUsd()).toBeCloseTo(0.00336, 8);
  });

  it("builds each agent's own model on Anthropic's API with the key from .env", () => {
    const provider = anthropicModel({ secrets: new Secrets({ ANTHROPIC_API_KEY: 'sk-ant-x' }), model: 'claude-haiku-5-5', agent: 'scout' });
    expect(provider.id).toBe('scout-claude-haiku-5-5');
    expect(provider.honorsMaxOutputTokens).toBe(true);
  });
});
