// Preflight's Tirion checks (decision 16): the Writer runs headless with `--prompt-permission-mode fail-on-ask`, so a
// machine where the `sonarqube` MCP server is down or not allowed would fail every Writer run. Before any model call:
//   - `tirion mcp test sonarqube` must pass;
//   - `tirion permissions check mcp --target mcp__sonarqube__show_rule` must say Allow.
// They run in the work folder, the workspace the Writer runs in. If either fails, the night stops and says why.
import { type ProcessResult, type RunProcessOptions, minimalEnv, runProcess } from '../tools/process.ts';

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
  const processOptions: RunProcessOptions = { cwd: options.cwd, timeoutMs: options.timeoutMs ?? 120_000, env: minimalEnv() };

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
