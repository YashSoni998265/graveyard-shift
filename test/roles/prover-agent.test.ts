// The Prover as an Omega agent: a scripted model calls its check tools, writes the hand-back reasons and reviews the
// new tests; the code's checks still decide.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelProvider } from '@future-agi/omega-core';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secrets } from '../../src/env.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import { parseProverAnswer, proverAgent } from '../../src/roles/prover-agent.ts';
import type { ProveTaskAInput, ProverVerdict } from '../../src/roles/prover.ts';
import { NightBudget } from '../../src/state/budget.ts';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-prover-agent-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const INPUT_A = {
  workDir: '/w',
  packagePath: '.',
  file: 'src/a.ts',
  testCommand: 'npx vitest run',
  testRunner: 'vitest',
  allowedPaths: ['src/'],
  maxLinesChangedPerFix: 120,
  maxTestLinesPerFile: 300,
  outDir: '/o',
  breakLabel: 'mutants-2',
  ranges: [],
  survivors: [],
} as const satisfies ProveTaskAInput;

const PASSED_A: ProverVerdict = {
  task: 'A',
  file: 'src/a.ts',
  passed: true,
  checks: [{ id: 'diff_guard', outcome: 'passed', detail: '1 file(s), 6 lines changed' }],
  reasons: [],
  changes: [{ path: 'test/a.test.ts', status: 'added', binary: false, addedLines: ["it('rounds 100 down', () => expect(discount(100)).toBe(15));"], deletedLineCount: 0 }],
};

const FAILED_B: ProverVerdict = {
  task: 'B',
  file: 'src/a.ts',
  passed: false,
  checks: [{ id: 'full_suite', outcome: 'failed', detail: 'the whole suite failed: expected 15 to be 16' }],
  reasons: ['full suite passes: the whole suite failed: expected 15 to be 16'],
  changes: [],
};

/** A model that calls the tools named, one per turn, then answers `answer`; it records what the tools returned. */
function model(toolNames: readonly string[], answer: string, seen: string[]): ModelProvider {
  return scriptedModel({
    id: 'claude-sonnet-5-5',
    turns: [
      ...toolNames.map((name, index) => ({ content: '', toolCalls: [{ id: `call-${String(index)}`, name, arguments: {} }] })),
      (request: { messages: readonly { role: string; content: unknown }[] }) => {
        for (const message of request.messages) if (message.role === 'tool') seen.push(JSON.stringify(message.content));
        return { content: answer };
      },
    ],
  });
}

function log(): NightLog {
  return new NightLog({ dir: mkdtempSync(join(dir, 'log-')) });
}

