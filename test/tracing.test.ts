import type { FutureAgiTraceSink } from '@future-agi/omega-core';
import { describe, expect, it } from 'vitest';
import { Secrets } from '../src/env.ts';
import { FI_PROJECT_NAME, NO_TRACING, futureAgiTracing } from '../src/tracing.ts';
import { crewCommit, describeCommit } from '../src/version.ts';
import { CONFIG_ROOT } from '../src/config.ts';
import { tmpdir } from 'node:os';

describe('Future AGI tracing', () => {
  it('stays off unless .env has both keys, and never reads process.env', () => {
    process.env.FI_API_KEY = 'from-the-shell';
    process.env.FI_SECRET_KEY = 'from-the-shell';
    try {
      expect(futureAgiTracing(new Secrets({}))).toBe(NO_TRACING);
      expect(futureAgiTracing(new Secrets({ FI_API_KEY: 'a' }))).toBe(NO_TRACING);
    } finally {
      delete process.env.FI_API_KEY;
      delete process.env.FI_SECRET_KEY;
    }
  });

  it('sends to the graveyard-shift project with the keys from .env, and flushes at the end', async () => {
    const seen: Record<string, string | undefined>[] = [];
    let flushed = 0;
    const sink = { record: () => undefined, flush: () => Promise.resolve(void (flushed += 1)), close: () => undefined } as unknown as FutureAgiTraceSink;
    const tracing = futureAgiTracing(new Secrets({ FI_API_KEY: 'k', FI_SECRET_KEY: 's' }), (env) => {
      seen.push({ ...env });
      return sink;
    });
    expect(tracing.on).toBe(true);
    expect(tracing.project).toBe(FI_PROJECT_NAME);
    expect(tracing.options.trace).toBe(sink);
    expect(seen).toEqual([{ FI_API_KEY: 'k', FI_SECRET_KEY: 's', FI_PROJECT_NAME: 'graveyard-shift' }]);
    await tracing.flush();
    expect(flushed).toBe(1);
    expect(process.env.FI_API_KEY).toBeUndefined();
  });
});

describe('the crew commit', () => {
  it("names this checkout's commit, and says unknown outside git", async () => {
    const commit = await crewCommit(CONFIG_ROOT);
    expect(commit.sha).toMatch(/^[0-9a-f]{7}$/);
    expect(describeCommit({ sha: 'abc1234', dirty: true })).toBe('graveyard-shift abc1234 (with uncommitted changes)');
    expect(await crewCommit(tmpdir())).toEqual({ sha: 'unknown', dirty: false });
  });
});
