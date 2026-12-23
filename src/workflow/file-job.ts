// fileJob: one mapStep item, the whole pipeline for one file (docs/plan.md §3). It never throws: a failing item
// would stop every later file and fail the night (docs/omega-notes.md), so any exception becomes
// `{ status: 'gave_up', reason }`.
//
//   1. Break #1 on the issues' ranges, and the start-fix decision (widening empty ranges, decision 1).
//   2. Task A when mutants survive: Writer A → Prover A, at most 2 hand-backs; a proven run is committed.
//   3. The start-fix gate again on the re-broken ranges (code, not a prompt).
//   4. Task B: Writer B → Prover B; a proven fix is committed.
//   After every Writer run the target's own formatter (format_command) formats the files it changed, before the
//   Prover's checks and the commit; the Prover fails files it still changes.
//   5. The Gatekeeper: push, one pull request, the checks and SonarQube's gate on its head commit, hand-backs of a
//      failing gate (each a journaled stage with its own commits: surviving mutants to Writer A, whose fix is a test,
//      the other findings to Writer B), and the label graveyard:ready.
//   A Writer run or a stage that fails because the network is down waits for it (src/workflow/network.ts) and runs
//   again, without using up the file's tries.
//      Practice mode has no pull request, no push and no gate, and says so.
//
// A file has one budget of 2 hand-backs (MAX_HANDBACKS, decision 9), shared by the Prover's tasks A and B and the
// Gatekeeper.
//
// Each stage is journaled (decision 3) and saves its details under runs/<date>/files/<fileId>/; the item's return
// value holds only the status. A resume resets the file's branch to its last journaled commit (decision 20) and
// skips the stages that finished.
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import { type ImplementationTest, crewImplementationTests, titlePattern } from '../guards/behaviour-tests.ts';
import { checkClaims } from '../guards/claims.ts';
import { collectChanges } from '../guards/diff-guard.ts';
import { type StartFixDecision, checkStartFix } from '../guards/start-fix.ts';
import type { JsonObject, NightLog } from '../log.ts';
import { type BreakFileOptions, type BreakResult, breakFile } from '../roles/breaker.ts';
import {
  type GateFindings,
  type GateHandback,
  type GatekeeperInput,
  type GatekeeperResult,
  type GitHubPort,
  type HandbackResult,
  type SonarPort,
  gatekeep,
  pushOnce,
  readProof,
} from '../roles/gatekeeper.ts';
import { type ProveTaskAInput, type ProveTaskBInput, type ProverInput, type ProverVerdict, gitDiffText, overridesOf, proveTaskA, proveTaskB } from '../roles/prover.ts';
import {
  MAX_HANDBACKS,
  type WriterRun,
  type WriterRunOptions,
  type WriterTask,
  handbackPrompt,
  runWriter,
  taskAPrompt,
  taskAReplacePrompt,
  taskBPrompt,
} from '../roles/writer.ts';
import { type RedoCounter, type StageJournal, openFileJournal } from '../state/file-journal.ts';
import type { ApprovalInbox } from '../state/approvals.ts';
import type { IntentJournal } from '../state/journal.ts';
import { fileBranch } from '../state/workdir.ts';
import { type FormatOptions, type FormatRun, formatFiles, formattableFiles } from '../tools/format.ts';
import { commitAll, diffAgainstHead, discardChanges, fetchBranch, resetBranch } from '../tools/git.ts';
import { type SonarIssue, rangesForIssues } from '../tools/issues.ts';
import { type LineRange, formatRange } from '../tools/source.ts';
import { type Mutant, type TestRunner, describeMutant } from '../tools/stryker.ts';
import { commandWithEnv, runTestsRepeatedly } from '../tools/tests.ts';
import { type EnvSettings, minimalEnv } from '../tools/process.ts';
import { type Pause, NO_PAUSE } from './drill.ts';
import type { StageCheck } from './clock.ts';
import { type NetworkGuard, networkError } from './network.ts';

/** fixed: proven and committed (practice mode: no pull request); pr_ready: its pull request is green and labelled;
 * gate_pending: its pull request's checks had not finished after 20 minutes; refused: nothing to prove;
 * awaiting_approval: the tests cannot catch some mutants, which wait in the approval inbox for a person ("waiting for
 * you: approve N mutants"), not a file the crew gave up on; gave_up: the tests, the fix or the gate could not be proven,
 * or something broke; stopped: the clock or the budget ran out. */
export type FileJobStatus = 'fixed' | 'pr_ready' | 'gate_pending' | 'refused' | 'awaiting_approval' | 'gave_up' | 'stopped';

export const FILE_STATUSES: readonly FileJobStatus[] = ['fixed', 'pr_ready', 'gate_pending', 'refused', 'awaiting_approval', 'gave_up', 'stopped'];

/** The words of a file that waits on the approval inbox; the Scout and the report say the same. */
export function waitingForApprovalText(count: number): string {
  return `waiting for you: approve ${String(count)} mutant${count === 1 ? '' : 's'} (npm run approve)`;
}

/** What a file item returns: small, because every checkpoint copies it (design rule 3). */
export type FileJobResult = {
  readonly fileId: string;
  readonly status: FileJobStatus;
  readonly reason?: string;
  /** The file's pull request, once there is one. */
  readonly prNumber?: number;
};

/** One file of tonight's plan, as the Scout saved it in plan.json. */
export interface PlanFile {
  readonly fileId: string;
  /** Relative to the package folder. */
  readonly file: string;
  readonly issues: readonly SonarIssue[];
}

/** The settings a file job reads (graveyard.yml, or practice mode's own). */
export interface FileJobSettings {
  readonly packagePath: string;
  readonly testCommand: string;
  readonly testRunner: TestRunner;
  readonly allowedPaths: readonly string[];
  readonly maxLinesChangedPerFix: number;
  readonly maxTestLinesPerFile: number;
  readonly writerModel: string;
  /** Absent in practice mode, where SonarQube has no project (decision 12). */
  readonly sonarProject?: string;
  readonly strykerTimeoutMs?: number;
  /** The target's environment settings (`env` in graveyard.yml) for its tests and Stryker; absent in practice mode. */
  readonly env?: EnvSettings;
  /** The target's own formatter (`format_command`), run after each Writer run; absent: none (practice mode). */
  readonly formatCommand?: string;
}

