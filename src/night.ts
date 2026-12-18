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
// Step outputs hold only paths, ids and counts (design rule 3); the details live on disk. Three kinds of night:
//   - `--practice`: the Scout reads practice/issues.json, there is no pull request, and watch and report write one
//     line each;
//   - `--dry-run`: preflight clones each target (one per --config, decision 21) into the work folder, the real Scout
//     reads SonarQube and gh and writes the plan, and no file job runs;
//   - a real night: preflight also checks gh's login, installs each target's dependencies and Stryker, and runs
//     Tirion's checks; each file runs Break #1 → task A → start-fix → task B → Prover → Gatekeeper, whose outside
//     actions go through the night's intent journal (state/nights/<threadId>/intents.sqlite).
// `--only <path>` limits any night to one file. Watch mode and the Reporter come in docs/plan.md §5 steps 10-11.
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
import { Secrets } from './env.ts';
import { type JsonObject, NightLog, nightRunDir, readEvents } from './log.ts';
import type { GitHubPort, SonarPort } from './roles/gatekeeper.ts';
import { type ScoutPlanFile, type ScoutSources, type ScoutTarget, omegaReasonWriter, scout } from './roles/scout.ts';
import { INTENT_JOURNAL_FILE, IntentJournal } from './state/journal.ts';
import { type StageJournal, RedoCounter, journalDir, openStepJournal } from './state/file-journal.ts';
import { LOCK_FILE, LockBusyError, acquireLock } from './state/lock.ts';
import { type Reaped, reapLeftovers } from './state/reaper.ts';
import { CURRENT_NIGHT_FILE, type CurrentNight, type NightMode, clearCurrentNight, openNight } from './state/thread.ts';
import { type CloneOptions, cloneUrl, cloneWorkFolder, defaultWorkRoot, prepareWorkFolder } from './state/workdir.ts';
import { GitHubRepo, openPullRequests, repoSlug } from './tools/github.ts';
import { minimalEnv, runProcess, splitCommand } from './tools/process.ts';
import { SonarQubeClient } from './tools/sonarqube.ts';
import { type TestRunner, ensureStryker } from './tools/stryker.ts';
import { type NightWindow, type StageCheck, checkStage, describeNightEnd, nightWindow } from './workflow/clock.ts';
import { NO_PAUSE, type Pause, drillPause } from './workflow/drill.ts';
import { FILE_STATUSES, type FileJobDeps, type FileJobResult, type FileJobSettings, type FileJobStatus, type GateContext, fileJob } from './workflow/file-job.ts';
import { PLAN_FILE, readPlan, scoutPractice } from './workflow/practice-scout.ts';
import { type CommandRunner, type PreflightCheck, PreflightError, tirionChecks } from './workflow/preflight.ts';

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
  /** Clones a target into its work folder; returns the base SHA. */
  readonly cloneRepo: (options: CloneOptions) => Promise<string>;
  /** What the real Scout reads (SonarQube, gh, the model). */
  readonly scoutSources: ScoutSources;
  /** A target on GitHub, through gh, for preflight and the Gatekeeper. */
  readonly github: (repo: string, cwd: string) => GitHubPort & Pick<GitHubRepo, 'authStatus'>;
  /** SonarQube for the Gatekeeper: a pull request's gate and issues. */
  readonly gateSonar: SonarPort;
  /** Installs a target's dependencies and Stryker in its package folder. */
  readonly installTarget: (options: InstallOptions) => Promise<string>;
  /** The Gatekeeper's wait for the checks; tests shorten it. */
  readonly gateWait: { readonly waitMs: number; readonly pollMs: number };
}

/** The secrets a dry run needs: SonarQube's Web API and the Scout's model. A real night needs the same; GITHUB_TOKEN
 * is optional (gh's own login is enough). */
export const DRY_RUN_SECRETS = ['SONARQUBE_TOKEN', 'ANTHROPIC_API_KEY'] as const;

