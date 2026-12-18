import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OmegaSpendBudgetExceededError, type ModelProvider, runAgent } from '@future-agi/omega-core';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import { CHARGE_EVENT, NightBudget, PRICE_TABLE, anthropicModel, spentSince } from '../../src/state/budget.ts';
import { Secrets } from '../../src/env.ts';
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
    for (const path of ['graveyard.yml', 'targets/cron-parser.yml', 'targets/actual.yml']) {
      const config = parseConfig(readFileSync(path, 'utf8'), path);
      for (const model of Object.values(config.models)) expect(PRICE_TABLE[model], `${path}: ${model}`).toBeDefined();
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
    // 1 000 input tokens at $1/M and 200 output tokens at $5/M.
    expect(charge).toMatchObject({ role: 'prover', data: { usdMicros: 2_000, inputTokens: 1_000, outputTokens: 200 } });
    expect(spentSince(log.eventsPath, '2026-12-19T00:00:00.000Z')).toBeCloseTo(3.002, 6);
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

  it("builds each agent's own model on Anthropic's API with the key from .env", () => {
    const provider = anthropicModel({ secrets: new Secrets({ ANTHROPIC_API_KEY: 'sk-ant-x' }), model: 'claude-haiku-5-5', agent: 'scout' });
    expect(provider.id).toBe('scout-claude-haiku-5-5');
    expect(provider.honorsMaxOutputTokens).toBe(true);
  });
});