/** The crew a file job calls; tests replace them with fakes. */
export interface FileJobDeps {
  readonly breakFile: (options: BreakFileOptions) => Promise<BreakResult>;
  readonly runWriter: (options: WriterRunOptions) => Promise<WriterRun>;
  readonly proveTaskA: (input: ProveTaskAInput) => Promise<ProverVerdict>;
  readonly proveTaskB: (input: ProveTaskBInput) => Promise<ProverVerdict>;
  readonly gatekeep: (input: GatekeeperInput) => Promise<GatekeeperResult>;
  /** The target's formatter on the files a Writer run changed; src/tools/format.ts by default. */
  readonly formatFiles?: (options: FormatOptions) => Promise<FormatRun>;
  /** The crew's earlier implementation tests a fix fails; git blame and the test runner by default. */
  readonly brokenCrewTests?: (where: { workDir: string; packagePath: string }) => Promise<ImplementationTest[]>;
}

/** The crew's tests a failed task B recorded as broken by the fix. */
function brokenTestsOf(taskB: JsonObject): ImplementationTest[] {
  const value = taskB.brokenTests;
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const test = typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? (entry as JsonObject) : {};
    const { file, name, title, line, what } = test;
    return typeof file === 'string' && typeof name === 'string' && typeof title === 'string' && typeof line === 'number' && typeof what === 'string' ? [{ file, name, title, line, what }] : [];
  });
}

/** What the Gatekeeper needs outside practice mode: the target on GitHub and SonarQube, and the intent journal. */
export interface GateContext {
  readonly baseBranch: string;
  readonly sonarProject: string;
  readonly github: GitHubPort;
  readonly sonar: SonarPort;
  readonly journal: IntentJournal;
  /** For git's pushes: `{ GH_TOKEN }` when GITHUB_TOKEN is set. */
  readonly gitEnv?: Readonly<Record<string, string>>;
  readonly waitMs?: number;
  readonly pollMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Survey work while the Gatekeeper waits for CI (see GatekeeperInput.idle). */
  readonly idle?: (leftMs: number, gateIn: () => Promise<boolean>) => Promise<boolean>;
}

export interface FileJobInput {
  readonly item: PlanFile;
  /** The work folder (the repo root). */
  readonly workDir: string;
  /** The base commit every file's branch starts from. */
  readonly baseSha: string;
  /** runs/<date> or runs/practice. */
  readonly runDir: string;
  /** state/nights/<threadId>. */
  readonly journalDir: string;
  readonly settings: FileJobSettings;
  readonly log: NightLog;
  readonly practice: boolean;
  /** Required outside practice mode. */
  readonly gate?: GateContext;
  readonly redo?: RedoCounter;
  /** The drill's pause after each saved stage. */
  readonly pause?: Pause;
  /** The clock and budget check before each stage. */
  readonly checkStage?: () => StageCheck;
  /** The pause switch, read before each stage: `ended` when the night ended while paused. */
  readonly waitIfPaused?: (next: string) => Promise<'go' | 'resumed' | 'ended'>;
  /** The morning approval inbox: approved mutants count as caught; task A's last survivors are filed there. */
  readonly approvals?: ApprovalInbox;
  /** The file's repo (github.com/OWNER/NAME), for the approval requests; `practice` in practice mode. */
  readonly repo?: string;
  readonly now?: () => Date;
  readonly deps?: Partial<FileJobDeps>;
  /**
   * The night's network wait: a Writer run or a stage that fails because the network is down waits for it and runs
   * again, without using up the file's tries. Absent: no wait (a failure stands).
   */
  readonly network?: NetworkGuard;
}

const MAX_REASON_CHARS = 300;

/** The network error a Writer run failed on (Tirion's stderr names it: `host not found`), or undefined. */
export function writerNetworkError(run: Pick<WriterRun, 'status' | 'attempts'>): string | undefined {
  if (run.status === 'succeeded') return undefined;
  return networkError(run.attempts.map((attempt) => attempt.stderrTail).join('\n'));
}

/** Ends the file early when the clock or the budget says stop. */
class StopFile extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StopFile';
  }
}

/** The Writer's own account of a run (Tirion's last message), for the Prover agent's review of test changes. */
function writerSummary(run: { readonly finalText?: string }): { writerSummary?: string } {
  return run.finalText === undefined ? {} : { writerSummary: run.finalText };
}

