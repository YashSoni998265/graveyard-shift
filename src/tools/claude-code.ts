// The Omega agents' second way to their models (models.provider: claude_code): Claude Code's headless mode on this
// machine, signed in with its own login (a Claude subscription), instead of Anthropic's API with ANTHROPIC_API_KEY.
// Each model request is one `claude -p` call: the agent's instructions go in as --system-prompt, the conversation as
// the prompt (on stdin), with Claude Code's own tools, MCP servers and settings turned off, in an empty temp folder.
//
// Omega still runs the agent and its tools. When a request offers tools, --json-schema asks for either tool calls (each
// one's name and arguments, checked against that tool's own schema) or the final content; the tool calls go back to
// Omega as `toolCalls`, so the Prover's run_checks and read_test_changes run in our code, as on the API.
//
// The call's usage is Claude Code's own: its tokens and its estimate of the cost (`total_cost_usd`), which the night's
// ledger charges like an API call. On a subscription those amounts are estimates, not charges.
//
// A failure (not installed, not signed in, a usage limit, a time-out, bad output) is one Error with a one-line message
// that names no token and no account; the agents log it and fall back as they do for the API. A network failure says
// "network is unreachable", so the crew waits for the network as it does for every other part of the night.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelProviderHttpError } from '@future-agi/omega-core';
import type {
  ContentPart,
  JsonObject,
  Message,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelToolSchema,
  ModelUsage,
  ToolCall,
} from '@future-agi/omega-core';
import { LOGIN_ENV, type ProcessResult, ProcessStartError, runProcess } from './process.ts';

/** The program; `claude` on PATH by default. */
export const CLAUDE_COMMAND = 'claude';
/** How long one call may take: Claude Code starts, and a structured answer can take it a few turns. */
export const CLAUDE_CODE_TIMEOUT_MS = 300_000;
/** What a provider of this kind says it is, in the night's charge events (`via`). */
export const CLAUDE_CODE_VIA = 'claude_code';
/** The input tokens Claude Code adds to a call of its own (its framing of the system prompt and the answer tool). */
export const CLAUDE_CODE_OVERHEAD_TOKENS = 3_000;
/** A structured answer takes Claude Code up to this many turns, each reading the whole conversation. */
const STRUCTURED_TURNS = 3;
const MAX_STDOUT_CHARS = 2_000_000;
const MAX_WHY_CHARS = 300;

/**
 * Host variables `claude` sees: enough to find itself and its login (macOS's keychain needs USER and LOGNAME), and
 * nothing else: no ANTHROPIC_API_KEY, no secret of the crew's.
 */
export const CLAUDE_PASSED_ENV = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', ...LOGIN_ENV] as const;

/** The environment of a `claude` call; `maxOutputTokens` caps each answer (CLAUDE_CODE_MAX_OUTPUT_TOKENS). */
export function claudeEnv(source: NodeJS.ProcessEnv = process.env, maxOutputTokens?: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of CLAUDE_PASSED_ENV) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  env.DISABLE_AUTOUPDATER = '1';
  if (maxOutputTokens !== undefined) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(maxOutputTokens);
  return env;
}

/** Why a call failed, in a word: the agents' log line says it in full. */
export type ClaudeCodeFailure = 'not_installed' | 'not_signed_in' | 'usage_limit' | 'timeout' | 'network' | 'bad_output' | 'failed';

/**
 * The failures where no model did any work (Claude Code could not start, is signed out, hit its usage limit, or could
 * not reach Anthropic): the night's ledger charges them nothing. Any other failure keeps its reserved estimate, as a
 * failed API call does, since the model may have worked before it.
 */
const NOTHING_SENT: readonly ClaudeCodeFailure[] = ['not_installed', 'not_signed_in', 'usage_limit', 'network'];

/** A failed `claude -p` call; its message is one line, with no token and no account in it. */
export class ClaudeCodeError extends Error {
  readonly failure: ClaudeCodeFailure;

  constructor(failure: ClaudeCodeFailure, message: string) {
    // Omega's spend ledger reads "never sent" only from a provider HTTP error's dispatch state, found through `cause`.
    super(message, NOTHING_SENT.includes(failure) ? { cause: new ModelProviderHttpError(message, 0, undefined, undefined, undefined, undefined, { dispatched: false }) } : undefined);
    this.name = 'ClaudeCodeError';
    this.failure = failure;
  }

