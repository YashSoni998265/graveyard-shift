// The Prover as an Omega agent (docs/design.md, "The crew": "Omega agent with check tools"), on its own model
// (models.prover). Its tools are the deterministic checks of prover.ts: `run_checks` runs the task's whole check list,
// and for task A `read_new_tests` shows the lines the Writer added to test files. The agent then:
//   - writes the hand-back reasons when a check failed (plain, actionable, one per problem), and
//   - for task A, reviews the new tests: are they meaningful (they assert behaviour, not just run code), readable, and
//     not duplicates of each other or of tests already there?
// The code still decides: a failed check fails the task whatever the agent says, the checks run even when the model
// never calls the tool, and a review that asks for a revision is one more failed check (`tests_review`), handed back
// like the others. When the model cannot be used (no key, the budget spent, an error), the code's own reasons are used
// and the review is skipped, with a log line.
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { type ModelProvider, runAgent, tool } from '@future-agi/omega-core';
import type { Secrets } from '../env.ts';
import type { NightLog } from '../log.ts';
import { type NightBudget, anthropicModel } from '../state/budget.ts';
import { NO_TRACING, type Tracing } from '../tracing.ts';
import { type ProveTaskAInput, type ProveTaskBInput, type ProverCheck, type ProverVerdict, changedTestFiles, proveTaskA, proveTaskB } from './prover.ts';
import { contentText } from './scout.ts';

/** The most of the new test lines the agent is shown. */
const MAX_TEST_CHARS = 16_000;
const MAX_REASONS = 8;
const MAX_REASON_CHARS = 400;

export const PROVER_INSTRUCTIONS = [
  'You are the Prover of Graveyard Shift, a crew that fixes SonarQube issues overnight but only where planted bugs',
  '(mutants) prove the tests would catch a mistake. Call run_checks first: it runs the deterministic checks and is',
  'the only judge of pass or fail. For task A also call read_new_tests and review the tests the Writer added:',
  'are they meaningful (each asserts a behaviour the code must keep, not just that it runs), readable (clear names,',
  'no magic), and not duplicates of each other or of tests already in the file? Tests must check behaviour through the',
  "code's inputs and outputs, not how it is written: ask for a revision of any test that spies on, stubs or replaces a",
  'global or a built-in (isNaN, Math, Date, RegExp.prototype, String.prototype, globalThis, ...) or asserts which calls',
  'the code makes, and say why: it locks in the very call a fix may rightly change. A mutant no test can catch through',
  'inputs and outputs is possibly harmless and goes to a person, never to such a test. Ask for a revision only for a real',
  'problem, never for style preferences. When a check failed, write the hand-back reasons for the Writer: one short,',
  'actionable sentence per problem, naming the file, line or mutant the check names; never invent facts.',
  'Answer with JSON only, no code fence: {"reasons": ["..."], "review": {"verdict": "ok" | "revise", "notes": ["..."]}}.',
  'Give "review" only for task A; give "reasons" only when a check failed.',
].join(' ');

export interface ProverAgentOptions {
  /** models.prover. */
  readonly model: string;
  readonly secrets: Secrets;
  readonly budget?: NightBudget;
  readonly tracing?: Tracing;
  readonly log?: NightLog;
  /** Tests pass a scripted model. */
  readonly provider?: ModelProvider;
  /** The HTTP client of the real Anthropic provider; tests pass a fake answer. */
  readonly fetch?: typeof fetch;
  /** The deterministic checks; tests pass fakes. */
  readonly checks?: { readonly proveTaskA?: typeof proveTaskA; readonly proveTaskB?: typeof proveTaskB };
}

interface AgentAnswer {
  readonly reasons: string[];
  readonly review?: { readonly verdict: 'ok' | 'revise'; readonly notes: string[] };
}

function oneLine(text: string, max: number): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => oneLine(item, MAX_REASON_CHARS)).slice(0, MAX_REASONS);
}

