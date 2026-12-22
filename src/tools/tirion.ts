// Tirion, run headless as the Writer: `tirion --prompt @task.md --cd <work folder> --format jsonl --timeout 900
// --prompt-permission-mode fail-on-ask --build-base-model <models.writer>`, through Omega's SubagentSupervisor and
// CommandSubagentRunner (recipe 52, docs/omega-notes.md). Hand-backs add `--resume <session id>` (decision 15).
//
// - No secrets: a LocalSandbox with `inheritEnv: false` and no `secretEnv`, so Tirion gets PATH, HOME and the temp
//   variables only; it keeps its model key and SonarQube token in its own credential stores (decision 13).
// - No `--mcp-config`: it would bypass the allow rules of the `sonarqube` server in Tirion's User settings.
// - Time limits: Tirion's own `--timeout 900` ends a run with exit code 143; the runner's 960 s limit comes later and
//   shows as `timedOut` (exit code 1), never as 143.
// - Exit code 75 (connection lost) is retried once.
// - The JSONL stream gives the session id, the cost (`estimated_usd_micros` of each turn) and every tool call;
//   every `mcp__sonarqube__*` call is kept with its arguments and a preview of what it returned. Tirion 0.5 puts no
//   savings in the stream, so savings come from `tirion savings --scope workspace` before and after the run
//   (decision 14) unless a final event carries them.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CommandSubagentRunner,
  LocalSandbox,
  SubagentSupervisor,
  type SubagentRunResult,
  createShellSubagentProfile,
} from '@future-agi/omega-core';
import { loginEnv, minimalEnv, runProcess } from './process.ts';

/** Tirion's own wall-clock limit for one run, in seconds (`--timeout`). */
export const TIRION_TIMEOUT_SECONDS = 900;
/** The runner's limit: a minute more than Tirion's, so Tirion's own timeout is seen first (decision 15). */
export const RUNNER_TIMEOUT_MS = 960_000;
/** Tirion lost its connection: retried once. */
export const EXIT_CONNECTION_LOST = 75;
/** Tirion's own `--timeout` ended the run. */
export const EXIT_TIRION_TIMEOUT = 143;
/** The SonarQube MCP server's tools, as Tirion names them. */
export const SONARQUBE_TOOL_PREFIX = 'mcp__sonarqube__';
/** How much of a SonarQube tool's result is kept for the log. */
const RESULT_PREVIEW_CHARS = 600;

export interface TirionArgsOptions {
  /** The prompt file, passed as `--prompt @<file>`. Relative paths resolve against `workDir`. */
  readonly promptFile: string;
  /** The work folder (`--cd`). */
  readonly workDir: string;
  /** `models.writer` from graveyard.yml (`--build-base-model`). */
  readonly model: string;
  /** Resume this session (a hand-back). */
  readonly resumeSessionId?: string;
  readonly timeoutSeconds?: number;
}

function requireText(value: string, name: string): string {
  if (value.trim() === '') throw new TypeError(`${name} must not be empty`);
  return value;
}

/** Tirion's arguments for one headless run. Never `--mcp-config`. */
export function tirionArgs(options: TirionArgsOptions): string[] {
  const timeout = options.timeoutSeconds ?? TIRION_TIMEOUT_SECONDS;
  if (!Number.isInteger(timeout) || timeout < 1) {
    throw new RangeError(`the Tirion timeout must be a whole number of seconds, got ${String(timeout)}`);
  }
  const resume = options.resumeSessionId === undefined ? [] : ['--resume', requireText(options.resumeSessionId, 'the session id')];
  return [
    ...resume,
    '--prompt',
    `@${requireText(options.promptFile, 'the prompt file')}`,
    '--cd',
    requireText(options.workDir, 'the work folder'),
    '--format',
    'jsonl',
    '--timeout',
    String(timeout),
    '--prompt-permission-mode',
    'fail-on-ask',
    '--build-base-model',
    requireText(options.model, 'the writer model'),
  ];
}

/** One SonarQube MCP tool call Tirion made. */
export interface SonarToolCall {
  readonly callId: string;
  /** The tool without the server prefix, like `show_rule`. */
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** Tirion's status for the call, like `Success`; absent when the stream has no result for it. */
  readonly status?: string;
  readonly isError?: boolean;
  /** The start of what the tool returned. */
  readonly resultPreview?: string;
}

