// fileJob: one mapStep item, the whole pipeline for one file (docs/plan.md §3). It never throws: a failing item
// would stop every later file and fail the night (docs/omega-notes.md), so any exception becomes
// `{ status: 'gave_up', reason }`.
//
//   1. Break #1 on the issues' ranges, and the start-fix decision (widening empty ranges, decision 1).
//   2. Task A when mutants survive: Writer A → Prover A, at most 2 hand-backs; a proven run is committed.
//   3. The start-fix gate again on the re-broken ranges (code, not a prompt).
//   4. Task B: Writer B → Prover B, at most 2 hand-backs; a proven fix is committed.
//   5. The Gatekeeper (step 9). Practice mode has no pull request, no push and no gate, and says so.
//
// Each stage is journaled (decision 3) and saves its details under runs/<date>/files/<fileId>/; the item's return
// value holds only the status. A resume resets the file's branch to its last journaled commit (decision 20) and
// skips the stages that finished.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type StartFixDecision, checkStartFix } from '../guards/start-fix.ts';
import type { JsonObject, NightLog } from '../log.ts';
import { type BreakFileOptions, type BreakResult, breakFile } from '../roles/breaker.ts';
import { type ProveTaskAInput, type ProveTaskBInput, type ProverInput, type ProverVerdict, proveTaskA, proveTaskB } from '../roles/prover.ts';
import {
  MAX_HANDBACKS,
  type WriterRun,
  type WriterRunOptions,
  type WriterTask,
  handbackPrompt,
  runWriter,
  taskAPrompt,
  taskBPrompt,
} from '../roles/writer.ts';
import { type RedoCounter, type StageJournal, openFileJournal } from '../state/file-journal.ts';
import { fileBranch } from '../state/workdir.ts';
import { commitAll, diffAgainstHead, discardChanges, resetBranch } from '../tools/git.ts';
import { type SonarIssue, rangesForIssues } from '../tools/issues.ts';
import type { LineRange } from '../tools/source.ts';
import type { Mutant, TestRunner } from '../tools/stryker.ts';
import { commandWithEnv } from '../tools/tests.ts';
import { type Pause, NO_PAUSE } from './drill.ts';
import type { StageCheck } from './clock.ts';

/** fixed: proven and committed (a pull request outside practice mode, step 9); refused: nothing to prove;
 * gave_up: the tests or the fix could not be proven, or something broke; stopped: the clock or the budget ran out. */
export type FileJobStatus = 'fixed' | 'refused' | 'gave_up' | 'stopped';

/** What a file item returns: small, because every checkpoint copies it (design rule 3). */
export type FileJobResult = {
  readonly fileId: string;
  readonly status: FileJobStatus;
  readonly reason?: string;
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
  readonly env?: Readonly<Record<string, string>>;
}

/** The crew a file job calls; tests replace them with fakes. */
export interface FileJobDeps {
  readonly breakFile: (options: BreakFileOptions) => Promise<BreakResult>;
  readonly runWriter: (options: WriterRunOptions) => Promise<WriterRun>;
  readonly proveTaskA: (input: ProveTaskAInput) => Promise<ProverVerdict>;
  readonly proveTaskB: (input: ProveTaskBInput) => Promise<ProverVerdict>;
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
  readonly redo?: RedoCounter;
  /** The drill's pause after each saved stage. */
  readonly pause?: Pause;
  /** The clock and budget check before each stage. */
  readonly checkStage?: () => StageCheck;
  readonly now?: () => Date;
  readonly deps?: Partial<FileJobDeps>;
}

const MAX_REASON_CHARS = 300;

/** Ends the file early when the clock or the budget says stop. */
class StopFile extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StopFile';
  }
}

