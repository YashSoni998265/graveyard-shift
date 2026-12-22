// Preflight's Tirion checks (decision 16): the Writer runs headless with `--prompt-permission-mode fail-on-ask`, so a
// machine where the `sonarqube` MCP server is down or not allowed would fail every Writer run. Before any model call:
//   - `tirion mcp test sonarqube` must pass;
//   - `tirion permissions check mcp --target mcp__sonarqube__show_rule` must say Allow.
// They run in the work folder, the workspace the Writer runs in. If either fails, the night stops and says why.
import { tmpdir } from 'node:os';
import { CLAUDE_COMMAND, claudeEnv, scrub } from '../tools/claude-code.ts';
import { type ProcessResult, type RunProcessOptions, loginEnv, minimalEnv, runProcess } from '../tools/process.ts';

export const SHOW_RULE_TARGET = 'mcp__sonarqube__show_rule';

export interface PreflightCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** Thrown by the preflight step: the night stops before any model call. */
export class PreflightError extends Error {
  readonly checks: readonly PreflightCheck[];

  constructor(checks: readonly PreflightCheck[]) {
    const failed = checks.filter((check) => !check.ok);
    super(`preflight failed: ${failed.map((check) => `${check.name}: ${check.detail}`).join('; ')}`);
    this.name = 'PreflightError';
    this.checks = checks;
  }
}

export type CommandRunner = (command: readonly string[], options: RunProcessOptions) => Promise<ProcessResult>;

export interface TirionChecksOptions {
  /** The work folder. */
  readonly cwd: string;
  /** The Tirion program; `tirion` by default. */
  readonly command?: string;
  readonly run?: CommandRunner;
  readonly timeoutMs?: number;
}

function lastLine(text: string): string {
  const lines = text.trim().split('\n').filter((line) => line.trim() !== '');
  return lines.at(-1)?.trim() ?? '(no output)';
}

/** The `error.message` of Tirion's JSON error, else the output's last line. */
export function tirionErrorText(output: string): string {
  for (const line of output.split('\n').toReversed()) {
    try {
      const parsed = JSON.parse(line) as { error?: { message?: unknown } };
      if (typeof parsed.error?.message === 'string') return parsed.error.message;
    } catch {
      // Not a JSON line.
    }
  }
  return lastLine(output);
}

/** The `data.decision` of `tirion permissions check … --json`; undefined when the output has none. */
export function permissionDecision(stdout: string): string | undefined {
  try {
    const parsed = JSON.parse(stdout) as { data?: { decision?: unknown } };
    return typeof parsed.data?.decision === 'string' ? parsed.data.decision : undefined;
  } catch {
    return undefined;
  }
}

function describeExit(result: ProcessResult): string {
  if (result.timedOut) return 'timed out';
  return result.exitCode === null ? `ended by ${String(result.signal)}` : `exit ${String(result.exitCode)}`;
}

