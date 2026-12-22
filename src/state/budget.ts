// The night's purse (recipe 9, docs/omega-notes.md "spendBudget"): one Omega spend ledger for the whole night, with a
// price for each Claude model the crew uses. Omega meters only its own model calls (the Scout, the Prover agent), so
// what Tirion reports for each Writer run is carried into the ledger as `initialSpend`, together with every agent call
// recorded earlier, even by a process that crashed since: the ledger is rebuilt from events.jsonl before each agent
// run, and each agent call it settles is written back there as a `budget.charge` event.
//
// The agents reach their models one of two ways (graveyard.yml's models.provider, `agentModel`): Anthropic's API, or
// Claude Code's headless mode (src/tools/claude-code.ts). Both are charged the same way, under the same provider id; a
// Claude Code call is charged its own estimate of the cost, and its charge event says so (`via: claude_code`).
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
import type { ModelProviderName } from '../config.ts';
import type { Secrets } from '../env.ts';
import { CLAUDE_CODE_VIA, ClaudeCodeProvider, isClaudeCode } from '../tools/claude-code.ts';
import { type NightLog, type Role, readEvents } from '../log.ts';
import { type StageCheck, checkBudget } from '../workflow/clock.ts';

/**
 * US dollars per million tokens for each model graveyard.yml may name: Anthropic's list prices for prompts up to 100K
 * tokens (the crew's prompts are far shorter). Omega's built-in table knows no Claude model, and a hard budget refuses
 * a model it cannot price.
 */
export const PRICE_TABLE: Readonly<Record<string, OmegaModelPrice>> = {
  'claude-opus-5-5': { inputPerMillionUsd: 4, outputPerMillionUsd: 20, cacheReadPerMillionUsd: 0.2 },
  'claude-sonnet-5-5': { inputPerMillionUsd: 2, outputPerMillionUsd: 10, cacheReadPerMillionUsd: 0.1 },
  'claude-haiku-5-5': { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5, cacheReadPerMillionUsd: 0.01 },
};

/** The Omega agents that call a model of their own; each one's provider id is `<agent>-<model>`. */
export const AGENTS = ['scout', 'prover', 'reporter'] as const;
export type Agent = (typeof AGENTS)[number];

/** The id of an agent's provider: Omega's ledger looks its price up by this id, not by the model id. */
export function agentProviderId(agent: string, model: string): string {
  return `${agent}-${model}`;
}

/**
 * The price of a provider id: the model's own (`claude-haiku-5-5`) or an agent's provider (`scout-claude-haiku-5-5`).
 * Undefined when no model in `table` matches.
 */
export function priceOf(providerId: string, table: Readonly<Record<string, OmegaModelPrice>> = PRICE_TABLE): OmegaModelPrice | undefined {
  const own = table[providerId];
  if (own !== undefined) return own;
  const model = Object.keys(table).find((candidate) => providerId.endsWith(`-${candidate}`));
  return model === undefined ? undefined : table[model];
}