/** What one run's JSONL stream says. */
export interface TirionStream {
  readonly sessionId?: string;
  /** The provider Tirion ran on, as its stream header names it (`claude_code`: the Claude Code provider, on the Team plan). */
  readonly provider?: string;
  readonly model?: string;
  /** The run's cost: the sum of its turns' `estimated_usd_micros`, else the session total. */
  readonly costUsdMicros?: number;
  /** Savings a final event reported, when Tirion puts them in the stream. */
  readonly savingsUsdMicros?: number;
  readonly sonarCalls: readonly SonarToolCall[];
  /** Every tool call, SonarQube or not. */
  readonly toolCalls: number;
  /** `run_outcome`'s status, like `completed`. */
  readonly outcome?: string;
  /** The last turn's answer. */
  readonly finalText?: string;
  /** Lines that were not JSON objects. */
  readonly malformedLines: number;
}

type JsonRecord = Readonly<Record<string, unknown>>;

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const SAVINGS_KEY = /sav/i;

/** A `…sav…usd_micros` number anywhere in a final event, a few levels deep. */
export function findSavings(value: unknown, depth = 0): number | undefined {
  const record = asRecord(value);
  if (record === undefined || depth > 4) return undefined;
  for (const [key, child] of Object.entries(record)) {
    const amount = asNumber(child);
    if (amount !== undefined && SAVINGS_KEY.test(key) && key.endsWith('usd_micros')) return amount;
  }
  for (const child of Object.values(record)) {
    const found = findSavings(child, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

class StreamReader {
  sessionId: string | undefined;
  provider: string | undefined;
  model: string | undefined;
  turnCost: number | undefined;
  sessionCost: number | undefined;
  savings: number | undefined;
  outcome: string | undefined;
  finalText: string | undefined;
  toolCalls = 0;
  malformedLines = 0;
  readonly sonar = new Map<string, SonarToolCall>();

  read(event: JsonRecord): void {
    const data = asRecord(event.data) ?? {};
    switch (event.type) {
      case 'stream_header':
        this.sessionId = asString(data.session_id) ?? this.sessionId;
        this.provider = asString(data.provider) ?? this.provider;
        this.model = asString(data.model) ?? this.model;
        break;
      case 'tool_call_started':
        this.started(data);
        break;
      case 'tool_call_completed':
        this.completedCall(data);
        break;
      case 'completed':
        this.completedTurn(data);
        break;
      case 'session_usage':
        this.sessionCost = asNumber(asRecord(data.cost)?.estimated_usd_micros) ?? this.sessionCost;
        this.savings = findSavings(data) ?? this.savings;
        break;
      case 'run_outcome':
        this.outcome = asString(asRecord(data.outcome)?.status) ?? this.outcome;
        break;
      default:
        break;
    }
  }

  private started(data: JsonRecord): void {
    this.toolCalls += 1;
    const name = asString(data.name) ?? '';
    const callId = asString(data.call_id);
    if (callId === undefined || !name.startsWith(SONARQUBE_TOOL_PREFIX)) return;
    this.sonar.set(callId, { callId, tool: name.slice(SONARQUBE_TOOL_PREFIX.length), arguments: asRecord(data.arguments) ?? {} });
  }

  private completedCall(data: JsonRecord): void {
    const callId = asString(data.call_id);
    const call = callId === undefined ? undefined : this.sonar.get(callId);
    if (call === undefined) return;
    const content = asRecord(data.content);
    const text = asString(content?.text);
    const isError = content?.isError;
    const status = asString(data.status);
    this.sonar.set(call.callId, {
      ...call,
      ...(status === undefined ? {} : { status }),
      ...(typeof isError === 'boolean' ? { isError } : {}),
      ...(text === undefined ? {} : { resultPreview: text.slice(0, RESULT_PREVIEW_CHARS) }),
    });
  }

  private completedTurn(data: JsonRecord): void {
    const cost = asNumber(asRecord(data.cost)?.estimated_usd_micros);
    if (cost !== undefined && data.cost_scope !== 'session') this.turnCost = (this.turnCost ?? 0) + cost;
    this.finalText = asString(data.text) ?? this.finalText;
    this.outcome = asString(asRecord(data.outcome)?.status) ?? this.outcome;
    this.savings = findSavings(data) ?? this.savings;
  }

  result(): TirionStream {
    const cost = this.turnCost ?? this.sessionCost;
    return {
      ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
      ...(this.provider === undefined ? {} : { provider: this.provider }),
      ...(this.model === undefined ? {} : { model: this.model }),
      ...(cost === undefined ? {} : { costUsdMicros: cost }),
      ...(this.savings === undefined ? {} : { savingsUsdMicros: this.savings }),
      sonarCalls: [...this.sonar.values()],
      toolCalls: this.toolCalls,
      ...(this.outcome === undefined ? {} : { outcome: this.outcome }),
      ...(this.finalText === undefined ? {} : { finalText: this.finalText }),
      malformedLines: this.malformedLines,
    };
  }
}

/** Reads Tirion's `--format jsonl` output. Lines that are not JSON objects are counted, not fatal. */
export function parseTirionJsonl(text: string): TirionStream {
  const reader = new StreamReader();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let event: JsonRecord | undefined;
    try {
      event = asRecord(JSON.parse(line));
    } catch {
      event = undefined;
    }
    if (event === undefined) {
      reader.malformedLines += 1;
    } else {
      reader.read(event);
    }
  }
  return reader.result();
}

/** How one run ended. */
export type TirionRunStatus = 'succeeded' | 'failed' | 'connection_lost' | 'tirion_timeout' | 'runner_timeout' | 'cancelled';

/** Reads the runner's result: its own timeout first (exit code 1, not 143), then Tirion's exit code. */
export function classifyRun(result: Pick<SubagentRunResult, 'exitCode' | 'timedOut' | 'cancelled'>): TirionRunStatus {
  if (result.timedOut) return 'runner_timeout';
  if (result.cancelled) return 'cancelled';
  switch (result.exitCode) {
    case 0:
      return 'succeeded';
    case EXIT_CONNECTION_LOST:
      return 'connection_lost';
    case EXIT_TIRION_TIMEOUT:
      return 'tirion_timeout';
    default:
      return 'failed';
  }
}

/**
 * The sum of `net_usd_micros` in a `tirion savings --by workspace --json` report: 0 for a workspace with no sessions
 * yet (an empty list), undefined when the report is not one.
 */
export function parseSavingsReport(text: string): number | undefined {
  let report: unknown;
  try {
    report = JSON.parse(text);
  } catch {
    return undefined;
  }
  const rows = asRecord(asRecord(report)?.data)?.workspace;
  if (!Array.isArray(rows)) return undefined;
  return rows.reduce((sum: number, row: unknown) => sum + (asNumber(asRecord(row)?.net_usd_micros) ?? 0), 0);
}

/** Tirion's savings so far for the work folder's workspace, from `tirion savings`; undefined when it reports none. */
export async function readWorkspaceSavings(
  workDir: string,
  command = 'tirion',
  run: typeof runProcess = runProcess,
): Promise<number | undefined> {
  const result = await run([command, 'savings', '--scope', 'workspace', '--by', 'workspace', '--json'], {
    cwd: workDir,
    timeoutMs: 60_000,
    env: { ...minimalEnv(), ...loginEnv() },
    maxOutputChars: 5_000_000,
  });
  return result.exitCode === 0 && !result.timedOut ? parseSavingsReport(result.stdout) : undefined;
}

export interface RunTirionOptions extends TirionArgsOptions {
  /** Where each attempt's JSONL (`tirion-<n>.jsonl`) and stderr (`tirion-<n>.stderr.txt`) are saved. */
  readonly transcriptDir: string;
  /** The program; `tirion` by default. Tests pass `node`. */
  readonly command?: string;
  /** Arguments put before Tirion's own (tests: a fake Tirion script). */
  readonly commandArgs?: readonly string[];
  readonly runnerTimeoutMs?: number;
  /** Runs the sessions; a supervisor with a runner timeout of `runnerTimeoutMs` by default. */
  readonly supervisor?: SubagentSupervisor;
  /** Tirion's savings so far for the work folder; `tirion savings` by default. */
  readonly readSavings?: (workDir: string) => Promise<number | undefined>;
}

export interface TirionAttempt {
  readonly status: TirionRunStatus;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly transcriptPath: string;
  readonly stream: TirionStream;
  /** The end of stderr. */
  readonly stderrTail: string;
}

export type SavingsSource = 'final_event' | 'tirion_savings' | 'not_reported';

export interface TirionRunResult {
  /** How the last attempt ended. */
  readonly status: TirionRunStatus;
  readonly exitCode: number;
  /** One per attempt: two when the first lost its connection. */
  readonly attempts: readonly TirionAttempt[];
  /** The session to `--resume` for a hand-back. */
  readonly sessionId?: string;
  /** The cost of every attempt; absent when no attempt reported one. */
  readonly costUsdMicros?: number;
  readonly savingsUsdMicros?: number;
  readonly savingsSource: SavingsSource;
  /** Every SonarQube tool call, over all attempts. */
  readonly sonarCalls: readonly SonarToolCall[];
  readonly finalText?: string;
}

/** Thrown when the supervisor refuses to start Tirion at all (no result). */
export class TirionStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TirionStartError';
  }
}