function shortReason(text: string): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > MAX_REASON_CHARS ? `${line.slice(0, MAX_REASON_CHARS - 1)}…` : line;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function result(fileId: string, status: FileJobStatus, reason?: string, prNumber?: number): FileJobResult {
  return {
    fileId,
    status,
    ...(reason === undefined ? {} : { reason: shortReason(reason) }),
    ...(prNumber === undefined ? {} : { prNumber }),
  };
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Keeps a Writer run that could not reach the network as `writer-<label>.offline-<n>`, so its run again starts clean. */
function keepOfflineRun(outDir: string, label: string, offline: number): void {
  const dir = join(outDir, `writer-${label}`);
  if (!existsSync(dir)) return;
  let n = offline;
  while (existsSync(`${dir}.offline-${String(n)}`)) n += 1;
  renameSync(dir, `${dir}.offline-${String(n)}`);
}

/** A start-fix decision saved by `decide`. */
function readDecision(path: string): StartFixDecision {
  return JSON.parse(readFileSync(path, 'utf8')) as StartFixDecision;
}

/** The mutants a Breaker summary (`mutants-N.json`) holds. */
function readMutants(summaryPath: string): Mutant[] {
  return (JSON.parse(readFileSync(summaryPath, 'utf8')) as { mutants: Mutant[] }).mutants;
}

function text(data: JsonObject, key: string): string | undefined {
  const value = data[key];
  return typeof value === 'string' ? value : undefined;
}

/** A path a journaled stage recorded; throws when it is missing (a journal from another version). */
function recordedPath(data: JsonObject, key: string): string {
  const value = text(data, key);
  if (value === undefined) throw new Error(`the journal has no ${key}`);
  return value;
}

/** One file's run of the pipeline; `fileJob` wraps it so it can only return. */
class FileRun {
  private readonly input: FileJobInput;
  private readonly deps: FileJobDeps;
  private readonly journal: StageJournal;
  private readonly outDir: string;
  private readonly packageDir: string;
  private readonly pause: Pause;

  constructor(input: FileJobInput) {
    this.input = input;
    this.deps = { breakFile, runWriter, proveTaskA, proveTaskB, gatekeep, ...input.deps };
    this.journal = openFileJournal(input.journalDir, input.item.fileId, {
      ...(input.redo === undefined ? {} : { redo: input.redo }),
      ...(input.now === undefined ? {} : { now: input.now }),
    });
    this.outDir = join(input.runDir, 'files', input.item.fileId);
    this.packageDir = join(input.workDir, input.settings.packagePath);
    this.pause = input.pause ?? NO_PAUSE;
  }

  private get file(): string {
    return this.input.item.file;
  }

  private get fileId(): string {
    return this.input.item.fileId;
  }

  private say(message: string, type: string, data: JsonObject = {}): void {
    this.input.log.say('night', message, { type, data: { fileId: this.fileId, file: this.file, ...data } });
  }

  async run(): Promise<FileJobResult> {
    const saved = this.journal.finished('result');
    if (saved !== undefined) {
      this.say(`${this.file}: already finished (${text(saved, 'status') ?? 'unknown'}), nothing to redo`, 'file.replayed');
      return saved as FileJobResult;
    }
    mkdirSync(this.outDir, { recursive: true });
    await this.resetWorkFolder();
    try {
      return this.finish(await this.pipeline());
    } catch (error) {
      if (error instanceof StopFile) return this.finish(result(this.fileId, 'stopped', error.message));
      throw error;
    }
  }

  /** Puts the file's branch on its last journaled commit (or the base) and drops uncommitted work (decision 20). */
  private async resetWorkFolder(): Promise<void> {
    const commit = this.journal.lastCommit() ?? this.input.baseSha;
    await resetBranch(this.input.workDir, fileBranch(this.fileId), commit);
    const done = this.journal.finishedStages();
    if (done.length === 0) {
      this.say(`${this.file}: started (${String(this.input.item.issues.length)} issues)`, 'file.started');
    } else {
      this.say(
        `picked up again: ${this.file} after ${done.join(', ')}; work folder reset to ${commit.slice(0, 7)}`,
        'file.picked_up',
        { done, commit },
      );
    }
  }

  /** Back to the file's last journaled commit, with no uncommitted work: where a stage starts after a crash. */
  private async resetToLastCommit(): Promise<void> {
    await resetBranch(this.input.workDir, fileBranch(this.fileId), this.journal.lastCommit() ?? this.input.baseSha);
  }

  private finish(outcome: FileJobResult): FileJobResult {
    this.journal.begin('result');
    this.journal.finish('result', outcome);
    // The start-fix gate's own message already starts with "refused <file>: "; say it once.
    const reason = outcome.reason === undefined ? '' : `: ${outcome.reason.replace(`${outcome.status} ${this.file}: `, '')}`;
    this.say(`${this.file}: ${outcome.status}${reason}`, 'file.finished', { status: outcome.status });
    return outcome;
  }

  /** Runs a journaled stage, or returns what it recorded when it had finished. */
  private async stage(name: string, work: () => Promise<JsonObject>): Promise<JsonObject> {
    const saved = this.journal.finished(name);
    if (saved !== undefined) return saved;
    if ((await this.input.waitIfPaused?.(`${this.file} ${name}`)) === 'ended') throw new StopFile(`paused (the pause switch) until the night ended, before ${name}`);
    const check = this.input.checkStage?.() ?? { ok: true };
    if (!check.ok) throw new StopFile(check.message);
    if (this.journal.begin(name).interrupted) {
      this.say(`redoing ${this.file} ${name}: a crash cut it off before it finished`, 'file.stage_redone', { stage: name });
    }
    const network = this.input.network;
    // A stage that throws because the network is down (gh, git push, SonarQube) runs again once it is back, from the
    // file's last journaled commit, as after a crash.
    const data = network === undefined ? await work() : await network.retry(`${this.file} ${name}`, work, () => this.resetToLastCommit());
    this.journal.finish(name, data);
    await this.pause(`${this.file} ${name}`);
    return data;
  }

  private async pipeline(): Promise<FileJobResult> {
    const first = await this.stage('break-1', () => this.breakOne());
    const decision = readDecision(recordedPath(first, 'decisionPath'));
    if (!decision.allowed && decision.reason === 'nothing_to_prove') {
      return result(this.fileId, 'refused', decision.message);
    }

    let gate: StartFixDecision = decision;
    let proven: { taskA: JsonObject; checked: JsonObject } | undefined;
    if (!decision.allowed) {
      const taskA = await this.stage('task-a', () => this.taskA(decision));
      if (taskA.passed !== true) return this.notProven(taskA, 'task A failed');
      const checked = await this.stage('start-fix', () => this.startFix(decision, recordedPath(taskA, 'mutantsPath')));
      gate = readDecision(recordedPath(checked, 'decisionPath'));
      proven = { taskA, checked };
    }
    if (!gate.allowed) return result(this.fileId, 'gave_up', gate.message);

    let taskB = await this.stage('task-b', () => this.taskB());
    const broken = brokenTestsOf(taskB);
    if (taskB.passed !== true && broken.length > 0) {
      // The fix fails tests the crew added earlier that only observe how the code is written: Writer A replaces them.
      const replaced = await this.stage('replace-tests', () => this.replaceTests(gate, broken));
      if (replaced.passed !== true) return result(this.fileId, 'gave_up', text(replaced, 'reason') ?? 'the replacement of the tests was not proven');
      const rechecked = await this.stage('start-fix-replaced', () => this.startFixAfterReplace(gate, recordedPath(replaced, 'mutantsPath')));
      const after = readDecision(recordedPath(rechecked, 'decisionPath'));
      if (!after.allowed) return this.notProven({ ...replaced, reason: after.message }, after.message);
      taskB = await this.stage('task-b-2', () => this.taskB());
    }
    if (taskB.passed !== true) return result(this.fileId, 'gave_up', text(taskB, 'reason') ?? 'task B failed');

    if (this.input.practice) {
      this.input.log.say(
        'gatekeeper',
        `practice mode: no push, no pull request and no SonarQube gate for ${this.file}; ` +
          `its commits stay on the local branch ${fileBranch(this.fileId)}`,
        { type: 'gatekeeper.skipped', data: { fileId: this.fileId, branch: fileBranch(this.fileId) } },
      );
      return result(this.fileId, 'fixed');
    }
    const context = this.input.gate;
    if (context === undefined) throw new Error('outside practice mode the file job needs the Gatekeeper\u2019s GitHub and SonarQube context');
    const pr = await this.stage('gatekeeper', () => this.gatekeeper(context, first, proven, taskB));
    const prNumber = typeof pr.prNumber === 'number' ? pr.prNumber : undefined;
    const status = text(pr, 'status');
    if (status === 'pr_ready' || status === 'gate_pending') return result(this.fileId, status, text(pr, 'reason'), prNumber);
    return result(this.fileId, 'gave_up', text(pr, 'reason') ?? 'the gate failed', prNumber);
  }

  /**
   * A stage that was not proven: the file waits for a person when its last survivors wait in the approval inbox
   * (`waiting` mutants), and gave up otherwise.
   */
  private notProven(stage: JsonObject, fallback: string): FileJobResult {
    const why = text(stage, 'reason') ?? fallback;
    const waiting = typeof stage.waiting === 'number' ? stage.waiting : 0;
    if (waiting > 0) return result(this.fileId, 'awaiting_approval', `${waitingForApprovalText(waiting)}; ${why}`);
    return result(this.fileId, 'gave_up', why);
  }

  /** Hand-backs the file used so far, by every task and the Gatekeeper (decision 9: one budget of MAX_HANDBACKS). */
  private handbacksUsed(): number {
    let used = 0;
    for (const stage of this.journal.finishedStages()) {
      const count = this.journal.finished(stage)?.handbacks;
      if (typeof count === 'number') used += count;
    }
    return used;
  }

  /** The newest Tirion session of task B: its own, or the last gate hand-back's. */
  private lastSessionId(): string | undefined {
    let session: string | undefined;
    for (const stage of this.journal.finishedStages()) {
      if (stage !== 'task-b' && stage !== 'task-b-2' && !stage.startsWith('gate-handback-')) continue;
      session = text(this.journal.finished(stage) ?? {}, 'sessionId') ?? session;
    }
    return session;
  }

  private async gatekeeper(context: GateContext, first: JsonObject, proven: { taskA: JsonObject; checked: JsonObject } | undefined, taskB: JsonObject): Promise<JsonObject> {
    const { settings, item } = this.input;
    const afterFixPath = text(taskB, 'breakPath');
    const testsDiffPath = join(this.outDir, 'task-a.diff');
    // Task B recorded which planned issues its fix changed; a journal from before that check claims them all.
    const fixedKeys = Array.isArray(taskB.fixed) ? new Set(taskB.fixed.filter((key): key is string => typeof key === 'string')) : undefined;
    const fixed = fixedKeys === undefined ? item.issues : item.issues.filter((issue) => fixedKeys.has(issue.key));
    const notFixed = (Array.isArray(taskB.notFixed) ? taskB.notFixed : []).flatMap((entry) => {
      const record = typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? (entry as JsonObject) : {};
      const issue = item.issues.find((candidate) => candidate.key === record.key);
      return issue === undefined || typeof record.reason !== 'string' ? [] : [{ issue, reason: record.reason }];
    });
    const proof = readProof(
      {
        issues: fixed,
        beforePath: recordedPath(first, 'decisionPath'),
        ...(proven === undefined ? {} : { afterTestsPath: recordedPath(proven.checked, 'decisionPath') }),
        ...(proven === undefined || !existsSync(testsDiffPath) ? {} : { testsDiffPath }),
        ...(afterFixPath === undefined ? {} : { afterFixPath }),
        testCommand: settings.testCommand,
        ...(settings.env === undefined ? {} : { env: settings.env }),
      },
      { file: this.file, source: readFileSync(join(this.packageDir, this.file), 'utf8'), packagePath: settings.packagePath },
    );
    const gateDone = this.journal.finishedStages().filter((stage) => stage.startsWith('gate-handback-')).length;
    const outcome = await this.deps.gatekeep({
      fileId: this.fileId,
      file: this.file,
      packagePath: settings.packagePath,
      baseBranch: context.baseBranch,
      baseSha: this.input.baseSha,
      sonarProject: context.sonarProject,
      workDir: this.input.workDir,
      outDir: this.outDir,
      branch: fileBranch(this.fileId),
      proof,
      issues: fixed,
      notFixed,
      github: context.github,
      sonar: context.sonar,
      journal: context.journal,
      log: this.input.log,
      handbacksLeft: Math.max(MAX_HANDBACKS - this.handbacksUsed(), 0),
      handBack: (request) => this.gateHandback(context, request, gateDone + request.attempt),
      ...(context.gitEnv === undefined ? {} : { gitEnv: context.gitEnv }),
      ...(context.waitMs === undefined ? {} : { waitMs: context.waitMs }),
      ...(context.pollMs === undefined ? {} : { pollMs: context.pollMs }),
      ...(context.sleep === undefined ? {} : { sleep: context.sleep }),
      ...(context.idle === undefined ? {} : { idle: context.idle }),
    });
    return {
      status: outcome.status,
      prNumber: outcome.prNumber,
      url: outcome.url,
      headSha: outcome.headSha,
      gateHandbacks: outcome.handbacks,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    };
  }

  /** The newest Tirion session of Writer A on this file: task A's, the replacement's, or a gate hand-back's tests. */
  private lastSessionIdA(): string | undefined {
    let session: string | undefined;
    for (const stage of this.journal.finishedStages()) session = text(this.journal.finished(stage) ?? {}, 'sessionIdA') ?? session;
    return session;
  }

  /**
   * One gate hand-back, a journaled stage of its own: the surviving mutants SonarQube found go to Writer A, proven by
   * Prover A (their fix is a test: Writer B may change only the file), and every other finding to Writer B, proven by
   * Prover B. Each proven part is committed on top.
   */
  private async gateHandback(context: GateContext, request: GateHandback, number: number): Promise<HandbackResult> {
    const findings = request.findings ?? { tests: { reasons: [], ranges: [] }, fix: request.reasons };
    const data = await this.stage(`gate-handback-${String(number)}`, async () => {
      const gate = { sonarProject: context.sonarProject, pullRequest: String(request.prNumber) };
      let tests: JsonObject = {};
      if (findings.tests.reasons.length > 0) {
        tests = await this.gateTests(findings.tests, gate, number);
        if (tests.passed !== true) return { ...tests, handbacks: 1, task: 'A' };
        if (findings.fix.length === 0) return { ...tests, handbacks: 1 };
      }
      const sessionId = this.lastSessionId();
      const prompt = handbackPrompt({
        task: 'B',
        file: this.file,
        attempt: Math.min(this.handbacksUsed() + 1, MAX_HANDBACKS),
        reasons: findings.fix,
        gate,
      });
      const run = await this.writerRun({
        task: 'B',
        file: this.file,
        workDir: this.input.workDir,
        outDir: this.outDir,
        model: this.input.settings.writerModel,
        log: this.input.log,
        prompt,
        label: `g-${String(number)}`,
        ...(sessionId === undefined ? {} : { resumeSessionId: sessionId }),
      });
      const verdict = await this.deps.proveTaskB(this.proverInput(`mutants-g-${String(number)}`));
      const extra: JsonObject = {
        handbacks: 1,
        task: 'B',
        ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId }),
        ...(text(tests, 'sessionIdA') === undefined ? {} : { sessionIdA: text(tests, 'sessionIdA') as string }),
      };
      const message = `fix(${this.file}): address SonarQube findings on pull request #${String(request.prNumber)}`;
      const settled = await this.settle('B', verdict, message, extra, `gate-handback-${String(number)}.diff`);
      // Writer A's proven tests stay committed when Writer B's part fails: the journal's last commit says so.
      const testsCommit = text(tests, 'commit');
      return settled.passed !== true && testsCommit !== undefined ? { ...settled, commit: testsCommit } : settled;
    });
    const commit = text(data, 'commit');
    const task = text(data, 'task') === 'A' ? 'A' : 'B';
    if (data.passed === true && commit !== undefined) return { passed: true, commit };
    return { passed: false, task, reasons: [text(data, 'reason') ?? 'the hand-back was not proven'] };
  }

  /**
   * Writer A on the surviving mutants a failed gate named: Stryker breaks their lines here first, so Prover A knows the
   * mutants each new test must catch; Writer A resumes its own session when the file has one (else a new one, with task
   * A's prompt), and may change only test files.
   */
  private async gateTests(tests: GateFindings['tests'], gate: { sonarProject: string; pullRequest: string }, number: number): Promise<JsonObject> {
    const { settings } = this.input;
    const ranges = tests.ranges;
    const before = ranges.length === 0 ? [] : (await this.deps.breakFile({ ...this.breakOptions(), ranges, label: `mutants-t-${String(number)}-before` })).mutants;
    const survivors = before.filter((mutant) => mutant.verdict === 'not_caught');
    const sessionId = this.lastSessionIdA();
    const prompt =
      sessionId === undefined && survivors.length > 0
        ? taskAPrompt({ file: this.file, packagePath: settings.packagePath, ranges, mutants: survivors, testCommand: commandWithEnv(settings.testCommand, settings.env), maxTestLines: settings.maxTestLinesPerFile })
        : handbackPrompt({ task: 'A', file: this.file, attempt: Math.min(this.handbacksUsed() + 1, MAX_HANDBACKS), reasons: tests.reasons, gate });
    this.say(
      `${this.file}: SonarQube's gate on pull request #${gate.pullRequest} found surviving mutants on line ${ranges.map(formatRange).join(', ') || '?'}; Writer A writes the tests that catch them (${String(survivors.length)} still survive here)`,
      'file.gate_tests',
      { prNumber: Number(gate.pullRequest), survivors: survivors.map((mutant) => mutant.key) },
    );
    const run = await this.writerRun({
      task: 'A',
      file: this.file,
      workDir: this.input.workDir,
      outDir: this.outDir,
      model: settings.writerModel,
      log: this.input.log,
      prompt,
      label: `t-${String(number)}`,
      ...(sessionId === undefined ? {} : { resumeSessionId: sessionId }),
    });
    const verdict = await this.deps.proveTaskA({ ...this.proverInput(`mutants-t-${String(number)}`), ranges, survivors, ...writerSummary(run) });
    const message = `test(${this.file}): catch the surviving mutants SonarQube found on pull request #${gate.pullRequest}`;
    return this.settle('A', verdict, message, run.sessionId === undefined ? {} : { sessionIdA: run.sessionId }, `gate-handback-${String(number)}-tests.diff`);
  }

  private breakOptions(): Omit<BreakFileOptions, 'ranges' | 'label'> {
    const timeoutMs = this.input.settings.strykerTimeoutMs;
    return {
      packageDir: this.packageDir,
      file: this.file,
      testRunner: this.input.settings.testRunner,
      outDir: this.outDir,
      log: this.input.log,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(this.input.settings.env === undefined ? {} : { env: this.input.settings.env }),
    };
  }

  private async decide(label: string, ranges: readonly LineRange[], mutants: readonly Mutant[]): Promise<{ decisionPath: string; decision: StartFixDecision }> {
    const inbox = this.input.approvals;
    let checked = await checkStartFix({
      file: this.file,
      source: readFileSync(join(this.packageDir, this.file), 'utf8'),
      ranges,
      mutants,
      // Asked after widening, so a mutant only the widened break finds counts as approved too.
      ...(inbox === undefined ? {} : { approvedKeysOf: (keys: readonly string[]) => inbox.approvedKeys(keys) }),
      rebreak: async (wide) => (await this.deps.breakFile({ ...this.breakOptions(), ranges: wide, label: `${label}-widened` })).mutants,
    });
    // Mutants the tests miss are no refusal at Break #1: they are task A's work. After task A they stop the file.
    if (!checked.allowed && checked.reason === 'not_caught') {
      const approved = checked.inScope.filter((mutant) => mutant.verdict === 'not_caught').length - checked.notCaught.length;
      const where = `on line ${checked.ranges.map(formatRange).join(', ')} of ${this.file}${approved > 0 ? ` (${String(approved)} approved by a person)` : ''}`;
      const counts = `${String(checked.notCaught.length)} of ${String(checked.inScope.length)} planted bugs (mutants)`;
      const list = checked.notCaught.map(describeMutant).join('; ');
      let message = `the tests still miss ${counts} ${where} after task A: task B may not start: ${list}`;
      if (label === 'mutants-1') message = `the tests miss ${counts} ${where}, so Writer A writes tests that catch them first: ${list}`;
      if (label === 'after-replace') {
        message =
          `without the replaced tests, the tests miss ${counts} ${where}: they wait in the morning approval inbox ` +
          `(npm run approve), and task B may start once a person approves them: ${list}`;
      }
      checked = { ...checked, message };
    }
    const decision = checked;
    const notCaughtKeys = new Set(!decision.allowed && decision.reason === 'not_caught' ? decision.notCaught.map((mutant) => mutant.key) : []);
    const approvedKeys = decision.allowed
      ? decision.approved.map((mutant) => mutant.key)
      : decision.inScope.filter((mutant) => mutant.verdict === 'not_caught' && !notCaughtKeys.has(mutant.key)).map((mutant) => mutant.key);
    this.say(decision.message, 'startfix.decision', { allowed: decision.allowed, approved: approvedKeys });
    const decisionPath = join(this.outDir, `startfix-${label}.json`);
    writeJson(decisionPath, decision);
    return { decisionPath, decision };
  }

  private async breakOne(): Promise<JsonObject> {
    const { ranges, fileLevel } = rangesForIssues(this.input.item.issues);
    if (fileLevel.length > 0) {
      this.say(`${this.file}: ${fileLevel.join(', ')} point at no line; nothing to mutate for them`, 'file.issues_without_lines');
    }
    const first = await this.deps.breakFile({ ...this.breakOptions(), ranges, label: 'mutants-1' });
    const { decisionPath, decision } = await this.decide('mutants-1', ranges, first.mutants);
    return { decisionPath, allowed: decision.allowed, summaryPath: first.summaryPath };
  }

  private async startFix(before: StartFixDecision, mutantsPath: string): Promise<JsonObject> {
    const { decisionPath, decision } = await this.decide('after-task-a', before.ranges, readMutants(mutantsPath));
    return { decisionPath, allowed: decision.allowed };
  }

  private proverInput(breakLabel: string): ProverInput {
    const { settings } = this.input;
    return {
      workDir: this.input.workDir,
      packagePath: settings.packagePath,
      file: this.file,
      testCommand: settings.testCommand,
      testRunner: settings.testRunner,
      allowedPaths: settings.allowedPaths,
      maxLinesChangedPerFix: settings.maxLinesChangedPerFix,
      maxTestLinesPerFile: settings.maxTestLinesPerFile,
      outDir: this.outDir,
      breakLabel,
      log: this.input.log,
      ...(settings.strykerTimeoutMs === undefined ? {} : { strykerTimeoutMs: settings.strykerTimeoutMs }),
      ...(settings.env === undefined ? {} : { env: settings.env }),
      ...(settings.formatCommand === undefined ? {} : { formatCommand: settings.formatCommand }),
    };
  }

  /**
   * One Writer run, then the target's own formatter on the files it changed, so the Prover checks (and the commit holds)
   * the code as the project's team would write it. A formatter that fails is logged; the Prover's format check fails it.
   */
  private async writerRun(options: WriterRunOptions): Promise<WriterRun> {
    let run = await this.deps.runWriter(options);
    // Tirion could not start because the network is down: the same run again once it is back, not a hand-back. The
    // failed run's folder is kept beside it (`writer-<label>.offline-<n>`) for the morning report.
    for (let offline = 1; ; offline += 1) {
      const error = writerNetworkError(run);
      const network = this.input.network;
      if (error === undefined || network === undefined) break;
      if (!(await network.waitForNetwork(`${this.file}: Writer ${options.task} (${options.label})`, error))) break;
      keepOfflineRun(options.outDir, options.label, offline);
      run = await this.deps.runWriter(options);
    }
    const command = this.input.settings.formatCommand;
    if (command !== undefined) await this.formatChanges(options, command);
    return run;
  }

  /** The target's formatter on the files the Writer run changed, with a log line saying what it did. */
  private async formatChanges(options: WriterRunOptions, command: string): Promise<void> {
    const files = formattableFiles(await collectChanges(this.input.workDir));
    const outcome = await (this.deps.formatFiles ?? formatFiles)({ workDir: this.input.workDir, command, files });
    const message = outcome.ok ? outcome.detail : `${outcome.detail.split('\n')[0] ?? outcome.detail}; the Prover's format check fails the change`;
    this.say(`${this.file}: after Writer ${options.task} (${options.label}): ${message}`, 'file.formatted', {
      label: options.label,
      ok: outcome.ok,
      files: [...outcome.files],
      changed: [...outcome.changed],
    });
  }

  /**
   * Writer → Prover, with as many hand-backs on the same Tirion session as the file has left. `stop` ends the loop early
   * on a verdict no hand-back can fix (a fix that fails the crew's own implementation tests).
   */
  private async writerLoop(
    task: WriterTask,
    prompt: string,
    prove: (attempt: number, run: Awaited<ReturnType<FileJobDeps['runWriter']>>) => Promise<ProverVerdict>,
    stop?: (verdict: ProverVerdict) => Promise<boolean>,
    labelPrefix: string = task.toLowerCase(),
  ): Promise<{ verdict: ProverVerdict; handbacks: number; sessionId?: string }> {
    const prefix = labelPrefix;
    const usedBefore = this.handbacksUsed();
    const budget = Math.max(MAX_HANDBACKS - usedBefore, 0);
    const writer = { task, file: this.file, workDir: this.input.workDir, outDir: this.outDir, model: this.input.settings.writerModel, log: this.input.log };
    let run = await this.writerRun({ ...writer, prompt, label: `${prefix}-1` });
    for (let handback = 0; ; handback += 1) {
      const verdict = await prove(handback + 1, run);
      if (verdict.passed || handback >= budget || run.sessionId === undefined || (stop !== undefined && (await stop(verdict)))) {
        return { verdict, handbacks: handback, ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId }) };
      }
      run = await this.writerRun({
        ...writer,
        prompt: handbackPrompt({ task, file: this.file, attempt: usedBefore + handback + 1, reasons: verdict.reasons }),
        label: `${prefix}-${String(handback + 2)}`,
        resumeSessionId: run.sessionId,
      });
    }
  }

  /** Commits a proven task, or throws its changes away; returns the stage's journal data. */
  private async settle(task: WriterTask, verdict: ProverVerdict, message: string, extra: JsonObject = {}, diffName = `task-${task.toLowerCase()}.diff`): Promise<JsonObject> {
    if (!verdict.passed) {
      await discardChanges(this.input.workDir);
      return { ...extra, passed: false, reason: `task ${task} not proven: ${verdict.reasons.join('; ') || 'no reason given'}` };
    }
    writeFileSync(join(this.outDir, diffName), await diffAgainstHead(this.input.workDir));
    const commit = await commitAll(this.input.workDir, message);
    if (commit === undefined) return { ...extra, passed: false, reason: `task ${task} changed nothing` };
    this.say(`${this.file}: task ${task} proven and committed as ${commit.slice(0, 7)}`, 'file.committed', { task, commit });
    return { passed: true, commit, ...extra };
  }

  private async taskA(decision: StartFixDecision): Promise<JsonObject> {
    if (decision.allowed || decision.reason !== 'not_caught') throw new TypeError('task A needs mutants that are not caught');
    const { settings } = this.input;
    const prompt = taskAPrompt({
      file: this.file,
      packagePath: settings.packagePath,
      ranges: decision.ranges,
      mutants: decision.notCaught,
      testCommand: commandWithEnv(settings.testCommand, settings.env),
      maxTestLines: settings.maxTestLinesPerFile,
    });
    const { verdict, handbacks, sessionId } = await this.writerLoop('A', prompt, (attempt, run) =>
      this.deps.proveTaskA({ ...this.proverInput(`mutants-${String(attempt + 1)}`), ranges: decision.ranges, survivors: decision.notCaught, ...writerSummary(run) }),
    );
    const waiting = verdict.passed ? 0 : await this.fileForTheMorning(decision.notCaught, verdict.breakResult?.mutants, verdict.mutantReasons);
    const mutantsPath = verdict.breakResult?.summaryPath;
    if (verdict.passed && mutantsPath === undefined) {
      return { handbacks, passed: false, reason: 'task A passed without a Stryker run to check the gate against' };
    }
    const count = String(decision.notCaught.length);
    return this.settle('A', verdict, `test(${this.file}): catch ${count} surviving mutants`, {
      handbacks,
      ...(sessionId === undefined ? {} : { sessionIdA: sessionId }),
      ...(waiting > 0 ? { waiting } : {}),
      ...(mutantsPath === undefined ? {} : { mutantsPath }),
    });
  }

  /**
   * Task A could not kill these mutants: they may be equivalent, or out of the tests' reach. Each one Stryker still
   * shows alive goes to the morning approval inbox with the Prover agent's own reason for it (`reasons`, by the mutant's
   * place), never accepted by the crew itself. Returns how many wait for a person.
   */
  private async fileForTheMorning(
    survivors: readonly Mutant[],
    now: readonly Mutant[] | undefined,
    reasons: Readonly<Record<string, string>> = {},
    why = 'the new tests could not kill',
  ): Promise<number> {
    const inbox = this.input.approvals;
    if (inbox === undefined || now === undefined) return 0;
    const alive = survivors.filter((survivor) => now.some((mutant) => mutant.key === survivor.key && mutant.verdict === 'not_caught'));
    if (alive.length === 0) return 0;
    const questions = alive.map((mutant) => {
      const reason = reasons[`${mutant.file}:${String(mutant.start.line)}:${String(mutant.start.column)}`];
      return { key: mutant.key, description: describeMutant(mutant), repo: this.input.repo ?? 'practice', ...(reason === undefined ? {} : { why: reason }) };
    });
    const answers = await inbox.ask(questions);
    const queued = answers.filter((answer) => answer.status === 'queued');
    this.say(
      `${this.file}: ${String(queued.length)} mutant(s) ${why} went to the morning approval inbox, each with the Prover's reason (npm run approve); the crew never accepts them itself`,
      'approvals.queued',
      {
        keys: queued.map((answer) => answer.key),
        requests: queued.map((answer) => answer.requestId ?? ''),
        mutants: questions
          .filter((question) => queued.some((answer) => answer.key === question.key))
          .map((question) => ({ key: question.key, description: question.description, why: question.why ?? null })),
      },
    );
    return queued.length;
  }

  /**
   * Watch mode's hand-back of a failed gate on this file's open pull request: Writer B on the file's branch, proven by
   * Prover B, committed and pushed on top. Within the file's one budget of hand-backs; never a new file.
   */
  async watchHandback(request: WatchHandbackRequest): Promise<WatchHandbackResult> {
    const context = this.input.gate;
    if (context === undefined) throw new Error('a watch hand-back needs the Gatekeeper\u2019s GitHub and SonarQube context');
    if (this.handbacksUsed() >= MAX_HANDBACKS) return { status: 'no_handbacks', reason: `${this.file} used its ${String(MAX_HANDBACKS)} hand-backs` };
    // A pull request from an earlier run: tonight's fresh clone has its commits only once the branch is fetched.
    if (request.headSha !== undefined) await fetchBranch(this.input.workDir, fileBranch(this.fileId), context.gitEnv === undefined ? {} : { env: context.gitEnv });
    const commit = request.headSha ?? this.journal.lastCommit() ?? this.input.baseSha;
    await resetBranch(this.input.workDir, fileBranch(this.fileId), commit);
    const number = this.journal.finishedStages().filter((stage) => stage.startsWith('gate-handback-')).length + 1;
    try {
      const answer = await this.gateHandback(
        context,
        { attempt: number, prNumber: request.prNumber, reasons: request.reasons, ...(request.findings === undefined ? {} : { findings: request.findings }) },
        number,
      );
      if (!answer.passed || answer.commit === undefined) return { status: 'not_proven', reason: (answer.reasons ?? []).join('; ') || 'not proven' };
      await pushOnce({ workDir: this.input.workDir, branch: fileBranch(this.fileId), fileId: this.fileId, journal: context.journal, ...(context.gitEnv === undefined ? {} : { gitEnv: context.gitEnv }) }, answer.commit);
      this.input.log.say('gatekeeper', `pull request #${String(request.prNumber)}: hand-back ${String(number)} proven and pushed as ${answer.commit.slice(0, 7)}; watch mode reads its gate next`, {
        type: 'watch.handback_pushed',
        data: { fileId: this.fileId, prNumber: request.prNumber, commit: answer.commit },
      });
      return { status: 'pushed', commit: answer.commit };
    } catch (error) {
      if (error instanceof StopFile) return { status: 'not_proven', reason: error.message };
      throw error;
    }
  }

  /** The crew's own earlier tests that observe how the code is written and fail with the change in the work folder. */
  private async brokenCrewTests(): Promise<ImplementationTest[]> {
    const { settings } = this.input;
    if (this.deps.brokenCrewTests !== undefined) return this.deps.brokenCrewTests({ workDir: this.input.workDir, packagePath: settings.packagePath });
    const candidates = await crewImplementationTests(this.input.workDir, settings.packagePath, overridesOf(this.packageDir, this.file));
    const broken: ImplementationTest[] = [];
    for (const test of candidates) {
      const runs = await runTestsRepeatedly({
        cwd: this.packageDir,
        command: settings.testCommand,
        selection: { files: [test.file], namePattern: titlePattern(test.title) },
        times: 1,
        ...(settings.env === undefined ? {} : { env: minimalEnv(process.env, settings.env) }),
      });
      if (!runs.passed) broken.push(test);
    }
    return broken;
  }

  /**
   * Writer A replaces (or removes) the crew's own tests the fix fails, because they observe how the code is written.
   * Proven like task A (test files only, the tests pass, the whole suite passes, no new spy on a built-in), and those
   * tests must no longer spy. The mutants only they caught are filed in the approval inbox as possibly harmless.
   */
  private async replaceTests(gate: StartFixDecision, broken: readonly ImplementationTest[]): Promise<JsonObject> {
    const { settings } = this.input;
    const prompt = taskAReplacePrompt({
      file: this.file,
      packagePath: settings.packagePath,
      tests: broken,
      testCommand: commandWithEnv(settings.testCommand, settings.env),
      maxTestLines: settings.maxTestLinesPerFile,
    });
    const { verdict: proven, handbacks } = await this.writerLoop('A', prompt, async (attempt, run) => {
      const verdict = await this.deps.proveTaskA({ ...this.proverInput(`mutants-r-${String(attempt)}`), ranges: gate.ranges, survivors: [], ...writerSummary(run) });
      const still = (this.deps.brokenCrewTests === undefined ? await crewImplementationTests(this.input.workDir, settings.packagePath, overridesOf(this.packageDir, this.file)) : []).filter((test) =>
        broken.some((old) => old.file === test.file && old.name === test.name),
      );
      if (still.length === 0) return verdict;
      const reason = `the tests that observe how the code is written are still there: ${still.map((test) => `"${test.name}" (${test.file}) ${test.what}`).join('; ')}`;
      return { ...verdict, passed: false, checks: [...verdict.checks, { id: 'tests_observe_behaviour', outcome: 'failed', detail: reason }], reasons: [...verdict.reasons, reason] };
    }, undefined, 'r');
    const mutantsPath = proven.breakResult?.summaryPath;
    if (proven.passed && mutantsPath === undefined) return { handbacks, passed: false, reason: 'the replacement passed without a Stryker run to check the gate against' };
    const names = broken.map((test) => `"${test.title}"`).join(', ');
    const settled = await this.settle('A', proven, `test(${this.file}): replace ${String(broken.length)} test(s) that observed how the code is written (${names})`, { handbacks, ...(mutantsPath === undefined ? {} : { mutantsPath }) }, 'task-a-replace.diff');
    if (settled.passed === true) {
      // What only the replaced tests caught goes to a person, never decided by the crew.
      const now = proven.breakResult?.mutants ?? [];
      const uncaught = now.filter((mutant) => mutant.verdict === 'not_caught');
      const waiting = await this.fileForTheMorning(uncaught, now, proven.mutantReasons, 'that only the replaced tests caught (no input or output tells them apart)');
      return waiting > 0 ? { ...settled, waiting } : settled;
    }
    return settled;
  }

  private async startFixAfterReplace(before: StartFixDecision, mutantsPath: string): Promise<JsonObject> {
    const { decisionPath, decision } = await this.decide('after-replace', before.ranges, readMutants(mutantsPath));
    return { decisionPath, allowed: decision.allowed };
  }

  private async taskB(): Promise<JsonObject> {
    const { settings, item } = this.input;
    const prompt = taskBPrompt({
      file: this.file,
      packagePath: settings.packagePath,
      issues: item.issues,
      ...(settings.sonarProject === undefined ? {} : { sonarProject: settings.sonarProject }),
      testCommand: commandWithEnv(settings.testCommand, settings.env),
      maxLines: settings.maxLinesChangedPerFix,
    });
    const done = this.journal.finishedStages().includes('task-b') ? 'b2' : 'b';
    let broken: ImplementationTest[] = [];
    const { verdict, handbacks, sessionId } = await this.writerLoop(
      'B',
      prompt,
      (attempt) => this.deps.proveTaskB(this.proverInput(`mutants-${done}-${String(attempt)}`)),
      async (failed) => {
        // Only after the first fix: once the tests are replaced, a failing suite goes back to Writer B as usual.
        if (done !== 'b' || !failed.checks.some((check) => check.id === 'full_suite' && check.outcome === 'failed')) return false;
        broken = await this.brokenCrewTests();
        return broken.length > 0;
      },
      done,
    );
    const breakPath = verdict.breakResult?.summaryPath;
    const extra: JsonObject = { handbacks, ...(sessionId === undefined ? {} : { sessionId }), ...(breakPath === undefined ? {} : { breakPath }) };
    if (!verdict.passed && broken.length > 0) {
      for (const test of broken) {
        this.say(
          `${this.file}: the fix fails "${test.name}" (${test.file}), a test the crew added earlier that ${test.what}: it observes how the code is written, not what it does; Writer A replaces it`,
          'file.implementation_test',
          { testFile: test.file, test: test.name, what: test.what },
        );
      }
      const settled = await this.settle('B', verdict, '', extra);
      return { ...settled, brokenTests: broken.map((test) => ({ ...test })) };
    }
    if (!verdict.passed) return this.settle('B', verdict, '', extra);
    // The pull request claims only what the fix changed: each issue is checked against the diff before the commit.
    const repoPath = posix.join(settings.packagePath, this.file);
    const claims = checkClaims(item.issues, await gitDiffText(this.input.workDir, repoPath));
    for (const { issue, reason } of claims.notFixed) {
      this.say(`${this.file}: ${issue.key} (${issue.rule}) is not fixed: ${reason}; the pull request lists it under "Not fixed" and does not count it`, 'file.issue_not_fixed', { key: issue.key, rule: issue.rule, reason });
    }
    const notFixed = claims.notFixed.map(({ issue, reason }) => ({ key: issue.key, reason }));
    if (claims.fixed.length === 0) {
      await discardChanges(this.input.workDir);
      return { ...extra, passed: false, notFixed, reason: `task B not proven: the fix changed none of the issues' lines (${claims.notFixed.map(({ issue, reason }) => `${issue.key}: ${reason}`).join('; ')})` };
    }
    const keys = claims.fixed.map((issue) => issue.key).join(', ');
    return this.settle('B', verdict, `fix(${this.file}): SonarQube issues ${keys}`, { ...extra, fixed: claims.fixed.map((issue) => issue.key), notFixed });
  }
}

