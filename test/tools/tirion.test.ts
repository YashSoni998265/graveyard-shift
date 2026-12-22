import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProcessResult, RunProcessOptions } from '../../src/tools/process.ts';
import {
  EXIT_CONNECTION_LOST,
  EXIT_TIRION_TIMEOUT,
  RUNNER_TIMEOUT_MS,
  TIRION_TIMEOUT_SECONDS,
  classifyRun,
  findSavings,
  formatUsd,
  parseSavingsReport,
  parseTirionJsonl,
  readWorkspaceSavings,
  runTirion,
  tirionArgs,
} from '../../src/tools/tirion.ts';

/** JSONL lines shaped like a real `tirion --format jsonl` run (Tirion 0.5, 17 Dec). */
function streamLines(sessionId: string, costMicros: number): string[] {
  return [
    { type: 'stream_header', data: { schema_version: 1, session_id: sessionId, provider: 'anthropic', model: 'claude-sonnet-5-5' } },
    { type: 'accepted', ts_unix_ms: 1 },
    { type: 'tool_call_started', data: { call_id: 'c1', name: 'mcp__sonarqube__show_rule', arguments: { key: 'typescript:S3358' } } },
    {
      type: 'tool_call_completed',
      data: { call_id: 'c1', tool_name: 'mcp__sonarqube__show_rule', status: 'Success', content: { isError: false, text: '{"key":"typescript:S3358","name":"Ternary operators should not be nested"}' } },
    },
    { type: 'tool_call_started', data: { call_id: 'c2', name: 'read_slice', arguments: { path: 'src/a.ts' } } },
    { type: 'tool_call_completed', data: { call_id: 'c2', tool_name: 'read_slice', status: 'Success', content: { text: 'x' } } },
    { type: 'text_delta', data: 'Done' },
    { type: 'completed', data: { response_id: 'm1', cost: { estimated_usd_micros: costMicros }, cost_scope: 'turn', text: 'Done.', outcome: { status: 'completed' } } },
    { type: 'session_usage', data: { cost: { estimated_usd_micros: costMicros * 3 }, cost_scope: 'session' } },
    { type: 'run_outcome', data: { outcome: { status: 'completed' } } },
  ].map((event) => JSON.stringify(event));
}

/**
 * A fake Tirion: reads the plan in its prompt file (`{"exits": [75, 0], "session": "sess_x"}`), counts its runs next
 * to it, saves its arguments and environment names, prints a JSONL stream and exits with the planned code
 * ("hang" waits for a minute).
 */
const FAKE_TIRION = `
const fs = require('node:fs');
const args = process.argv.slice(2);
const promptFile = args[args.indexOf('--prompt') + 1].slice(1);
const plan = JSON.parse(fs.readFileSync(promptFile, 'utf8'));
const countFile = promptFile + '.count';
const run = (fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) : 0) + 1;
fs.writeFileSync(countFile, String(run));
fs.writeFileSync(promptFile + '.run-' + run + '.json', JSON.stringify({ args, env: Object.keys(process.env) }));
const exit = plan.exits[run - 1] ?? 0;
if (exit === 'hang') {
  setTimeout(() => undefined, 60000);
} else {
  for (const line of plan.lines[run - 1] ?? []) process.stdout.write(line + '\\n');
  process.stderr.write('tirion: session ' + plan.session + '\\n');
  process.exitCode = exit;
}
`;

let root: string;
let fakeScript: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-tirion-'));
  fakeScript = join(root, 'fake-tirion.cjs');
  writeFileSync(fakeScript, FAKE_TIRION);
  process.env.GRAVEYARD_TEST_SECRET = 'must-not-reach-tirion';
});

afterAll(() => {
  delete process.env.GRAVEYARD_TEST_SECRET;
  rmSync(root, { recursive: true, force: true });
});

interface Plan {
  readonly exits: readonly (number | 'hang')[];
  readonly lines?: readonly (readonly string[])[];
}

/** A fresh work folder and prompt file holding the fake's plan. */
function setup(plan: Plan): { workDir: string; promptFile: string; transcriptDir: string } {
  counter += 1;
  const dir = join(root, `case-${String(counter)}`);
  const workDir = join(dir, 'work');
  const promptFile = join(dir, 'task.md');
  mkdirSync(workDir, { recursive: true });
  writeFileSync(promptFile, JSON.stringify({ session: 'sess_fake', lines: [], ...plan }));
  return { workDir, promptFile, transcriptDir: join(dir, 'writer') };
}

function runRecord(promptFile: string, run: number): { args: string[]; env: string[] } {
  return JSON.parse(readFileSync(`${promptFile}.run-${String(run)}.json`, 'utf8')) as { args: string[]; env: string[] };
}