async function safeSavings(read: (workDir: string) => Promise<number | undefined>, workDir: string): Promise<number | undefined> {
  try {
    return await read(workDir);
  } catch {
    return undefined;
  }
}

async function runAttempt(options: RunTirionOptions, supervisor: SubagentSupervisor, attempt: number): Promise<TirionAttempt> {
  const runnerTimeoutMs = options.runnerTimeoutMs ?? RUNNER_TIMEOUT_MS;
  const profile = createShellSubagentProfile({
    id: 'tirion-writer',
    name: 'Tirion (Writer)',
    command: options.command ?? 'tirion',
    args: [...(options.commandArgs ?? []), ...tirionArgs(options)],
    // Who the user is, so Tirion finds its Claude plan login in the keychain (Run 4's test: "This Claude plan is unavailable").
    env: loginEnv(),
    timeoutMs: runnerTimeoutMs,
  });
  // No secretEnv: Tirion gets PATH, HOME, the temp variables, USER and LOGNAME only.
  const sandbox = new LocalSandbox({ mode: 'local', root: options.workDir, inheritEnv: false, timeoutMs: runnerTimeoutMs });
  try {
    // The prompt is a file; stdin stays empty, or Tirion would put the task string in front of it.
    const session = await supervisor.start({ task: `writer attempt ${String(attempt)}`, stdin: '', profile, sandbox, timeoutMs: runnerTimeoutMs });
    const finished = await supervisor.wait(session.id);
    const result = finished.result;
    if (result === undefined) {
      throw new TirionStartError(`Tirion did not start: ${finished.message ?? finished.error ?? finished.status}`);
    }
    const transcriptPath = join(options.transcriptDir, `tirion-${String(attempt)}.jsonl`);
    writeFileSync(transcriptPath, result.stdout);
    writeFileSync(join(options.transcriptDir, `tirion-${String(attempt)}.stderr.txt`), result.stderr);
    return {
      status: classifyRun(result),
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      transcriptPath,
      stream: parseTirionJsonl(result.stdout),
      stderrTail: result.stderr.slice(-2_000),
    };
  } finally {
    await sandbox.dispose();
  }
}

