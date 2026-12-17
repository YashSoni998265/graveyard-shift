// One night as an Omega workflow (docs/plan.md §3, docs/design.md "How it must use Omega"):
//
//   preflight → scout → mapStep("files", fileJob, { maxConcurrency: 1 }) → watch → report
//
// Every start of the process, before the workflow: the single-instance lock, the reaper for leftovers tagged
// `_OMEGA_SBX_REAP_ID`, and the thread id from state/current-night.json. Then `app.runWorkflow(night, input,
// { threadId, checkpointer })` with a SqliteWorkflowRunStore: a restart after a crash resumes the stopped run, Omega
// skips the steps and files that finished, and the file journal skips the stages inside the file in flight.
// After a resume night.log says `picked up again: …` and, at the end, `finished steps redone: N`.
//
// Step outputs hold only paths, ids and counts (design rule 3); the details live on disk. Until the real Scout,
// Gatekeeper, watch mode and Reporter exist (docs/plan.md §5 steps 8-11), only `--practice` runs: the Scout reads
// practice/issues.json, there is no pull request, and watch and report write one line each.
import { join, resolve } from 'node:path';
import {
  SqliteWorkflowRunStore,
  type WorkflowThreadStateSnapshot,
  createOmega,
  createWorkflowCheckpointer,
  defineWorkflow,
  inputStep,
  mapStep,
  outputStep,
  tool,
  toolStep,
} from '@future-agi/omega-core';
import type { OmegaWorkflow, JsonObject as StepOutput } from '@future-agi/omega-core';
import { ConfigError, DEFAULT_CONFIG_PATH, type GraveyardConfig, loadConfig } from './config.ts';
import { type JsonObject, NightLog, readEvents } from './log.ts';
import { type StageJournal, RedoCounter, journalDir, openStepJournal } from './state/file-journal.ts';
import { LOCK_FILE, LockBusyError, acquireLock } from './state/lock.ts';
import { type Reaped, reapLeftovers } from './state/reaper.ts';
import { CURRENT_NIGHT_FILE, type CurrentNight, clearCurrentNight, openNight } from './state/thread.ts';
import { defaultWorkRoot, prepareWorkFolder } from './state/workdir.ts';
import { type NightWindow, type StageCheck, checkStage, describeNightEnd, nightWindow } from './workflow/clock.ts';
import { NO_PAUSE, type Pause, drillPause } from './workflow/drill.ts';
import { type FileJobDeps, type FileJobResult, type FileJobSettings, fileJob } from './workflow/file-job.ts';
import { readPlan, scoutPractice } from './workflow/practice-scout.ts';
import { type CommandRunner, PreflightError, tirionChecks } from './workflow/preflight.ts';

/** The process's exit codes; `npm run shift` restarts the night only after a crash (any other code or a signal). */
export const EXIT = {
  ok: 0,
  /** Bad flags or settings. */
  usage: 2,
  /** A preflight check failed: the night stopped before any model call. */
  preflight: 3,
  /** Another night holds the lock. */
  locked: 4,
  /** The workflow failed (not a crash): restarting would start the night over. */
  failed: 5,
} as const;

/** Exit codes after which the supervisor does not restart the night. */
export const FINAL_EXIT_CODES: readonly number[] = Object.values(EXIT);

export const REPO_ROOT = resolve(import.meta.dirname, '..');
export const RUN_STORE_FILE = 'runs.sqlite';
/** Practice mode's settings for practice/ (its own package, Vitest runner and test command). */
export const PRACTICE_TEST_COMMAND = 'npx vitest run';
const STRYKER_TIMEOUT_MS = 10 * 60_000;

/** What the night calls outside itself; tests replace them with fakes. */
export interface NightDeps extends FileJobDeps {
  /** Runs preflight's Tirion commands. */
  readonly runCommand: CommandRunner;
  /** Kills leftovers of an earlier night. */
  readonly reap: () => Promise<Reaped[]>;
  /** The drill's sleep. */
  readonly sleep: (ms: number) => Promise<void>;
}

export interface NightOptions {
  readonly practice: boolean;
  readonly drill?: boolean;
  readonly drillSeconds?: number;
  readonly configPath?: string;
  /** state/; practice mode uses state/practice inside it. */
  readonly stateRoot?: string;
  readonly runsRoot?: string;
  /** ~/.graveyard/work by default; must be outside $TMPDIR. */
  readonly workRoot?: string;
  readonly practiceDir?: string;
  /** The temp folders a work folder must stay out of; tests pass their own. */
  readonly tempRoots?: readonly string[];
  readonly tirionCommand?: string;
  readonly now?: () => Date;
  /** Gets each night.log line and the drill's countdown. */
  readonly echo?: (line: string) => void;
  readonly deps?: Partial<NightDeps>;
}

