// The Gatekeeper (docs/design.md, "The crew"; decisions 8, 9 and 22): takes one proven file to a pull request and
// SonarQube's gate. Plain code, no model: every step is a git or gh call or a SonarQube read.
//
//   1. Push the file's branch `graveyard/<fileId>`: commit 1 the tests (when task A ran), commit 2 the fix. Never forced.
//   2. Open one pull request into the target's main branch, only if none is open, with the proof in its body: the
//      planted bugs caught before and after, the tests added, and the 30-second check (decision 22).
//   3. Wait for the checks on the head commit (`commits/<sha>/check-runs`, at most 20 minutes; then "gate pending").
//      The base branch's protection names the required ones. Then read the PR's quality gate and issues from SonarQube.
//   4. A failing gate goes back to the Writer with the failed checks, conditions and issues (the file's one budget of
//      2 hand-backs, shared with the Prover; decision 9): surviving mutants to Writer A, whose fix is a test, and
//      every other finding to Writer B. A proven answer is a new commit ("address SonarQube findings"),
//      pushed on top. Back to 3.
//   5. Green: add the label `graveyard:ready`, creating it when the repo lacks it. Never merges.
//
// Every outside action goes through the intent journal (src/state/journal.ts) with a fixed key and checks GitHub's real
// state before acting, so a restart never pushes, opens or labels twice.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { JsonObject, NightLog } from '../log.ts';
import type { NotFixed } from '../guards/claims.ts';
import type { IntentJournal } from '../state/journal.ts';
import { fetchBranch, git, headSha, isAncestor, pushBranch, remoteBranchSha } from '../tools/git.ts';
import type { CommitCheck, GitHubRepo, PullRequestRef } from '../tools/github.ts';
import type { EnvSettings } from '../tools/process.ts';
import { type SonarIssue, issueRange } from '../tools/issues.ts';
import { type QualityGate, type SonarQubeClient, describeCondition } from '../tools/sonarqube.ts';
import { type LineRange, formatRange, mergeRanges } from '../tools/source.ts';
import type { Mutant } from '../tools/stryker.ts';
import { commandWithEnv } from '../tools/tests.ts';
import { ENGINE_ID, RULE_ID } from '../tools/stryker-to-sonar.ts';

export const READY_LABEL = 'graveyard:ready';
export const READY_LABEL_COLOR = '2ea043';
export const READY_LABEL_DESCRIPTION = 'Graveyard Shift: proven by planted bugs, checks and SonarQube gate green; a person merges';
/** How long the Gatekeeper waits for the checks on one commit. */
export const GATE_WAIT_MS = 20 * 60_000;
export const GATE_POLL_MS = 30_000;
/** Conclusions GitHub counts as passing for a required check. */
const PASSING = new Set(['success', 'neutral', 'skipped']);
/** The longest original or replacement text the 30-second check shows as a one-line edit. */
const MAX_EDIT_CHARS = 80;
const MAX_REASONS = 30;

export type GitHubPort = Pick<
  GitHubRepo,
  | 'slug'
  | 'findOpenPullRequest'
  | 'createPullRequest'
  | 'requiredChecks'
  | 'commitChecks'
  | 'labelExists'
  | 'createLabel'
  | 'pullRequestLabels'
  | 'addLabel'
  | 'pullRequestState'
  | 'branchHeadSha'
> &
  // Why a failed check failed (its annotation), and taking graveyard:ready off a pull request that is no longer ready.
  Partial<Pick<GitHubRepo, 'checkWhy' | 'removeLabel'>>;
export type SonarPort = Pick<SonarQubeClient, 'qualityGate' | 'openIssues'>;

// ---------------------------------------------------------------------------------------------------------------
// The checks on a commit

export interface CheckVerdict {
  readonly state: 'pending' | 'passed' | 'failed';
  /** The checks waited for: the required ones, or every check on the commit when none are required. */
  readonly waitedFor: readonly string[];
  readonly passed: readonly string[];
  readonly failed: readonly CommitCheck[];
  /** Still running, or not started yet. */
  readonly pending: readonly string[];
}

/**
 * Judges the checks on one commit. With required checks: each must have finished with a passing conclusion; one
 * that has not appeared yet is pending. Without: every check on the commit, and at least one must exist.
 */
export function judgeChecks(checks: readonly CommitCheck[], required?: readonly string[]): CheckVerdict {
  const byName = new Map(checks.map((check) => [check.name, check]));
  const names = required ?? checks.map((check) => check.name);
  const passed: string[] = [];
  const failed: CommitCheck[] = [];
  const pending: string[] = [];
  for (const name of names) {
    const check = byName.get(name);
    if (check?.status !== 'completed') pending.push(name);
    else if (check.conclusion !== null && PASSING.has(check.conclusion)) passed.push(name);
    else failed.push(check);
  }
  let state: CheckVerdict['state'] = 'passed';
  if (failed.length > 0) state = 'failed';
  else if (pending.length > 0 || names.length === 0) state = 'pending';
  return { state, waitedFor: [...names], passed, failed, pending };
}