function sumKnown(values: readonly (number | undefined)[]): number | undefined {
  const known = values.filter((value) => value !== undefined);
  return known.length === 0 ? undefined : known.reduce((sum, value) => sum + value, 0);
}

/** Runs Tirion once, retrying once after exit code 75. Never throws for how Tirion ended; the status says. */
export async function runTirion(options: RunTirionOptions): Promise<TirionRunResult> {
  mkdirSync(options.transcriptDir, { recursive: true });
  const command = options.command ?? 'tirion';
  const readSavings = options.readSavings ?? ((workDir: string) => readWorkspaceSavings(workDir, command));
  const ownSupervisor = options.supervisor === undefined;
  const supervisor =
    options.supervisor ??
    new SubagentSupervisor({ runner: new CommandSubagentRunner({ defaultTimeoutMs: options.runnerTimeoutMs ?? RUNNER_TIMEOUT_MS }) });
  const before = await safeSavings(readSavings, options.workDir);
  const attempts: TirionAttempt[] = [];
  try {
    attempts.push(await runAttempt(options, supervisor, 1));
    if (attempts[0]?.status === 'connection_lost') attempts.push(await runAttempt(options, supervisor, 2));
  } finally {
    if (ownSupervisor) supervisor.dispose();
  }
  const last = attempts.at(-1) as TirionAttempt;
  const streams = attempts.map((attempt) => attempt.stream);
  const reported = sumKnown(streams.map((stream) => stream.savingsUsdMicros));
  const after = reported === undefined ? await safeSavings(readSavings, options.workDir) : undefined;
  const measured = before !== undefined && after !== undefined ? after - before : undefined;
  let savingsSource: SavingsSource = 'not_reported';
  if (reported !== undefined) savingsSource = 'final_event';
  else if (measured !== undefined) savingsSource = 'tirion_savings';
  const savings = reported ?? measured;
  const sessionId = streams.map((stream) => stream.sessionId).findLast((id) => id !== undefined) ?? options.resumeSessionId;
  const cost = sumKnown(streams.map((stream) => stream.costUsdMicros));
  return {
    status: last.status,
    exitCode: last.exitCode,
    attempts,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(cost === undefined ? {} : { costUsdMicros: cost }),
    ...(savings === undefined ? {} : { savingsUsdMicros: savings }),
    savingsSource,
    sonarCalls: streams.flatMap((stream) => stream.sonarCalls),
    ...(last.stream.finalText === undefined ? {} : { finalText: last.stream.finalText }),
  };
}

/** `$0.0524` from micro-dollars, for logs. */
export function formatUsd(micros: number | undefined): string {
  return micros === undefined ? 'not reported' : `$${(micros / 1_000_000).toFixed(4)}`;
}