export interface InstallOptions {
  readonly packageDir: string;
  /** install_command from the settings. */
  readonly command: string;
  readonly testRunner: TestRunner;
  readonly env?: Readonly<Record<string, string>>;
}

const INSTALL_TIMEOUT_MS = 20 * 60_000;

/** Runs install_command in the package folder (no shell, no secrets), then makes sure Stryker is there. */
export async function installTarget(options: InstallOptions): Promise<string> {
  const result = await runProcess(splitCommand(options.command), {
    cwd: options.packageDir,
    timeoutMs: INSTALL_TIMEOUT_MS,
    env: minimalEnv(process.env, options.env ?? {}),
  });
  if (result.exitCode !== 0 || result.timedOut) {
    const why = result.timedOut ? 'timed out' : `exit ${String(result.exitCode)}`;
    throw new Error(`${options.command} failed (${why}): ${result.output.trim().split('\n').at(-1) ?? ''}`);
  }
  const stryker = await ensureStryker({ cwd: options.packageDir, testRunner: options.testRunner });
  return `${options.command} done; Stryker ${stryker === 'present' ? 'already there' : 'installed'}`;
}

/** gh's environment: GH_TOKEN when GITHUB_TOKEN is set in .env, else nothing (gh uses its own login). */
export function ghEnv(secrets: Secrets): Readonly<Record<string, string>> {
  const token = secrets.get('GITHUB_TOKEN');
  return token === undefined ? {} : { GH_TOKEN: token };
}

