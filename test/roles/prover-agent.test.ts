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
import { PROVER_INSTRUCTIONS, PROVER_MAX_OUTPUT_TOKENS, parseProverAnswer, proverAgent } from '../../src/roles/prover-agent.ts';
import { NetworkGuard } from '../../src/workflow/network.ts';
import { GLOBALS_RULE } from '../../src/guards/behaviour-tests.ts';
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
      provider: model(['run_checks', 'read_test_changes'], '{"review": {"verdict": "ok", "notes": ["one boundary test per survivor, clear names"]}}', seen),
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
      provider: model(['run_checks', 'read_test_changes'], '{"review": {"verdict": "revise", "notes": ["the second test repeats the first with the same input"]}}', []),
      checks: { proveTaskA: () => Promise.resolve(PASSED_A) },
    });
    const verdict = await agent.proveTaskA(INPUT_A);
    expect(verdict.passed).toBe(false);
    expect(verdict.reasons).toEqual(['the new tests need a revision: the second test repeats the first with the same input']);
    expect(verdict.checks.at(-1)?.outcome).toBe('failed');
  });

  it("gives its own reason for each mutant that still survives, and follows the same globals rule as the check", async () => {
    const night = log();
    const failedA: ProverVerdict = { ...PASSED_A, passed: false, checks: [{ id: 'survivors_killed_by_new_tests', outcome: 'failed', detail: 'still not caught (Survived): src/a.ts:147:7 currentWeek ConditionalExpression: a || b → true' }], reasons: ['still not caught'] };
    const answer = JSON.stringify({
      reasons: ['Line 147 is reachable only by switching IS_TESTING; leave it for a person.'],
      mutants: [
        { mutant: 'src/a.ts:147:7 currentWeek ConditionalExpression', why: 'not equivalent: in the real app it would always show the week of 2017-01-01; tests reach it only by switching IS_TESTING' },
        { mutant: 'no place here', why: 'dropped' },
        { mutant: 'src/a.ts:9:1', why: '' },
      ],
    });
    const agent = proverAgent({ model: 'claude-sonnet-5-5', secrets: new Secrets({}), log: night, provider: model(['run_checks'], answer, []), checks: { proveTaskA: () => Promise.resolve(failedA) } });
    const verdict = await agent.proveTaskA(INPUT_A);
    expect(verdict.mutantReasons).toEqual({ 'src/a.ts:147:7': 'not equivalent: in the real app it would always show the week of 2017-01-01; tests reach it only by switching IS_TESTING' });
    expect(readEvents(night.eventsPath).find((event) => event.type === 'prover.mutant_reasons')?.data).toEqual({
      task: 'A',
      file: 'src/a.ts',
      mutants: [{ mutant: 'src/a.ts:147:7', why: 'not equivalent: in the real app it would always show the week of 2017-01-01; tests reach it only by switching IS_TESTING' }],
    });
    expect(PROVER_INSTRUCTIONS).toContain(GLOBALS_RULE);
    expect(parseProverAnswer('{"mutants": "nope"}')).toEqual({ reasons: [] });
  });

  describe('tests the Writer removes or rewrites', () => {
    // P10b's proof run: Writer A removed the crew's spy test and added nothing; the agent saw no added lines and said
    // there was "nothing new to check". Now it is shown the removed lines and the Writer's reason, and judges the removal.
    const SPY_TEST = [
      "    test('every range bound and a plain number are checked with isNaN as written', () => {",
      "      const spy = jest.spyOn(globalThis, 'isNaN');",
      '      expect(spy).toHaveBeenCalledWith(58);',
      '    });',
    ];
    const REMOVED_A: ProverVerdict = {
      ...PASSED_A,
      checks: [{ id: 'diff_guard', outcome: 'passed', detail: '1 file(s), 4 lines changed' }],
      changes: [{ path: 'tests/CronExpressionParser.test.ts', status: 'modified', binary: false, addedLines: [], deletedLineCount: 4, deletedLines: SPY_TEST }],
    };
    const WHY = 'I removed the isNaN spy test: no input and output check can show what it watched; "a range bound that is not a plain number" still checks the error.';

    function removalAgent(answer: string, seen: string[], night?: NightLog) {
      return proverAgent({
        model: 'claude-sonnet-5-5',
        secrets: new Secrets({}),
        ...(night === undefined ? {} : { log: night }),
        provider: model(['run_checks', 'read_test_changes'], answer, seen),
        checks: { proveTaskA: () => Promise.resolve(REMOVED_A) },
      });
    }

    it("shows the agent the removed lines and the Writer's reason, and records a removal it finds right", async () => {
      const seen: string[] = [];
      const night = log();
      const agent = removalAgent('{"review": {"verdict": "ok", "notes": []}, "removal": {"verdict": "right", "why": "it spied on isNaN; the range-bound error test still checks the behaviour"}}', seen, night);
      const verdict = await agent.proveTaskA({ ...INPUT_A, packagePath: '.', file: 'src/CronExpressionParser.ts', writerSummary: WHY });
      // The tool's result reaches the model as a JSON string.
      const shown = JSON.parse(JSON.parse(seen[1] ?? '"\\"\\""') as string) as string;
      expect(shown).toContain("The Writer's own account of this run (its last message): I removed the isNaN spy test");
      expect(shown).toContain('The Writer removed or rewrote 4 test line(s): judge the removal');
      expect(shown).toContain("lines removed or rewritten (as they were before):\n    test('every range bound and a plain number are checked with isNaN as written', () => {");
      expect(shown).toContain("jest.spyOn(globalThis, 'isNaN')");
      expect(verdict.passed).toBe(true);
      expect(verdict.checks.at(-1)).toEqual({
        id: 'tests_removal_review',
        outcome: 'passed',
        detail: '4 test line(s) removed or rewritten: right — it spied on isNaN; the range-bound error test still checks the behaviour',
      });
      expect(readFileSync(night.logPath, 'utf8')).toContain("task A: passed — the Prover agent's review of the test lines removed or rewritten in src/CronExpressionParser.ts");
    });

    it('hands back a removal the agent finds wrong, though every check passed', async () => {
      const agent = removalAgent('{"review": {"verdict": "ok", "notes": []}, "removal": {"verdict": "wrong", "why": "no remaining test checks that 58 is accepted as a range bound"}}', []);
      const verdict = await agent.proveTaskA({ ...INPUT_A, writerSummary: WHY });
      expect(verdict.passed).toBe(false);
      expect(verdict.reasons).toEqual(['a removed or rewritten test should stay: no remaining test checks that 58 is accepted as a range bound']);
      expect(verdict.checks.at(-1)?.outcome).toBe('failed');
    });

    it('says so when the agent gives no judgment of a removal, or cannot be used; no removal means no removal check', async () => {
      const silent = await removalAgent('{"review": {"verdict": "ok", "notes": []}}', []).proveTaskA({ ...INPUT_A });
      expect(silent.passed).toBe(true);
      expect(silent.checks.at(-1)).toEqual({ id: 'tests_removal_review', outcome: 'skipped', detail: '4 test line(s) removed or rewritten; the agent gave no judgment of the removal' });
      const unused = proverAgent({ model: 'claude-sonnet-5-5', secrets: new Secrets({}), checks: { proveTaskA: () => Promise.resolve(REMOVED_A) } });
      expect((await unused.proveTaskA(INPUT_A)).checks.map((check) => [check.id, check.outcome])).toEqual([
        ['diff_guard', 'passed'],
        ['tests_review', 'skipped'],
        ['tests_removal_review', 'skipped'],
      ]);
      const added = proverAgent({
        model: 'claude-sonnet-5-5',
        secrets: new Secrets({}),
        provider: model(['run_checks', 'read_test_changes'], '{"review": {"verdict": "ok", "notes": []}}', []),
        checks: { proveTaskA: () => Promise.resolve(PASSED_A) },
      });
      expect((await added.proveTaskA(INPUT_A)).checks.map((check) => check.id)).not.toContain('tests_removal_review');
    });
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

  it('waits for the network when a call fails with \u201cfetch failed\u201d, and asks again; the checks run once', async () => {
    const night = log();
    // Offline until the network wait looks and finds it back; Omega's own quick retries of the call fail too.
    let offline = true;
    const provider = scriptedModel({
      id: 'claude-sonnet-5-5',
      turns: Array.from({ length: 20 }, () => () => {
        if (offline) throw new TypeError('fetch failed');
        return { content: '{"reasons": ["src/a.ts: the whole suite fails: expected 15 to be 16; keep 100 at 15%."]}' };
      }),
    });
    const waits: string[] = [];
    const network = new NetworkGuard({
      log: night,
      now: () => new Date(),
      sleep: () => Promise.resolve(),
      probe: () => {
        offline = false;
        return Promise.resolve(undefined);
      },
    });
    const original = network.waitForNetwork.bind(network);
    network.waitForNetwork = (what, error) => {
      waits.push(`${what}: ${error}`);
      return original(what, error);
    };
    let checks = 0;
    const agent = proverAgent({
      model: 'claude-sonnet-5-5',
      secrets: new Secrets({ ANTHROPIC_API_KEY: 'k' }),
      provider,
      log: night,
      network,
      checks: {
        proveTaskB: () => {
          checks += 1;
          return Promise.resolve(FAILED_B);
        },
      },
    });
    const verdict = await agent.proveTaskB({ ...INPUT_A });
    expect(waits).toEqual(['the Prover agent on src/a.ts (task B): fetch failed']);
    expect(verdict.reasons).toEqual(['src/a.ts: the whole suite fails: expected 15 to be 16; keep 100 at 15%.']);
    expect(checks).toBe(1);
    const messages = readEvents(night.eventsPath).map((event) => event.message ?? '');
    expect(messages.some((message) => message.startsWith('network: the Prover agent on src/a.ts (task B) failed (\u201cfetch failed\u201d): the network is down'))).toBe(true);
    expect(messages.some((message) => message.startsWith('network: back after'))).toBe(true);
    expect(messages.some((message) => message.includes('was not used'))).toBe(false);
    // Omega retries a failed call a few times itself (about 3.5 s) before the error reaches the agent's code.
  }, 30_000);

  it("gives each answer room to finish: max_tokens is PROVER_MAX_OUTPUT_TOKENS, not the budget's default 1,024", async () => {
    const night = log();
    const bodies: { max_tokens?: number }[] = [];
    const sse = (events: readonly object[]): string => events.map((event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
    const answer = '{"reasons": ["src/a.ts: keep 100 at 15%."]}';
    const fakeFetch = ((_url: unknown, init?: { body?: unknown }) => {
      bodies.push(JSON.parse(String(init?.body)) as { max_tokens?: number });
      const body = sse([
        { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
        { type: 'message_stop' },
      ]);
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    }) as typeof fetch;
    const budget = new NightBudget({ budgetUsd: 15, eventsPath: night.eventsPath, since: '2000-01-01T00:00:00.000Z', id: 'n' });
    const agent = proverAgent({ model: 'claude-sonnet-5-5', secrets: new Secrets({ ANTHROPIC_API_KEY: 'k' }), budget, log: night, fetch: fakeFetch, checks: { proveTaskB: () => Promise.resolve(FAILED_B) } });
    const verdict = await agent.proveTaskB({ ...INPUT_A });
    expect(verdict.reasons).toEqual(['src/a.ts: keep 100 at 15%.']);
    expect(bodies[0]?.max_tokens).toBe(PROVER_MAX_OUTPUT_TOKENS);
    expect(PROVER_MAX_OUTPUT_TOKENS).toBeGreaterThanOrEqual(8_000);
  });

  it('reads only what it can use from the answer', () => {
    expect(parseProverAnswer('no json')).toEqual({ reasons: [] });
    expect(parseProverAnswer('```json\n{"reasons": ["a", 3, ""], "review": {"verdict": "maybe"}}\n```')).toEqual({ reasons: ['a'] });
    expect(parseProverAnswer('{"review": {"verdict": "revise", "notes": ["dup"]}}')).toEqual({ reasons: [], review: { verdict: 'revise', notes: ['dup'] } });
    expect(parseProverAnswer('{"removal": {"verdict": "wrong", "why": "still needed"}}')).toEqual({ reasons: [], removal: { verdict: 'wrong', why: 'still needed' } });
    expect(parseProverAnswer('{"removal": {"verdict": "fine"}}')).toEqual({ reasons: [] });
  });
});