/** Reads the agent's JSON answer; anything it cannot use is dropped. */
export function parseProverAnswer(text: string): AgentAnswer {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let parsed: unknown;
  try {
    parsed = start < 0 || end <= start ? undefined : JSON.parse(text.slice(start, end + 1));
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return { reasons: [] };
  const record = parsed as { reasons?: unknown; review?: unknown };
  const review = typeof record.review === 'object' && record.review !== null ? (record.review as { verdict?: unknown; notes?: unknown }) : undefined;
  const verdict = review?.verdict === 'revise' || review?.verdict === 'ok' ? review.verdict : undefined;
  return { reasons: strings(record.reasons), ...(verdict === undefined ? {} : { review: { verdict, notes: strings(review?.notes) } }) };
}

/** What `run_checks` shows the agent: each check with its outcome and detail. */
function checksText(verdict: ProverVerdict): string {
  return JSON.stringify({
    passed: verdict.passed,
    checks: verdict.checks.map((check) => ({ check: check.id, outcome: check.outcome, detail: oneLine(check.detail, 1_500) })),
  });
}

/** The lines task A added to test files, file by file, cut to MAX_TEST_CHARS. */
export function newTestsText(verdict: ProverVerdict, input: ProveTaskAInput): string {
  const files = new Set(changedTestFiles(verdict.changes, input.packagePath));
  const prefix = input.packagePath === '.' ? '' : `${posix.normalize(input.packagePath).replace(/\/$/, '')}/`;
  const parts: string[] = [];
  for (const change of verdict.changes) {
    if (!files.has(change.path.slice(prefix.length))) continue;
    parts.push(`--- ${change.path} (${change.status}; lines added: ${String(change.addedLines.length)})`, ...change.addedLines);
    if (change.status === 'modified') {
      try {
        const existing = readFileSync(join(input.workDir, change.path), 'utf8');
        parts.push(`--- the whole file as it is now, for spotting duplicates:`, existing);
      } catch {
        // The added lines are enough.
      }
    }
  }
  const text = parts.join('\n');
  return text === '' ? '(no test lines were added)' : text.slice(0, MAX_TEST_CHARS);
}

type Task = 'A' | 'B';

/** The Prover agent: `proveTaskA` and `proveTaskB` with the same shape as prover.ts's. */
export function proverAgent(options: ProverAgentOptions): {
  proveTaskA: (input: ProveTaskAInput) => Promise<ProverVerdict>;
  proveTaskB: (input: ProveTaskBInput) => Promise<ProverVerdict>;
} {
  const checksA = options.checks?.proveTaskA ?? proveTaskA;
  const checksB = options.checks?.proveTaskB ?? proveTaskB;

  async function ask(task: Task, file: string, run: () => Promise<ProverVerdict>, newTests: (verdict: ProverVerdict) => string): Promise<{ verdict: ProverVerdict; answer?: AgentAnswer; why?: string }> {
    let verdict: ProverVerdict | undefined;
    const ensure = async (): Promise<ProverVerdict> => {
      verdict ??= await run();
      return verdict;
    };
    const budgetCheck = options.budget?.check();
    if (budgetCheck !== undefined && !budgetCheck.ok) return { verdict: await ensure(), why: budgetCheck.message };
    const tools = [
      tool({
        name: 'run_checks',
        description: `Runs the Prover's deterministic checks for task ${task} on ${file} and returns each check's outcome.`,
        inputSchema: {},
        execute: async () => checksText(await ensure()),
      }),
      ...(task === 'A'
        ? [
            tool({
              name: 'read_new_tests',
              description: 'Returns the lines the Writer added to test files (and the whole file when it changed an existing one).',
              inputSchema: {},
              execute: async () => newTests(await ensure()),
            }),
          ]
        : []),
    ];
    try {
      const base =
        options.provider ?? anthropicModel({ secrets: options.secrets, model: options.model, agent: 'prover', ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
      const provider = options.budget === undefined ? base : options.budget.budgeted(base, 'prover');
      const result = await runAgent(
        { id: 'prover', name: 'Prover', instructions: PROVER_INSTRUCTIONS, model: provider.id, tools },
        `Task ${task} on ${file}. Run the checks${task === 'A' ? ', read the new tests and review them' : ''}, then answer.`,
        { providers: [provider], ...(options.tracing ?? NO_TRACING).options, run: { userId: 'night', workspaceId: 'graveyard-shift' } },
      );
      return { verdict: await ensure(), answer: parseProverAnswer(contentText(result.content)) };
    } catch (error) {
      return { verdict: await ensure(), why: error instanceof Error ? (error.message.split('\n')[0] ?? error.message) : String(error) };
    }
  }

  function settle(task: Task, file: string, outcome: { verdict: ProverVerdict; answer?: AgentAnswer; why?: string }): ProverVerdict {
    const { log } = options;
    const { verdict, answer } = outcome;
    if (answer === undefined) {
      log?.say('prover', `the Prover agent (${options.model}) was not used for task ${task} on ${file}: ${outcome.why ?? 'no answer'}; the code's reasons stand`, {
        type: 'prover.agent_unavailable',
        data: { task, file },
      });
      return task === 'A' ? { ...verdict, checks: [...verdict.checks, { id: 'tests_review', outcome: 'skipped', detail: 'the Prover agent was not used' }] } : verdict;
    }
    let result = verdict;
    if (!verdict.passed && answer.reasons.length > 0) {
      result = { ...result, reasons: answer.reasons };
      log?.say('prover', `the Prover agent (${options.model}) wrote ${String(answer.reasons.length)} hand-back reason(s) for task ${task} on ${file}: ${answer.reasons.join(' / ')}`, {
        type: 'prover.agent_reasons',
        data: { task, file, reasons: answer.reasons },
      });
    }
    if (task !== 'A') return result;
    const review = answer.review;
    let check: ProverCheck;
    if (review === undefined) check = { id: 'tests_review', outcome: 'skipped', detail: 'the agent gave no review' };
    else if (!verdict.passed) check = { id: 'tests_review', outcome: 'skipped', detail: `not decisive: a check failed (${review.notes.join('; ') || review.verdict})` };
    else check = { id: 'tests_review', outcome: review.verdict === 'ok' ? 'passed' : 'failed', detail: review.notes.join('; ') || review.verdict };
    log?.say('prover', `task A: ${check.outcome} — the Prover agent's review of the new tests in ${file} (${check.detail})`, {
      type: 'prover.review',
      data: { file, outcome: check.outcome, notes: review?.notes ?? [] },
    });
    result = { ...result, checks: [...result.checks, check] };
    if (check.outcome === 'failed') {
      result = { ...result, passed: false, reasons: [...result.reasons, ...(review?.notes ?? []).map((note) => `the new tests need a revision: ${note}`)] };
      log?.say('prover', `task A on ${file}: FAILED after the review (the checks passed; the agent asked for a revision)`, { type: 'prover.verdict', data: { task: 'A', file, passed: false, reasons: [...result.reasons] } });
    }
    return result;
  }

  return {
    proveTaskA: async (input) => settle('A', input.file, await ask('A', input.file, () => checksA(input), (verdict) => newTestsText(verdict, input))),
    proveTaskB: async (input) => settle('B', input.file, await ask('B', input.file, () => checksB(input), () => '')),
  };
}
