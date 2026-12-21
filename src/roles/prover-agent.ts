// The Prover as an Omega agent (docs/design.md, "The crew": "Omega agent with check tools"), on its own model
// (models.prover). Its tools are the deterministic checks of prover.ts: `run_checks` runs the task's whole check list,
// and for task A `read_test_changes` shows what the Writer did to test files: the lines it added, the lines it removed
// or rewrote, and the Writer's own account of why. The agent then:
//   - writes the hand-back reasons when a check failed (plain, actionable, one per problem),
//   - for task A, reviews the new tests: are they meaningful (they assert behaviour, not just run code), readable, and
//     not duplicates of each other or of tests already there? and
//   - for task A, when the Writer removed or rewrote test lines, judges whether the removal is right: removing a test is
//     the riskiest thing a test writer does, so the agent is shown the removed lines and the Writer's reason and says
//     whether what they checked is still checked (or rightly no longer needs checking).
// The code still decides: a failed check fails the task whatever the agent says, the checks run even when the model
// never calls the tool, and a review that asks for a revision, or finds a removal wrong, is one more failed check
// (`tests_review`, `tests_removal_review`), handed back like the others. When the model cannot be used (no key, the
// budget spent, an error), the code's own reasons are used and the reviews are skipped, with a log line.
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { type ModelProvider, runAgent, tool } from '@future-agi/omega-core';
import type { Secrets } from '../env.ts';
import type { NightLog } from '../log.ts';
import { type NightBudget, anthropicModel } from '../state/budget.ts';
import { NO_TRACING, type Tracing } from '../tracing.ts';
import type { FileChange } from '../guards/diff-guard.ts';
import { GLOBALS_RULE } from '../guards/behaviour-tests.ts';
import { type ProveTaskAInput, type ProveTaskBInput, type ProverCheck, type ProverVerdict, changedTestFiles, proveTaskA, proveTaskB } from './prover.ts';
import { contentText } from './scout.ts';
import { type NetworkGuard, networkError } from '../workflow/network.ts';

/**
 * The room the agent's answer has, in output tokens, per call. Run 2's answers were cut off 13 times at Omega's default
 * budget reserve of 1,024 ("no user-visible content during turn 4 … max_tokens"): the reasons, the review and a reason
 * per surviving mutant need more.
 */
export const PROVER_MAX_OUTPUT_TOKENS = 8_192;

/** The most of the new test lines the agent is shown. */
const MAX_TEST_CHARS = 16_000;
const MAX_REASONS = 8;
const MAX_REASON_CHARS = 400;

export const PROVER_INSTRUCTIONS = [
  'You are the Prover of Graveyard Shift, a crew that fixes SonarQube issues overnight but only where planted bugs',
  '(mutants) prove the tests would catch a mistake. Call run_checks first: it runs the deterministic checks and is',
  'the only judge of pass or fail. For task A also call read_test_changes and review the tests the Writer added:',
  'are they meaningful (each asserts a behaviour the code must keep, not just that it runs), readable (clear names,',
  'no magic), and not duplicates of each other or of tests already in the file? When the Writer removed or rewrote test',
  'lines, judge the removal too: it is the riskiest thing a test writer does. Read the removed lines and the Writer\'s',
  'reason, and say whether the removal is right: what the removed lines checked is still checked by a test that remains',
  '(name it), or it was a check of how the code is written that no input or output can show. Call it wrong when a',
  'behaviour the code must keep is no longer checked, or when the reason does not hold. Tests must check behaviour through the',
  `code's inputs and outputs, not how it is written. ${GLOBALS_RULE} This is the same rule as the tests_observe_behaviour`,
  'check: never judge differently. Ask for a revision of any test that breaks it, or asserts which calls the code makes,',
  'and say why: it locks in the very call a fix may rightly change. A mutant no test can catch through inputs and outputs',
  'goes to a person, never to such a test. Ask for a revision only for a real problem, never for style preferences. When a',
  'check failed, write the hand-back reasons for the Writer: one short, actionable sentence per problem, naming the file,',
  'line or mutant the check names; never invent facts. When mutants still survive after the checks, give "mutants": one',
  'entry per surviving mutant, named by its place as the checks show it (file:line:column), saying why no test catches it',
  'and what it would do in the real app if it were the code. Call a mutant equivalent only when no input could ever tell',
  'it apart; when the tests could reach it only by switching the code\'s mode, say exactly that, and what the change would',
  'do to the real app. A person reads this when deciding whether to approve the mutant.',
  'Answer with JSON only, no code fence: {"reasons": ["..."], "review": {"verdict": "ok" | "revise", "notes": ["..."]},',
  '"removal": {"verdict": "right" | "wrong", "why": "..."}, "mutants": [{"mutant": "src/a.ts:12:5", "why": "..."}]}.',
  'Give "review" only for task A; give "removal" only when read_test_changes shows removed lines; give "reasons" only',
  'when a check failed; give "mutants" only when mutants still survive.',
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
  /** The night's network wait: a call that fails because the network is down waits for it and is asked again. */
  readonly network?: NetworkGuard;
}