describe('tirionArgs', () => {
  it('builds the night-time call with the writer model, and never --mcp-config', () => {
    expect(tirionArgs({ promptFile: '/runs/f/task.md', workDir: '/work/repo', model: 'claude-sonnet-5-5' })).toEqual([
      '--prompt',
      '@/runs/f/task.md',
      '--cd',
      '/work/repo',
      '--format',
      'jsonl',
      '--timeout',
      '900',
      '--prompt-permission-mode',
      'fail-on-ask',
      '--build-base-model',
      'claude-sonnet-5-5',
    ]);
    expect(TIRION_TIMEOUT_SECONDS).toBe(900);
    expect(RUNNER_TIMEOUT_MS).toBe(960_000);
  });

  it('resumes the session for a hand-back', () => {
    const args = tirionArgs({ promptFile: 'handback.md', workDir: '/w', model: 'm', resumeSessionId: 'sess_abc', timeoutSeconds: 60 });
    expect(args.slice(0, 4)).toEqual(['--resume', 'sess_abc', '--prompt', '@handback.md']);
    expect(args).toContain('60');
    expect(args).not.toContain('--mcp-config');
  });

  it('refuses empty values and a bad timeout', () => {
    expect(() => tirionArgs({ promptFile: 'a', workDir: '/w', model: ' ' })).toThrow(/writer model/);
    expect(() => tirionArgs({ promptFile: '', workDir: '/w', model: 'm' })).toThrow(/prompt file/);
    expect(() => tirionArgs({ promptFile: 'a', workDir: '', model: 'm' })).toThrow(/work folder/);
    expect(() => tirionArgs({ promptFile: 'a', workDir: '/w', model: 'm', resumeSessionId: '' })).toThrow(/session id/);
    expect(() => tirionArgs({ promptFile: 'a', workDir: '/w', model: 'm', timeoutSeconds: 0 })).toThrow(/whole number/);
    expect(() => tirionArgs({ promptFile: 'a', workDir: '/w', model: 'm', timeoutSeconds: 1.5 })).toThrow(/whole number/);
  });
});

describe('parseTirionJsonl', () => {
  it('reads the session id, the provider, the turn cost, the outcome and every SonarQube call', () => {
    const stream = parseTirionJsonl([...streamLines('sess_d9aa', 52_415), 'not json', '[1]', ''].join('\n'));
    expect(stream).toMatchObject({
      sessionId: 'sess_d9aa',
      // The provider Tirion ran on, in its own stream header: the report words its cost from it.
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      costUsdMicros: 52_415,
      outcome: 'completed',
      finalText: 'Done.',
      toolCalls: 2,
      malformedLines: 2,
    });
    expect(stream.savingsUsdMicros).toBeUndefined();
    expect(stream.sonarCalls).toEqual([
      {
        callId: 'c1',
        tool: 'show_rule',
        arguments: { key: 'typescript:S3358' },
        status: 'Success',
        isError: false,
        resultPreview: '{"key":"typescript:S3358","name":"Ternary operators should not be nested"}',
      },
    ]);
  });

  it('adds the turns of a run, falls back to the session total, and keeps calls with no result', () => {
    const turns = [
      JSON.stringify({ type: 'completed', data: { cost: { estimated_usd_micros: 10 }, cost_scope: 'turn' } }),
      JSON.stringify({ type: 'completed', data: { cost: { estimated_usd_micros: 5 }, cost_scope: 'turn', text: 'second' } }),
    ];
    expect(parseTirionJsonl(turns.join('\n'))).toMatchObject({ costUsdMicros: 15, finalText: 'second' });
    const sessionOnly = JSON.stringify({ type: 'session_usage', data: { cost: { estimated_usd_micros: 99 }, cost_scope: 'session' } });
    expect(parseTirionJsonl(sessionOnly).costUsdMicros).toBe(99);
    const open = [
      JSON.stringify({ type: 'tool_call_started', data: { call_id: 'x', name: 'mcp__sonarqube__search_sonar_issues_in_projects' } }),
      JSON.stringify({ type: 'tool_call_completed', data: { call_id: 'unknown', status: 'Success' } }),
      JSON.stringify({ type: 'tool_call_started', data: { name: 'mcp__sonarqube__show_rule' } }),
    ];
    const stream = parseTirionJsonl(open.join('\n'));
    expect(stream.sonarCalls).toEqual([{ callId: 'x', tool: 'search_sonar_issues_in_projects', arguments: {} }]);
    expect(stream.toolCalls).toBe(2);
    expect(parseTirionJsonl('')).toEqual({ sonarCalls: [], toolCalls: 0, malformedLines: 0 });
  });

  it('takes savings from a final event when Tirion reports them there', () => {
    const line = JSON.stringify({ type: 'completed', data: { cost: { estimated_usd_micros: 7 }, savings: { saved_usd_micros: 40 } } });
    expect(parseTirionJsonl(line).savingsUsdMicros).toBe(40);
    const usage = JSON.stringify({ type: 'session_usage', data: { cost: { estimated_usd_micros: 7, savings_usd_micros: 3 } } });
    expect(parseTirionJsonl(usage).savingsUsdMicros).toBe(3);
  });
});