  /** True when no model did any work, so the call costs nothing. */
  get nothingSent(): boolean {
    return NOTHING_SENT.includes(this.failure);
  }
}

// Bounded to an address's own limits (64 before the @, 63 per domain label), so a long run with no @ stays linear.
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g;
const API_KEY = /sk-ant-[\w-]+/g;
const UUID = /\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/gi;
const LONG_TOKEN = /\b[\w-]{40,}\b/g;

/** One line of `text`, cut short, with any email address, key, id or token taken out. */
export function scrub(text: string, max = MAX_WHY_CHARS): string {
  const line = text
    .replaceAll(EMAIL, '[account]')
    .replaceAll(API_KEY, '[token]')
    .replaceAll(UUID, '[id]')
    .replaceAll(LONG_TOKEN, '[token]')
    .replaceAll(/\s+/g, ' ')
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

// ---- the request -----------------------------------------------------------------------------------------------------

function partText(part: ContentPart): string {
  switch (part.type) {
    case 'text':
      return part.text;
    case 'event':
      return `${part.name}: ${JSON.stringify(part.payload)}`;
    case 'search_result':
      return part.content.map((item) => item.text).join('\n');
    default:
      return `[${part.type} left out]`;
  }
}

function messageText(message: Pick<Message, 'content'>): string {
  return typeof message.content === 'string' ? message.content : message.content.map(partText).join('\n');
}

function isSystem(message: Message): boolean {
  return message.role === 'system' || message.role === 'developer';
}

/** The schema a tool's arguments must match; an empty schema is an object with no arguments. */
export function argumentsSchema(schema: JsonObject): JsonObject {
  const properties = schema.properties;
  const empty = properties === undefined || (typeof properties === 'object' && properties !== null && Object.keys(properties).length === 0);
  if ((schema.type === undefined || schema.type === 'object') && empty && schema.anyOf === undefined && schema.oneOf === undefined) {
    return { type: 'object', properties: {}, additionalProperties: false };
  }
  return schema;
}

/** The answer --json-schema asks for when tools are offered: tool calls, each checked against its tool's schema, or content. */
export function answerSchema(tools: readonly ModelToolSchema[]): JsonObject {
  return {
    type: 'object',
    properties: {
      tool_calls: {
        type: 'array',
        items: {
          anyOf: tools.map((tool) => ({
            type: 'object',
            properties: { name: { const: tool.name }, arguments: argumentsSchema(tool.inputSchema) },
            required: ['name', 'arguments'],
            additionalProperties: false,
          })),
        },
      },
      content: { type: 'string' },
    },
    additionalProperties: false,
  };
}

/** How tools work through Claude Code: it cannot run them, so it names them in its answer and Omega runs them. */
export function toolProtocol(tools: readonly ModelToolSchema[]): string {
  const names = tools.map((tool) => tool.name).join(', ');
  return [
    `How tools work in this conversation (read this first): ${names} are not tools you can call. A direct call fails`,
    '("No such tool available") and wastes the turn. Wherever the instructions below say to call a tool, do it this way.',
    'You cannot run any tool yourself. To use tools, answer with "tool_calls": a',
    'list of calls, each with the tool\'s "name" and its "arguments", and leave "content" out; the host runs them and',
    'sends you their results in the next message. When you need no more tools, answer with "content": your whole final',
    'answer, in the format your instructions ask for, and leave "tool_calls" out.',
    '',
    'Tools:',
    ...tools.map((tool) => `- ${tool.name}: ${tool.description} Arguments (JSON Schema): ${JSON.stringify(argumentsSchema(tool.inputSchema))}`),
  ].join('\n');
}

/** --system-prompt: how tools work, first, when the request offers any; then the agent's instructions (the system messages). */
export function systemPromptOf(request: Pick<ModelRequest, 'messages' | 'tools'>): string {
  const parts = request.messages.filter(isSystem).map(messageText);
  return (request.tools.length > 0 ? [toolProtocol(request.tools), ...parts] : parts).join('\n\n');
}

/** The line after the prompt when tools are offered: the turn's one way to use them. */
export const TOOL_REMINDER =
  'Reminder: call no tool directly. To use a tool, answer with "tool_calls" (its name and arguments); give "content" only for your final answer.';

/** The prompt on stdin: the conversation, and the tool reminder when the request offers tools. */
export function stdinOf(request: Pick<ModelRequest, 'messages' | 'tools'>): string {
  const prompt = promptOf(request.messages);
  return request.tools.length === 0 ? prompt : `${prompt}\n\n${TOOL_REMINDER}`;
}

function toolCallLine(call: ToolCall): string {
  return `tool call ${call.id}: ${call.name} ${JSON.stringify(call.arguments)}`;
}

/** The prompt: the one user message as it is, or the whole conversation, oldest first, for a later turn. */
export function promptOf(messages: readonly Message[]): string {
  const conversation = messages.filter((message) => !isSystem(message));
  const [only] = conversation;
  if (conversation.length === 1 && only?.role === 'user') return messageText(only);
  const turns = conversation.map((message) => {
    if (message.role === 'tool') {
      const id = message.toolCallId ?? message.name ?? '';
      return `<tool_result call="${id}">\n${messageText(message)}\n</tool_result>`;
    }
    const calls = message.toolCalls?.map(toolCallLine) ?? [];
    const text = messageText(message);
    return `<${message.role}>\n${[text, ...calls].filter((line) => line !== '').join('\n')}\n</${message.role}>`;
  });
  return ['The conversation so far, oldest first. Write the assistant\'s next turn.', '', ...turns].join('\n');
}

/** An upper bound on the input tokens a call reads: about 3 characters a token, Claude Code's framing, every turn. */
export function estimateInputTokens(request: Pick<ModelRequest, 'messages' | 'tools'>): number {
  const schema = request.tools.length === 0 ? '' : JSON.stringify(answerSchema(request.tools));
  const chars = systemPromptOf(request).length + stdinOf(request).length + schema.length;
  const once = Math.ceil(chars / 3) + CLAUDE_CODE_OVERHEAD_TOKENS;
  return request.tools.length === 0 ? once : once * STRUCTURED_TURNS;
}

/** `claude`'s arguments for one request. */
export function claudeArgs(model: string, request: Pick<ModelRequest, 'messages' | 'tools'>): string[] {
  return [
    '-p',
    '--model',
    model,
    '--system-prompt',
    systemPromptOf(request),
    '--output-format',
    'json',
    '--no-session-persistence',
    '--tools',
    '',
    '--strict-mcp-config',
    '--setting-sources',
    '',
    ...(request.tools.length === 0 ? [] : ['--json-schema', JSON.stringify(answerSchema(request.tools))]),
  ];
}

// ---- the answer ------------------------------------------------------------------------------------------------------

/** The fields of `claude -p --output-format json`'s result the crew reads. */
export interface ClaudeResult {
  readonly type?: string;
  readonly subtype?: string;
  readonly is_error?: boolean;
  readonly result?: string;
  readonly structured_output?: unknown;
  readonly stop_reason?: string | null;
  readonly total_cost_usd?: number;
  readonly api_error?: string | null;
  readonly api_error_status?: number | null;
  readonly usage?: {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
    readonly cache_creation_input_tokens?: number;
    readonly cache_read_input_tokens?: number;
    readonly cache_creation?: { readonly ephemeral_1h_input_tokens?: number };
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The result object in `claude`'s stdout (the whole of it, or its last JSON line); undefined when there is none. */
export function resultOf(stdout: string): ClaudeResult | undefined {
  const candidates = [stdout.trim(), ...stdout.trim().split('\n').toReversed()];
  for (const text of candidates) {
    if (!text.trim().startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Not this one.
    }
  }
  return undefined;
}

const NETWORK_HINT = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|fetch failed|socket hang up|getaddrinfo|connection error|unable to connect|could not connect|network/i;
const SIGNED_OUT_HINT = /not logged in|please run \/login|no_credential|invalid api key|oauth token (?:has )?expired|authentication_error|unauthori[sz]ed/i;
const LIMIT_HINT = /usage limit|rate[ _]limit|limit reached|too many requests|rate_limit_error/i;

/** The ClaudeCodeError for a call that ended without a usable answer, from what it said. */
export function failureOf(said: string, status?: number | null): ClaudeCodeError {
  const why = scrub(said === '' ? 'it gave no reason' : said);
  if (SIGNED_OUT_HINT.test(said) || status === 401) {
    return new ClaudeCodeError('not_signed_in', `Claude Code is not signed in (sign in with \`claude auth login\`): ${why}`);
  }
  if (LIMIT_HINT.test(said) || status === 429) return new ClaudeCodeError('usage_limit', `Claude Code hit a usage limit: ${why}`);
  if (NETWORK_HINT.test(said)) return new ClaudeCodeError('network', `claude -p could not reach Anthropic: network is unreachable (${why})`);
  return new ClaudeCodeError('failed', `claude -p failed: ${why}`);
}

function lastLines(text: string): string {
  return text.trim().split('\n').filter((line) => line.trim() !== '').slice(-3).join(' ');
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

/**
 * The call's usage as Omega counts it: every input token (cache reads and writes are inside `inputTokens`, as for
 * Omega's own Anthropic provider), the output, and Claude Code's own estimate of the cost.
 */
export function usageOf(result: ClaudeResult): ModelUsage {
  const usage = result.usage ?? {};
  const read = count(usage.cache_read_input_tokens);
  const write = count(usage.cache_creation_input_tokens);
  const inputTokens = count(usage.input_tokens) + read + write;
  const outputTokens = count(usage.output_tokens);
  const cost = result.total_cost_usd;
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cacheReadInputTokens: read,
    cacheWriteInputTokens: write,
    cacheWrite1hInputTokens: Math.min(count(usage.cache_creation?.ephemeral_1h_input_tokens), write),
    ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { providerReportedCost: cost } : {}),
  };
}

/** The arguments' problem when a call does not fit its tool's schema (the required arguments); undefined when it fits. */
function argumentsProblem(tool: ModelToolSchema, args: unknown): string | undefined {
  if (!isRecord(args)) return 'the arguments are not a JSON object';
  const required = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required.filter((name): name is string => typeof name === 'string') : [];
  const missing = required.filter((name) => !(name in args));
  return missing.length === 0 ? undefined : `missing required argument(s): ${missing.join(', ')}`;
}

/** The tool calls of a structured answer, as Omega's; a call to a tool not offered is an error. */
export function toolCallsOf(answer: unknown, tools: readonly ModelToolSchema[]): ToolCall[] {
  if (!isRecord(answer) || !Array.isArray(answer.tool_calls)) return [];
  const batch = randomUUID().slice(0, 8);
  return answer.tool_calls.map((call: unknown, index) => {
    const record = isRecord(call) ? call : {};
    const name = typeof record.name === 'string' ? record.name : '';
    const tool = tools.find((item) => item.name === name);
    if (tool === undefined) throw new ClaudeCodeError('bad_output', `claude -p asked for a tool that is not offered: ${scrub(name === '' ? '(no name)' : name, 80)}`);
    const problem = argumentsProblem(tool, record.arguments);
    const id = `claude-code-${batch}-${String(index + 1)}`;
    return problem === undefined ? { id, name, arguments: record.arguments as JsonObject } : { id, name, arguments: {}, argumentsError: problem };
  });
}

/** The structured answer: --json-schema's `structured_output`, or the result text when it holds the JSON. */
function structuredAnswer(result: ClaudeResult): Record<string, unknown> | undefined {
  if (isRecord(result.structured_output)) return result.structured_output;
  if (typeof result.result !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(result.result);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Omega's response for one finished `claude -p` process; throws ClaudeCodeError when it gave no usable answer. */
export function responseOf(process: ProcessResult, tools: readonly ModelToolSchema[], timeoutMs: number): ModelResponse {
  if (process.timedOut) throw new ClaudeCodeError('timeout', `claude -p timed out after ${String(Math.round(timeoutMs / 1000))} s`);
  const result = resultOf(process.stdout);
  if (result === undefined) {
    const said = lastLines(process.output);
    if (process.exitCode !== 0) throw failureOf(said === '' ? `exit ${String(process.exitCode ?? process.signal)}` : `${said} (exit ${String(process.exitCode ?? process.signal)})`);
    throw new ClaudeCodeError('bad_output', `claude -p gave output that is not JSON: ${scrub(said === '' ? '(no output)' : said)}`);
  }
  if (result.is_error === true || process.exitCode !== 0 || (result.subtype !== undefined && result.subtype !== 'success')) {
    const said = [result.api_error, typeof result.result === 'string' ? result.result : '', result.subtype === 'success' ? '' : result.subtype]
      .filter((part): part is string => typeof part === 'string' && part !== '')
      .join(': ');
    throw failureOf(said === '' ? lastLines(process.output) : said, result.api_error_status);
  }
  const usage = usageOf(result);
  const truncation = result.stop_reason === 'max_tokens' ? { truncation: { kind: 'max_tokens' as const, providerReason: 'max_tokens' } } : {};
  const metadata = { via: CLAUDE_CODE_VIA, ...(usage.providerReportedCost === undefined ? {} : { estimatedCostUsd: usage.providerReportedCost }) };
  if (tools.length === 0) {
    if (typeof result.result !== 'string') throw new ClaudeCodeError('bad_output', 'claude -p gave no answer text');
    return { content: result.result, usage, metadata, ...truncation };
  }
  const answer = structuredAnswer(result);
  if (answer === undefined) throw new ClaudeCodeError('bad_output', `claude -p gave no structured answer: ${scrub(typeof result.result === 'string' ? result.result : '(none)')}`);
  const toolCalls = toolCallsOf(answer, tools);
  const content = typeof answer.content === 'string' ? answer.content : '';
  if (toolCalls.length === 0 && content === '') throw new ClaudeCodeError('bad_output', 'claude -p gave neither tool calls nor content');
  return { content: toolCalls.length === 0 ? content : '', ...(toolCalls.length === 0 ? {} : { toolCalls }), usage, metadata, ...truncation };
}

// ---- the provider ----------------------------------------------------------------------------------------------------

export interface ClaudeCodeProviderOptions {
  /** The id agents name it by: `<agent>-<model>`, the same as on the API, so prices and counts stay the same. */
  readonly id: string;
  /** The model id from graveyard.yml's `models` (`claude-haiku-5-5`), passed to --model. */
  readonly model: string;
  /** The program; `claude` by default (tests pass a fake). */
  readonly command?: string;
  readonly timeoutMs?: number;
  /** Where each call's empty folder is made; the system's temp folder by default. */
  readonly tempRoot?: string;
  /** The host environment `claude` takes CLAUDE_PASSED_ENV from; process.env by default. */
  readonly env?: NodeJS.ProcessEnv;
}

/** An Omega model provider that answers each request with one `claude -p` call. */
export class ClaudeCodeProvider implements ModelProvider {
  readonly id: string;
  readonly supports = ['text'] as const satisfies ModelProvider['supports'];
  readonly requestModel: string;
  /** CLAUDE_CODE_MAX_OUTPUT_TOKENS caps each answer at the request's maxOutputTokens. */
  readonly honorsMaxOutputTokens = true;
  readonly billing = 'paid' as const;
  readonly hardBudget = { estimateInputTokens: (request: ModelRequest): number => estimateInputTokens(request) };
  /** Read by the night's ledger, which says in each charge that it is Claude Code's estimate. */
  readonly via = CLAUDE_CODE_VIA;
  readonly #options: ClaudeCodeProviderOptions;

  constructor(options: ClaudeCodeProviderOptions) {
    this.id = options.id;
    this.requestModel = options.model;
    this.#options = options;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    if (request.signal?.aborted === true) throw new ClaudeCodeError('failed', 'claude -p was not started: the run was cancelled');
    const command = this.#options.command ?? CLAUDE_COMMAND;
    const timeoutMs = this.#options.timeoutMs ?? CLAUDE_CODE_TIMEOUT_MS;
    const dir = mkdtempSync(join(this.#options.tempRoot ?? tmpdir(), 'graveyard-claude-'));
    try {
      let result: ProcessResult;
      try {
        result = await runProcess([command, ...claudeArgs(this.#options.model, request)], {
          cwd: dir,
          timeoutMs,
          env: claudeEnv(this.#options.env, request.maxOutputTokens),
          input: stdinOf(request),
          maxOutputChars: MAX_STDOUT_CHARS,
        });
      } catch (error) {
        if (error instanceof ProcessStartError) throw new ClaudeCodeError('not_installed', `Claude Code could not be started (${scrub(error.message)}): is it installed?`);
        throw error;
      }
      return responseOf(result, request.tools, timeoutMs);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** True for a provider that answers through Claude Code. */
export function isClaudeCode(provider: object): boolean {
  return (provider as { via?: unknown }).via === CLAUDE_CODE_VIA;
}