async function attempt(run: CommandRunner, words: readonly string[], options: RunProcessOptions): Promise<ProcessResult | string> {
  try {
    return await run(words, options);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Runs both checks; never throws. */
export async function tirionChecks(options: TirionChecksOptions): Promise<PreflightCheck[]> {
  const command = options.command ?? 'tirion';
  const run = options.run ?? runProcess;
  const processOptions: RunProcessOptions = { cwd: options.cwd, timeoutMs: options.timeoutMs ?? 120_000, env: { ...minimalEnv(), ...loginEnv() } };

  const mcpName = 'tirion mcp test sonarqube';
  const mcp = await attempt(run, [command, 'mcp', 'test', 'sonarqube', '--json'], processOptions);
  let mcpCheck: PreflightCheck;
  if (typeof mcp === 'string') {
    mcpCheck = { name: mcpName, ok: false, detail: mcp };
  } else if (mcp.exitCode === 0 && !mcp.timedOut) {
    mcpCheck = { name: mcpName, ok: true, detail: 'the sonarqube server answered' };
  } else {
    mcpCheck = { name: mcpName, ok: false, detail: `${describeExit(mcp)}: ${tirionErrorText(mcp.output)}` };
  }

  const permissionName = `tirion permissions check mcp --target ${SHOW_RULE_TARGET}`;
  const permission = await attempt(run, [command, 'permissions', 'check', 'mcp', '--target', SHOW_RULE_TARGET, '--json'], processOptions);
  let permissionCheck: PreflightCheck;
  if (typeof permission === 'string') {
    permissionCheck = { name: permissionName, ok: false, detail: permission };
  } else {
    const decision = permissionDecision(permission.stdout);
    if (permission.exitCode === 0 && decision === 'Allow') {
      permissionCheck = { name: permissionName, ok: true, detail: 'Allow' };
    } else if (decision === undefined) {
      permissionCheck = { name: permissionName, ok: false, detail: `${describeExit(permission)}: ${tirionErrorText(permission.output)}` };
    } else {
      permissionCheck = { name: permissionName, ok: false, detail: `says ${decision}, not Allow` };
    }
  }
  return [mcpCheck, permissionCheck];
}

export interface ClaudeCodeChecksOptions {
  /** The `claude` program; `claude` by default. */
  readonly command?: string;
  readonly run?: CommandRunner;
  readonly timeoutMs?: number;
  /** Where the checks run; the system's temp folder by default. */
  readonly cwd?: string;
}

/**
 * What `claude auth status --json` says about the login, in words that name neither the account nor a token: whether
 * it is signed in, and how (`claude.ai`, `team`). Undefined when the output is not its JSON.
 */
export function claudeLogin(stdout: string): { readonly loggedIn: boolean; readonly how: string } | undefined {
  try {
    const parsed = JSON.parse(stdout) as { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown };
    if (typeof parsed.loggedIn !== 'boolean') return undefined;
    const plan = typeof parsed.subscriptionType === 'string' ? `${parsed.subscriptionType} plan` : undefined;
    const words = [parsed.authMethod, plan].filter((word): word is string => typeof word === 'string' && /^[\w. -]{1,40}$/.test(word));
    return { loggedIn: parsed.loggedIn, how: words.join(', ') };
  } catch {
    return undefined;
  }
}

/**
 * Preflight's Claude Code checks, when the agents reach their models through it (models.provider: claude_code):
 * `claude --version` must work, and `claude auth status` must say it is signed in. Never throws; never names the account.
 */
export async function claudeCodeChecks(options: ClaudeCodeChecksOptions = {}): Promise<PreflightCheck[]> {
  const command = options.command ?? CLAUDE_COMMAND;
  const run = options.run ?? runProcess;
  const processOptions: RunProcessOptions = { cwd: options.cwd ?? tmpdir(), timeoutMs: options.timeoutMs ?? 60_000, env: claudeEnv() };

  const versionName = 'claude --version';
  const version = await attempt(run, [command, '--version'], processOptions);
  let versionCheck: PreflightCheck;
  if (typeof version === 'string') versionCheck = { name: versionName, ok: false, detail: `${scrub(version)} (is Claude Code installed?)` };
  else if (version.exitCode === 0 && !version.timedOut) versionCheck = { name: versionName, ok: true, detail: scrub(lastLine(version.stdout), 80) };
  else versionCheck = { name: versionName, ok: false, detail: `${describeExit(version)}: ${scrub(lastLine(version.output))}` };

  const loginName = 'claude auth status';
  const status = await attempt(run, [command, 'auth', 'status', '--json'], processOptions);
  let loginCheck: PreflightCheck;
  if (typeof status === 'string') {
    loginCheck = { name: loginName, ok: false, detail: scrub(status) };
  } else {
    const login = claudeLogin(status.stdout);
    if (login?.loggedIn === true) loginCheck = { name: loginName, ok: true, detail: `signed in${login.how === '' ? '' : ` (${login.how})`}` };
    else if (login !== undefined) loginCheck = { name: loginName, ok: false, detail: 'not signed in: sign in with `claude auth login`' };
    else loginCheck = { name: loginName, ok: false, detail: `${describeExit(status)}: ${scrub(lastLine(status.output))}` };
  }
  return [versionCheck, loginCheck];
}