interface AgentAnswer {
  readonly reasons: string[];
  readonly review?: { readonly verdict: 'ok' | 'revise'; readonly notes: string[] };
  /** Whether the test lines the Writer removed or rewrote were rightly removed. */
  readonly removal?: { readonly verdict: 'right' | 'wrong'; readonly why: string };
  /** Why each mutant that still survives is not caught, by its place (`src/a.ts:12:5`). */
  readonly mutants?: Readonly<Record<string, string>>;
}

/** `src/a.ts:12:5` from an agent's `"mutant"` field, which may carry the rest of the mutant's line after its place. */
const MUTANT_PLACE = /^\s*([^\s:]+:\d+:\d+)/;

function mutantReasons(value: unknown): Record<string, string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const reasons: Record<string, string> = {};
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { mutant, why } = entry as { mutant?: unknown; why?: unknown };
    const place = typeof mutant === 'string' ? MUTANT_PLACE.exec(mutant)?.[1] : undefined;
    if (place === undefined || typeof why !== 'string' || why.trim() === '') continue;
    reasons[place] = oneLine(why, MAX_REASON_CHARS);
  }
  return Object.keys(reasons).length === 0 ? undefined : reasons;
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
  const record = parsed as { reasons?: unknown; review?: unknown; removal?: unknown; mutants?: unknown };
  const mutants = mutantReasons(record.mutants);
  const review = typeof record.review === 'object' && record.review !== null ? (record.review as { verdict?: unknown; notes?: unknown }) : undefined;
  const verdict = review?.verdict === 'revise' || review?.verdict === 'ok' ? review.verdict : undefined;
  const removal = typeof record.removal === 'object' && record.removal !== null ? (record.removal as { verdict?: unknown; why?: unknown }) : undefined;
  const removalVerdict = removal?.verdict === 'right' || removal?.verdict === 'wrong' ? removal.verdict : undefined;
  return {
    reasons: strings(record.reasons),
    ...(verdict === undefined ? {} : { review: { verdict, notes: strings(review?.notes) } }),
    ...(removalVerdict === undefined ? {} : { removal: { verdict: removalVerdict, why: typeof removal?.why === 'string' ? oneLine(removal.why, MAX_REASON_CHARS) : '' } }),
    ...(mutants === undefined ? {} : { mutants }),
  };
}

/** What `run_checks` shows the agent: each check with its outcome and detail. */
function checksText(verdict: ProverVerdict): string {
  return JSON.stringify({
    passed: verdict.passed,
    checks: verdict.checks.map((check) => ({ check: check.id, outcome: check.outcome, detail: oneLine(check.detail, 1_500) })),
  });
}

/** The test files task A changed, as their changes. */
function testChanges(verdict: ProverVerdict, input: ProveTaskAInput): FileChange[] {
  const files = new Set(changedTestFiles(verdict.changes, input.packagePath));
  const prefix = input.packagePath === '.' ? '' : `${posix.normalize(input.packagePath).replace(/\/$/, '')}/`;
  return verdict.changes.filter((change) => files.has(change.path.slice(prefix.length)));
}