describe('findSavings', () => {
  it('finds a savings amount a few levels deep, and ignores other numbers', () => {
    expect(findSavings({ a: { b: { net_savings_usd_micros: 12 } } })).toBe(12);
    expect(findSavings({ estimated_usd_micros: 5, saved_tokens: 9 })).toBeUndefined();
    expect(findSavings({ a: { b: { c: { d: { e: { f: { saved_usd_micros: 1 } } } } } } })).toBeUndefined();
    expect(findSavings('text')).toBeUndefined();
  });
});

describe('classifyRun', () => {
  it('reads the runner timeout first, then Tirion\u2019s exit codes', () => {
    expect(classifyRun({ exitCode: 1, timedOut: true, cancelled: false })).toBe('runner_timeout');
    expect(classifyRun({ exitCode: 1, timedOut: false, cancelled: true })).toBe('cancelled');
    expect(classifyRun({ exitCode: 0, timedOut: false, cancelled: false })).toBe('succeeded');
    expect(classifyRun({ exitCode: EXIT_CONNECTION_LOST, timedOut: false, cancelled: false })).toBe('connection_lost');
    expect(classifyRun({ exitCode: EXIT_TIRION_TIMEOUT, timedOut: false, cancelled: false })).toBe('tirion_timeout');
    expect(classifyRun({ exitCode: 2, timedOut: false, cancelled: false })).toBe('failed');
  });
});

describe('savings from `tirion savings`', () => {
  const report = JSON.stringify({
    schema: 1,
    command: 'savings.report',
    data: { workspace: [{ folder: '/w', spent_usd_micros: 52_415, net_usd_micros: 204_724 }, { folder: '/w2', net_usd_micros: 1 }] },
  });

  it('adds net_usd_micros over the workspace rows, and counts no rows as nothing saved yet', () => {
    expect(parseSavingsReport(report)).toBe(204_725);
    expect(parseSavingsReport('{"data":{"workspace":[]}}')).toBe(0);
    expect(parseSavingsReport('{"data":{"workspace":[{"folder":"/w"}]}}')).toBe(0);
    expect(parseSavingsReport('{"data":{}}')).toBeUndefined();
    expect(parseSavingsReport('not json')).toBeUndefined();
  });

  it('runs `tirion savings --scope workspace` in the work folder without secrets', async () => {
    const calls: { command: readonly string[]; options: RunProcessOptions }[] = [];
    const fake = (code: number) => (command: readonly string[], options: RunProcessOptions): Promise<ProcessResult> => {
      calls.push({ command, options });
      return Promise.resolve({ command, exitCode: code, signal: null, timedOut: false, durationMs: 1, output: report, stdout: report });
    };
    expect(await readWorkspaceSavings('/work/repo', 'tirion', fake(0))).toBe(204_725);
    expect(await readWorkspaceSavings('/work/repo', 'tirion', fake(1))).toBeUndefined();
    expect(calls[0]?.command).toEqual(['tirion', 'savings', '--scope', 'workspace', '--by', 'workspace', '--json']);
    expect(calls[0]?.options.cwd).toBe('/work/repo');
    expect(calls[0]?.options.env?.GRAVEYARD_TEST_SECRET).toBeUndefined();
  });
});