export interface WatchHandbackResult {
  readonly status: 'pushed' | 'not_proven' | 'no_handbacks';
  readonly commit?: string;
  readonly reason?: string;
}

export interface WatchHandbackRequest {
  readonly prNumber: number;
  readonly reasons: readonly string[];
  /** The findings split by Writer: surviving mutants to Writer A, the rest to Writer B. Absent: all to Writer B. */
  readonly findings?: GateFindings;
  /** The pull request's head on GitHub, for one opened by an earlier run: fetched and built on. */
  readonly headSha?: string;
}

/** Watch mode's hand-back of a failed gate (see FileRun.watchHandback). Never throws: an error is `not_proven`. */
export async function watchHandback(input: FileJobInput, request: WatchHandbackRequest): Promise<WatchHandbackResult> {
  try {
    return await new FileRun(input).watchHandback(request);
  } catch (error) {
    return { status: 'not_proven', reason: `unexpected error: ${errorText(error)}` };
  }
}

/** Runs the pipeline for one file. Never throws: an exception becomes `{ status: 'gave_up', reason }`. */
export async function fileJob(input: FileJobInput): Promise<FileJobResult> {
  try {
    return await new FileRun(input).run();
  } catch (error) {
    const outcome = result(input.item.fileId, 'gave_up', `unexpected error: ${errorText(error)}`);
    try {
      input.log.say('night', `${input.item.file}: gave_up: ${outcome.reason ?? ''}`, {
        type: 'file.finished',
        data: { fileId: input.item.fileId, file: input.item.file, status: 'gave_up', error: true },
      });
    } catch {
      // Even the log failed; the result still says why.
    }
    return outcome;
  }
}
