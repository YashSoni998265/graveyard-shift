import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NightLog, readEvents } from '../../src/log.ts';
import { breakFile } from '../../src/roles/breaker.ts';
import { type RunStrykerOptions, type StrykerRun, groupMutants } from '../../src/tools/stryker.ts';
import { mutant } from '../helpers/mutants.ts';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-breaker-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const MUTANTS = [
  mutant({ line: 3 }),
  mutant({ line: 4, status: 'Survived' }),
  mutant({ line: 5, status: 'RuntimeError' }),
];

function fakeStryker(calls: RunStrykerOptions[]): (options: RunStrykerOptions) => Promise<StrykerRun> {
  return (options) => {
    calls.push(options);
    return Promise.resolve({
      mutants: MUTANTS,
      ...groupMutants(MUTANTS),
      reportPath: join(options.outDir, `${options.label}.report.json`),
      durationMs: 5,
      mutate: 'src/a.ts:3-5',
    });
  };
}

describe('breakFile', () => {
  it('runs Stryker on the merged ranges and saves <label>.json', async () => {
    const calls: RunStrykerOptions[] = [];
    const outDir = join(root, 'files', 'a');
    const result = await breakFile({
      packageDir: '/work/pkg',
      file: 'src/a.ts',
      ranges: [{ startLine: 4, endLine: 5 }, { startLine: 3, endLine: 3 }],
      testRunner: 'vitest',
      outDir,
      label: 'mutants-1',
      timeoutMs: 1000,
      stryker: fakeStryker(calls),
    });
    expect(calls).toEqual([
      { cwd: '/work/pkg', file: 'src/a.ts', ranges: [{ startLine: 3, endLine: 5 }], testRunner: 'vitest', outDir, label: 'mutants-1', timeoutMs: 1000 },
    ]);
    expect(result.caught).toHaveLength(1);
    expect(result.notCaught).toHaveLength(1);
    expect(result.invalid).toHaveLength(1);
    expect(result.summaryPath).toBe(join(outDir, 'mutants-1.json'));

    await breakFile({
      packageDir: '/work/pkg',
      file: 'src/a.ts',
      ranges: [{ startLine: 3, endLine: 3 }],
      testRunner: 'jest',
      outDir,
      label: 'mutants-2',
      env: { TZ: 'UTC' },
      stryker: fakeStryker(calls),
    });
    expect(calls[1]?.env).toEqual({ TZ: 'UTC' });
    const summary = JSON.parse(readFileSync(result.summaryPath, 'utf8')) as { counts: unknown; mutants: unknown[] };
    expect(summary.counts).toEqual({ total: 3, caught: 1, notCaught: 1, invalid: 1 });
    expect(summary.mutants).toHaveLength(3);
  });

  it('logs the result and each invalid mutant', async () => {
    const log = new NightLog({ dir: join(root, 'night'), now: () => new Date(2026, 11, 18, 1, 5) });
    await breakFile({
      packageDir: '/work/pkg',
      file: 'src/a.ts',
      ranges: [{ startLine: 3, endLine: 5 }],
      testRunner: 'vitest',
      outDir: join(root, 'files', 'b'),
      label: 'mutants-2',
      log,
      stryker: fakeStryker([]),
    });
    const lines = readFileSync(log.logPath, 'utf8').trim().split('\n');
    expect(lines[0]).toBe('01:05  breaker     mutants-2: src/a.ts lines 3-5: 3 mutants, 1 caught, 1 not caught, 1 invalid');
    expect(lines[1]).toContain('invalid mutant (RuntimeError), counted neither way: src/a.ts:5:3 f EqualityOperator');
    const events = readEvents(log.eventsPath);
    expect(events.map((event) => event.type)).toEqual(['breaker.result', 'breaker.invalid_mutant']);
    expect(events[0]?.data).toMatchObject({ caught: 1, notCaught: [MUTANTS[1]?.key ?? ''], invalid: 1 });
  });
});