export interface NightOptions {
  readonly practice: boolean;
  /** Plan and report only: no file jobs and no pull requests. */
  readonly dryRun?: boolean;
  /** Only this file tonight: its path in the package folder (or in the repo). */
  readonly only?: string;
  readonly drill?: boolean;
  readonly drillSeconds?: number;
  /** One settings file per target repo (`--config`, repeatable); graveyard.yml when none. The first one's
   * night-wide settings (stop_at, min_hours, budget_usd) set the night's window. */
  readonly configPaths?: readonly string[];
  /** The project's .env by default. */
  readonly secrets?: Secrets;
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
  /** The first settings file: the night-wide settings. */
  readonly config: GraveyardConfig;
  readonly targets: readonly ScoutTarget[];
  readonly mode: NightMode;
  readonly practice: boolean;
  readonly only?: string;
  /** The night's intent journal; real nights only. */
  readonly intents?: IntentJournal;
  /** Practice mode's settings, or the first target's. */
  readonly settings: FileJobSettings;
  readonly secrets: Secrets;
  readonly workRoot: string;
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

/** The settings a target repo's file jobs run with, all from its settings file. */
export function repoSettings(config: GraveyardConfig): FileJobSettings {
  return {
    packagePath: config.package_path,
    testCommand: config.test_command,
    testRunner: config.test_runner,
    allowedPaths: config.allowed_paths,
    maxLinesChangedPerFix: config.max_lines_changed_per_fix,
    maxTestLinesPerFile: config.max_test_lines_per_file,
    writerModel: config.models.writer,
    sonarProject: config.sonarqube_project,
    strykerTimeoutMs: STRYKER_TIMEOUT_MS,
    env: config.env,
  };
}

/**
 * One Scout target per settings file. File ids start with the repo's name, or `owner-name` when two targets share a
 * name. The same repo twice is refused.
 */
export function scoutTargets(configs: readonly { readonly config: GraveyardConfig; readonly path: string }[]): ScoutTarget[] {
  const seen = new Map<string, string>();
  for (const { config, path } of configs) {
    const earlier = seen.get(config.repo);
    if (earlier !== undefined) throw new ConfigError(path, [`repo: ${config.repo} is already in ${earlier}`]);
    seen.set(config.repo, path);
  }
  const names = configs.map(({ config }) => (repoSlug(config.repo).split('/')[1] ?? '').toLowerCase());
  return configs.map(({ config, path }, index) => {
    const name = names[index] ?? '';
    const shared = names.filter((other) => other === name).length > 1;
    return { config, configPath: path, idPrefix: (shared ? repoSlug(config.repo).replace('/', '-') : name).toLowerCase() };
  });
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

/** One target's work folder, as preflight hands it to the Scout. */
interface WorkRepo {
  readonly repo: string;
  readonly workDir: string;
  readonly baseSha: string;
}

function tempRootsOf(ctx: NightContext): { tempRoots?: readonly string[] } {
  return ctx.tempRoots === undefined ? {} : { tempRoots: ctx.tempRoots };
}

/** Logs each check and stops the night before any model call when one failed. */
function settleChecks(ctx: NightContext, checks: readonly PreflightCheck[]): void {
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
}

/** Which secrets are set; names only, never values. */
export function secretChecks(secrets: Secrets, names: readonly string[]): PreflightCheck[] {
  return names.map((name) => ({
    name: `${name} in ${secrets.source}`,
    ok: secrets.has(name),
    detail: secrets.has(name) ? 'set' : 'missing',
  }));
}

async function practicePreflight(ctx: NightContext): Promise<WorkRepo[]> {
  const workDir = ctx.workDir;
  const baseSha = await prepareWorkFolder({ sourceDir: ctx.practiceDir, workDir, ...tempRootsOf(ctx) });
  ctx.log.say('night', `work folder ${workDir}: a fresh copy of practice/, base ${baseSha.slice(0, 7)}`, {
    type: 'preflight.work_folder',
    data: { workDir, baseSha },
  });
  settleChecks(
    ctx,
    await tirionChecks({
      cwd: workDir,
      ...(ctx.tirionCommand === undefined ? {} : { command: ctx.tirionCommand }),
      ...(ctx.deps.runCommand === undefined ? {} : { run: ctx.deps.runCommand }),
    }),
  );
  return [{ repo: 'practice', workDir, baseSha }];
}

/** A target on GitHub, signed in with gh's own login or GH_TOKEN. */
function githubFor(ctx: NightContext, repo: string, cwd: string): GitHubPort & Pick<GitHubRepo, 'authStatus'> {
  return ctx.deps.github?.(repo, cwd) ?? new GitHubRepo(repo, { cwd, env: ghEnv(ctx.secrets) });
}

async function ghChecks(ctx: NightContext): Promise<PreflightCheck[]> {
  const how = ctx.secrets.has('GITHUB_TOKEN') ? `GITHUB_TOKEN from ${ctx.secrets.source}` : "gh's own login";
  const checks: PreflightCheck[] = [];
  for (const target of ctx.targets) {
    const status = await githubFor(ctx, target.config.repo, REPO_ROOT).authStatus();
    checks.push({ name: `gh auth status for ${repoSlug(target.config.repo)}`, ok: status.ok, detail: `${status.detail} (${how})` });
  }
  return checks;
}

/** Installs each target's dependencies and Stryker; one check per target. */
async function installChecks(ctx: NightContext, repos: readonly WorkRepo[]): Promise<PreflightCheck[]> {
  const install = ctx.deps.installTarget ?? installTarget;
  const checks: PreflightCheck[] = [];
  for (const target of ctx.targets) {
    const repo = repos.find((item) => item.repo === target.config.repo);
    if (repo === undefined) continue;
    const packageDir = join(repo.workDir, target.config.package_path);
    const name = `install ${target.config.repo} (${target.config.install_command})`;
    try {
      const detail = await install({ packageDir, command: target.config.install_command, testRunner: target.config.test_runner, env: target.config.env });
      checks.push({ name, ok: true, detail });
    } catch (error) {
      checks.push({ name, ok: false, detail: errorText(error) });
    }
  }
  return checks;
}

async function realPreflight(ctx: NightContext): Promise<WorkRepo[]> {
  settleChecks(ctx, [...secretChecks(ctx.secrets, DRY_RUN_SECRETS), ...(await ghChecks(ctx))]);
  const repos = await cloneTargets(ctx);
  settleChecks(ctx, await installChecks(ctx, repos));
  const [first] = repos as [WorkRepo];
  settleChecks(
    ctx,
    await tirionChecks({
      cwd: first.workDir,
      ...(ctx.tirionCommand === undefined ? {} : { command: ctx.tirionCommand }),
      ...(ctx.deps.runCommand === undefined ? {} : { run: ctx.deps.runCommand }),
    }),
  );
  return repos;
}

async function dryRunPreflight(ctx: NightContext): Promise<WorkRepo[]> {
  settleChecks(ctx, secretChecks(ctx.secrets, DRY_RUN_SECRETS));
  const repos = await cloneTargets(ctx);
  ctx.log.say('night', "dry run: no Writer runs tonight, so Tirion's preflight checks are skipped", { type: 'preflight.tirion_skipped' });
  return repos;
}

/** A fresh clone of each target's main branch in its work folder. */
async function cloneTargets(ctx: NightContext): Promise<WorkRepo[]> {
  const clone = ctx.deps.cloneRepo ?? cloneWorkFolder;
  const repos: WorkRepo[] = [];
  for (const target of ctx.targets) {
    const workDir = join(ctx.workRoot, target.idPrefix);
    const branch = target.config.base_branch;
    const baseSha = await clone({ url: cloneUrl(target.config.repo), branch, workDir, ...tempRootsOf(ctx) });
    ctx.log.say('night', `work folder ${workDir}: a fresh clone of ${target.config.repo} ${branch}, base ${baseSha.slice(0, 7)}`, {
      type: 'preflight.work_folder',
      data: { repo: target.config.repo, workDir, baseSha },
    });
    repos.push({ repo: target.config.repo, workDir, baseSha });
  }
  return repos;
}

async function preflightStep(ctx: NightContext): Promise<StepOutput> {
  ctx.steps.begin('preflight');
  let repos: WorkRepo[];
  if (ctx.practice) repos = await practicePreflight(ctx);
  else if (ctx.mode === 'dry-run') repos = await dryRunPreflight(ctx);
  else repos = await realPreflight(ctx);
  ctx.steps.finish('preflight', { repos: repos.map((repo) => ({ ...repo })) });
  ctx.lastSaved = 'preflight';
  return { runDir: ctx.runDir, repos: repos.map((repo) => ({ ...repo })) };
}

/** The `repos` argument preflight hands the Scout. */
function workReposArg(args: Readonly<Record<string, unknown>>): WorkRepo[] {
  const value = args.repos;
  if (!Array.isArray(value) || value.length === 0) throw new TypeError('the step needs a "repos" list argument');
  return value.map((item: unknown) => {
    const repo = asRecord(item);
    return { repo: stringArg(repo, 'repo'), workDir: stringArg(repo, 'workDir'), baseSha: stringArg(repo, 'baseSha') };
  });
}

/** The real Scout's sources: SonarQube's Web API, gh and the Scout's model, with the secrets from .env. */
function realScoutSources(secrets: Secrets): ScoutSources {
  const sonar = new SonarQubeClient({ token: secrets.require('SONARQUBE_TOKEN') });
  return {
    openIssues: (project) => sonar.openIssues(project),
    fileMeasures: (project) => sonar.fileMeasures(project),
    openPullRequests: (repo) => openPullRequests(repo),
    writeReasons: omegaReasonWriter(secrets),
  };
}

async function scoutStep(ctx: NightContext, args: Readonly<Record<string, unknown>>): Promise<StepOutput> {
  await pauseForLastSaved(ctx);
  ctx.steps.begin('scout');
  const repos = workReposArg(args);
  if (!ctx.practice) {
    const dryRun = ctx.mode === 'dry-run';
    const { planPath, plan } = await scout({
      targets: ctx.targets,
      sources: ctx.deps.scoutSources ?? realScoutSources(ctx.secrets),
      runDir: ctx.runDir,
      log: ctx.log,
      dryRun,
      ...(ctx.only === undefined ? {} : { only: ctx.only }),
    });
    ctx.steps.finish('scout', { planPath, files: plan.files.length });
    ctx.lastSaved = 'scout';
    if (dryRun) {
      ctx.log.say('scout', `dry run: no file jobs tonight; the plan is in ${join(ctx.runDir, 'plan.md')}`, { type: 'scout.dry_run' });
      return { planPath, files: [] };
    }
    const files = plan.files.map((item) => {
      const repo = repos.find((candidate) => candidate.repo === item.repo);
      if (repo === undefined) throw new Error(`${item.repo} has no work folder`);
      return { fileId: item.fileId, planPath, workDir: repo.workDir, baseSha: repo.baseSha };
    });
    return { planPath, files };
  }
  const [{ workDir, baseSha }] = repos as [WorkRepo];
  const { planPath, plan } = scoutPractice({
    workDir,
    runDir: ctx.runDir,
    allowedPaths: ctx.settings.allowedPaths,
    maxFiles: ctx.config.max_prs_per_night,
    log: ctx.log,
    ...(ctx.only === undefined ? {} : { only: ctx.only }),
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
    const workDir = stringArg(args, 'workDir');
    const target = ctx.practice ? undefined : targetOf(ctx, item);
    const outcome = await fileJob({
      item,
      workDir,
      baseSha: stringArg(args, 'baseSha'),
      runDir: ctx.runDir,
      journalDir: ctx.journalDir,
      settings: target === undefined ? ctx.settings : repoSettings(target.config),
      log: ctx.log,
      practice: ctx.practice,
      ...(target === undefined ? {} : { gate: gateContext(ctx, target, workDir) }),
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

/** The target a real night's plan item belongs to. */
function targetOf(ctx: NightContext, item: object): ScoutTarget {
  const repo = (item as Partial<ScoutPlanFile>).repo;
  const target = ctx.targets.find((candidate) => candidate.config.repo === repo);
  if (target === undefined) throw new Error(`the plan names no known repo for this file (${String(repo)})`);
  return target;
}

function gateContext(ctx: NightContext, target: ScoutTarget, workDir: string): GateContext {
  if (ctx.intents === undefined) throw new Error('a real night needs its intent journal');
  const { config } = target;
  const wait = ctx.deps.gateWait;
  const gitEnv = ghEnv(ctx.secrets);
  return {
    baseBranch: config.base_branch,
    sonarProject: config.sonarqube_project,
    github: githubFor(ctx, config.repo, workDir),
    sonar: ctx.deps.gateSonar ?? new SonarQubeClient({ token: ctx.secrets.require('SONARQUBE_TOKEN') }),
    journal: ctx.intents,
    ...(Object.keys(gitEnv).length === 0 ? {} : { gitEnv }),
    ...(wait === undefined ? {} : { waitMs: wait.waitMs, pollMs: wait.pollMs }),
    ...(ctx.deps.sleep === undefined ? {} : { sleep: ctx.deps.sleep }),
  };
}

function modeWords(ctx: NightContext): string {
  if (ctx.practice) return 'practice mode';
  return ctx.mode === 'dry-run' ? 'dry run' : 'real night';
}

async function watchStep(ctx: NightContext): Promise<StepOutput> {
  await pauseForLastSaved(ctx);
  ctx.steps.begin('watch');
  const what = ctx.mode === 'real' ? 'gate-pending pull requests are not re-checked yet' : 'no pull requests to watch';
  ctx.log.say('watch', `${modeWords(ctx)}: ${what} (watch mode comes in docs/plan.md §5 step 10)`, {
    type: 'watch.skipped',
  });
  ctx.steps.finish('watch', { checks: 0 });
  ctx.lastSaved = 'watch';
  return { checks: 0 };
}

function countStatuses(files: readonly FileJobResult[]): Record<FileJobStatus, number> {
  const counts = Object.fromEntries(FILE_STATUSES.map((status) => [status, 0])) as Record<FileJobStatus, number>;
  for (const file of files) counts[file.status] += 1;
  return counts;
}

function count(value: number, word: string): string {
  return `${String(value)} ${word}${value === 1 ? '' : 's'}`;
}

/** `#3 (cron-parser-src-a, pr_ready)` for each file with a pull request. */
function pullRequestsText(files: readonly FileJobResult[]): string {
  const prs = files.filter((file) => file.prNumber !== undefined).map((file) => `#${String(file.prNumber)} (${file.fileId}, ${file.status})`);
  return prs.length === 0 ? 'no pull requests' : `pull requests ${prs.join(', ')}`;
}

async function reportStep(ctx: NightContext, args: Readonly<Record<string, unknown>>): Promise<StepOutput> {
  await pauseForLastSaved(ctx);
  ctx.steps.begin('report');
  const files = Array.isArray(args.files) ? (args.files as FileJobResult[]) : [];
  const counts = countStatuses(files);
  if (ctx.mode === 'real') {
    ctx.log.say(
      'reporter',
      `${count(files.length, 'file')}: ${count(counts.pr_ready, 'pull request')} ready, ${String(counts.gate_pending)} gate pending, ` +
        `${String(counts.refused)} refused, ${String(counts.gave_up)} gave up, ${String(counts.stopped)} stopped; ${pullRequestsText(files)} ` +
        '(the morning report comes in docs/plan.md §5 step 11)',
      {
        type: 'report.summary',
        data: { files: files.length, ...counts, prs: files.flatMap((file) => (file.prNumber === undefined ? [] : [{ fileId: file.fileId, prNumber: file.prNumber, status: file.status }])) },
      },
    );
    const output = { files: files.length, ...counts };
    ctx.steps.finish('report', output);
    return output;
  }
  if (!ctx.practice) {
    const planned = readPlan(join(ctx.runDir, PLAN_FILE)).files.length;
    ctx.log.say('reporter', `dry run: ${String(planned)} files planned (plan.md); no file jobs ran and no pull requests were opened`, {
      type: 'report.dry_run',
      data: { planned },
    });
    const output = { files: 0, planned, ...counts };
    ctx.steps.finish('report', output);
    return output;
  }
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
    description: 'Prepares the work folders and checks what the night needs before any model call.',
    inputSchema: {},
    execute: () => preflightStep(ctx),
  });
  const scout = tool({
    name: 'scout',
    description: "Picks tonight's files and saves the plan; returns only ids.",
    inputSchema: { repos: { type: 'array' } },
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
      toolStep('scout', scout, { arguments: { repos: '{{nodes.preflight.content.repos}}' } }),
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

/** Where a night of `mode` keeps its state: state/practice, state/dry-run, or state/ itself for real nights. */
export function stateDirFor(stateRoot: string, mode: NightMode): string {
  return mode === 'real' ? stateRoot : join(stateRoot, mode);
}

/** Where a night of `mode` logs: runs/practice, runs/<date>-dry-run, or runs/<date>. */
export function runDirFor(runsRoot: string, mode: NightMode, start: Date): string {
  if (mode === 'practice') return join(runsRoot, 'practice');
  const dir = nightRunDir(runsRoot, start);
  return mode === 'dry-run' ? `${dir}-dry-run` : dir;
}

/** What the flags and settings ask for, once checked. */
interface NightRequest {
  readonly mode: NightMode;
  readonly targets: readonly ScoutTarget[];
}

function usage(message: string): NightOutcome {
  return { exitCode: EXIT.usage, message };
}

/** Loads every settings file and decides the night's mode; a NightOutcome when the night cannot run. */
export function nightRequest(options: NightOptions): NightRequest | NightOutcome {
  const paths = options.configPaths === undefined || options.configPaths.length === 0 ? [join(REPO_ROOT, DEFAULT_CONFIG_PATH)] : options.configPaths;
  let targets: ScoutTarget[];
  try {
    targets = scoutTargets(paths.map((path) => ({ config: loadConfig(path), path })));
  } catch (error) {
    if (error instanceof ConfigError) return usage(error.message);
    throw error;
  }
  if (options.practice) {
    if (options.dryRun === true) return usage('--practice and --dry-run do not go together: practice mode opens no pull requests anyway');
    if (targets.length > 1) return usage('--practice takes one --config: it runs on practice/ with that file\'s caps and models');
    return { mode: 'practice', targets };
  }
  if (options.dryRun === true || targets.every((target) => target.config.dry_run)) return { mode: 'dry-run', targets };
  const dry = targets.filter((target) => target.config.dry_run);
  if (dry.length > 0) {
    return usage(`${dry.map((target) => target.configPath).join(', ')} say dry_run: true and the others do not: add --dry-run, or run them on separate nights`);
  }
  return { mode: 'real', targets };
}

/** Runs (or resumes) tonight's shift. Never throws for an expected stop: the outcome's exit code says. */
export async function runNight(options: NightOptions): Promise<NightOutcome> {
  const request = nightRequest(options);
  if ('exitCode' in request) return request;
  const stateDir = stateDirFor(options.stateRoot ?? join(REPO_ROOT, 'state'), request.mode);
  let lock;
  try {
    lock = acquireLock(join(stateDir, LOCK_FILE));
  } catch (error) {
    if (error instanceof LockBusyError) return { exitCode: EXIT.locked, message: error.message };
    throw error;
  }
  try {
    return await runLocked(options, request, stateDir, lock.tookOverFrom?.pid);
  } finally {
    lock.release();
  }
}

function startLine(ctx: NightContext): string {
  const only = ctx.only === undefined ? '' : `; only ${ctx.only}`;
  if (ctx.practice) return `practice mode: GitHub and SonarQube projects skipped${only}`;
  const repos = ctx.targets.map((target) => target.config.repo).join(', ');
  if (ctx.mode === 'dry-run') return `dry run: plans only, no pull requests; ${repos}${only}`;
  return `real night: one pull request per proven file, never merged; ${repos}${only}`;
}

async function runLocked(options: NightOptions, request: NightRequest, stateDir: string, staleLockPid: number | undefined): Promise<NightOutcome> {
  const now = options.now ?? (() => new Date());
  const deps = options.deps ?? {};
  const { mode, targets } = request;
  const [first] = targets as [ScoutTarget, ...ScoutTarget[]];
  const config = first.config;
  const { night, existing } = openNight(join(stateDir, CURRENT_NIGHT_FILE), { mode, now: now() });
  const start = new Date(night.startedAt);
  const runDir = runDirFor(options.runsRoot ?? join(REPO_ROOT, 'runs'), mode, start);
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
  const workRoot = options.workRoot ?? defaultWorkRoot();
  const intents = mode === 'real' ? await IntentJournal.open(join(dir, INTENT_JOURNAL_FILE), { log }) : undefined;
  const ctx: NightContext = {
    config,
    targets,
    mode,
    practice: mode === 'practice',
    ...(options.only === undefined ? {} : { only: options.only }),
    ...(intents === undefined ? {} : { intents }),
    settings: mode === 'practice' ? practiceSettings(config) : repoSettings(config),
    secrets: options.secrets ?? (mode === 'practice' ? new Secrets({}) : Secrets.load()),
    workRoot,
    log,
    runDir,
    journalDir: dir,
    steps: openStepJournal(dir, { redo, now }),
    redo,
    workDir: join(workRoot, 'practice'),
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
      log.say('night', `night started (${startLine(ctx)}); thread ${night.threadId}; ${describeNightEnd(window)}`, {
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
    intents?.close();
  }
}