export interface NightOutcome {
  readonly exitCode: number;
  readonly message: string;
  readonly threadId?: string;
  readonly runId?: string;
  readonly resumed?: boolean;
  readonly redone?: number;
}

/** Everything the steps share. Built anew by every process; the graph itself never depends on it. */
interface NightContext {
  readonly config: GraveyardConfig;
  readonly practice: boolean;
  readonly settings: FileJobSettings;
  readonly log: NightLog;
  readonly runDir: string;
  readonly journalDir: string;
  readonly steps: StageJournal;
  readonly redo: RedoCounter;
  readonly workDir: string;
  readonly practiceDir: string;
  readonly tempRoots?: readonly string[];
  readonly window: NightWindow;
  readonly night: CurrentNight;
  readonly now: () => Date;
  readonly pause: Pause;
  readonly deps: Partial<NightDeps>;
  readonly tirionCommand?: string;
  /** What finished and was saved last in this process; the drill pauses for it when the next step starts. */
  lastSaved: string | undefined;
  preflightError?: PreflightError;
}

/** The settings practice mode runs practice/ with: graveyard.yml's caps and models, practice/'s own commands. */
export function practiceSettings(config: GraveyardConfig): FileJobSettings {
  return {
    packagePath: '.',
    testCommand: PRACTICE_TEST_COMMAND,
    testRunner: 'vitest',
    allowedPaths: config.allowed_paths,
    maxLinesChangedPerFix: config.max_lines_changed_per_fix,
    maxTestLinesPerFile: config.max_test_lines_per_file,
    writerModel: config.models.writer,
    strykerTimeoutMs: STRYKER_TIMEOUT_MS,
  };
}

/** Dollars the Writer's runs reported since the night started (Omega meters only its own model calls). */
export function spentSince(eventsPath: string, since: string): number {
  let micros = 0;
  for (const event of readEvents(eventsPath)) {
    if (event.type !== 'writer.finished' || event.at < since) continue;
    const cost = event.data?.costUsdMicros;
    if (typeof cost === 'number') micros += cost;
  }
  return micros / 1_000_000;
}

async function pauseForLastSaved(ctx: NightContext): Promise<void> {
  const saved = ctx.lastSaved;
  ctx.lastSaved = undefined;
  if (saved !== undefined) await ctx.pause(saved);
}

function stringArg(args: Readonly<Record<string, unknown>>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value === '') throw new TypeError(`the step needs a "${key}" text argument`);
  return value;
}

async function preflightStep(ctx: NightContext): Promise<StepOutput> {
  ctx.steps.begin('preflight');
  const workDir = ctx.workDir;
  const baseSha = await prepareWorkFolder({
    sourceDir: ctx.practiceDir,
    workDir,
    ...(ctx.tempRoots === undefined ? {} : { tempRoots: ctx.tempRoots }),
  });
  ctx.log.say('night', `work folder ${workDir}: a fresh copy of practice/, base ${baseSha.slice(0, 7)}`, {
    type: 'preflight.work_folder',
    data: { workDir, baseSha },
  });
  const checks = await tirionChecks({
    cwd: workDir,
    ...(ctx.tirionCommand === undefined ? {} : { command: ctx.tirionCommand }),
    ...(ctx.deps.runCommand === undefined ? {} : { run: ctx.deps.runCommand }),
  });
  for (const check of checks) {
    ctx.log.say('night', `preflight: ${check.ok ? 'ok' : 'FAILED'} — ${check.name} (${check.detail})`, {
      type: 'preflight.check',
      data: { ...check },
    });
  }
  if (checks.some((check) => !check.ok)) {
    ctx.preflightError = new PreflightError(checks);
    ctx.log.say('night', `the night stops before any model call: ${ctx.preflightError.message}`, { type: 'preflight.failed' });
    throw ctx.preflightError;
  }
  ctx.steps.finish('preflight', { workDir, baseSha });
  ctx.lastSaved = 'preflight';
  return { runDir: ctx.runDir, workDir, baseSha };
}

async function scoutStep(ctx: NightContext, args: Readonly<Record<string, unknown>>): Promise<StepOutput> {
  await pauseForLastSaved(ctx);
  ctx.steps.begin('scout');
  const workDir = stringArg(args, 'workDir');
  const baseSha = stringArg(args, 'baseSha');
  const { planPath, plan } = scoutPractice({
    workDir,
    runDir: ctx.runDir,
    allowedPaths: ctx.settings.allowedPaths,
    maxFiles: ctx.config.max_prs_per_night,
    log: ctx.log,
  });
  ctx.steps.finish('scout', { planPath, files: plan.files.length });
  ctx.lastSaved = 'scout';
  return { planPath, files: plan.files.map((item) => ({ fileId: item.fileId, planPath, workDir, baseSha })) };
}

