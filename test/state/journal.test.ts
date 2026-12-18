// The intent journal over Omega's durable-task journal: an outside action never runs twice, GitHub's real state is
// checked before acting, a failed attempt is retried under a new key, and an attempt a crash cut off is taken over.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch } from '@future-agi/omega-core';
import { afterAll, describe, expect, it } from 'vitest';
import { NightLog } from '../../src/log.ts';
import { INTENT_JOURNAL_FILE, IntentJournal, type OutsideAction, OutsideActionError } from '../../src/state/journal.ts';

const root = mkdtempSync(join(tmpdir(), 'graveyard-intents-'));
let counter = 0;

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function fresh(): string {
  counter += 1;
  return join(root, `j-${String(counter)}`);
}

interface Counted extends OutsideAction<{ sha: string }> {
  readonly calls: { check: number; act: number };
}

function push(options: { found?: boolean; fail?: boolean[] } = {}): Counted {
  const calls = { check: 0, act: 0 };
  const failures = [...(options.fail ?? [])];
  return {
    calls,
    taskId: 'cron-parser-src-x',
    key: 'cron-parser-src-x:push:abc1234',
    what: 'push graveyard/cron-parser-src-x at abc1234',
    check: () => {
      calls.check += 1;
      return Promise.resolve(options.found === true ? { sha: 'abc1234' } : undefined);
    },
    act: () => {
      calls.act += 1;
      if (failures.shift() === true) return Promise.reject(new Error('HTTP 502'));
      return Promise.resolve({ sha: 'abc1234' });
    },
  };
}

describe('IntentJournal', () => {
  it('acts once under the fixed key, then replays without asking GitHub again', async () => {
    const dir = fresh();
    const log = new NightLog({ dir });
    const journal = await IntentJournal.open(join(dir, INTENT_JOURNAL_FILE), { log });
    try {
      const action = push();
      expect(await journal.perform(action)).toEqual({ result: { sha: 'abc1234' }, how: 'done', attempt: 1, idempotencyKey: action.key });
      expect(await journal.perform(action)).toMatchObject({ how: 'replayed', attempt: 1, result: { sha: 'abc1234' } });
      expect(action.calls).toEqual({ check: 1, act: 1 });
    } finally {
      journal.close();
    }
    // A new process reads the same SQLite file.
    const again = await IntentJournal.open(join(dir, INTENT_JOURNAL_FILE));
    try {
      const action = push();
      expect((await again.perform(action)).how).toBe('replayed');
      expect(action.calls).toEqual({ check: 0, act: 0 });
    } finally {
      again.close();
    }
    const text = readFileSync(log.logPath, 'utf8');
    expect(text).toContain('gatekeeper  push graveyard/cron-parser-src-x at abc1234: done (journal cron-parser-src-x:push:abc1234)');
    expect(text).toContain('push graveyard/cron-parser-src-x at abc1234: already done (journal cron-parser-src-x:push:abc1234), not repeated');
  });

  it('does not act when GitHub shows the action already happened', async () => {
    const journal = new IntentJournal(new InMemoryOmegaDurableTaskJournalStore());
    const action = push({ found: true });
    expect((await journal.perform(action)).how).toBe('found');
    expect(action.calls).toEqual({ check: 1, act: 0 });
  });

  it('keeps a failed attempt and retries under a new key', async () => {
    const journal = new IntentJournal(new InMemoryOmegaDurableTaskJournalStore());
    const action = push({ fail: [true] });
    const error = await journal.perform(action).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OutsideActionError);
    expect((error as OutsideActionError).message).toBe('push graveyard/cron-parser-src-x at abc1234 failed: HTTP 502');
    expect(await journal.perform(action)).toMatchObject({ how: 'done', attempt: 2, idempotencyKey: `${action.key}#2` });
    expect(await journal.perform(action)).toMatchObject({ how: 'replayed', attempt: 2 });
    expect(action.calls).toEqual({ check: 2, act: 2 });
    expect((await journal.attempts(action.taskId, action.key)).map((record) => `${record.idempotencyKey} ${record.status}`)).toEqual([
      `${action.key} failed`,
      `${action.key}#2 succeeded`,
    ]);
  });

  it('takes over an attempt a crash cut off, and checks GitHub before acting', async () => {
    const dir = fresh();
    const path = join(dir, INTENT_JOURNAL_FILE);
    const first = await IntentJournal.open(path);
    const action = push();
    // The first driver reaches GitHub and never hears back: its process "dies" here.
    let reached!: () => void;
    const atGitHub = new Promise<void>((resolve) => {
      reached = resolve;
    });
    void first.perform({ ...action, act: () => (reached(), new Promise<never>(() => undefined)) });
    await atGitHub;
    expect((await first.attempts(action.taskId, action.key)).map((record) => record.status)).toEqual(['started']);

    const log = new NightLog({ dir });
    const second = await IntentJournal.open(path, { log });
    try {
      const found = push({ found: true });
      expect(await second.perform(found)).toMatchObject({ how: 'found', attempt: 1, idempotencyKey: action.key });
      expect(found.calls).toEqual({ check: 1, act: 0 });
      expect(readFileSync(log.logPath, 'utf8')).toContain('a crash cut it off (journal cron-parser-src-x:push:abc1234); checking GitHub before acting');
    } finally {
      second.close();
      first.close();
    }
  });

  it('needs a new key per attempt: Omega refuses a failed key in another epoch', async () => {
    const store = new InMemoryOmegaDurableTaskJournalStore();
    const step = (fail: boolean) => ({
      stepId: 'push',
      stepKind: 'activity' as const,
      idempotencyKey: 'k:push',
      handler: () => {
        if (fail) throw new Error('boom');
        return { result: 1 };
      },
    });
    expect((await runOmegaDurableTaskEpoch({ taskId: 't', epochId: 'e1', journal: store, steps: [step(true)] })).status).toBe('failed');
    await expect(runOmegaDurableTaskEpoch({ taskId: 't', epochId: 'e2', journal: store, steps: [step(false)] })).rejects.toThrow(/identity conflict/);
  });
});