/** The ledger's table: every model under its own id and under each agent's provider id, plus any `extra` provider ids. */
export function ledgerPriceTable(table: Readonly<Record<string, OmegaModelPrice>> = PRICE_TABLE, extra: readonly string[] = []): Record<string, OmegaModelPrice> {
  const prices: Record<string, OmegaModelPrice> = {};
  for (const [model, price] of Object.entries(table)) {
    prices[model] = price;
    for (const agent of AGENTS) prices[agentProviderId(agent, model)] = price;
  }
  for (const id of extra) {
    const price = priceOf(id, table);
    if (price !== undefined) prices[id] = price;
  }
  return prices;
}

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

  /**
   * A ledger holding everything spent so far, which writes each call it settles to events.jsonl as `role`'s. `via`
   * names the way the calls went when it is not Anthropic's API (`claude_code`).
   */
  ledger(role: Role = 'night', providerIds: readonly string[] = [], limits: LedgerLimits = {}, via?: string): OmegaSpendBudgetLedger {
    const usd = this.spentUsd();
    return createSpendBudgetLedger({
      id: this.options.id,
      policy: {
        maxRunUsd: this.budgetUsd,
        priceTable: ledgerPriceTable(this.options.priceTable ?? PRICE_TABLE, providerIds),
        ...(limits.reserveOutputTokens === undefined ? {} : { reserveOutputTokens: limits.reserveOutputTokens }),
      },
      initialSpend: { inputTokens: 0, outputTokens: 0, totalTokens: 0, usd },
      onSettle: (settlement) => {
        // A call that was never sent (Claude Code signed out, at its usage limit, ...) costs nothing and is no agent call.
        if (settlement.outcome === 'not_dispatched') return;
        const spend = settlement.chargedSpend;
        const provider = settlement.reservation.providerId;
        const usdMicros = Math.round(spend.usd * 1_000_000);
        const how = via === CLAUDE_CODE_VIA ? " on Claude Code (its own estimate; the Team plan is not charged)" : '';
        this.options.log?.say(
          role,
          `budget: charged $${(usdMicros / 1_000_000).toFixed(6)} for one ${provider} call${how} (${String(spend.inputTokens)} input, ${String(spend.outputTokens)} output tokens)`,
          { type: CHARGE_EVENT, data: { provider, usdMicros, inputTokens: spend.inputTokens, outputTokens: spend.outputTokens, ...(via === undefined ? {} : { via }) } },
        );
      },
    });
  }

  /** `provider`, charged to the night's ledger. */
  budgeted(provider: ModelProvider, role: Role, limits: LedgerLimits = {}): ModelProvider {
    return createSpendBudgetedModelProvider(provider, this.ledger(role, [provider.id], limits, isClaudeCode(provider) ? CLAUDE_CODE_VIA : undefined));
  }
}

/** Per-call limits of a ledger. */
export interface LedgerLimits {
  /**
   * The output tokens each call may use, reserved before it is sent and sent as its `max_tokens`. Unset: Omega's default
   * of 1,024 for a model with no declared output limit, which cut the Prover agent's answers off in Run 2.
   */
  readonly reserveOutputTokens?: number;
}

export interface AgentModelOptions extends ModelWayOptions {
  readonly secrets: Secrets;
  /** The model id from graveyard.yml's `models`. */
  readonly model: string;
  /** Names the provider: `scout`, `prover`, ... */
  readonly agent: string;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
}

/** The way an agent reaches its model, as its options carry it. */
export interface ModelWayOptions {
  /** models.provider: Anthropic's API (by default) or Claude Code's headless mode. */
  readonly way?: ModelProviderName;
  /** The `claude` program, for the Claude Code way; tests pass a fake. */
  readonly claudeCommand?: string;
  /** The HTTP client of the Anthropic way; tests pass a fake answer. */
  readonly fetch?: typeof fetch;
}

/** The set fields of `options`' way, to pass on to `agentModel`. */
export function wayOf(options: ModelWayOptions): ModelWayOptions {
  return {
    ...(options.way === undefined ? {} : { way: options.way }),
    ...(options.claudeCommand === undefined ? {} : { claudeCommand: options.claudeCommand }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  };
}

/** An agent's own model, the way models.provider says: Anthropic's API, or one `claude -p` call per request. */
export function agentModel(options: AgentModelOptions): ModelProvider {
  return options.way === 'claude_code' ? claudeCodeModel(options) : anthropicModel(options);
}

/** An agent's own model through Claude Code's headless mode, on this machine's Claude Code login (no API key). */
export function claudeCodeModel(options: AgentModelOptions): ModelProvider {
  return new ClaudeCodeProvider({
    id: agentProviderId(options.agent, options.model),
    model: options.model,
    ...(options.claudeCommand === undefined ? {} : { command: options.claudeCommand }),
  });
}

/** An agent's own model on Anthropic's API, keyed with ANTHROPIC_API_KEY from .env (never from process.env). */
export function anthropicModel(options: AgentModelOptions): ModelProvider {
  return new AnthropicMessagesProvider({
    id: agentProviderId(options.agent, options.model),
    model: options.model,
    authMode: 'apiKey',
    token: () => options.secrets.require('ANTHROPIC_API_KEY'),
    maxTokens: options.maxTokens ?? 2_000,
    timeoutMs: options.timeoutMs ?? 120_000,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
}
