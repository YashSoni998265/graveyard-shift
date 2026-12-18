// The night's purse (recipe 9, docs/omega-notes.md "spendBudget"): one Omega spend ledger for the whole night, with a
// price for each Claude model the crew uses. Omega meters only its own model calls (the Scout, the Prover agent), so
// what Tirion reports for each Writer run is carried into the ledger as `initialSpend`, together with every agent call
// recorded earlier, even by a process that crashed since: the ledger is rebuilt from events.jsonl before each agent
// run, and each agent call it settles is written back there as a `budget.charge` event.
//
// When the budget is spent, Omega refuses the next agent call before sending it, and the crew starts no more model
// work (no Writer run, no hand-back); the survey and watch mode, which call no model, carry on until the night ends.
import {
  AnthropicMessagesProvider,
  type ModelProvider,
  type OmegaModelPrice,
  type OmegaSpendBudgetLedger,
  createSpendBudgetLedger,
  createSpendBudgetedModelProvider,
} from '@future-agi/omega-core';
import type { Secrets } from '../env.ts';
import { type NightLog, type Role, readEvents } from '../log.ts';
import { type StageCheck, checkBudget } from '../workflow/clock.ts';

/**
 * US dollars per million tokens for each model graveyard.yml may name (Anthropic's list prices for the three tiers).
 * Omega's built-in table knows no Claude model, and a hard budget refuses a model it cannot price.
 */
export const PRICE_TABLE: Readonly<Record<string, OmegaModelPrice>> = {
  'claude-opus-5-5': { inputPerMillionUsd: 5, outputPerMillionUsd: 25, cacheReadPerMillionUsd: 0.5 },
  'claude-sonnet-5-5': { inputPerMillionUsd: 3, outputPerMillionUsd: 15, cacheReadPerMillionUsd: 0.3 },
  'claude-haiku-5-5': { inputPerMillionUsd: 1, outputPerMillionUsd: 5, cacheReadPerMillionUsd: 0.1 },
};

/** The event a settled agent call leaves in events.jsonl. */
export const CHARGE_EVENT = 'budget.charge';

/** Dollars spent since `since` (ISO-8601): Tirion's reported cost per Writer run plus every agent call the ledger settled. */
export function spentSince(eventsPath: string, since: string): number {
  let micros = 0;
  for (const event of readEvents(eventsPath)) {
    if (event.at < since) continue;
    const value = event.type === 'writer.finished' ? event.data?.costUsdMicros : event.type === CHARGE_EVENT ? event.data?.usdMicros : undefined;
    if (typeof value === 'number') micros += value;
  }
  return micros / 1_000_000;
}

export interface NightBudgetOptions {
  readonly budgetUsd: number;
  /** The night's events.jsonl. */
  readonly eventsPath: string;
  /** When the night started (ISO-8601): spend before it belongs to another night. */
  readonly since: string;
  /** The ledger's id: the night's thread id. */
  readonly id: string;
  /** Writes each settled agent call to events.jsonl. */
  readonly log?: NightLog;
  readonly priceTable?: Readonly<Record<string, OmegaModelPrice>>;
}

/** The night's one budget. */
export class NightBudget {
  readonly budgetUsd: number;
  private readonly options: NightBudgetOptions;

  constructor(options: NightBudgetOptions) {
    this.options = options;
    this.budgetUsd = options.budgetUsd;
  }

  /** Everything spent so far tonight: Tirion and the agents. */
  spentUsd(): number {
    return spentSince(this.options.eventsPath, this.options.since);
  }

  /** May model work start? */
  check(needUsd = 0): StageCheck {
    return checkBudget(this.budgetUsd, this.spentUsd(), needUsd);
  }

  /** A ledger holding everything spent so far, which writes each call it settles to events.jsonl as `role`'s. */
  ledger(role: Role = 'night'): OmegaSpendBudgetLedger {
    const usd = this.spentUsd();
    return createSpendBudgetLedger({
      id: this.options.id,
      policy: { maxRunUsd: this.budgetUsd, priceTable: { ...(this.options.priceTable ?? PRICE_TABLE) } },
      initialSpend: { inputTokens: 0, outputTokens: 0, totalTokens: 0, usd },
      onSettle: (settlement) => {
        const spend = settlement.chargedSpend;
        this.options.log?.record(role, CHARGE_EVENT, {
          provider: settlement.reservation.providerId,
          usdMicros: Math.round(spend.usd * 1_000_000),
          inputTokens: spend.inputTokens,
          outputTokens: spend.outputTokens,
        });
      },
    });
  }

  /** `provider`, charged to the night's ledger. */
  budgeted(provider: ModelProvider, role: Role): ModelProvider {
    return createSpendBudgetedModelProvider(provider, this.ledger(role));
  }
}

export interface AgentModelOptions {
  readonly secrets: Secrets;
  /** The model id from graveyard.yml's `models`. */
  readonly model: string;
  /** Names the provider: `scout`, `prover`, ... */
  readonly agent: string;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
}

/** An agent's own model on Anthropic's API, keyed with ANTHROPIC_API_KEY from .env (never from process.env). */
export function anthropicModel(options: AgentModelOptions): ModelProvider {
  return new AnthropicMessagesProvider({
    id: `${options.agent}-${options.model}`,
    model: options.model,
    authMode: 'apiKey',
    token: () => options.secrets.require('ANTHROPIC_API_KEY'),
    maxTokens: options.maxTokens ?? 2_000,
    timeoutMs: options.timeoutMs ?? 120_000,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}
