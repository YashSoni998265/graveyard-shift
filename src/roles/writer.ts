// The Writer: Tirion, run headless, writes every code change. Task A strengthens the tests so they catch the
// surviving mutants; task B fixes the file's SonarQube issues. Both start from a prompt in prompts/, filled in and
// saved as `task.md` in the run's folder; a hand-back (`handback.md`) resumes the same Tirion session with the
// Prover's reasons, or with the instruction to read a failed pull request's gate and issues with the SonarQube tools.
//
// Each run logs one line when it starts, one line per SonarQube tool call (with what it returned in the event), and
// one line when it ends with the session id, cost and savings; `result.json` keeps the whole result.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject, JsonValue, NightLog } from '../log.ts';
import { type SonarIssue, issueRange } from '../tools/issues.ts';
import { type LineRange, formatRange, mergeRanges } from '../tools/source.ts';
import type { Mutant } from '../tools/stryker.ts';
import {
  type RunTirionOptions,
  type SonarToolCall,
  type TirionRunResult,
  type TirionRunStatus,
  formatUsd,
  runTirion,
} from '../tools/tirion.ts';

export type WriterTask = 'A' | 'B';

/** The prompt templates, in the repo's prompts/ folder. */
export const PROMPTS_DIR = join(import.meta.dirname, '..', '..', 'prompts');
export type PromptName = 'task-a-tests' | 'task-a-replace' | 'task-b-fix' | 'handback';

/** One budget of hand-backs per file, shared by the Prover and the Gatekeeper (decision 9). */
export const MAX_HANDBACKS = 2;

const PLACEHOLDER = /\{\{([a-z_]+)\}\}/g;
const EXTRA_BLANK_LINES = /\n{3,}/g;

export function loadPrompt(name: PromptName, dir = PROMPTS_DIR): string {
  return readFileSync(join(dir, `${name}.md`), 'utf8');
}

/** Fills `{{name}}` placeholders. A placeholder with no value throws; an empty value leaves no extra blank lines. */
export function renderPrompt(template: string, values: Readonly<Record<string, string>>): string {
  const missing = new Set<string>();
  const text = template.replace(PLACEHOLDER, (whole, name: string) => {
    const value = values[name];
    if (value === undefined) missing.add(name);
    return value ?? whole;
  });
  if (missing.size > 0) {
    throw new TypeError(`the prompt needs a value for ${[...missing].map((name) => `{{${name}}}`).join(', ')}`);
  }
  return text.replace(EXTRA_BLANK_LINES, '\n\n');
}

function rangesText(ranges: readonly LineRange[]): string {
  return mergeRanges(ranges).map(formatRange).join(', ');
}

function code(text: string): string {
  return `\`${text.replaceAll(/\s+/g, ' ').trim()}\``;
}

/** `- line 23, in discountRate: `total >= 100` → `total > 100` (EqualityOperator, Survived)` */
export function describeMutantForPrompt(mutant: Mutant): string {
  return (
    `- line ${String(mutant.start.line)}, in ${mutant.functionName}: ${code(mutant.original)} → ` +
    `${code(mutant.replacement)} (${mutant.mutator}, ${mutant.status})`
  );
}

export interface TaskAInput {
  /** The file, relative to the package folder. */
  readonly file: string;
  readonly packagePath: string;
  /** The ranges start-fix decided on (widened where needed). */
  readonly ranges: readonly LineRange[];
  /** The mutants the tests do not catch. */
  readonly mutants: readonly Mutant[];
  readonly testCommand: string;
  readonly maxTestLines: number;
}

export function taskAPrompt(input: TaskAInput, dir = PROMPTS_DIR): string {
  if (input.mutants.length === 0) throw new TypeError('task A needs at least one mutant to catch');
  return renderPrompt(loadPrompt('task-a-tests', dir), {
    file: input.file,
    package_path: input.packagePath,
    ranges: rangesText(input.ranges),
    mutants: input.mutants.map(describeMutantForPrompt).join('\n'),
    test_command: input.testCommand,
    max_test_lines: String(input.maxTestLines),
  });
}

/** `- `PRACTICE-0003` typescript:S3358, line 33: Extract this nested ternary operation …` */
export function describeIssueForPrompt(issue: SonarIssue): string {
  const range = issueRange(issue);
  const where = range === undefined ? 'whole file' : `line ${formatRange(range)}`;
  return `- \`${issue.key}\` ${issue.rule}, ${where}: ${issue.message}`;
}

function uniqueRules(issues: readonly SonarIssue[]): string[] {
  return [...new Set(issues.map((issue) => issue.rule))];
}