/** How many test lines task A removed or rewrote. */
export function removedTestLines(verdict: ProverVerdict, input: ProveTaskAInput): number {
  return testChanges(verdict, input).reduce((sum, change) => sum + change.deletedLineCount, 0);
}

/**
 * What task A did to test files, file by file, cut to MAX_TEST_CHARS: the Writer's own account first (so a cut never
 * loses it), then each file's added lines, its removed or rewritten lines, and the whole file as it is now.
 */
export function testChangesText(verdict: ProverVerdict, input: ProveTaskAInput): string {
  const changes = testChanges(verdict, input);
  const removed = changes.reduce((sum, change) => sum + change.deletedLineCount, 0);
  const summary = input.writerSummary?.trim();
  const parts: string[] = [
    `The Writer's own account of this run (its last message): ${summary === undefined || summary === '' ? '(the Writer gave none)' : summary.slice(0, 4_000)}`,
    removed === 0 ? 'The Writer removed or rewrote no test lines.' : `The Writer removed or rewrote ${String(removed)} test line(s): judge the removal ("removal" in your answer).`,
  ];
  for (const change of changes) {
    parts.push(`--- ${change.path} (${change.status}; lines added: ${String(change.addedLines.length)}; lines removed or rewritten: ${String(change.deletedLineCount)})`);
    parts.push('lines added:', ...(change.addedLines.length === 0 ? ['(none)'] : change.addedLines));
    if (change.deletedLineCount > 0) parts.push('lines removed or rewritten (as they were before):', ...(change.deletedLines ?? ['(the removed text is not available)']));
    if (change.status === 'modified') {
      try {
        const existing = readFileSync(join(input.workDir, change.path), 'utf8');
        parts.push(`--- the whole file as it is now, for spotting duplicates and the tests that remain:`, existing);
      } catch {
        // The added lines are enough.
      }
    }
  }
  if (changes.length === 0) parts.push('(no test file changed)');
  return parts.join('\n').slice(0, MAX_TEST_CHARS);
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
              name: 'read_test_changes',
              description:
                "Returns what the Writer did to test files: its own account of why, the lines it added, the lines it removed or rewrote, and the whole file when it changed an existing one.",
              inputSchema: {},
              execute: async () => newTests(await ensure()),
            }),
          ]
        : []),
    ];
    for (;;) {
      try {
        const base =
          options.provider ??
          anthropicModel({ secrets: options.secrets, model: options.model, agent: 'prover', maxTokens: PROVER_MAX_OUTPUT_TOKENS, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
        const provider = options.budget === undefined ? base : options.budget.budgeted(base, 'prover', { reserveOutputTokens: PROVER_MAX_OUTPUT_TOKENS });
        const result = await runAgent(
          { id: 'prover', name: 'Prover', instructions: PROVER_INSTRUCTIONS, model: provider.id, tools },
          `Task ${task} on ${file}. Run the checks${task === 'A' ? ', read the test changes and review them (and any removal)' : ''}, then answer.`,
          { providers: [provider], ...(options.tracing ?? NO_TRACING).options, run: { userId: 'night', workspaceId: 'graveyard-shift' } },
        );
        return { verdict: await ensure(), answer: parseProverAnswer(contentText(result.content)) };
      } catch (error) {
        const why = error instanceof Error ? (error.message.split('\n')[0] ?? error.message) : String(error);
        // The network is down ("fetch failed"): wait for it and ask again; the checks already run are not run again.
        const network = networkError(error instanceof Error ? error.message : String(error));
        if (network !== undefined && options.network !== undefined && (await options.network.waitForNetwork(`the Prover agent on ${file} (task ${task})`, network))) continue;
        return { verdict: await ensure(), why };
      }
    }
  }

  /** The removal check: decisive only when every other check passed. */
  function removalCheck(verdict: ProverVerdict, removal: AgentAnswer['removal'], removed: number): ProverCheck {
    const lines = `${String(removed)} test line(s) removed or rewritten`;
    if (removal === undefined) return { id: 'tests_removal_review', outcome: 'skipped', detail: `${lines}; the agent gave no judgment of the removal` };
    const detail = `${lines}: ${removal.verdict}${removal.why === '' ? '' : ` — ${removal.why}`}`;
    if (!verdict.passed) return { id: 'tests_removal_review', outcome: 'skipped', detail: `not decisive: a check failed (${detail})` };
    return { id: 'tests_removal_review', outcome: removal.verdict === 'right' ? 'passed' : 'failed', detail };
  }

  function settle(task: Task, file: string, outcome: { verdict: ProverVerdict; answer?: AgentAnswer; why?: string }, removed = 0): ProverVerdict {
    const { log } = options;
    const { verdict, answer } = outcome;
    if (answer === undefined) {
      log?.say('prover', `the Prover agent (${options.model}) was not used for task ${task} on ${file}: ${outcome.why ?? 'no answer'}; the code's reasons stand`, {
        type: 'prover.agent_unavailable',
        data: { task, file },
      });
      if (task !== 'A') return verdict;
      const skipped: ProverCheck[] = [{ id: 'tests_review', outcome: 'skipped', detail: 'the Prover agent was not used' }];
      if (removed > 0) skipped.push({ id: 'tests_removal_review', outcome: 'skipped', detail: `${String(removed)} test line(s) removed or rewritten; the Prover agent was not used` });
      return { ...verdict, checks: [...verdict.checks, ...skipped] };
    }
    let result = verdict;
    if (!verdict.passed && answer.reasons.length > 0) {
      result = { ...result, reasons: answer.reasons };
      log?.say('prover', `the Prover agent (${options.model}) wrote ${String(answer.reasons.length)} hand-back reason(s) for task ${task} on ${file}: ${answer.reasons.join(' / ')}`, {
        type: 'prover.agent_reasons',
        data: { task, file, reasons: answer.reasons },
      });
    }
    if (!verdict.passed && answer.mutants !== undefined) {
      result = { ...result, mutantReasons: answer.mutants };
      const list = Object.entries(answer.mutants).map(([place, why]) => ({ mutant: place, why }));
      log?.say('prover', `the Prover agent's reason for each mutant that still survives in ${file}: ${list.map((item) => `${item.mutant}: ${item.why}`).join(' / ')}`, {
        type: 'prover.mutant_reasons',
        data: { task, file, mutants: list },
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
    const failedBy: string[] = [];
    if (check.outcome === 'failed') {
      result = { ...result, passed: false, reasons: [...result.reasons, ...(review?.notes ?? []).map((note) => `the new tests need a revision: ${note}`)] };
      failedBy.push('the agent asked for a revision');
    }
    if (removed > 0) {
      const removal = removalCheck(verdict, answer.removal, removed);
      log?.say('prover', `task A: ${removal.outcome} — the Prover agent's review of the test lines removed or rewritten in ${file} (${removal.detail})`, {
        type: 'prover.removal_review',
        data: { file, outcome: removal.outcome, removedLines: removed, verdict: answer.removal?.verdict ?? null, why: answer.removal?.why ?? null },
      });
      result = { ...result, checks: [...result.checks, removal] };
      if (removal.outcome === 'failed') {
        result = { ...result, passed: false, reasons: [...result.reasons, `a removed or rewritten test should stay: ${answer.removal?.why || 'the agent found the removal wrong'}`] };
        failedBy.push('the agent found the removal of tests wrong');
      }
    }
    if (failedBy.length > 0) {
      log?.say('prover', `task A on ${file}: FAILED after the review (the checks passed; ${failedBy.join(', and ')})`, { type: 'prover.verdict', data: { task: 'A', file, passed: false, reasons: [...result.reasons] } });
    }
    return result;
  }

  async function proveA(input: ProveTaskAInput): Promise<ProverVerdict> {
    const outcome = await ask('A', input.file, () => checksA(input), (verdict) => testChangesText(verdict, input));
    return settle('A', input.file, outcome, removedTestLines(outcome.verdict, input));
  }

  return {
    proveTaskA: proveA,
    proveTaskB: async (input) => settle('B', input.file, await ask('B', input.file, () => checksB(input), () => '')),
  };
}
