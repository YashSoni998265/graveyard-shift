// The agents' Claude Code way (models.provider: claude_code), against a fake `claude` program: a plain answer, a tool
// call and then an answer, bad JSON, a non-zero exit and a time-out. Each fake is a small Node script that records how
// it was called (arguments, stdin, folder, environment) and prints what a real `claude -p --output-format json` would.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelRequest, ModelToolSchema } from '@future-agi/omega-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Secrets } from '../../src/env.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import { proverAgent } from '../../src/roles/prover-agent.ts';
import type { ProverVerdict } from '../../src/roles/prover.ts';
import { SCOUT_INSTRUCTIONS, SCOUT_MAX_OUTPUT_TOKENS, omegaReasonWriter } from '../../src/roles/scout.ts';
import { CHARGE_EVENT, NightBudget, agentModel } from '../../src/state/budget.ts';
import {
  CLAUDE_PASSED_ENV,
  ClaudeCodeError,
  ClaudeCodeProvider,
  answerSchema,
  argumentsSchema,
  failureOf,
  promptOf,
  TOOL_REMINDER,
  scrub,
  toolCallsOf,
  usageOf,
} from '../../src/tools/claude-code.ts';
import { networkError } from '../../src/workflow/network.ts';
import { claudeCodeChecks, claudeLogin } from '../../src/workflow/preflight.ts';
import { type ProcessResult, loginEnv, minimalEnv } from '../../src/tools/process.ts';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-claude-code-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** One call of a fake `claude`, as it recorded it. */
interface Call {
  readonly args: string[];
  readonly input: string;
  readonly cwd: string;
  readonly files: string[];
  readonly env: Record<string, string>;
}

/** A successful result line, as `claude -p --output-format json` prints it, with Claude Code's own cost estimate. */
const RESULT = `
const usage = { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 500, output_tokens: 50, cache_creation: { ephemeral_1h_input_tokens: 1000 } };
const done = (extra) => process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', total_cost_usd: 0.0123, usage, session_id: 'x', ...extra }) + '\\n');
`;

/** A fake `claude` that runs `script` after recording its call; `n` is the call's number, from 1. */
function fakeClaude(name: string, script: string): { readonly command: string; readonly calls: () => Call[] } {
  const folder = mkdtempSync(join(dir, `${name}-`));
  const command = join(folder, 'claude.cjs');
  const log = join(folder, 'calls.jsonl');
  writeFileSync(
    command,
    [
      '#!/usr/bin/env node',
      "'use strict';",
      "const fs = require('node:fs');",
      `const log = ${JSON.stringify(log)};`,
      "const input = fs.readFileSync(0, 'utf8');",
      "const n = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\\n').filter(Boolean).length + 1 : 1;",
      'fs.appendFileSync(log, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd(), files: fs.readdirSync(process.cwd()), env: process.env }) + "\\n");',
      RESULT,
      script,
    ].join('\n'),
    { mode: 0o755 },
  );
  return {
    command,
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Call) : []),
  };
}

function nightOf(name: string): { readonly log: NightLog; readonly budget: NightBudget } {
  const log = new NightLog({ dir: mkdtempSync(join(dir, `${name}-night-`)), now: () => new Date('2026-12-22T23:00:00Z') });
  return { log, budget: new NightBudget({ budgetUsd: 15, eventsPath: log.eventsPath, since: '2026-12-22T00:00:00.000Z', id: `night-${name}`, log }) };
}

const FAILED_B: ProverVerdict = {
  task: 'B',
  file: 'src/a.ts',
  passed: false,
  checks: [{ id: 'full_suite', outcome: 'failed', detail: 'the whole suite failed: expected 15 to be 16' }],
  reasons: ['full suite passes: the whole suite failed: expected 15 to be 16'],
  changes: [],
};

const INPUT_B = {
  workDir: '/w',
  packagePath: '.',
  file: 'src/a.ts',
  testCommand: 'npx vitest run',
  testRunner: 'vitest',
  allowedPaths: ['src/'],
  maxLinesChangedPerFix: 120,
  outDir: '/o',
} as unknown as Parameters<ReturnType<typeof proverAgent>['proveTaskB']>[0];

function argAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index < 0 ? undefined : args[index + 1];
}

