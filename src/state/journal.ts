// The intent journal (design rule 4, cookbook recipe 42): every outside action (a push, opening a pull request,
// creating or adding a label) is saved with a fixed idempotency key before it runs, as one activity step of Omega's
// durable-task journal (`runOmegaDurableTaskEpoch` over a `SqliteOmegaDurableTaskJournalStore`). Nothing is done twice:
//
//   - an action that succeeded replays from the journal: it does not run, and nothing is asked of GitHub;
//   - every run of an action first checks GitHub's real state (`check`), and acts only when the action has not
//     happened there. So an action a crash cut off after it reached GitHub, but before the journal heard back, is
//     found, not repeated;
//   - an action a crash cut off stays `started` in the journal. The night holds the single-instance lock, so the
//     driver that claimed it is gone: the next run takes the claim over (`takeOverStepIds`) and checks GitHub first.
//
// Omega keeps one record per idempotency key, and a key whose record failed or was cut off cannot be reused by
// another epoch (it is an identity conflict; checked in test/state/journal.test.ts). So the first attempt runs under
// the fixed key itself, and an attempt after a failure adds `#<attempt>`: `cron-parser-src-x:push:abc1234#2`.
import { type JsonValue, type OmegaDurableTaskJournalRecord, type OmegaDurableTaskJournalStore, SqliteOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch } from '@future-agi/omega-core';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { NightLog } from '../log.ts';

/** The journal's file in the night's state folder. */
export const INTENT_JOURNAL_FILE = 'intents.sqlite';

/** One outside action, with what it would find on GitHub if it had already happened. */
export interface OutsideAction<T extends JsonValue> {
  /** The durable task it belongs to: the file id, or the repo for repo-wide actions such as creating a label. */
  readonly taskId: string;
  /** The fixed idempotency key, like `cron-parser-src-x:push:<sha>` or `cron-parser-src-x:open-pr`. */
  readonly key: string;
  /** For the log: `push graveyard/x at abc1234`. */
  readonly what: string;
  /** GitHub's real state: the action's result when it has already happened there, else undefined. */
  readonly check: () => Promise<T | undefined>;
  /** Does it. Runs only when `check` found nothing. */
  readonly act: () => Promise<T>;
}

/** How an action ended: replayed from the journal, found already done on GitHub, or done now. */
export type ActionHow = 'replayed' | 'found' | 'done';

export interface ActionOutcome<T extends JsonValue> {
  readonly result: T;
  readonly how: ActionHow;
  /** 1 for the first attempt; more after a failed one. */
  readonly attempt: number;
  /** The key the attempt was journaled under. */
  readonly idempotencyKey: string;
}

/** Thrown when an action failed; the journal keeps the failed attempt, and the next run is a new attempt. */
export class OutsideActionError extends Error {
  readonly key: string;
  readonly attempt: number;

  constructor(action: { readonly key: string; readonly what: string }, attempt: number, why: string) {
    super(`${action.what} failed: ${why}`);
    this.name = 'OutsideActionError';
    this.key = action.key;
    this.attempt = attempt;
  }
}

export interface IntentJournalOptions {
  readonly log?: NightLog;
  /** How long a claim holds; above the longest action (a push). Ten minutes by default, Omega's own default. */
  readonly claimLeaseMs?: number;
}

/** The epoch of an attempt: the fixed key and the attempt number. */
function epochId(key: string, attempt: number): string {
  return `${key}#${String(attempt)}`;
}

function attemptKey(key: string, attempt: number): string {
  return attempt === 1 ? key : epochId(key, attempt);
}

function attemptOf(record: OmegaDurableTaskJournalRecord): number {
  const hash = record.epochId.lastIndexOf('#');
  const attempt = Number(record.epochId.slice(hash + 1));
  return hash < 0 || !Number.isInteger(attempt) || attempt < 1 ? 1 : attempt;
}

export class IntentJournal {
  readonly #store: OmegaDurableTaskJournalStore & { close?: () => void };
  readonly #log: NightLog | undefined;
  readonly #claimLeaseMs: number | undefined;

  constructor(store: OmegaDurableTaskJournalStore & { close?: () => void }, options: IntentJournalOptions = {}) {
    this.#store = store;
    this.#log = options.log;
    this.#claimLeaseMs = options.claimLeaseMs;
  }

  /** Opens (or creates) the journal at `path`, a SQLite file. */
  static async open(path: string, options: IntentJournalOptions = {}): Promise<IntentJournal> {
    mkdirSync(dirname(path), { recursive: true });
    return new IntentJournal(await SqliteOmegaDurableTaskJournalStore.open(path), options);
  }

  close(): void {
    this.#store.close?.();
  }

  /** Every attempt journaled for `key`, oldest first. */
  async attempts(taskId: string, key: string): Promise<OmegaDurableTaskJournalRecord[]> {
    return this.#store.list({ taskId, stepId: key });
  }

  /** Runs the action at most once, ever. Throws OutsideActionError when it failed. */
  async perform<T extends JsonValue>(action: OutsideAction<T>): Promise<ActionOutcome<T>> {
    const records = await this.attempts(action.taskId, action.key);
    const done = records.find((record) => record.status === 'succeeded');
    if (done !== undefined) {
      const outcome = { result: done.result as T, how: 'replayed' as const, attempt: attemptOf(done), idempotencyKey: done.idempotencyKey };
      this.say(`${action.what}: already done (journal ${done.idempotencyKey}), not repeated`, 'intent.replayed', action, outcome);
      return outcome;
    }
    const last = records.at(-1);
    const cutOff = last?.status === 'started';
    const attempt = last === undefined ? 1 : attemptOf(last) + (cutOff ? 0 : 1);
    const idempotencyKey = attemptKey(action.key, attempt);
    if (cutOff) {
      this.#log?.say('gatekeeper', `${action.what}: a crash cut it off (journal ${idempotencyKey}); checking GitHub before acting`, {
        type: 'intent.taken_over',
        data: { taskId: action.taskId, key: action.key, idempotencyKey },
      });
    }
    const seen: { how: ActionHow } = { how: 'done' };
    const receipt = await runOmegaDurableTaskEpoch({
      taskId: action.taskId,
      epochId: epochId(action.key, attempt),
      journal: this.#store,
      ...(this.#claimLeaseMs === undefined ? {} : { claimLeaseMs: this.#claimLeaseMs }),
      ...(cutOff ? { takeOverStepIds: [action.key] } : {}),
      steps: [
        {
          stepId: action.key,
          stepKind: 'activity',
          idempotencyKey,
          handler: async () => {
            const found = await action.check();
            if (found !== undefined) {
              seen.how = 'found';
              return { result: found };
            }
            return { result: await action.act() };
          },
        },
      ],
    });
    const step = receipt.steps[0];
    if (receipt.status !== 'succeeded' || step?.status !== 'succeeded') {
      throw new OutsideActionError(action, attempt, step?.error ?? receipt.summary);
    }
    const { how } = seen;
    const outcome = { result: step.result as T, how, attempt, idempotencyKey };
    const said = how === 'found' ? `${action.what}: already on GitHub, so not repeated` : `${action.what}: done`;
    this.say(`${said} (journal ${idempotencyKey})`, `intent.${how}`, action, outcome);
    return outcome;
  }

  private say<T extends JsonValue>(message: string, type: string, action: OutsideAction<T>, outcome: ActionOutcome<T>): void {
    this.#log?.say('gatekeeper', message, {
      type,
      data: { taskId: action.taskId, key: action.key, idempotencyKey: outcome.idempotencyKey, attempt: outcome.attempt, result: outcome.result },
    });
  }
}