/** What the Gatekeeper read about one commit of the pull request. */
export interface GateReading {
  readonly round: number;
  readonly sha: string;
  readonly state: 'pending' | 'passed' | 'failed';
  readonly checks: CheckVerdict;
  readonly gate?: QualityGate;
  readonly issues: readonly SonarIssue[];
  /** Why SonarQube could not be read, when it could not. */
  readonly sonarError?: string;
}

/** The reasons a failing gate hands back to the Writer. */
export function gateReasons(reading: GateReading): string[] {
  const reasons: string[] = [];
  for (const check of reading.checks.failed) {
    const words = check.why ?? check.summary;
    const summary = words === undefined ? '' : `: ${words}`;
    reasons.push(`the check "${check.name}" ended ${check.conclusion ?? 'without a conclusion'}${summary}`);
  }
  for (const condition of reading.gate?.conditions ?? []) {
    if (condition.status === 'ERROR') reasons.push(`SonarQube's quality gate: ${describeCondition(condition)}`);
  }
  return capReasons([...reasons, ...issueReasons(reading.issues)]);
}

function issueReasons(issues: readonly SonarIssue[]): string[] {
  return issues.map((issue) => {
    const range = issueRange(issue);
    const where = range === undefined ? '' : ` on line ${formatRange(range)}`;
    return `SonarQube issue ${issue.key} (${issue.rule})${where} of ${issue.component.slice(issue.component.indexOf(':') + 1)}: ${issue.message}`;
  });
}

function capReasons(reasons: readonly string[]): string[] {
  if (reasons.length > MAX_REASONS) return [...reasons.slice(0, MAX_REASONS), `… and ${String(reasons.length - MAX_REASONS)} more`];
  return [...reasons];
}

/** The rule of the issues the target's CI files for the mutants a pull request's tests miss (src/tools/stryker-to-sonar.ts). */
export const SURVIVING_MUTANT_RULE = `external_${ENGINE_ID}:${RULE_ID}`;

/** A planted bug the tests miss, as SonarQube shows it: only a new test fixes it, never a change to the file. */
export function isSurvivingMutant(issue: Pick<SonarIssue, 'rule'>): boolean {
  return issue.rule === SURVIVING_MUTANT_RULE;
}

/** A failing gate's findings, by the Writer that can act on them. */
export interface GateFindings {
  /** Surviving mutants (and, when they are all there is, the checks and conditions they fail): Writer A's tests. */
  readonly tests: { readonly reasons: readonly string[]; readonly ranges: readonly LineRange[] };
  /** Every other finding: Writer B's fix. */
  readonly fix: readonly string[];
}

/**
 * Splits a failing gate's findings between the Writers. Writer B may change only the file, so a surviving mutant goes to
 * Writer A, whose fix is a test (Run 2: Actual's pull request #3 failed on one surviving mutant, and Writer B could do
 * nothing). The failed checks and gate conditions go with the other issues when there are any; when the surviving
 * mutants are all SonarQube found, they are why the checks failed, and go to Writer A with them.
 */
export function splitFindings(reading: GateReading): GateFindings {
  const mutants = reading.issues.filter(isSurvivingMutant);
  const others = reading.issues.filter((issue) => !isSurvivingMutant(issue));
  const general = gateReasons({ ...reading, issues: [] });
  const ranges = mergeRanges(mutants.flatMap((issue) => issueRange(issue) ?? []));
  if (mutants.length === 0) return { tests: { reasons: [], ranges: [] }, fix: gateReasons(reading) };
  const tests = issueReasons(mutants);
  if (others.length === 0) return { tests: { reasons: capReasons([...general, ...tests]), ranges }, fix: [] };
  return { tests: { reasons: tests, ranges }, fix: gateReasons({ ...reading, issues: others }) };
}

/** `Writer A (tests)`, `Writer B` or both, for a log line. */
export function describeFindings(findings: GateFindings): string {
  const parts = [
    ...(findings.tests.reasons.length === 0 ? [] : [`${plural(findings.tests.reasons.length, 'finding')} back to Writer A (surviving mutants: the fix is a test)`]),
    ...(findings.fix.length === 0 ? [] : [`${plural(findings.fix.length, 'finding')} back to Writer B`]),
  ];
  return parts.join(' and ') || 'no findings';
}

// ---------------------------------------------------------------------------------------------------------------
// The proof in the pull request's body