describe('an agent on Claude Code (models.provider: claude_code)', () => {
  it("answers a plain request with one claude -p call, in an empty folder, with no API key, and charges Claude Code's estimate", async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-must-not-reach-claude');
    const fake = fakeClaude('plain', `done({ result: '{"reasons": {"f1": "A plain line."}}' });`);
    const { log, budget } = nightOf('plain');
    const write = omegaReasonWriter(new Secrets({}), { budget, claudeCommand: fake.command });

    const answer = await write({ model: 'claude-haiku-5-5', way: 'claude_code', repo: 'github.com/o/hono', files: [] });

    expect(answer).toBe('{"reasons": {"f1": "A plain line."}}');
    const [call, ...more] = fake.calls();
    expect(more).toEqual([]);
    const args = call?.args ?? [];
    expect(args[0]).toBe('-p');
    expect(argAfter(args, '--model')).toBe('claude-haiku-5-5');
    expect(argAfter(args, '--system-prompt')).toContain(SCOUT_INSTRUCTIONS.slice(0, 80));
    expect(argAfter(args, '--output-format')).toBe('json');
    expect(args).toContain('--no-session-persistence');
    expect(argAfter(args, '--tools')).toBe('');
    expect(args).toContain('--strict-mcp-config');
    expect(argAfter(args, '--setting-sources')).toBe('');
    expect(args).not.toContain('--json-schema');
    // The conversation is the prompt, on stdin.
    expect(call?.input).toBe('Repo: github.com/o/hono\n\n');
    // An empty temp folder, gone after the call.
    expect(call?.files).toEqual([]);
    expect(call?.cwd).toMatch(/graveyard-claude-/);
    expect(existsSync(call?.cwd ?? '')).toBe(false);
    // Only the host variables claude needs, and the answer's cap: no ANTHROPIC_API_KEY, no secret.
    expect(call?.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(call?.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe(String(SCOUT_MAX_OUTPUT_TOKENS));
    const allowed = new Set<string>([...CLAUDE_PASSED_ENV, 'DISABLE_AUTOUPDATER', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS']);
    expect(Object.keys(call?.env ?? {}).filter((name) => !allowed.has(name) && !name.startsWith('__CF'))).toEqual([]);

    // Charged under the same agent name, at Claude Code's own estimate, with its tokens; the line says what it is.
    const charges = readEvents(log.eventsPath).filter((event) => event.type === CHARGE_EVENT);
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({
      role: 'scout',
      data: { provider: 'scout-claude-haiku-5-5', usdMicros: 12_300, inputTokens: 1_510, outputTokens: 50, via: 'claude_code' },
    });
    expect(charges[0]?.message).toBe(
      'budget: charged $0.012300 for one scout-claude-haiku-5-5 call on Claude Code (its own estimate; the Team plan is not charged) (1510 input, 50 output tokens)',
    );
    expect(budget.spentUsd()).toBeCloseTo(0.0123, 6);
  });

  it("asks for a tool call or the answer with --json-schema; Omega runs the Prover's run_checks in our code, then claude answers", async () => {
    const fake = fakeClaude(
      'tools',
      `if (n === 1) done({ result: '', stop_reason: 'tool_use', structured_output: { tool_calls: [{ name: 'run_checks', arguments: {} }] } });
       else done({ result: '', stop_reason: 'tool_use', structured_output: { content: JSON.stringify({ reasons: ['src/a.ts: the suite expects 16 where the fix gives 15; keep the rounding.'] }) } });`,
    );
    const { log, budget } = nightOf('tools');
    let checksRun = 0;
    const agent = proverAgent({
      model: 'claude-sonnet-5-5',
      way: 'claude_code',
      claudeCommand: fake.command,
      secrets: new Secrets({}),
      budget,
      log,
      checks: {
        proveTaskB: () => {
          checksRun += 1;
          return Promise.resolve(FAILED_B);
        },
      },
    });

    const verdict = await agent.proveTaskB(INPUT_B);

    expect(checksRun).toBe(1);
    expect(verdict.passed).toBe(false);
    expect(verdict.reasons).toEqual(['src/a.ts: the suite expects 16 where the fix gives 15; keep the rounding.']);
    const [first, second] = fake.calls();
    // Each call offers the tool through the schema, checked against the tool's own (empty) argument schema.
    const schema = JSON.parse(argAfter(first?.args ?? [], '--json-schema') ?? '{}') as { properties: { tool_calls: { items: { anyOf: unknown[] } } } };
    expect(schema.properties.tool_calls.items.anyOf).toEqual([
      { type: 'object', properties: { name: { const: 'run_checks' }, arguments: { type: 'object', properties: {}, additionalProperties: false } }, required: ['name', 'arguments'], additionalProperties: false },
    ]);
    // How tools work comes first, before the agent's own instructions, and the prompt ends with a reminder.
    expect(argAfter(first?.args ?? [], '--system-prompt')).toMatch(/^How tools work in this conversation \(read this first\): run_checks are not tools you can call/);
    expect(first?.input.endsWith(`\n\n${TOOL_REMINDER}`)).toBe(true);
    // The second call reads the whole conversation: the tool call and the result our code gave.
    expect(second?.input).toContain('run_checks {}');
    expect(second?.input).toContain('<tool_result');
    expect(second?.input).toContain('the whole suite failed: expected 15 to be 16');
    const events = readEvents(log.eventsPath);
    expect(events.filter((event) => event.type === CHARGE_EVENT).map((event) => [event.role, event.data?.provider, event.data?.via])).toEqual([
      ['prover', 'prover-claude-sonnet-5-5', 'claude_code'],
      ['prover', 'prover-claude-sonnet-5-5', 'claude_code'],
    ]);
    expect(events.some((event) => event.type === 'prover.agent_reasons')).toBe(true);
  });

  it("falls back to the code's reasons on output that is not JSON, and says why in one line", async () => {
    const fake = fakeClaude('bad-json', `process.stdout.write('Welcome to Claude Code!\\n');`);
    const { log, budget } = nightOf('bad-json');
    const agent = proverAgent({ model: 'claude-sonnet-5-5', way: 'claude_code', claudeCommand: fake.command, secrets: new Secrets({}), budget, log, checks: { proveTaskB: () => Promise.resolve(FAILED_B) } });

    const verdict = await agent.proveTaskB(INPUT_B);

    expect(verdict.reasons).toEqual(FAILED_B.reasons);
    const line = readEvents(log.eventsPath).find((event) => event.type === 'prover.agent_unavailable')?.message;
    expect(line).toBe(
      "the Prover agent (claude-sonnet-5-5) was not used for task B on src/a.ts: claude -p gave output that is not JSON: Welcome to Claude Code!; the code's reasons stand",
    );
  });

  it('says a non-zero exit in its own words, never the account or a token, and charges nothing when Claude Code is signed out', async () => {
    const signedOut = fakeClaude(
      'signed-out',
      `process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error: 'no_credential', result: 'Not logged in \\u00b7 Please run /login (rohan@example.com)', total_cost_usd: 0, usage: {} }));
       process.exit(1);`,
    );
    const { log, budget } = nightOf('signed-out');
    const agent = proverAgent({ model: 'claude-sonnet-5-5', way: 'claude_code', claudeCommand: signedOut.command, secrets: new Secrets({}), budget, log, checks: { proveTaskB: () => Promise.resolve(FAILED_B) } });

    await agent.proveTaskB(INPUT_B);

    const line = readEvents(log.eventsPath).find((event) => event.type === 'prover.agent_unavailable')?.message ?? '';
    expect(line).toContain('Claude Code is not signed in (sign in with `claude auth login`): no_credential: Not logged in · Please run /login ([account])');
    expect(line).not.toContain('example.com');
    // Nothing was sent: the night's budget is not charged the call's reserve.
    expect(budget.spentUsd()).toBe(0);

    const crashed = fakeClaude('crashed', `process.stderr.write('panic: session sk-ant-oat01-abcdefghijklmnop for a@b.co\\n'); process.exit(3);`);
    const provider = new ClaudeCodeProvider({ id: 'scout-claude-haiku-5-5', model: 'claude-haiku-5-5', command: crashed.command });
    const error = await provider.generate(request()).then(unexpected, asClaudeCodeError);
    expect(error.message).toBe('claude -p failed: panic: session [token] for [account] (exit 3)');
  });

  it('names a usage limit, and a network failure in words that make the crew wait for the network', async () => {
    const limited = fakeClaude('limit', `process.stdout.write(JSON.stringify({ type: 'result', is_error: true, api_error_status: 429, result: 'Claude AI usage limit reached|1767225600', usage: {} })); process.exit(1);`);
    const limit = await new ClaudeCodeProvider({ id: 'reporter-claude-opus-5-5', model: 'claude-opus-5-5', command: limited.command }).generate(request()).then(unexpected, asClaudeCodeError);
    expect(limit.failure).toBe('usage_limit');
    expect(limit.message).toBe('Claude Code hit a usage limit: Claude AI usage limit reached|1767225600');

    const offline = fakeClaude('offline', `process.stderr.write('API Error: Connection error. getaddrinfo ENOTFOUND api.anthropic.com\\n'); process.exit(1);`);
    const down = await new ClaudeCodeProvider({ id: 'scout-claude-haiku-5-5', model: 'claude-haiku-5-5', command: offline.command }).generate(request()).then(unexpected, asClaudeCodeError);
    expect(down.failure).toBe('network');
    expect(networkError(down.message)).toBeDefined();
  });

  it('stops a call that takes too long, and says so', async () => {
    const slow = fakeClaude('slow', `setTimeout(() => done({ result: 'too late' }), 20_000);`);
    const provider = new ClaudeCodeProvider({ id: 'scout-claude-haiku-5-5', model: 'claude-haiku-5-5', command: slow.command, timeoutMs: 500 });
    const started = Date.now();
    const error = await provider.generate(request()).then(unexpected, asClaudeCodeError);
    expect(error.failure).toBe('timeout');
    expect(error.message).toBe('claude -p timed out after 1 s');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('says when Claude Code is not installed', async () => {
    const error = await new ClaudeCodeProvider({ id: 'scout-claude-haiku-5-5', model: 'claude-haiku-5-5', command: join(dir, 'no-such-claude') }).generate(request()).then(unexpected, asClaudeCodeError);
    expect(error.failure).toBe('not_installed');
    expect(error.message).toMatch(/^Claude Code could not be started \(could not start .*no-such-claude: ENOENT\): is it installed\?$/);
  });

  it('keeps the Anthropic way as it was, and picks Claude Code only when asked', () => {
    const secrets = new Secrets({ ANTHROPIC_API_KEY: 'sk-ant-x' });
    expect(agentModel({ secrets, model: 'claude-haiku-5-5', agent: 'scout' })).not.toBeInstanceOf(ClaudeCodeProvider);
    expect(agentModel({ secrets, model: 'claude-haiku-5-5', agent: 'scout', way: 'anthropic' })).not.toBeInstanceOf(ClaudeCodeProvider);
    const viaClaude = agentModel({ secrets, model: 'claude-haiku-5-5', agent: 'scout', way: 'claude_code' });
    expect(viaClaude).toBeInstanceOf(ClaudeCodeProvider);
    expect(viaClaude.id).toBe('scout-claude-haiku-5-5');
  });
});

/** A one-message request with no tools. */
function request(tools: ModelToolSchema[] = []): ModelRequest {
  return { agent: { id: 'scout', name: 'Scout', instructions: 'Rank.', model: 'scout-claude-haiku-5-5' }, messages: [{ role: 'system', content: 'Rank.' }, { role: 'user', content: 'go' }], tools, modalities: ['text'] };
}

function unexpected(): never {
  throw new Error('the call was expected to fail');
}

/** The ClaudeCodeError a call failed with; anything else fails the test. */
function asClaudeCodeError(error: unknown): ClaudeCodeError {
  expect(error).toBeInstanceOf(ClaudeCodeError);
  return error as ClaudeCodeError;
}

describe("Claude Code's request and answer", () => {
  const getTime: ModelToolSchema = { name: 'get_time', description: 'Returns the time.', inputSchema: { type: 'object', properties: { zone: { type: 'string' } }, required: ['zone'] } };

  it("checks each tool call against its tool's schema: an unknown tool is an error, a missing argument goes back to the model", () => {
    expect(toolCallsOf({ tool_calls: [{ name: 'get_time', arguments: { zone: 'UTC' } }] }, [getTime])).toMatchObject([{ name: 'get_time', arguments: { zone: 'UTC' } }]);
    expect(toolCallsOf({ tool_calls: [{ name: 'get_time', arguments: {} }] }, [getTime])).toMatchObject([{ name: 'get_time', arguments: {}, argumentsError: 'missing required argument(s): zone' }]);
    expect(() => toolCallsOf({ tool_calls: [{ name: 'rm_rf', arguments: {} }] }, [getTime])).toThrow('claude -p asked for a tool that is not offered: rm_rf');
    expect(toolCallsOf({ content: 'done' }, [getTime])).toEqual([]);
  });

  it('asks for tool calls or content, each tool under its own name and schema', () => {
    expect(answerSchema([getTime])).toEqual({
      type: 'object',
      properties: {
        tool_calls: { type: 'array', items: { anyOf: [{ type: 'object', properties: { name: { const: 'get_time' }, arguments: getTime.inputSchema }, required: ['name', 'arguments'], additionalProperties: false }] } },
        content: { type: 'string' },
      },
      additionalProperties: false,
    });
    expect(argumentsSchema({})).toEqual({ type: 'object', properties: {}, additionalProperties: false });
  });

  it('sends a later turn as the whole conversation, oldest first', () => {
    const prompt = promptOf([
      { role: 'system', content: 'Rank.' },
      { role: 'user', content: 'What time is it?' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'get_time', arguments: { zone: 'UTC' } }] },
      { role: 'tool', toolCallId: 'c1', content: '23:00' },
    ]);
    expect(prompt).toBe(
      "The conversation so far, oldest first. Write the assistant's next turn.\n\n<user>\nWhat time is it?\n</user>\n<assistant>\ntool call c1: get_time {\"zone\":\"UTC\"}\n</assistant>\n<tool_result call=\"c1\">\n23:00\n</tool_result>",
    );
  });

  it("counts every input token and passes on Claude Code's own estimate", () => {
    expect(usageOf({ total_cost_usd: 0.5, usage: { input_tokens: 2, output_tokens: 9, cache_creation_input_tokens: 667, cache_read_input_tokens: 10, cache_creation: { ephemeral_1h_input_tokens: 667 } } })).toEqual({
      inputTokens: 679,
      outputTokens: 9,
      totalTokens: 688,
      cacheReadInputTokens: 10,
      cacheWriteInputTokens: 667,
      cacheWrite1hInputTokens: 667,
      providerReportedCost: 0.5,
    });
  });

  it("gives the keychain sign-ins who the user is (Tirion and claude on a Claude plan need it), never the tests' environment", () => {
    expect(loginEnv({ USER: 'u', LOGNAME: 'u', ANTHROPIC_API_KEY: 'sk-ant-x', PATH: '/bin' })).toEqual({ USER: 'u', LOGNAME: 'u' });
    expect(minimalEnv({ USER: 'u', LOGNAME: 'u', PATH: '/bin' }).USER).toBeUndefined();
  });

  it('takes accounts, keys and ids out of what it says', () => {
    expect(scrub('org 3f2b1c4d-1a2b-4c3d-8e9f-0a1b2c3d4e5f of me@team.example with sk-ant-api03-xyz and\nmore')).toBe('org [id] of [account] with [token] and more');
    expect(failureOf('Invalid API key · Please run /login').failure).toBe('not_signed_in');
    // A long line with no address in it is read in linear time (SonarQube S8786).
    const started = Date.now();
    expect(scrub(`${'a.'.repeat(50_000)} done`, 20)).toBe('a.a.a.a.a.a.a.a.a.a…');
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(failureOf('something odd').message).toBe('claude -p failed: something odd');
  });
});

describe("preflight's Claude Code checks", () => {
  function answer(command: readonly string[], exitCode: number, stdout: string): ProcessResult {
    return { command, exitCode, signal: null, timedOut: false, durationMs: 1, output: stdout, stdout };
  }

  it('passes when claude runs and is signed in, naming the plan but never the account', async () => {
    const status = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'rohan@example.com', orgName: 'Red Envelope', subscriptionType: 'team' });
    const checks = await claudeCodeChecks({ run: (command) => Promise.resolve(answer(command, 0, command[1] === '--version' ? '2.1.355 (Claude Code)\n' : status)) });
    expect(checks).toEqual([
      { name: 'claude --version', ok: true, detail: '2.1.355 (Claude Code)' },
      { name: 'claude auth status', ok: true, detail: 'signed in (claude.ai, team plan)' },
    ]);
    expect(JSON.stringify(checks)).not.toMatch(/rohan|example|Red Envelope/);
  });

  it('fails when claude is missing or signed out', async () => {
    const checks = await claudeCodeChecks({
      run: (command) => (command[1] === '--version' ? Promise.reject(new Error('could not start claude: ENOENT')) : Promise.resolve(answer(command, 1, JSON.stringify({ loggedIn: false })))),
    });
    expect(checks).toEqual([
      { name: 'claude --version', ok: false, detail: 'could not start claude: ENOENT (is Claude Code installed?)' },
      { name: 'claude auth status', ok: false, detail: 'not signed in: sign in with `claude auth login`' },
    ]);
    expect(claudeLogin('not json')).toBeUndefined();
  });
});