function sonarStep(issues: readonly SonarIssue[], sonarProject: string | undefined): string {
  const rules = uniqueRules(issues).map((rule) => `\`${rule}\``).join(', ');
  const showRule = `call \`show_rule\` with \`key\` set to each rule (${rules}), and fix each issue the way its rule describes.`;
  if (sonarProject === undefined) {
    return (
      'This is practice mode: these issues come from a saved SonarQube response, and SonarQube has no project for ' +
      `this code, so don't search for them. Still read every rule: ${showRule}`
    );
  }
  const components = [...new Set(issues.map((issue) => issue.component))].map((key) => `"${key}"`).join(', ');
  return [
    `1. Call \`search_sonar_issues_in_projects\` with \`files: [${components}]\` and \`issueStatuses: ["OPEN"]\` (the file\u2019s`,
    `   component key alone: SonarQube refuses \`projectKeys\` and \`files\` together), and read this file\u2019s open issues in`,
    `   project \`${sonarProject}\` (each one\u2019s rule, message and lines).`,
    `2. Then ${showRule}`,
  ].join('\n');
}

export interface TaskBInput {
  readonly file: string;
  readonly packagePath: string;
  readonly issues: readonly SonarIssue[];
  /** The SonarQube project key; absent in practice mode, where SonarQube has no project (decision 12). */
  readonly sonarProject?: string;
  readonly testCommand: string;
  readonly maxLines: number;
}

export function taskBPrompt(input: TaskBInput, dir = PROMPTS_DIR): string {
  if (input.issues.length === 0) throw new TypeError('task B needs at least one issue to fix');
  return renderPrompt(loadPrompt('task-b-fix', dir), {
    file: input.file,
    package_path: input.packagePath,
    issues: input.issues.map(describeIssueForPrompt).join('\n'),
    sonar_step: sonarStep(input.issues, input.sonarProject),
    test_command: input.testCommand,
    max_lines: String(input.maxLines),
  });
}

export interface TaskAReplaceInput {
  readonly file: string;
  readonly packagePath: string;
  /** The crew's earlier tests the fix fails, each observing how the code is written. */
  readonly tests: readonly { readonly file: string; readonly name: string; readonly what: string; readonly line: number }[];
  readonly testCommand: string;
  readonly maxTestLines: number;
}

/** Task A's other job: replace (or remove) the crew's own tests that observe how the code is written. */
export function taskAReplacePrompt(input: TaskAReplaceInput, dir = PROMPTS_DIR): string {
  if (input.tests.length === 0) throw new TypeError('the replacement needs at least one test');
  return renderPrompt(loadPrompt('task-a-replace', dir), {
    file: input.file,
    package_path: input.packagePath,
    tests: input.tests.map((test) => `- \`${test.file}\` line ${String(test.line)}, "${test.name}": ${test.what}`).join('\n'),
    test_command: input.testCommand,
    max_test_lines: String(input.maxTestLines),
  });
}

/** A failed SonarQube quality gate on the file's pull request. */
export interface FailedGate {
  readonly sonarProject: string;
  /** The SonarQube pull request key: the GitHub PR number. */
  readonly pullRequest: string;
}

export interface HandbackInput {
  readonly task: WriterTask;
  readonly file: string;
  /** 1 for the first hand-back. */
  readonly attempt: number;
  /** The Prover's reasons; may be empty for a gate-only hand-back. */
  readonly reasons: readonly string[];
  readonly gate?: FailedGate;
  readonly maxAttempts?: number;
}

function gateSection(gate: FailedGate | undefined): string {
  if (gate === undefined) return '';
  const project = `\`projectKey: "${gate.sonarProject}"\``;
  const pr = `\`pullRequest: "${gate.pullRequest}"\``;
  return [
    `SonarQube's quality gate failed on pull request #${gate.pullRequest}. Read why with your SonarQube tools before editing:`,
    '',
    `1. Call \`get_project_quality_gate_status\` with ${project} and ${pr}, and note every condition that failed.`,
    `2. Call \`search_sonar_issues_in_projects\` with \`projectKeys: ["${gate.sonarProject}"]\`, ${pr} and`,
    '   `issueStatuses: ["OPEN"]`, and read the pull request\u2019s issues.',
    '3. Call `show_rule` for the rule of each issue.',
    '',
    'Then fix every issue and failed condition you can within the rules of your task, the way each rule describes.',
  ].join('\n');
}

function reasonsSection(reasons: readonly string[]): string {
  if (reasons.length === 0) return '';
  return ['The checks that failed:', '', ...reasons.map((reason) => `- ${reason}`)].join('\n');
}

export function handbackPrompt(input: HandbackInput, dir = PROMPTS_DIR): string {
  const maxAttempts = input.maxAttempts ?? MAX_HANDBACKS;
  if (!Number.isInteger(input.attempt) || input.attempt < 1 || input.attempt > maxAttempts) {
    throw new RangeError(`hand-back ${String(input.attempt)} is outside 1-${String(maxAttempts)}`);
  }
  if (input.reasons.length === 0 && input.gate === undefined) {
    throw new TypeError('a hand-back needs the reasons, a failed gate, or both');
  }
  return renderPrompt(loadPrompt('handback', dir), {
    attempt: String(input.attempt),
    max_attempts: String(maxAttempts),
    task: input.task,
    file: input.file,
    reasons: reasonsSection(input.reasons),
    gate: gateSection(input.gate),
  });
}