/** Where the file's run folder keeps what the proof is made of. */
export interface ProofInput {
  readonly issues: readonly SonarIssue[];
  /** Break #1's start-fix decision (`startfix-mutants-1.json`). */
  readonly beforePath: string;
  /** The start-fix decision after task A, when task A ran. */
  readonly afterTestsPath?: string;
  /** Task A's diff, when task A ran. */
  readonly testsDiffPath?: string;
  /** Task B's Breaker summary: the mutants on the lines the fix changed. */
  readonly afterFixPath?: string;
  /** `test_command` from the settings, and the target's env settings. */
  readonly testCommand: string;
  readonly env?: EnvSettings;
}

export interface Tally {
  readonly caught: number;
  readonly total: number;
}

export interface TestsChange {
  readonly file: string;
  readonly added: number;
  readonly removed: number;
}

/** Decision 22: one caught planted bug as a one-line edit, and the one test command that then fails. */
export interface ThirtySecondCheck {
  /** Relative to the package folder. */
  readonly file: string;
  readonly line: number;
  readonly original: string;
  readonly replacement: string;
  readonly testFile: string;
  readonly testName: string;
  /** As a person types it, the env settings in front. */
  readonly command: string;
  /** True when the old tests missed this bug and the new ones catch it. */
  readonly caughtByNewTests: boolean;
}

export interface Proof {
  readonly ranges: readonly LineRange[];
  readonly before: Tally;
  readonly afterTests?: Tally;
  readonly afterFix?: Tally;
  readonly tests: readonly TestsChange[];
  readonly check?: ThirtySecondCheck;
}

/** The parts of a start-fix decision or a Breaker summary the proof reads. */
interface SavedMutants {
  readonly ranges?: readonly LineRange[];
  /** A start-fix decision's mutants in scope. */
  readonly inScope?: readonly Mutant[];
  /** A Breaker summary's mutants. */
  readonly mutants?: readonly Mutant[];
}

function tally(mutants: readonly Mutant[]): Tally {
  const valid = mutants.filter((mutant) => mutant.verdict !== 'invalid');
  return { caught: valid.filter((mutant) => mutant.verdict === 'caught').length, total: valid.length };
}

/** Each file a diff changes, with its added and removed lines. */
export function diffStats(diff: string): TestsChange[] {
  const files: { file: string; added: number; removed: number }[] = [];
  let current: { file: string; added: number; removed: number } | undefined;
  for (const line of diff.split('\n')) {
    const header = /^diff --git a\/.+ b\/(.+)$/.exec(line);
    if (header !== null) {
      current = { file: header[1] ?? '', added: 0, removed: 0 };
      files.push(current);
    } else if (current !== undefined && line.startsWith('+') && !line.startsWith('+++')) {
      current.added += 1;
    } else if (current !== undefined && line.startsWith('-') && !line.startsWith('---')) {
      current.removed += 1;
    }
  }
  return files;
}

function oneLineEdit(mutant: Mutant): boolean {
  const { original, replacement } = mutant;
  return (
    mutant.status === 'Killed' &&
    !original.includes('\n') &&
    !replacement.includes('\n') &&
    original.trim() !== '' &&
    original.length <= MAX_EDIT_CHARS &&
    replacement.length <= MAX_EDIT_CHARS
  );
}

/** The line of `source` holding `original` nearest to `near` (1-based), or undefined. */
export function locate(source: string, original: string, near: number): number | undefined {
  let best: number | undefined;
  source.split('\n').forEach((text, index) => {
    if (!text.includes(original)) return;
    const line = index + 1;
    if (best === undefined || Math.abs(line - near) < Math.abs(best - near)) best = line;
  });
  return best;
}

interface Candidate {
  readonly mutant: Mutant;
  readonly newTests: boolean;
}

/**
 * Picks the 30-second check: first a bug the old tests missed and a new test catches, then one on the lines the fix
 * changed, then any caught one. Its line is found again in `source` (the file as the pull request has it).
 */