function shortReason(text: string): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > MAX_REASON_CHARS ? `${line.slice(0, MAX_REASON_CHARS - 1)}…` : line;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function result(fileId: string, status: FileJobStatus, reason?: string): FileJobResult {
  return reason === undefined ? { fileId, status } : { fileId, status, reason: shortReason(reason) };
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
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
    this.deps = { breakFile, runWriter, proveTaskA, proveTaskB, ...input.deps };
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

  private finish(outcome: FileJobResult): FileJobResult {
    this.journal.begin('result');
    this.journal.finish('result', outcome);
    const reason = outcome.reason === undefined ? '' : `: ${outcome.reason}`;
    this.say(`${this.file}: ${outcome.status}${reason}`, 'file.finished', { status: outcome.status });
    return outcome;
  }

  /** Runs a journaled stage, or returns what it recorded when it had finished. */
  private async stage(name: string, work: () => Promise<JsonObject>): Promise<JsonObject> {
    const saved = this.journal.finished(name);
    if (saved !== undefined) return saved;
    const check = this.input.checkStage?.() ?? { ok: true };
    if (!check.ok) throw new StopFile(check.message);
    if (this.journal.begin(name).interrupted) {
      this.say(`redoing ${this.file} ${name}: a crash cut it off before it finished`, 'file.stage_redone', { stage: name });
    }
    const data = await work();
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
    if (!decision.allowed) {
      const taskA = await this.stage('task-a', () => this.taskA(decision));
      if (taskA.passed !== true) return result(this.fileId, 'gave_up', text(taskA, 'reason') ?? 'task A failed');
      const checked = await this.stage('start-fix', () => this.startFix(decision, recordedPath(taskA, 'mutantsPath')));
      gate = readDecision(recordedPath(checked, 'decisionPath'));
    }
    if (!gate.allowed) return result(this.fileId, 'gave_up', gate.message);

    const taskB = await this.stage('task-b', () => this.taskB());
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
    throw new Error('the Gatekeeper is not built yet (docs/plan.md §5 step 9)');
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
    const decision = await checkStartFix({
      file: this.file,
      source: readFileSync(join(this.packageDir, this.file), 'utf8'),
      ranges,
      mutants,
      rebreak: async (wide) => (await this.deps.breakFile({ ...this.breakOptions(), ranges: wide, label: `${label}-widened` })).mutants,
    });
    this.say(decision.message, 'startfix.decision', { allowed: decision.allowed });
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
    };
  }

  /** Writer → Prover with at most MAX_HANDBACKS hand-backs on the same Tirion session. */
  private async writerLoop(task: WriterTask, prompt: string, prove: (attempt: number) => Promise<ProverVerdict>): Promise<ProverVerdict> {
    const prefix = task.toLowerCase();
    const writer = { task, file: this.file, workDir: this.input.workDir, outDir: this.outDir, model: this.input.settings.writerModel, log: this.input.log };
    let run = await this.deps.runWriter({ ...writer, prompt, label: `${prefix}-1` });
    for (let handback = 0; ; handback += 1) {
      const verdict = await prove(handback + 1);
      if (verdict.passed || handback === MAX_HANDBACKS || run.sessionId === undefined) return verdict;
      run = await this.deps.runWriter({
        ...writer,
        prompt: handbackPrompt({ task, file: this.file, attempt: handback + 1, reasons: verdict.reasons }),
        label: `${prefix}-${String(handback + 2)}`,
        resumeSessionId: run.sessionId,
      });
    }
  }

  /** Commits a proven task, or throws its changes away; returns the stage's journal data. */
  private async settle(task: WriterTask, verdict: ProverVerdict, message: string, extra: JsonObject = {}): Promise<JsonObject> {
    if (!verdict.passed) {
      await discardChanges(this.input.workDir);
      return { passed: false, reason: `task ${task} not proven: ${verdict.reasons.join('; ') || 'no reason given'}` };
    }
    writeFileSync(join(this.outDir, `task-${task.toLowerCase()}.diff`), await diffAgainstHead(this.input.workDir));
    const commit = await commitAll(this.input.workDir, message);
    if (commit === undefined) return { passed: false, reason: `task ${task} changed nothing` };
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
    const verdict = await this.writerLoop('A', prompt, (attempt) =>
      this.deps.proveTaskA({ ...this.proverInput(`mutants-${String(attempt + 1)}`), ranges: decision.ranges, survivors: decision.notCaught }),
    );
    const mutantsPath = verdict.breakResult?.summaryPath;
    if (verdict.passed && mutantsPath === undefined) {
      return { passed: false, reason: 'task A passed without a Stryker run to check the gate against' };
    }
    const count = String(decision.notCaught.length);
    return this.settle('A', verdict, `test(${this.file}): catch ${count} surviving mutants`, mutantsPath === undefined ? {} : { mutantsPath });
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
    const verdict = await this.writerLoop('B', prompt, (attempt) => this.deps.proveTaskB(this.proverInput(`mutants-b-${String(attempt)}`)));
    const keys = item.issues.map((issue) => issue.key).join(', ');
    return this.settle('B', verdict, `fix(${this.file}): SonarQube issues ${keys}`);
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