export interface WriterRunOptions {
  readonly task: WriterTask;
  /** The job's file, for the log. */
  readonly file: string;
  /** The filled-in prompt. */
  readonly prompt: string;
  /** Names the run's folder, `writer-<label>`: `a-1`, `a-2` (the first hand-back), `b-1`, ... */
  readonly label: string;
  /** The work folder Tirion runs in. */
  readonly workDir: string;
  /** The file's run folder, `runs/<date>/files/<fileId>`. */
  readonly outDir: string;
  /** `models.writer` from graveyard.yml. */
  readonly model: string;
  /** Set for a hand-back: the session to resume. */
  readonly resumeSessionId?: string;
  readonly log?: NightLog;
  /** Runs Tirion; tests pass a fake. Gets the options `runTirion` takes. */
  readonly tirion?: (options: RunTirionOptions) => Promise<TirionRunResult>;
  /** Extra runner options (the program, the runner timeout), passed through. */
  readonly tirionOptions?: Partial<Pick<RunTirionOptions, 'command' | 'commandArgs' | 'runnerTimeoutMs' | 'supervisor' | 'readSavings'>>;
}

export interface WriterRun extends TirionRunResult {
  readonly task: WriterTask;
  readonly label: string;
  readonly promptPath: string;
  readonly resultPath: string;
}

const STATUS_TEXT: Readonly<Record<TirionRunStatus, string>> = {
  succeeded: 'finished',
  failed: 'failed',
  connection_lost: 'lost its connection twice',
  tirion_timeout: 'stopped by its own --timeout',
  runner_timeout: 'stopped by the runner\u2019s time limit',
  cancelled: 'was cancelled',
};

function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}

function argumentsText(call: SonarToolCall): string {
  const text = Object.entries(call.arguments)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

function callOutcome(call: SonarToolCall): string {
  if (call.status === undefined) return 'no result';
  return call.isError === true ? `error (${call.status})` : call.status;
}

function logSonarCall(log: NightLog, label: string, call: SonarToolCall): void {
  log.say('writer', `${label}: SonarQube ${call.tool} ${argumentsText(call)} → ${callOutcome(call)}`, {
    type: 'writer.sonar_call',
    data: {
      label,
      tool: call.tool,
      arguments: toJson(call.arguments),
      status: call.status ?? null,
      isError: call.isError ?? null,
      result: call.resultPreview ?? null,
    },
  });
}

function endLine(run: WriterRun): string {
  const session = run.sessionId === undefined ? 'no session id' : `session ${run.sessionId}`;
  const savings = run.savingsSource === 'not_reported' ? 'savings not reported' : `saved ${formatUsd(run.savingsUsdMicros)}`;
  const retry = run.attempts.length > 1 ? ', after one retry for exit 75' : '';
  return (
    `task ${run.task} run ${run.label}: Tirion ${STATUS_TEXT[run.status]} (exit ${String(run.exitCode)}${retry}), ${session}, ` +
    `cost ${formatUsd(run.costUsdMicros)}, ${savings}, ${String(run.sonarCalls.length)} SonarQube calls`
  );
}

function runData(run: WriterRun): JsonObject {
  return {
    task: run.task,
    label: run.label,
    status: run.status,
    exitCode: run.exitCode,
    attempts: run.attempts.length,
    sessionId: run.sessionId ?? null,
    costUsdMicros: run.costUsdMicros ?? null,
    savingsUsdMicros: run.savingsUsdMicros ?? null,
    savingsSource: run.savingsSource,
    sonarCalls: run.sonarCalls.length,
    resultPath: run.resultPath,
  };
}

/** Runs Tirion on one task or hand-back. Never throws for how Tirion ended: `status` says. */
export async function runWriter(options: WriterRunOptions): Promise<WriterRun> {
  const dir = join(options.outDir, `writer-${options.label}`);
  mkdirSync(dir, { recursive: true });
  const handback = options.resumeSessionId !== undefined;
  const promptPath = join(dir, handback ? 'handback.md' : 'task.md');
  writeFileSync(promptPath, options.prompt);
  const resultPath = join(dir, 'result.json');

  const log = options.log;
  const what = handback ? `hand-back, resuming ${options.resumeSessionId ?? ''}` : 'new session';
  log?.say('writer', `task ${options.task} run ${options.label}: Tirion on ${options.file} (${options.model}, ${what})`, {
    type: 'writer.started',
    data: { task: options.task, label: options.label, file: options.file, model: options.model, promptPath },
  });

  const tirion = options.tirion ?? runTirion;
  const result = await tirion({
    ...options.tirionOptions,
    promptFile: promptPath,
    workDir: options.workDir,
    model: options.model,
    transcriptDir: dir,
    ...(options.resumeSessionId === undefined ? {} : { resumeSessionId: options.resumeSessionId }),
  });
  const run: WriterRun = { ...result, task: options.task, label: options.label, promptPath, resultPath };
  writeFileSync(resultPath, `${JSON.stringify(run, null, 2)}\n`);

  if (log !== undefined) {
    for (const call of run.sonarCalls) logSonarCall(log, options.label, call);
    log.say('writer', endLine(run), { type: 'writer.finished', data: runData(run) });
  }
  return run;
}