export function thirtySecondCheck(options: {
  readonly file: string;
  readonly source: string;
  readonly before: readonly Mutant[];
  readonly afterTests: readonly Mutant[];
  readonly afterFix: readonly Mutant[];
  readonly newTestFiles: readonly string[];
  readonly packagePath: string;
  readonly testCommand: string;
  readonly env?: EnvSettings;
}): ThirtySecondCheck | undefined {
  const missedBefore = new Set(options.before.filter((mutant) => mutant.verdict === 'not_caught').map((mutant) => mutant.key));
  const prefix = options.packagePath === '.' ? '' : `${options.packagePath}/`;
  const newTests = new Set(options.newTestFiles.map((path) => (path.startsWith(prefix) ? path.slice(prefix.length) : path)));
  // Within each group, the shortest edit first: `>=` to `>` beats rewriting a whole condition.
  const simplest = (mutants: readonly Mutant[]): Mutant[] =>
    [...mutants].sort((a, b) => a.original.length + a.replacement.length - (b.original.length + b.replacement.length));
  const candidates: Candidate[] = [
    ...simplest(options.afterTests.filter((mutant) => missedBefore.has(mutant.key))).map((mutant) => ({ mutant, newTests: true })),
    ...simplest(options.afterFix).map((mutant) => ({ mutant, newTests: false })),
    ...simplest(options.afterTests).map((mutant) => ({ mutant, newTests: false })),
    ...simplest(options.before).map((mutant) => ({ mutant, newTests: false })),
  ];
  for (const { mutant, newTests: fromNewTests } of candidates) {
    if (mutant.verdict !== 'caught' || !oneLineEdit(mutant)) continue;
    const tests = mutant.killedBy.filter((test) => test.file !== undefined);
    const test = (fromNewTests ? tests.find((item) => newTests.has(item.file ?? '')) : undefined) ?? tests[0];
    const line = locate(options.source, mutant.original, mutant.start.line);
    if (test?.file === undefined || line === undefined) continue;
    const run = commandWithEnv(`${options.testCommand} ${test.file}`, options.env);
    return {
      file: options.file,
      line,
      original: mutant.original,
      replacement: mutant.replacement,
      testFile: test.file,
      testName: test.name,
      command: options.packagePath === '.' ? run : `cd ${options.packagePath} && ${run}`,
      caughtByNewTests: fromNewTests,
    };
  }
  return undefined;
}

function readSaved(path: string | undefined): SavedMutants | undefined {
  if (path === undefined || !existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, 'utf8')) as SavedMutants;
}

function savedMutants(saved: SavedMutants | undefined): readonly Mutant[] {
  return saved?.inScope ?? saved?.mutants ?? [];
}

/** The proof from the file's run folder, with the 30-second check's line found in `source` (the fixed file). */
export function readProof(input: ProofInput, options: { readonly file: string; readonly source: string; readonly packagePath: string }): Proof {
  const before = readSaved(input.beforePath);
  if (before === undefined) throw new Error(`the proof needs ${input.beforePath}`);
  const afterTests = readSaved(input.afterTestsPath);
  const afterFix = readSaved(input.afterFixPath);
  const tests = input.testsDiffPath !== undefined && existsSync(input.testsDiffPath) ? diffStats(readFileSync(input.testsDiffPath, 'utf8')) : [];
  const check = thirtySecondCheck({
    file: options.file,
    source: options.source,
    before: savedMutants(before),
    afterTests: savedMutants(afterTests),
    afterFix: savedMutants(afterFix),
    newTestFiles: tests.map((test) => test.file),
    packagePath: options.packagePath,
    testCommand: input.testCommand,
    ...(input.env === undefined ? {} : { env: input.env }),
  });
  return {
    ranges: afterTests?.ranges ?? before.ranges ?? [],
    before: tally(savedMutants(before)),
    ...(afterTests === undefined ? {} : { afterTests: tally(savedMutants(afterTests)) }),
    ...(afterFix === undefined ? {} : { afterFix: tally(savedMutants(afterFix)) }),
    tests,
    ...(check === undefined ? {} : { check }),
  };
}