function stageCheck(ctx: NightContext): StageCheck {
  return checkStage({
    window: ctx.window,
    budgetUsd: ctx.config.budget_usd,
    now: ctx.now(),
    spentUsd: spentSince(ctx.log.eventsPath, ctx.night.startedAt),
  });
}

async function fileStep(ctx: NightContext, args: Readonly<Record<string, unknown>>): Promise<FileJobResult> {
  const fileId = typeof args.fileId === 'string' ? args.fileId : '(unknown)';
  try {
    await pauseForLastSaved(ctx);
    ctx.steps.begin(`file:${fileId}`);
    const plan = readPlan(stringArg(args, 'planPath'));
    const item = plan.files.find((candidate) => candidate.fileId === fileId);
    if (item === undefined) throw new Error(`${fileId} is not in the plan`);
    const outcome = await fileJob({
      item,
      workDir: stringArg(args, 'workDir'),
      baseSha: stringArg(args, 'baseSha'),
      runDir: ctx.runDir,
      journalDir: ctx.journalDir,
      settings: ctx.settings,
      log: ctx.log,
      practice: ctx.practice,
      redo: ctx.redo,
      pause: ctx.pause,
      checkStage: () => stageCheck(ctx),
      now: ctx.now,
      deps: ctx.deps,
    });
    ctx.steps.finish(`file:${fileId}`, outcome);
    ctx.lastSaved = `file ${item.file}`;
    return outcome;
  } catch (error) {
    // fileJob never throws; this catches the plan lookup and the drill, so the item still cannot fail the night.
    return { fileId, status: 'gave_up', reason: `unexpected error: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function watchStep(ctx: NightContext): Promise<StepOutput> {
  await pauseForLastSaved(ctx);
  ctx.steps.begin('watch');
  ctx.log.say(
    'watch',
    ctx.practice
      ? 'practice mode: no pull requests to watch (watch mode comes in docs/plan.md §5 step 10)'
      : 'watch mode is not built yet (docs/plan.md §5 step 10)',
    { type: 'watch.skipped' },
  );
  ctx.steps.finish('watch', { checks: 0 });
  ctx.lastSaved = 'watch';
  return { checks: 0 };
}

function countStatuses(files: readonly FileJobResult[]): Record<FileJobResult['status'], number> {
  const counts = { fixed: 0, refused: 0, gave_up: 0, stopped: 0 };
  for (const file of files) counts[file.status] += 1;
  return counts;
}

async function reportStep(ctx: NightContext, args: Readonly<Record<string, unknown>>): Promise<StepOutput> {
  await pauseForLastSaved(ctx);
  ctx.steps.begin('report');
  const files = Array.isArray(args.files) ? (args.files as FileJobResult[]) : [];
  const counts = countStatuses(files);
  ctx.log.say(
    'reporter',
    `${String(files.length)} files: ${String(counts.fixed)} fixed, ${String(counts.refused)} refused, ` +
      `${String(counts.gave_up)} gave up, ${String(counts.stopped)} stopped (the morning report comes in docs/plan.md §5 step 11)`,
    { type: 'report.summary', data: { files: files.length, ...counts } },
  );
  const output = { files: files.length, ...counts };
  ctx.steps.finish('report', output);
  return output;
}

const FILE_ITEM_SCHEMA = { fileId: 'string', planPath: 'string', workDir: 'string', baseSha: 'string' } as const;

/**
 * The night's workflow. Its graph (step ids, tool names, schemas) never depends on `ctx`, so a restart builds the
 * same graph and Omega resumes the stopped run; a changed graph is refused.
 */
function nightWorkflow(ctx: NightContext): OmegaWorkflow {
  const preflight = tool({
    name: 'preflight',
    description: 'Prepares the work folder and checks Tirion and its SonarQube tools before any model call.',
    inputSchema: {},
    execute: () => preflightStep(ctx),
  });
  const scout = tool({
    name: 'scout',
    description: "Picks tonight's files and saves the plan; returns only ids.",
    inputSchema: { workDir: 'string', baseSha: 'string' },
    execute: (args: JsonObject) => scoutStep(ctx, args),
  });
  const job = tool({
    name: 'file_job',
    description: 'Runs the whole pipeline for one file. Never fails: returns gave_up instead.',
    inputSchema: FILE_ITEM_SCHEMA,
    execute: (args: JsonObject) => fileStep(ctx, args),
  });
  const watch = tool({
    name: 'watch',
    description: "Watches the night's pull requests until the night ends, with no model calls.",
    inputSchema: {},
    execute: () => watchStep(ctx),
  });
  const report = tool({
    name: 'report',
    description: 'Writes the morning report from the files the night did.',
    inputSchema: { files: { type: 'array' } },
    execute: (args: JsonObject) => reportStep(ctx, args),
  });
  const item = defineWorkflow({
    id: 'file-job',
    name: 'File job',
    steps: [
      inputStep(),
      toolStep('job', job, {
        arguments: { fileId: '{{input.fileId}}', planPath: '{{input.planPath}}', workDir: '{{input.workDir}}', baseSha: '{{input.baseSha}}' },
      }),
      outputStep('final', { inputFrom: 'nodes.job.content' }),
    ],
  });
  return defineWorkflow({
    id: 'night',
    name: 'Night',
    steps: [
      inputStep(),
      toolStep('preflight', preflight, { arguments: {} }),
      toolStep('scout', scout, {
        arguments: { workDir: '{{nodes.preflight.content.workDir}}', baseSha: '{{nodes.preflight.content.baseSha}}' },
      }),
      mapStep('files', item, { inputFrom: 'nodes.scout.content.files', maxConcurrency: 1 }),
      toolStep('watch', watch, { arguments: {} }),
      toolStep('report', report, { arguments: { files: '{{nodes.files}}' } }),
      outputStep('final', { inputFrom: 'nodes.report.content' }),
    ],
  });
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** One line on where a stopped run is: the steps done, the files done, what runs next. */
export function describeStoppedRun(snapshot: WorkflowThreadStateSnapshot): string {
  const nodes = Object.keys(asRecord(snapshot.state.nodes)).filter((id) => id !== 'input');
  const files = asRecord(asRecord(snapshot.state.inFlightChildRuns).files);
  const childRuns = Array.isArray(files.childRuns) ? (files.childRuns as { status?: unknown }[]) : [];
  const filesDone = childRuns.filter((child) => child.status === 'succeeded').length;
  const parts = [
    `run ${snapshot.runId}`,
    `steps done: ${nodes.length === 0 ? 'none' : nodes.join(', ')}`,
    ...(childRuns.length === 0 ? [] : [`files done: ${String(filesDone)}`]),
    `next: ${snapshot.nextNodeIds.join(', ') || 'nothing'}`,
  ];
  return parts.join('; ');
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function defaultSleep(ms: number): Promise<void> {
  await new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms));
}

/** Runs (or resumes) tonight's shift. Never throws for an expected stop: the outcome's exit code says. */
export async function runNight(options: NightOptions): Promise<NightOutcome> {
  let config: GraveyardConfig;
  try {
    config = loadConfig(options.configPath ?? join(REPO_ROOT, DEFAULT_CONFIG_PATH));
  } catch (error) {
    if (error instanceof ConfigError) return { exitCode: EXIT.usage, message: error.message };
    throw error;
  }
  if (!options.practice) {
    return {
      exitCode: EXIT.usage,
      message:
        'only `--practice` runs for now: the real Scout, Gatekeeper, watch mode and Reporter come in docs/plan.md §5 steps 8-11',
    };
  }
  const stateDir = join(options.stateRoot ?? join(REPO_ROOT, 'state'), 'practice');
  let lock;
  try {
    lock = acquireLock(join(stateDir, LOCK_FILE));
  } catch (error) {
    if (error instanceof LockBusyError) return { exitCode: EXIT.locked, message: error.message };
    throw error;
  }
  try {
    return await runLocked(options, config, stateDir, lock.tookOverFrom?.pid);
  } finally {
    lock.release();
  }
}

async function runLocked(options: NightOptions, config: GraveyardConfig, stateDir: string, staleLockPid: number | undefined): Promise<NightOutcome> {
  const now = options.now ?? (() => new Date());
  const deps = options.deps ?? {};
  const { night, existing } = openNight(join(stateDir, CURRENT_NIGHT_FILE), { mode: 'practice', now: now() });
  const start = new Date(night.startedAt);
  const runsRoot = options.runsRoot ?? join(REPO_ROOT, 'runs');
  // Practice nights all log to runs/practice; real nights will use nightRunDir(runsRoot, start).
  const runDir = join(runsRoot, 'practice');
  const log = new NightLog({ dir: runDir, now, ...(options.echo === undefined ? {} : { echo: options.echo }) });

  if (staleLockPid !== undefined) {
    log.say('night', `took over the lock of pid ${String(staleLockPid)}, which is gone`, { type: 'lock.taken_over', data: { pid: staleLockPid } });
  }
  const reaped = await (deps.reap ?? (() => reapLeftovers()))();
  if (reaped.length > 0) {
    log.say('night', `killed ${String(reaped.length)} leftover processes: ${reaped.map((item) => `${String(item.pid)} (${item.command})`).join(', ')}`, {
      type: 'reaper.killed',
      data: { processes: reaped.map((item) => ({ pid: item.pid, command: item.command })) },
    });
  }

  const window = nightWindow(start, config);
  const redo = new RedoCounter();
  const dir = journalDir(stateDir, night.threadId);
  const echo = options.echo;
  const ctx: NightContext = {
    config,
    practice: options.practice,
    settings: practiceSettings(config),
    log,
    runDir,
    journalDir: dir,
    steps: openStepJournal(dir, { redo, now }),
    redo,
    workDir: join(options.workRoot ?? defaultWorkRoot(), 'practice'),
    practiceDir: options.practiceDir ?? join(REPO_ROOT, 'practice'),
    ...(options.tempRoots === undefined ? {} : { tempRoots: options.tempRoots }),
    window,
    night,
    now,
    pause:
      options.drill === true
        ? drillPause({
            log,
            seconds: options.drillSeconds ?? 30,
            sleep: deps.sleep ?? defaultSleep,
            ...(echo === undefined ? {} : { write: (text: string) => { echo(text.trimEnd()); } }),
          })
        : NO_PAUSE,
    deps,
    lastSaved: undefined,
    ...(options.tirionCommand === undefined ? {} : { tirionCommand: options.tirionCommand }),
  };

  const store = await SqliteWorkflowRunStore.open(join(stateDir, RUN_STORE_FILE));
  try {
    const checkpointer = createWorkflowCheckpointer({ store });
    const app = createOmega();
    const snapshot = await app.getWorkflowState(night.threadId, { checkpointer });
    const resumed = snapshot?.status === 'running' || snapshot?.status === 'waiting';
    if (resumed) {
      log.say('night', `picked up again: thread ${night.threadId}; ${describeStoppedRun(snapshot)}`, {
        type: 'night.picked_up',
        data: { threadId: night.threadId, runId: snapshot.runId, next: [...snapshot.nextNodeIds] },
      });
    } else if (existing) {
      log.say('night', `starting thread ${night.threadId} again: it has no run to resume${snapshot === undefined ? '' : ` (its last run ${snapshot.status})`}`, {
        type: 'night.restarted',
        data: { threadId: night.threadId },
      });
    } else {
      log.say('night', `night started (practice mode: GitHub and SonarQube projects skipped); thread ${night.threadId}; ${describeNightEnd(window)}`, {
        type: 'night.started',
        data: { threadId: night.threadId, end: window.end.toISOString() },
      });
    }
    if (options.drill === true) {
      log.say('night', `drill: pausing ${String(options.drillSeconds ?? 30)} s after each saved step`, { type: 'drill.on' });
    }

    const run = await app.runWorkflow(nightWorkflow(ctx), { mode: night.mode, startedAt: night.startedAt }, { threadId: night.threadId, checkpointer });

    if (resumed) {
      const stages = ctx.redo.stages;
      log.say('night', `finished steps redone: ${String(stages.length)}${stages.length === 0 ? '' : ` (${stages.join(', ')})`}`, {
        type: 'night.redone',
        data: { count: stages.length, stages: [...stages] },
      });
    }
    const base = { threadId: night.threadId, runId: run.id, resumed, redone: ctx.redo.count };
    if (run.status === 'succeeded') {
      clearCurrentNight(join(stateDir, CURRENT_NIGHT_FILE));
      log.say('night', `night finished: run ${run.id} succeeded`, { type: 'night.finished', data: { runId: run.id } });
      return { ...base, exitCode: EXIT.ok, message: `night finished: run ${run.id}` };
    }
    if (ctx.preflightError !== undefined) {
      return { ...base, exitCode: EXIT.preflight, message: ctx.preflightError.message };
    }
    const why = typeof run.output === 'string' ? run.output : run.status;
    log.say('night', `night failed: run ${run.id} ${run.status}: ${why}`, { type: 'night.failed', data: { runId: run.id, status: run.status } });
    return { ...base, exitCode: EXIT.failed, message: `run ${run.id} ${run.status}: ${why}` };
  } catch (error) {
    log.say('night', `night crashed: ${errorText(error)}`, { type: 'night.crashed' });
    throw error;
  } finally {
    store.close();
  }
}