describe('the Prover agent', () => {
  it('runs the checks as its tool, reads the new tests and passes a review that finds them sound', async () => {
    const seen: string[] = [];
    let runs = 0;
    const night = log();
    const agent = proverAgent({
      model: 'claude-sonnet-5-5',
      secrets: new Secrets({}),
      log: night,
      provider: model(['run_checks', 'read_new_tests'], '{"review": {"verdict": "ok", "notes": ["one boundary test per survivor, clear names"]}}', seen),
      checks: {
        proveTaskA: () => {
          runs += 1;
          return Promise.resolve(PASSED_A);
        },
      },
    });
    const verdict = await agent.proveTaskA(INPUT_A);
    expect(runs).toBe(1);
    expect(verdict.passed).toBe(true);
    expect(verdict.checks.at(-1)).toEqual({ id: 'tests_review', outcome: 'passed', detail: 'one boundary test per survivor, clear names' });
    expect(seen.join('\n')).toContain('diff_guard');
    expect(seen.join('\n')).toContain('rounds 100 down');
    expect(readFileSync(night.logPath, 'utf8')).toContain("task A: passed — the Prover agent's review of the new tests in src/a.ts (one boundary test per survivor, clear names)");
  });

  it('hands back tests the review finds meaningless or duplicated, though the checks passed', async () => {
    const agent = proverAgent({
      model: 'claude-sonnet-5-5',
      secrets: new Secrets({}),
      provider: model(['run_checks', 'read_new_tests'], '{"review": {"verdict": "revise", "notes": ["the second test repeats the first with the same input"]}}', []),
      checks: { proveTaskA: () => Promise.resolve(PASSED_A) },
    });
    const verdict = await agent.proveTaskA(INPUT_A);
    expect(verdict.passed).toBe(false);
    expect(verdict.reasons).toEqual(['the new tests need a revision: the second test repeats the first with the same input']);
    expect(verdict.checks.at(-1)?.outcome).toBe('failed');
  });

  it("writes the hand-back reasons when a check failed; the code's verdict stands", async () => {
    const agent = proverAgent({
      model: 'claude-sonnet-5-5',
      secrets: new Secrets({}),
      provider: model(['run_checks'], '{"reasons": ["Your fix changed discount(100) from 15 to 16: keep the >= on line 23."]}', []),
      checks: { proveTaskB: () => Promise.resolve(FAILED_B) },
    });
    const verdict = await agent.proveTaskB({ ...INPUT_A, breakLabel: 'mutants-b-1' });
    expect(verdict.passed).toBe(false);
    expect(verdict.reasons).toEqual(['Your fix changed discount(100) from 15 to 16: keep the >= on line 23.']);
  });

  it('runs the checks itself when the model never calls the tool, and cannot turn a failure into a pass', async () => {
    let runs = 0;
    const agent = proverAgent({
      model: 'claude-sonnet-5-5',
      secrets: new Secrets({}),
      provider: model([], '{"reasons": [], "review": {"verdict": "ok", "notes": []}}', []),
      checks: {
        proveTaskB: () => {
          runs += 1;
          return Promise.resolve(FAILED_B);
        },
      },
    });
    const verdict = await agent.proveTaskB({ ...INPUT_A });
    expect(runs).toBe(1);
    expect(verdict).toEqual(FAILED_B);
  });

  it("falls back to the code's reasons when the model cannot be used: no key, or the budget spent", async () => {
    const night = log();
    const noKey = proverAgent({ model: 'claude-sonnet-5-5', secrets: new Secrets({}), log: night, checks: { proveTaskB: () => Promise.resolve(FAILED_B) } });
    expect(await noKey.proveTaskB({ ...INPUT_A })).toEqual(FAILED_B);
    expect(readEvents(night.eventsPath).at(-1)?.message).toMatch(/^the Prover agent \(claude-sonnet-5-5\) was not used for task B on src\/a\.ts: ANTHROPIC_API_KEY is not set/);

    night.say('writer', 'expensive run', { type: 'writer.finished', data: { costUsdMicros: 20_000_000 } });
    const budget = new NightBudget({ budgetUsd: 15, eventsPath: night.eventsPath, since: '2000-01-01T00:00:00.000Z', id: 'n' });
    const spent = proverAgent({ model: 'claude-sonnet-5-5', secrets: new Secrets({ ANTHROPIC_API_KEY: 'k' }), budget, log: night, checks: { proveTaskA: () => Promise.resolve(PASSED_A) } });
    const verdict = await spent.proveTaskA(INPUT_A);
    expect(verdict.passed).toBe(true);
    expect(verdict.checks.at(-1)).toEqual({ id: 'tests_review', outcome: 'skipped', detail: 'the Prover agent was not used' });
    expect(readEvents(night.eventsPath).at(-1)?.message).toContain('budget spent: $20.00 of $15.00');
  });

  it('reads only what it can use from the answer', () => {
    expect(parseProverAnswer('no json')).toEqual({ reasons: [] });
    expect(parseProverAnswer('```json\n{"reasons": ["a", 3, ""], "review": {"verdict": "maybe"}}\n```')).toEqual({ reasons: ['a'] });
    expect(parseProverAnswer('{"review": {"verdict": "revise", "notes": ["dup"]}}')).toEqual({ reasons: [], review: { verdict: 'revise', notes: ['dup'] } });
  });
});