function code(text: string): string {
  const ticks = text.includes('`') ? '``' : '`';
  return `${ticks}${text}${ticks}`;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

function tallyText(value: Tally | undefined): string {
  return value === undefined ? '—' : `**${String(value.caught)} of ${String(value.total)}**`;
}

export interface PrBodyInput {
  readonly repoPath: string;
  /** The issues the fix changed. */
  readonly issues: readonly SonarIssue[];
  /** Planned issues the fix did not change. */
  readonly notFixed?: readonly NotFixed[];
  readonly proof: Proof;
  /** `abc1234 test(...): ...`, oldest first. */
  readonly commits: readonly string[];
}

export function prTitle(repoPath: string, issues: number): string {
  return `Graveyard Shift: fix ${plural(issues, 'SonarQube issue')} in ${repoPath}`;
}

/** The pull request's body: the issues, the proof, the 30-second check, the commits. */
export function renderPrBody(input: PrBodyInput): string {
  const { proof } = input;
  const lines = [
    `Graveyard Shift fixes ${plural(input.issues.length, 'SonarQube issue')} in ${code(input.repoPath)}, after proving with planted bugs ` +
      '(mutation testing, Stryker) that the tests catch a mistake on every line it changes.',
    '',
    '### The issues',
    '',
    ...input.issues.map((issue) => {
      const range = issueRange(issue);
      return `- ${code(issue.key)} ${issue.rule}${range === undefined ? '' : `, line ${formatRange(range)}`}: ${issue.message}`;
    }),
    '',
    ...((input.notFixed ?? []).length === 0
      ? []
      : [
          '### Not fixed',
          '',
          'Planned tonight, but the fix did not change their lines, so this pull request does not claim them:',
          '',
          ...(input.notFixed ?? []).map(({ issue, reason }) => {
            const range = issueRange(issue);
            return `- ${code(issue.key)} ${issue.rule}${range === undefined ? '' : `, line ${formatRange(range)}`}: ${issue.message} (${reason})`;
          }),
          '',
        ]),
    '### The proof: planted bugs caught',
    '',
    `Stryker planted small bugs on line ${mergeRanges(proof.ranges).map(formatRange).join(', ')} and ran the tests against each one.`,
    '',
    '| When | Planted bugs the tests caught |',
    '| --- | --- |',
    `| Before (the tests as they were) | ${tallyText(proof.before)} |`,
    `| After the new tests (commit 1) | ${proof.afterTests === undefined ? 'no new tests needed' : tallyText(proof.afterTests)} |`,
    `| After the fix, on the lines it changed | ${proof.afterFix === undefined ? '—' : tallyText(proof.afterFix)} |`,
    '',
    '### Tests added',
    '',
    ...(proof.tests.length === 0
      ? ['None: the tests already caught every planted bug, so this pull request is the fix alone.']
      : proof.tests.map((test) => `- ${code(test.file)}: +${String(test.added)} / -${String(test.removed)} lines`)),
    '',
    '### Check it yourself in 30 seconds',
    '',
  ];
  const check = proof.check;
  if (check === undefined) {
    lines.push('No planted bug here makes a one-line edit; the table above is the proof.');
  } else {
    const path = input.repoPath;
    lines.push(
      `1. In ${code(path)}, line ${String(check.line)}, change ${code(check.original)} to ${code(check.replacement)}.`,
      `2. Run ${code(check.command)}: it fails${check.caughtByNewTests ? ' (the old tests missed this bug; a new test catches it)' : ''}, ` +
        `because ${code(check.testName)} catches the bug.`,
      `3. Undo the edit: ${code(`git checkout -- ${path}`)}.`,
    );
  }
  lines.push(
    '',
    '### Commits',
    '',
    ...input.commits.map((commit) => `- ${commit}`),
    '',
    'Commit 1 holds the tests (when any were needed), commit 2 the fix; any later commit only addresses SonarQube findings on this ' +
      'pull request. Nothing is ever force-pushed.',
    '',
    `_Opened by Graveyard Shift. It never merges: a person reviews and merges. The label ${code(READY_LABEL)} means the ` +
      "checks and SonarQube's quality gate passed on the head commit._",
  );
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// The Gatekeeper

/** A failing gate, handed back to the Writer. */
export interface GateHandback {
  /** 1 for the Gatekeeper's first hand-back on this file. */
  readonly attempt: number;
  readonly prNumber: number;
  readonly reasons: readonly string[];
  /** The same findings split by Writer (`splitFindings`); absent: all of `reasons` go to Writer B. */
  readonly findings?: GateFindings;
}

export interface HandbackResult {
  readonly passed: boolean;
  /** The new commit, when the Prover passed it. */
  readonly commit?: string;
  /** Why it did not pass. */
  readonly reasons?: readonly string[];
  /** The Writer whose part was not proven. */
  readonly task?: 'A' | 'B';
}

/** The findings for the next try after a hand-back was not proven: the Prover's reasons go to the Writer that failed. */
export function withProverReasons(findings: GateFindings, answer: HandbackResult): GateFindings {
  const reasons = answer.reasons ?? [];
  if (answer.task === 'A') return { ...findings, tests: { ...findings.tests, reasons: [...reasons, ...findings.tests.reasons] } };
  return { ...findings, fix: [...reasons, ...findings.fix] };
}

export interface GatekeeperInput {
  readonly fileId: string;
  /** Relative to the package folder. */
  readonly file: string;
  readonly packagePath: string;
  readonly baseBranch: string;
  /** The base commit the file's branch starts from. */
  readonly baseSha: string;
  readonly sonarProject: string;
  readonly workDir: string;
  /** The file's run folder: pr-body.md and gate-N.json go here. */
  readonly outDir: string;
  /** The local branch to push, `graveyard/<fileId>`. */
  readonly branch: string;
  readonly proof: Proof;
  /** The issues the fix changed: the pull request claims these. */
  readonly issues: readonly SonarIssue[];
  /** Planned issues the fix did not change, with why: listed under "Not fixed", never counted. */
  readonly notFixed?: readonly NotFixed[];
  readonly github: GitHubPort;
  readonly sonar: SonarPort;
  readonly journal: IntentJournal;
  readonly log: NightLog;
  /** Hand-backs the file has left (decision 9). */
  readonly handbacksLeft: number;
  readonly handBack: (request: GateHandback) => Promise<HandbackResult>;
  /** For git's pushes: `{ GH_TOKEN }` when GITHUB_TOKEN is set. */
  readonly gitEnv?: Readonly<Record<string, string>>;
  readonly waitMs?: number;
  readonly pollMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  /**
   * Called instead of a plain wait between polls of the checks, with the milliseconds left in this wait: the night
   * runs survey work there. True when it did some work (the checks are read again at once). `gateIn` reads the checks
   * (at most once per poll interval) and says true once they are no longer pending or the wait is over: the work stops
   * then, so it never holds up the gate.
   */
  readonly idle?: (leftMs: number, gateIn: () => Promise<boolean>) => Promise<boolean>;
}

export type GatekeeperStatus = 'pr_ready' | 'gate_pending' | 'gate_failed';

export interface GatekeeperResult {
  readonly status: GatekeeperStatus;
  readonly prNumber: number;
  readonly url: string;
  readonly headSha: string;
  /** Hand-backs this run used. */
  readonly handbacks: number;
  readonly reason?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function defaultSleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

class Gatekeeper {
  private readonly input: GatekeeperInput;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(input: GatekeeperInput) {
    this.input = input;
    this.sleep = input.sleep ?? defaultSleep;
    this.now = input.now ?? Date.now;
  }

  private get repoPath(): string {
    return this.input.packagePath === '.' ? this.input.file : posix.join(this.input.packagePath, this.input.file);
  }

  private say(message: string, type: string, data: JsonObject = {}): void {
    this.input.log.say('gatekeeper', message, { type, data: { fileId: this.input.fileId, file: this.input.file, ...data } });
  }

  async run(): Promise<GatekeeperResult> {
    let head = await headSha(this.input.workDir);
    await this.push(head);
    const pr = await this.openPullRequest();
    let handbacks = 0;
    for (let round = 1; ; round += 1) {
      const reading = await this.waitForGate(pr, head, round);
      const base = { prNumber: pr.number, url: pr.url, headSha: head, handbacks };
      if (reading.state === 'pending') {
        const reason = `gate pending: the checks on ${head.slice(0, 7)} did not finish within ${String(Math.round((this.input.waitMs ?? GATE_WAIT_MS) / 60_000))} minutes (${reading.checks.pending.join(', ') || 'none started'})`;
        this.say(`pull request #${String(pr.number)}: ${reason}; watch mode checks it again`, 'gatekeeper.gate_pending', { prNumber: pr.number, sha: head });
        return { ...base, status: 'gate_pending', reason };
      }
      if (reading.state === 'passed') {
        await this.label(pr);
        return { ...base, status: 'pr_ready' };
      }
      let reasons = gateReasons(reading);
      let findings = splitFindings(reading);
      let next: string | undefined;
      while (next === undefined) {
        if (handbacks >= this.input.handbacksLeft) {
          const reason = `pull request #${String(pr.number)}: the gate still fails and the file has no hand-backs left: ${reasons.slice(0, 3).join('; ')}`;
          this.say(reason, 'gatekeeper.gate_failed', { prNumber: pr.number, sha: head });
          return { ...base, handbacks, status: 'gate_failed', reason };
        }
        handbacks += 1;
        this.say(`pull request #${String(pr.number)}: the gate failed; handing ${describeFindings(findings)} (hand-back ${String(handbacks)})`, 'gatekeeper.handback', {
          prNumber: pr.number,
          attempt: handbacks,
          reasons: [...reasons],
          tests: [...findings.tests.reasons],
          fix: [...findings.fix],
        });
        const answer = await this.input.handBack({ attempt: handbacks, prNumber: pr.number, reasons, findings });
        if (answer.passed && answer.commit !== undefined) next = answer.commit;
        else {
          reasons = [...(answer.reasons ?? []), ...gateReasons(reading)];
          findings = withProverReasons(splitFindings(reading), answer);
        }
      }
      head = next;
      await this.push(head);
    }
  }

  private async push(sha: string): Promise<void> {
    await pushOnce(this.input, sha);
  }

  private async commits(): Promise<string[]> {
    const out = await git(this.input.workDir, ['log', '--reverse', '--format=%h %s', `${this.input.baseSha}..HEAD`]);
    return out.split('\n').filter((line) => line.trim() !== '').map((line) => {
      const space = line.indexOf(' ');
      return `${code(line.slice(0, space))} ${line.slice(space + 1)}`;
    });
  }

  private async openPullRequest(): Promise<PullRequestRef> {
    const { github, branch, baseBranch, fileId, outDir } = this.input;
    const outcome = await this.input.journal.perform<{ number: number; url: string; headSha: string }>({
      taskId: fileId,
      key: `${fileId}:open-pr`,
      what: `open a pull request from ${branch} into ${baseBranch}`,
      check: async () => {
        const open = await github.findOpenPullRequest(branch, baseBranch);
        return open === undefined ? undefined : { ...open };
      },
      act: async () => {
        const bodyFile = join(outDir, 'pr-body.md');
        writeFileSync(
          bodyFile,
          renderPrBody({ repoPath: this.repoPath, issues: this.input.issues, ...(this.input.notFixed === undefined ? {} : { notFixed: this.input.notFixed }), proof: this.input.proof, commits: await this.commits() }),
        );
        const opened = await github.createPullRequest({ head: branch, base: baseBranch, title: prTitle(this.repoPath, this.input.issues.length), bodyFile });
        return { ...opened };
      },
    });
    const pr = outcome.result;
    this.say(`pull request #${String(pr.number)} for ${this.repoPath}: ${pr.url}`, 'gatekeeper.pr', { prNumber: pr.number, url: pr.url, how: outcome.how });
    return pr;
  }

  private async waitForGate(pr: PullRequestRef, sha: string, round: number): Promise<GateReading> {
    const { github, baseBranch } = this.input;
    const required = await github.requiredChecks(baseBranch);
    const waitMs = this.input.waitMs ?? GATE_WAIT_MS;
    const deadline = this.now() + waitMs;
    const which = required === undefined ? `every check (${baseBranch} requires none)` : required.map((name) => `"${name}"`).join(' and ');
    this.say(`pull request #${String(pr.number)}: waiting for ${which} on ${sha.slice(0, 7)} (at most ${String(Math.round(waitMs / 60_000))} minutes)`, 'gatekeeper.waiting', {
      prNumber: pr.number,
      sha,
      required: required === undefined ? null : [...required],
    });
    let checks = judgeChecks(await github.commitChecks(sha), required);
    const pollMs = this.input.pollMs ?? GATE_POLL_MS;
    let lastRead = this.now();
    const gateIn = async (): Promise<boolean> => {
      if (this.now() >= deadline) return true;
      if (this.now() - lastRead < pollMs) return false;
      lastRead = this.now();
      return judgeChecks(await github.commitChecks(sha), required).state !== 'pending';
    };
    while (checks.state === 'pending' && this.now() < deadline) {
      const left = Math.max(deadline - this.now(), 0);
      const worked = this.input.idle === undefined ? false : await this.input.idle(left, gateIn);
      if (!worked) await this.sleep(Math.min(pollMs, Math.max(deadline - this.now(), 0)));
      checks = judgeChecks(await github.commitChecks(sha), required);
      lastRead = this.now();
    }
    const reading = await readGateDetails(this.input, pr.number, { round, sha, state: checks.state, checks, issues: [] });
    writeFileSync(join(this.input.outDir, `gate-${String(round)}.json`), `${JSON.stringify(reading, null, 2)}\n`);
    this.logReading(pr, reading);
    return reading;
  }

  private logReading(pr: PullRequestRef, reading: GateReading): void {
    this.say(`pull request #${String(pr.number)} at ${reading.sha.slice(0, 7)}: ${reading.state.toUpperCase()} (${describeReading(reading)})`, 'gatekeeper.gate', {
      prNumber: pr.number,
      sha: reading.sha,
      round: reading.round,
      ...readingData(reading),
    });
  }

  private async label(pr: PullRequestRef): Promise<void> {
    await labelReady(this.input, pr);
    this.say(`pull request #${String(pr.number)} is green and labelled ${READY_LABEL}: ready for a person to review and merge`, 'gatekeeper.ready', { prNumber: pr.number, url: pr.url });
  }
}

/** The parts of a gate reading for one log line. */
export function describeReading(reading: GateReading): string {
  const parts = [
    `${String(reading.checks.passed.length)} of ${String(reading.checks.waitedFor.length)} checks passed`,
    ...reading.checks.failed.map((check) => `"${check.name}" ${check.conclusion ?? 'failed'}`),
    ...(reading.checks.pending.length === 0 ? [] : [`still running: ${reading.checks.pending.join(', ')}`]),
    ...(reading.gate === undefined ? [] : [`SonarQube gate ${reading.gate.status}`, plural(reading.issues.length, 'open issue')]),
    ...(reading.sonarError === undefined ? [] : [`SonarQube not read: ${reading.sonarError}`]),
  ];
  return parts.join('; ');
}

/**
 * A reading for the records (`gatekeeper.gate`, `watch.pr`): the CI checks and SonarQube's gate apart, why each failed
 * check failed, and each open issue as SonarQube words it, so the morning report never has to guess.
 */
export function readingData(reading: GateReading): JsonObject {
  return {
    state: reading.state,
    checks: reading.checks.state,
    failed: reading.checks.failed.map((check) => check.name),
    failedChecks: reading.checks.failed.map((check) => ({ name: check.name, conclusion: check.conclusion, ...(check.why === undefined ? {} : { why: check.why }) })),
    gate: reading.gate?.status ?? null,
    issues: reading.issues.map((issue) => issue.key),
    issueDetails: reading.issues.map((issue) => {
      const range = issueRange(issue);
      return { key: issue.key, rule: issue.rule, ...(range === undefined ? {} : { line: range.startLine }), message: issue.message };
    }),
  };
}

/** The failed checks, each with why it failed in its own words when GitHub says (its annotation). Never throws. */
async function explainFailed(github: Pick<GitHubPort, 'checkWhy'> | undefined, checks: CheckVerdict): Promise<CheckVerdict> {
  const checkWhy = github?.checkWhy;
  if (checkWhy === undefined || checks.failed.length === 0) return checks;
  const failed = await Promise.all(
    checks.failed.map(async (check) => {
      try {
        const why = await checkWhy.call(github, check);
        return why === undefined ? check : { ...check, why };
      } catch {
        return check;
      }
    }),
  );
  return { ...checks, failed };
}

/**
 * Once the checks finished: why each failed check failed, and the pull request's gate and open issues from SonarQube.
 * The reading passes only when the checks passed, the gate passed and SonarQube shows no open issue on it: a fix that
 * brings a new issue (Run 3's #14: a loop that changes its own counter, S2310 twice) is not ready, and goes back to the
 * Writer like a failed gate.
 */
export async function readGateDetails(
  input: { readonly sonar: SonarPort; readonly sonarProject: string; readonly github?: Pick<GitHubPort, 'checkWhy'> },
  prNumber: number,
  reading: GateReading,
): Promise<GateReading> {
  if (reading.checks.state === 'pending') return reading;
  const checks = await explainFailed(input.github, reading.checks);
  try {
    const scope = { pullRequest: String(prNumber) };
    const gate = await input.sonar.qualityGate(input.sonarProject, scope);
    const issues = await input.sonar.openIssues(input.sonarProject, scope);
    const state = checks.state === 'passed' && gate.status !== 'ERROR' && issues.length === 0 ? 'passed' : 'failed';
    return { ...reading, checks, state, gate, issues };
  } catch (error) {
    // The check on the head commit already carries the gate (sonar.qualitygate.wait=true); the details are extra.
    return { ...reading, checks, sonarError: errorText(error) };
  }
}

/** Pushes the file's branch at `sha`, once; refuses when GitHub's branch went somewhere our history does not include. */
export async function pushOnce(
  input: { readonly workDir: string; readonly branch: string; readonly fileId: string; readonly gitEnv?: Readonly<Record<string, string>>; readonly journal: IntentJournal },
  sha: string,
): Promise<void> {
  const { workDir, branch, fileId, gitEnv } = input;
  const options = gitEnv === undefined ? {} : { env: gitEnv };
  await input.journal.perform<{ sha: string }>({
    taskId: fileId,
    key: `${fileId}:push:${sha}`,
    what: `push ${branch} at ${sha.slice(0, 7)}`,
    check: async () => {
      const remote = await remoteBranchSha(workDir, branch, options);
      if (remote === sha) return { sha };
      if (remote !== undefined) {
        await fetchBranch(workDir, branch, options);
        if (!(await isAncestor(workDir, remote, sha))) {
          throw new Error(`${branch} on GitHub is at ${remote.slice(0, 7)}, which our branch does not include; the crew never force-pushes`);
        }
      }
      return undefined;
    },
    act: async () => {
      await pushBranch(workDir, branch, options);
      return { sha };
    },
  });
}

/** Labels a green pull request graveyard:ready, creating the label when the repo lacks it; each once (the journal). */
export async function labelReady(
  input: { readonly github: Pick<GitHubPort, 'slug' | 'labelExists' | 'createLabel' | 'pullRequestLabels' | 'addLabel'>; readonly journal: IntentJournal; readonly fileId: string },
  pr: { readonly number: number; readonly sha?: string },
): Promise<void> {
  const { github, journal, fileId } = input;
  // Watch mode labels a head commit: a pull request that lost its label (a new issue in its fix) and got it back on a
  // newer commit is labelled again, where one fixed key would say "done already".
  const at = pr.sha === undefined ? '' : `:${pr.sha}`;
  await journal.perform<{ created: boolean }>({
    taskId: github.slug,
    key: `${github.slug}:label:${READY_LABEL}`,
    what: `create the label ${READY_LABEL} in ${github.slug}`,
    check: async () => ((await github.labelExists(READY_LABEL)) ? { created: false } : undefined),
    act: async () => {
      await github.createLabel(READY_LABEL, READY_LABEL_COLOR, READY_LABEL_DESCRIPTION);
      return { created: true };
    },
  });
  await journal.perform<{ prNumber: number }>({
    taskId: fileId,
    key: `${fileId}:label:${READY_LABEL}${at}`,
    what: `label pull request #${String(pr.number)} ${READY_LABEL}`,
    check: async () => ((await github.pullRequestLabels(pr.number)).includes(READY_LABEL) ? { prNumber: pr.number } : undefined),
    act: async () => {
      await github.addLabel(pr.number, READY_LABEL);
      return { prNumber: pr.number };
    },
  });
}

/** Takes one proven file to a green pull request, or says why not. Throws only when an outside action failed. */
export async function gatekeep(input: GatekeeperInput): Promise<GatekeeperResult> {
  return new Gatekeeper(input).run();
}