describe('runTirion', () => {
  function savingsSequence(values: readonly (number | undefined)[]): { read: () => Promise<number | undefined>; calls: () => number } {
    let calls = 0;
    return {
      read: () => {
        calls += 1;
        return Promise.resolve(values[calls - 1]);
      },
      calls: () => calls,
    };
  }

  it('runs Tirion with no secrets, saves the transcript and measures savings with `tirion savings`', async () => {
    const { workDir, promptFile, transcriptDir } = setup({ exits: [0], lines: [streamLines('sess_one', 52_415)] });
    const savings = savingsSequence([100, 350]);
    const result = await runTirion({
      promptFile,
      workDir,
      model: 'claude-sonnet-5-5',
      transcriptDir,
      command: process.execPath,
      commandArgs: [fakeScript],
      readSavings: savings.read,
    });
    expect(result).toMatchObject({
      status: 'succeeded',
      exitCode: 0,
      sessionId: 'sess_one',
      costUsdMicros: 52_415,
      savingsUsdMicros: 250,
      savingsSource: 'tirion_savings',
      finalText: 'Done.',
    });
    expect(result.sonarCalls.map((call) => call.tool)).toEqual(['show_rule']);
    expect(result.attempts).toHaveLength(1);
    expect(readFileSync(join(transcriptDir, 'tirion-1.jsonl'), 'utf8')).toContain('"session_id":"sess_one"');
    expect(readFileSync(join(transcriptDir, 'tirion-1.stderr.txt'), 'utf8')).toContain('tirion: session');
    const run = runRecord(promptFile, 1);
    expect(run.args).toEqual(tirionArgs({ promptFile, workDir, model: 'claude-sonnet-5-5' }));
    expect(run.env).not.toContain('GRAVEYARD_TEST_SECRET');
    expect(run.env).toContain('PATH');
  });

  it('retries once after exit code 75, with the same arguments', async () => {
    const { workDir, promptFile, transcriptDir } = setup({
      exits: [EXIT_CONNECTION_LOST, 0],
      lines: [streamLines('sess_lost', 10).slice(0, 4), streamLines('sess_retry', 20)],
    });
    const result = await runTirion({ promptFile, workDir, model: 'm', transcriptDir, command: process.execPath, commandArgs: [fakeScript], readSavings: () => Promise.resolve(undefined) });
    expect(result.attempts.map((attempt) => attempt.status)).toEqual(['connection_lost', 'succeeded']);
    expect(result).toMatchObject({ status: 'succeeded', sessionId: 'sess_retry', costUsdMicros: 20, savingsSource: 'not_reported' });
    expect(result.sonarCalls).toHaveLength(2);
    expect(runRecord(promptFile, 2).args).toEqual(runRecord(promptFile, 1).args);
  });

  it('retries 75 only once', async () => {
    const { workDir, promptFile, transcriptDir } = setup({ exits: [EXIT_CONNECTION_LOST, EXIT_CONNECTION_LOST, 0] });
    const result = await runTirion({ promptFile, workDir, model: 'm', transcriptDir, command: process.execPath, commandArgs: [fakeScript], resumeSessionId: 'sess_prev', readSavings: () => Promise.resolve(undefined) });
    expect(result.attempts).toHaveLength(2);
    expect(result).toMatchObject({ status: 'connection_lost', exitCode: EXIT_CONNECTION_LOST, sessionId: 'sess_prev' });
    expect(result.costUsdMicros).toBeUndefined();
  });

  it('reports exit code 143 as Tirion\u2019s own timeout, without a retry', async () => {
    const { workDir, promptFile, transcriptDir } = setup({ exits: [EXIT_TIRION_TIMEOUT], lines: [streamLines('sess_slow', 5)] });
    const result = await runTirion({ promptFile, workDir, model: 'm', transcriptDir, command: process.execPath, commandArgs: [fakeScript], readSavings: () => Promise.reject(new Error('no tirion')) });
    expect(result).toMatchObject({ status: 'tirion_timeout', exitCode: EXIT_TIRION_TIMEOUT, attempts: [{ status: 'tirion_timeout' }], savingsSource: 'not_reported' });
  });

  it('reports the runner\u2019s timeout from timedOut, not as 143', async () => {
    const { workDir, promptFile, transcriptDir } = setup({ exits: ['hang'] });
    const result = await runTirion({ promptFile, workDir, model: 'm', transcriptDir, command: process.execPath, commandArgs: [fakeScript], runnerTimeoutMs: 400, readSavings: () => Promise.resolve(undefined) });
    expect(result.status).toBe('runner_timeout');
    expect(result.exitCode).not.toBe(EXIT_TIRION_TIMEOUT);
  });

  it('prefers savings a final event reports, and then skips `tirion savings` afterwards', async () => {
    const line = JSON.stringify({ type: 'completed', data: { cost: { estimated_usd_micros: 3 }, cost_scope: 'turn', savings_usd_micros: 77 } });
    const { workDir, promptFile, transcriptDir } = setup({ exits: [0], lines: [[line]] });
    const savings = savingsSequence([1, 2]);
    const result = await runTirion({ promptFile, workDir, model: 'm', transcriptDir, command: process.execPath, commandArgs: [fakeScript], readSavings: savings.read });
    expect(result).toMatchObject({ savingsUsdMicros: 77, savingsSource: 'final_event', costUsdMicros: 3 });
    expect(result.sessionId).toBeUndefined();
    expect(savings.calls()).toBe(1);
  });
});

describe('formatUsd', () => {
  it('prints dollars from micro-dollars', () => {
    expect(formatUsd(52_415)).toBe('$0.0524');
    expect(formatUsd(undefined)).toBe('not reported');
  });
});
