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
// `--only <path>` limits any night to one file and makes it a short test run (docs/plan.md §7).
//
// A real night (no --only) never ends before its end time, `max(stop_at, first start + min_hours)`, saved in
// current-night.json by its first start (decision 17): after the fix files, the survey_watch step runs the mutation
// survey and watch mode until then (src/workflow/until-end.ts), and only then the report. The watch check (each pull
// request, and each target's quality gate on main with its new issues) runs every 15 minutes the whole night: beside the
// file jobs too, read only (src/workflow/watch.ts, NightWatch). When Tirion, SonarQube, GitHub or an agent fails because
// the network is down, the night waits for it, looking every minute for up to an hour, without using up any tries
// (src/workflow/network.ts). Omega's durable tool journal (state/nights/<threadId>/tool-journal.sqlite) keeps a finished
// step from running again after a restart. The Reporter's morning
// report comes in docs/plan.md §5 step 11.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  SqliteOmegaDurableTaskJournalStore,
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
import { PauseSwitch, type SwitchIssue, readNightSwitch, slugFromRemote, waitWhilePaused } from './guards/pause.ts';
import { type JsonObject, type NightEvent, NightLog, nightRunDir, readEvents } from './log.ts';
import { describeNightTimes, nightTimes } from './report/night-time.ts';
import { machineZone } from './report/when.ts';
import { type GitHubPort, READY_LABEL, type SonarPort, describeFindings, gateReasons, labelReady, splitFindings } from './roles/gatekeeper.ts';
import { proverAgent } from './roles/prover-agent.ts';
import { type ScoutPlan, type ScoutPlanFile, type ScoutSources, type ScoutTarget, omegaReasonWriter, scout } from './roles/scout.ts';
import { APPROVALS_FILE, ApprovalInbox } from './state/approvals.ts';
import { type MorningReportOptions, type MorningReportResult, describeReport, withoutHome, writeMorningReport } from './report/morning-report.ts';
import { BOARD_SAVED } from './board/night.ts';
import { saveNightBoard } from './board/page.ts';
import { NightBudget, spentSince as spentSinceInBudget } from './state/budget.ts';
import { INTENT_JOURNAL_FILE, IntentJournal } from './state/journal.ts';
import { type StageJournal, RedoCounter, journalDir, openFileJournal, openStepJournal } from './state/file-journal.ts';
import { LOCK_FILE, LockBusyError, acquireLock } from './state/lock.ts';
import { type Reaped, reapLeftovers } from './state/reaper.ts';
import { CURRENT_NIGHT_FILE, type CurrentNight, type NightMode, clearCurrentNight, openNight } from './state/thread.ts';
import { claimRunDir, isFreeFor, pickRunDir } from './state/run-folder.ts';
import { type CloneOptions, cloneUrl, cloneWorkFolder, defaultWorkRoot, prepareWorkFolder } from './state/workdir.ts';
import { GitHubRepo, openPullRequests, repoSlug } from './tools/github.ts';
import { type EnvSettings, minimalEnv, runProcess, splitCommand } from './tools/process.ts';
import { SonarQubeClient } from './tools/sonarqube.ts';
import { changedFiles, git } from './tools/git.ts';
import { STRYKER_TEMP_DIR, type TestRunner, clearStrykerTemp, ensureStryker } from './tools/stryker.ts';
import { NO_TRACING, type Tracing, futureAgiTracing } from './tracing.ts';
import { type CrewCommit, crewCommit, describeCommit } from './version.ts';
import { type NightWindow, type StageCheck, checkStage, checkTime, describeNightEnd, durationText, hhmm, nightWindow, parseStopAt } from './workflow/clock.ts';
import { NO_PAUSE, type Pause, drillPause } from './workflow/drill.ts';
import {
  FILE_STATUSES,
  type FileJobDeps,
  type FileJobInput,
  type FileJobResult,
  type FileJobSettings,
  type FileJobStatus,
  type GateContext,
  type PlanFile,
  fileJob,
  watchHandback,
} from './workflow/file-job.ts';
import { withHeartbeat } from './workflow/heartbeat.ts';
import { PLAN_FILE, idPrefixFor, readPlan, scoutPractice } from './workflow/practice-scout.ts';
import { type CommandRunner, type PreflightCheck, PreflightError, claudeCodeChecks, tirionChecks } from './workflow/preflight.ts';
import { SURVEY_PLAN_FILE, Survey, mutationScore } from './workflow/survey.ts';
import { SURVEY_HISTORY_FILE } from './state/survey-history.ts';
import { untilEnd } from './workflow/until-end.ts';
import { NightWatch, type WatchFinding, type WatchTarget, type WatchedPullRequest, watchCheck } from './workflow/watch.ts';
import { NetworkGuard, type NetworkProbe, REPORT_NETWORK_WAIT_MAX_MS, networkError } from './workflow/network.ts';
import { readRunRecords } from './state/run-records.ts';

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
/** Omega's durable tool journal, in the night's journal folder (state/nights/<threadId>/). */
export const TOOL_JOURNAL_FILE = 'tool-journal.sqlite';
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
  /** Reads the pinned "Night switch" issue of this repo; gh by default. */
  readonly readNightSwitch: () => Promise<SwitchIssue | undefined>;
  /** The morning approval inbox; state/approvals.json by default. */
  readonly approvals: ApprovalInbox;
  /** Future AGI tracing; from .env's keys by default. */
  readonly tracing: Tracing;
  /** The graveyard-shift commit for night.log's first line. */
  readonly crewCommit: () => Promise<CrewCommit>;
  /** The commit a survey work folder is at; git by default. */
  readonly surveyCommitOf: (workDir: string) => Promise<string>;
  /** Writes the morning report (the Reporter agent, Discord, the voice note); tests keep it to the facts. */
  readonly writeReport: (options: MorningReportOptions) => Promise<MorningReportResult>;
  /** Whether the network is back, during a wait for it; a HEAD request to SonarQube, GitHub and Anthropic by default. */
  readonly networkProbe: NetworkProbe;
  /** How often the watch checks run (15 min) and the network wait looks (1 min); tests shorten them. */
  readonly intervals: { readonly watchEveryMs?: number; readonly watchTickMs?: number; readonly networkEveryMs?: number; readonly networkMaxMs?: number };
}

/** The secrets a dry run needs: SonarQube's Web API and the Scout's model. A real night needs the same; GITHUB_TOKEN
 * is optional (gh's own login is enough). */
export const DRY_RUN_SECRETS = ['SONARQUBE_TOKEN', 'ANTHROPIC_API_KEY'] as const;

/** The secrets a night needs: ANTHROPIC_API_KEY only when an agent reaches its model through Anthropic's API. */
export function neededSecrets(configs: readonly Pick<GraveyardConfig, 'models'>[]): string[] {
  return DRY_RUN_SECRETS.filter((name) => name !== 'ANTHROPIC_API_KEY' || configs.some((config) => config.models.provider === 'anthropic'));
}

/** Preflight's Claude Code checks, when an agent reaches its model through it; none otherwise. */
async function claudeChecks(ctx: NightContext, configs: readonly Pick<GraveyardConfig, 'models'>[]): Promise<PreflightCheck[]> {
  if (!configs.some((config) => config.models.provider === 'claude_code')) return [];
  return claudeCodeChecks(ctx.deps.runCommand === undefined ? {} : { run: ctx.deps.runCommand });
}

function targetConfigs(ctx: NightContext): GraveyardConfig[] {
  return ctx.targets.map((target) => target.config);
}

export interface InstallOptions {
  readonly packageDir: string;
  /** The work folder's root: Stryker goes into its `.graveyard-stryker/` when missing. */
  readonly repoDir?: string;
  /** install_command from the settings. */
  readonly command: string;
  readonly testRunner: TestRunner;
  readonly env?: EnvSettings;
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
  const stryker = await ensureStryker({ cwd: options.packageDir, testRunner: options.testRunner, ...(options.repoDir === undefined ? {} : { installRoot: options.repoDir }) });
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
  /** Write the morning report but post nothing (no Discord message, no email); a test run (--only) never posts. */
  readonly noPost?: boolean;
  readonly drill?: boolean;
  readonly drillSeconds?: number;
  /** The saved steps the drill pauses after (`npm run plug-test` pauses once, inside a file); every one when absent. */
  readonly drillAt?: readonly string[];
  /** One settings file per target repo (`--config`, repeatable); graveyard.yml when none. The first one's
   * night-wide settings (stop_at, min_hours, budget_usd) set the night's window. */
  readonly configPaths?: readonly string[];
  /** The project's .env by default. */
  readonly secrets?: Secrets;
  /** state/; practice mode uses state/practice inside it. */
  readonly stateRoot?: string;
  readonly runsRoot?: string;
  /** `--run-dir`: the folder the shift claimed for this night; used at the first start when no other run owns it. */
  readonly runDir?: string;
  /** ~/.graveyard/work by default; must be outside $TMPDIR. */
  readonly workRoot?: string;
  readonly practiceDir?: string;
  /** The temp folders a work folder must stay out of; tests pass their own. */
  readonly tempRoots?: readonly string[];
  readonly tirionCommand?: string;
  /** `--stop-at HH:MM`: replaces stop_at for this run; a restart keeps the end the first start worked out. */
  readonly stopAt?: string;
  /** Where the STOP file is looked for; this repo's root by default. */
  readonly pauseRoot?: string;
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
  /** state/ (real nights), or state/<mode>: the survey history lives here. */
  readonly stateDir: string;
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
  /** A real night that lasts until its end time: survey and watch mode after the fixes. Not practice, a dry run or --only. */
  readonly isNight: boolean;
  readonly testRun: boolean;
  /** --no-post: the morning report is written, not posted. */
  readonly noPost: boolean;
  readonly budget: NightBudget;
  readonly tracing: Tracing;
  readonly pauseSwitch: PauseSwitch;
  readonly approvals?: ApprovalInbox;
  /** What finished and was saved last in this process; the drill pauses for it when the next step starts. */
  lastSaved: string | undefined;
  preflightError?: PreflightError;
  /** The survey, once its plan exists (built on first use, also after a restart). */
  survey?: Survey;
  /** Gate-wait survey work is off while one runs. */
  surveyBusy?: boolean;
  /** The network wait every part of the night shares. */
  readonly network: NetworkGuard;
  /** The watch checks beside the file jobs (a real night only), started by the first file. */
  watch?: NightWatch;
  /** Each target's open issue keys on its main branch at the last watch check. */
  readonly seenIssues: Map<string, ReadonlySet<string>>;
  /** runs/ and the survey history: what earlier runs learned, for the Scout. */
  readonly records: { readonly runsRoot: string; readonly historyPath: string };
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
    ...(config.format_command === undefined ? {} : { formatCommand: config.format_command }),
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
  const repos = configs.map(({ config }) => config.repo);
  return configs.map(({ config, path }) => ({ config, configPath: path, idPrefix: idPrefixFor(config.repo, repos) }));
}

/** Dollars spent since the night started: what the Writer's runs reported plus every agent call (src/state/budget.ts). */
export function spentSince(eventsPath: string, since: string): number {
  return spentSinceInBudget(eventsPath, since);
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
  settleChecks(ctx, [
    ...(await tirionChecks({
      cwd: workDir,
      ...(ctx.tirionCommand === undefined ? {} : { command: ctx.tirionCommand }),
      ...(ctx.deps.runCommand === undefined ? {} : { run: ctx.deps.runCommand }),
    })),
    ...(await claudeChecks(ctx, [ctx.config])),
  ]);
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
      const detail = await install({ packageDir, repoDir: repo.workDir, command: target.config.install_command, testRunner: target.config.test_runner, env: target.config.env });
      checks.push({ name, ok: true, detail });
    } catch (error) {
      checks.push({ name, ok: false, detail: errorText(error) });
    }
  }
  return checks;
}

async function realPreflight(ctx: NightContext): Promise<WorkRepo[]> {
  settleChecks(ctx, [...secretChecks(ctx.secrets, neededSecrets(targetConfigs(ctx))), ...(await claudeChecks(ctx, targetConfigs(ctx))), ...(await ghChecks(ctx))]);
  const repos = await cloneTargets(ctx);
  settleChecks(ctx, await installChecks(ctx, repos));
  if (ctx.targets.every((target) => target.config.survey_only)) {
    ctx.log.say('night', "every target is survey only: no Writer runs tonight, so Tirion's preflight checks are skipped", { type: 'preflight.tirion_skipped' });
    return repos;
  }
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
  settleChecks(ctx, [...secretChecks(ctx.secrets, neededSecrets(targetConfigs(ctx))), ...(await claudeChecks(ctx, targetConfigs(ctx)))]);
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
  await pauseBeforeStep(ctx, 'preflight');
  ctx.steps.begin('preflight');
  // Cloning and installing a big monorepo takes minutes: the heartbeat says so.
  const repos = await withHeartbeat({ log: ctx.log, role: 'night', now: ctx.now, what: () => 'preflight (cloning the targets and installing their dependencies)' }, () => {
    if (ctx.practice) return practicePreflight(ctx);
    if (ctx.mode === 'dry-run') return dryRunPreflight(ctx);
    return realPreflight(ctx);
  });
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

/**
 * The real Scout's sources: SonarQube's Web API, gh and the Scout's model, with the secrets from .env; the fresh clones
 * of the work folders say which files changed since SonarQube's newest analysis of main.
 */
function realScoutSources(ctx: NightContext, repos: readonly WorkRepo[]): ScoutSources {
  const sonar = new SonarQubeClient({ token: ctx.secrets.require('SONARQUBE_TOKEN') });
  // A read that fails because the network is down waits for it, so a drop at the start does not lose a repo for the night.
  const net = ctx.network;
  return {
    analysisLag: async (target) => {
      const repo = repos.find((candidate) => candidate.repo === target.config.repo);
      if (repo === undefined) return undefined;
      const project = target.config.sonarqube_project;
      const analysed = await net.retry(`the Scout's read of ${project}'s newest analysis`, () => sonar.mainAnalysisCommit(project));
      if (analysed === undefined || analysed === repo.baseSha) return undefined;
      return { analysedCommit: analysed, headCommit: repo.baseSha, changedFiles: await changedFiles(repo.workDir, analysed, repo.baseSha) };
    },
    openIssues: (project) => net.retry(`the Scout's read of ${project}'s issues`, () => sonar.openIssues(project)),
    fileMeasures: (project) => net.retry(`the Scout's read of ${project}'s measures`, () => sonar.fileMeasures(project)),
    openPullRequests: (repo) => net.retry(`the Scout's read of ${repo}'s pull requests`, () => openPullRequests(repo)),
    ...(ctx.approvals === undefined ? {} : { pendingApprovals: (repo: string) => pendingCounts(ctx.approvals as ApprovalInbox, repo) }),
    writeReasons: omegaReasonWriter(ctx.secrets, { budget: ctx.budget, tracing: ctx.tracing }),
  };
}

/** How many mutants of each file of `repo` wait in the approval inbox. */
async function pendingCounts(inbox: ApprovalInbox, repo: string): Promise<Map<string, number>> {
  return new Map([...(await inbox.pendingByFile(repo))].map(([file, items]) => [file, items.length]));
}

/** Whether tonight ranks files for the survey: a night, a dry run (the plan only), or a test run on a survey-only target. */
function plansSurvey(ctx: NightContext): boolean {
  if (ctx.practice) return false;
  if (ctx.isNight || ctx.mode === 'dry-run') return true;
  return ctx.testRun && ctx.targets.some((target) => target.config.survey_only);
}

async function scoutStep(ctx: NightContext, args: Readonly<Record<string, unknown>>): Promise<StepOutput> {
  await pauseForLastSaved(ctx);
  await pauseBeforeStep(ctx, 'the Scout');
  ctx.steps.begin('scout');
  const repos = workReposArg(args);
  if (!ctx.practice) {
    const dryRun = ctx.mode === 'dry-run';
    const { planPath, plan } = await scout({
      targets: ctx.targets,
      sources: ctx.deps.scoutSources ?? realScoutSources(ctx, repos),
      runDir: ctx.runDir,
      log: ctx.log,
      dryRun,
      survey: plansSurvey(ctx),
      ...(ctx.only === undefined ? {} : { only: ctx.only }),
      records: readRunRecords({ runsRoot: ctx.records.runsRoot, historyPath: ctx.records.historyPath, exclude: ctx.runDir }),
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
    spentUsd: ctx.budget.spentUsd(),
  });
}

/** The pause switch before a step: `ended` when the night ended while paused (a test run has no night to wait in). */
function waitIfPaused(ctx: NightContext, next: string): Promise<'go' | 'resumed' | 'ended'> {
  return waitWhilePaused(ctx.pauseSwitch, {
    log: ctx.log,
    now: ctx.now,
    sleep: ctx.deps.sleep ?? defaultSleep,
    next,
    ...(ctx.isNight ? { endAt: ctx.window.end } : {}),
  });
}

async function pauseBeforeStep(ctx: NightContext, step: string): Promise<void> {
  if ((await waitIfPaused(ctx, step)) === 'ended') throw new Error(`paused by the pause switch: ${step} did not start`);
}

/** The model work of a file: the Prover as an Omega agent on models.prover, unless tests pass their own Prover. */
function fileDeps(ctx: NightContext, config: GraveyardConfig): Partial<FileJobDeps> {
  if (ctx.deps.proveTaskA !== undefined && ctx.deps.proveTaskB !== undefined) return ctx.deps;
  const agent = proverAgent({ model: config.models.prover, way: config.models.provider, secrets: ctx.secrets, budget: ctx.budget, tracing: ctx.tracing, log: ctx.log, network: ctx.network });
  return { proveTaskA: agent.proveTaskA, proveTaskB: agent.proveTaskB, ...ctx.deps };
}

/** Everything a file job (or watch mode's hand-back on its pull request) needs. */
function fileJobInput(ctx: NightContext, item: PlanFile, workDir: string, baseSha: string): FileJobInput {
  const target = ctx.practice ? undefined : targetOf(ctx, item);
  return {
    item,
    workDir,
    baseSha,
    runDir: ctx.runDir,
    journalDir: ctx.journalDir,
    settings: target === undefined ? ctx.settings : repoSettings(target.config),
    log: ctx.log,
    practice: ctx.practice,
    ...(target === undefined ? {} : { gate: gateContext(ctx, target, workDir) }),
    redo: ctx.redo,
    pause: ctx.pause,
    checkStage: () => stageCheck(ctx),
    waitIfPaused: (next) => waitIfPaused(ctx, next),
    ...(ctx.approvals === undefined ? {} : { approvals: ctx.approvals }),
    repo: target?.config.repo ?? 'practice',
    now: ctx.now,
    deps: fileDeps(ctx, target?.config ?? ctx.config),
    network: ctx.network,
  };
}

async function fileStep(ctx: NightContext, args: Readonly<Record<string, unknown>>): Promise<FileJobResult> {
  const fileId = typeof args.fileId === 'string' ? args.fileId : '(unknown)';
  try {
    await pauseForLastSaved(ctx);
    startWatching(ctx);
    ctx.steps.begin(`file:${fileId}`);
    const plan = readPlan(stringArg(args, 'planPath'));
    const item = plan.files.find((candidate) => candidate.fileId === fileId);
    if (item === undefined) throw new Error(`${fileId} is not in the plan`);
    const input = fileJobInput(ctx, item, stringArg(args, 'workDir'), stringArg(args, 'baseSha'));
    const outcome = await withHeartbeat(
      { log: ctx.log, role: 'night', now: ctx.now, what: () => `${item.file} (its file job: Breaker, Writer, Prover or the gate wait)` },
      () => fileJob(input),
    );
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
    ...(ctx.isNight ? { idle: (leftMs: number, gateIn: () => Promise<boolean>) => surveyWhileWaiting(ctx, leftMs, gateIn) } : {}),
  };
}

/** The survey of tonight's ranked files, once the Scout wrote its plan (also after a restart). */
function surveyOf(ctx: NightContext): Survey | undefined {
  if (ctx.survey !== undefined) return ctx.survey;
  const planPath = join(ctx.runDir, SURVEY_PLAN_FILE);
  if (!existsSync(planPath)) return undefined;
  const repos = workReposOf(ctx);
  ctx.survey = new Survey({
    planPath,
    targets: ctx.targets.map((target) => {
      const baseSha = repos.find((repo) => repo.repo === target.config.repo)?.baseSha;
      return {
        repo: target.config.repo,
        workDir: join(ctx.workRoot, target.idPrefix),
        packagePath: target.config.package_path,
        testRunner: target.config.test_runner,
        testCommand: target.config.test_command,
        env: target.config.env,
        ...(baseSha === undefined ? {} : { baseSha }),
      };
    }),
    runDir: ctx.runDir,
    historyPath: join(ctx.stateDir, SURVEY_HISTORY_FILE),
    log: ctx.log,
    now: ctx.now,
    ...(ctx.deps.breakFile === undefined ? {} : { breakFile: ctx.deps.breakFile }),
    ...(ctx.deps.surveyCommitOf === undefined ? {} : { commitOf: ctx.deps.surveyCommitOf }),
  });
  return ctx.survey;
}

/**
 * The Gatekeeper's idle time: one survey part of at most GATE_WAIT_PART_MS, stopped (and redone later) as soon as the
 * gate's result is in or the wait is over (`gateIn`). The Gatekeeper reads the checks after each part. True when it
 * surveyed.
 */
async function surveyWhileWaiting(ctx: NightContext, leftMs: number, gateIn: () => Promise<boolean>): Promise<boolean> {
  const survey = surveyOf(ctx);
  if (survey === undefined || ctx.surveyBusy === true || !checkTime(ctx.window, ctx.now()).ok) return false;
  ctx.surveyBusy = true;
  try {
    const limitMs = Math.min(leftMs, ctx.window.end.getTime() - ctx.now().getTime());
    return (await survey.runNext({ limitMs, inGateWait: true, stopWhen: gateIn })) !== 'none';
  } catch (error) {
    ctx.log.say('breaker', `survey: could not run while waiting for CI (${errorText(error)}); the gate wait goes on`, { type: 'survey.error' });
    return false;
  } finally {
    ctx.surveyBusy = false;
  }
}

function modeWords(ctx: NightContext): string {
  if (ctx.practice) return 'practice mode';
  return ctx.mode === 'dry-run' ? 'dry run' : 'real night';
}

/** Tonight's pull requests, from the file jobs' results, and the crew's open ones from earlier runs (the Scout's plan). */
function watchedPullRequests(ctx: NightContext, files: readonly FileJobResult[], planPath: string | undefined): WatchedPullRequest[] {
  const plan = planPath === undefined || !existsSync(planPath) ? undefined : (readPlan(planPath) as Partial<ScoutPlan>);
  const tonight: WatchedPullRequest[] = files.flatMap((result) => {
    const item = plan?.files?.find((candidate) => candidate.fileId === result.fileId) as Partial<ScoutPlanFile> | undefined;
    if (result.prNumber === undefined || item?.repo === undefined || item.file === undefined) return [];
    return [{ fileId: result.fileId, file: item.file, repo: item.repo, prNumber: result.prNumber, status: result.status }];
  });
  const earlier: WatchedPullRequest[] = (plan?.waiting ?? [])
    .filter((pr) => !tonight.some((own) => own.repo === pr.repo && own.prNumber === pr.prNumber))
    .map((pr) => ({ fileId: pr.fileId, file: pr.file, repo: pr.repo, prNumber: pr.prNumber, status: 'waiting' as const }));
  return [...tonight, ...earlier];
}

/**
 * The journal folder of the earlier night whose Gatekeeper opened pull request `prNumber` for `fileId`: its stages hold
 * the file's hand-backs so far, so watch mode keeps within the same budget. Undefined when this machine has none.
 */
function earlierJournalDir(ctx: NightContext, fileId: string, prNumber: number): string | undefined {
  const nights = join(ctx.stateDir, 'nights');
  if (!existsSync(nights)) return undefined;
  // Newest first: thread ids start with the night's date.
  for (const name of readdirSync(nights).sort((a, b) => b.localeCompare(a))) {
    const dir = join(nights, name);
    if (dir === ctx.journalDir || !existsSync(join(dir, 'files', `${fileId}.jsonl`))) continue;
    if (openFileJournal(dir, fileId).finished('gatekeeper')?.prNumber === prNumber) return dir;
  }
  return undefined;
}

function watchTargets(ctx: NightContext, repos: readonly WorkRepo[]): WatchTarget[] {
  return ctx.targets.flatMap((target) => {
    const repo = repos.find((candidate) => candidate.repo === target.config.repo);
    if (repo === undefined || target.config.survey_only) return [];
    return [
      {
        repo: target.config.repo,
        baseBranch: target.config.base_branch,
        baseSha: repo.baseSha,
        sonarProject: target.config.sonarqube_project,
        github: githubFor(ctx, target.config.repo, repo.workDir),
        sonar: ctx.deps.gateSonar ?? new SonarQubeClient({ token: ctx.secrets.require('SONARQUBE_TOKEN') }),
      },
    ];
  });
}

/**
 * Takes graveyard:ready off a pull request whose newest reading failed (Run 3's #14 kept it with 2 open SonarQube issues
 * in its fix): the label says ready only while the checks, the gate and SonarQube's issues all say so. Never throws.
 */
async function unlabel(ctx: NightContext, github: GitHubPort, prNumber: number): Promise<void> {
  const remove = github.removeLabel;
  if (remove === undefined) return;
  try {
    // A finding can be older than the last change: GitHub's own labels say whether there is one to take off.
    if (!(await github.pullRequestLabels(prNumber)).includes(READY_LABEL)) return;
    await remove.call(github, prNumber, READY_LABEL);
    ctx.log.say('watch', `pull request #${String(prNumber)} is no longer ready: took ${READY_LABEL} off`, { type: 'watch.unlabelled', data: { prNumber } });
  } catch (error) {
    ctx.log.say('watch', `pull request #${String(prNumber)}: could not take ${READY_LABEL} off (${errorText(error)}); the next check tries again`, { type: 'watch.unlabel_failed', data: { prNumber } });
  }
}

/** Acts on a watch check: labels a pull request that turned green, takes the label off one that is no longer ready, hands a failed reading back to the Writer. */
async function handleFindings(ctx: NightContext, findings: readonly WatchFinding[], planPath: string, repos: readonly WorkRepo[], tried: Set<string>): Promise<void> {
  for (const finding of findings) {
    const { pr } = finding;
    const target = ctx.targets.find((candidate) => candidate.config.repo === pr.repo);
    const repo = repos.find((candidate) => candidate.repo === pr.repo);
    if (target === undefined || repo === undefined || ctx.intents === undefined) continue;
    if (finding.state === 'passed' && !finding.labelled) {
      try {
        await labelReady({ github: githubFor(ctx, pr.repo, repo.workDir), journal: ctx.intents, fileId: pr.fileId }, { number: pr.prNumber, ...(finding.headSha === undefined ? {} : { sha: finding.headSha }) });
        ctx.log.say('watch', `pull request #${String(pr.prNumber)} turned green: labelled graveyard:ready for a person to review and merge`, { type: 'watch.labelled', data: { prNumber: pr.prNumber } });
      } catch (error) {
        ctx.log.say('watch', `pull request #${String(pr.prNumber)}: could not be labelled (${errorText(error)}); the next check tries again`, { type: 'watch.label_failed' });
      }
      continue;
    }
    if (finding.state === 'failed' && finding.labelled) await unlabel(ctx, githubFor(ctx, pr.repo, repo.workDir), pr.prNumber);
    if (finding.state !== 'failed' || finding.reading === undefined || finding.headSha === undefined) continue;
    const key = `${pr.fileId}@${finding.headSha}`;
    if (tried.has(key)) continue;
    tried.add(key);
    const budget = ctx.budget.check();
    if (!budget.ok) {
      ctx.log.say('watch', `pull request #${String(pr.prNumber)}: the gate failed, but ${budget.message}: no more model work tonight; it waits for a person`, { type: 'watch.handback_skipped', data: { prNumber: pr.prNumber, why: 'budget' } });
      continue;
    }
    let input: FileJobInput;
    if (pr.status === 'waiting') {
      // The crew's pull request from an earlier run: its hand-backs so far are in that night's journal.
      const earlierDir = earlierJournalDir(ctx, pr.fileId, pr.prNumber);
      if (earlierDir === undefined) {
        ctx.log.say('watch', `pull request #${String(pr.prNumber)}: the gate failed, but the journal of the run that opened it is not in state/nights, so its hand-backs so far are unknown; it waits for a person`, {
          type: 'watch.handback_skipped',
          data: { prNumber: pr.prNumber, why: 'no_journal' },
        });
        continue;
      }
      const item = { fileId: pr.fileId, file: pr.file, issues: [], repo: pr.repo };
      input = { ...fileJobInput(ctx, item, repo.workDir, repo.baseSha), journalDir: earlierDir };
    } else {
      const item = readPlan(planPath).files.find((candidate) => candidate.fileId === pr.fileId);
      if (item === undefined) continue;
      input = fileJobInput(ctx, item, repo.workDir, repo.baseSha);
    }
    const reasons = gateReasons(finding.reading);
    const findings = splitFindings(finding.reading);
    ctx.log.say('watch', `pull request #${String(pr.prNumber)}: the gate failed on ${finding.headSha.slice(0, 7)}; handing ${describeFindings(findings)}`, {
      type: 'watch.handback',
      data: { prNumber: pr.prNumber, reasons, tests: [...findings.tests.reasons], fix: [...findings.fix] },
    });
    const answer = await watchHandback(input, { prNumber: pr.prNumber, reasons: reasons.length === 0 ? ['the gate failed'] : reasons, findings, ...(pr.status === 'waiting' ? { headSha: finding.headSha } : {}) });
    if (answer.status !== 'pushed') {
      ctx.log.say('watch', `pull request #${String(pr.prNumber)}: no new commit (${answer.status === 'no_handbacks' ? 'no hand-backs left' : 'not proven'}: ${answer.reason ?? ''}); it waits for a person`, {
        type: 'watch.handback_failed',
        data: { prNumber: pr.prNumber, status: answer.status },
      });
    }
  }
}

/** The night's pull requests so far, for the watch checks beside the file jobs: those the Gatekeeper opened tonight and the crew's open ones from earlier runs. */
function pullRequestsSoFar(ctx: NightContext): WatchedPullRequest[] {
  const planPath = join(ctx.runDir, PLAN_FILE);
  const plan = existsSync(planPath) ? (readPlan(planPath) as Partial<ScoutPlan>) : undefined;
  return pullRequestsFrom(readEvents(ctx.log.eventsPath), plan, ctx.night.startedAt);
}

/**
 * The pull requests the Gatekeeper opened since `since` (its `gatekeeper.pr` events), and the crew's open ones from
 * earlier runs in the plan. Keyed by repo and number: numbers repeat across repos, and a map by number alone let
 * hono #16 push actual #16 out of watch mode in Run 4 (and hono #8 to #10 three others in Run 3).
 */
export function pullRequestsFrom(events: readonly NightEvent[], plan: Partial<ScoutPlan> | undefined, since: string): WatchedPullRequest[] {
  const opened = new Map<string, WatchedPullRequest>();
  for (const event of events) {
    if (event.type !== 'gatekeeper.pr' || event.at < since) continue;
    const prNumber = event.data?.prNumber;
    const item = plan?.files?.find((candidate) => candidate.fileId === event.data?.fileId);
    if (typeof prNumber !== 'number' || item === undefined) continue;
    opened.set(`${item.repo}#${String(prNumber)}`, { fileId: item.fileId, file: item.file, repo: item.repo, prNumber, status: 'gate_pending' });
  }
  const earlier = (plan?.waiting ?? []).map((pr) => ({ fileId: pr.fileId, file: pr.file, repo: pr.repo, prNumber: pr.prNumber, status: 'waiting' as const }));
  return [...opened.values(), ...earlier.filter((pr) => ![...opened.values()].some((own) => own.repo === pr.repo && own.prNumber === pr.prNumber))];
}

/**
 * The watch checks beside the file jobs, every 15 minutes from the first file on: read only. A real night only (not a
 * test run, a dry run or practice mode). Started once; after a restart, by the first file job of the new process.
 */
function startWatching(ctx: NightContext): void {
  if (!ctx.isNight || ctx.watch?.started === true) return;
  const intervals = ctx.deps.intervals ?? {};
  ctx.watch ??= new NightWatch({
    now: ctx.now,
    ...(intervals.watchEveryMs === undefined ? {} : { everyMs: intervals.watchEveryMs }),
    ...(intervals.watchTickMs === undefined ? {} : { tickMs: intervals.watchTickMs }),
    check: (number) => watchCheck({ prs: pullRequestsSoFar(ctx), targets: watchTargets(ctx, workReposOf(ctx)), log: ctx.log, number, seen: ctx.seenIssues }),
  });
  ctx.watch.start();
}

/** One watch check after the files; when a read failed because the network is down, waits for it and checks again. */
async function watchAfterFiles(ctx: NightContext, prs: readonly WatchedPullRequest[], targets: readonly WatchTarget[], number: number): Promise<WatchFinding[]> {
  for (;;) {
    const errors: string[] = [];
    const findings = await watchCheck({ prs, targets, log: ctx.log, number, seen: ctx.seenIssues, errors });
    const network = errors.map((error) => networkError(error)).find((words) => words !== undefined);
    if (network === undefined || !(await ctx.network.waitForNetwork(`watch check ${String(number)}`, network))) return findings;
  }
}

/** A test run on a survey-only target surveys its one file; nothing else runs after the files. */
async function testRunSurvey(ctx: NightContext): Promise<number> {
  const survey = surveyOf(ctx);
  if (survey === undefined) return 0;
  let surveyed = 0;
  while ((await survey.runNext({ limitMs: Number.MAX_SAFE_INTEGER, onBase: true })) !== 'none') surveyed += 1;
  return surveyed;
}

async function surveyWatchStep(ctx: NightContext, args: Readonly<Record<string, unknown>>): Promise<StepOutput> {
  await pauseForLastSaved(ctx);
  ctx.steps.begin('survey_watch');
  const files = Array.isArray(args.files) ? (args.files as FileJobResult[]) : [];
  const scoutOut = asRecord(args.scout);
  const planPath = typeof scoutOut.planPath === 'string' ? scoutOut.planPath : join(ctx.runDir, PLAN_FILE);
  const repos = ctx.practice || ctx.mode === 'dry-run' ? [] : workReposOf(ctx);
  let output: StepOutput;
  if (ctx.isNight) {
    const prs = watchedPullRequests(ctx, files, planPath);
    const targets = watchTargets(ctx, repos);
    const tried = new Set<string>();
    // The checks beside the file jobs set the rhythm; one that saw something to act on is followed by a check at once.
    const beside = ctx.watch;
    await beside?.stop();
    const intervals = ctx.deps.intervals ?? {};
    const done = await untilEnd({
      log: ctx.log,
      now: ctx.now,
      sleep: ctx.deps.sleep ?? defaultSleep,
      endAt: ctx.window.end,
      pause: ctx.pauseSwitch,
      ...(surveyOf(ctx) === undefined ? {} : { survey: surveyOf(ctx) as Survey }),
      ...(intervals.watchEveryMs === undefined ? {} : { watchEveryMs: intervals.watchEveryMs }),
      ...(beside === undefined ? {} : { checksSoFar: beside.checks, firstWatchAt: beside.needsAction ? ctx.now().getTime() : beside.nextDue }),
      watch: (number) => watchAfterFiles(ctx, prs, targets, number),
      handle: (findings) => handleFindings(ctx, findings, planPath, repos, tried),
    });
    output = { checks: done.checks, surveyed: done.surveyed, ...(done.noWorkSince === undefined ? {} : { noWorkSince: done.noWorkSince }) };
  } else if (ctx.mode === 'real') {
    const surveyed = await testRunSurvey(ctx);
    const prs = watchedPullRequests(ctx, files, planPath);
    if (prs.length > 0) await watchCheck({ prs, targets: watchTargets(ctx, repos), log: ctx.log, number: 1 });
    ctx.log.say('watch', `test run (--only): not a night, so it ends now that its files are done: no survey of other files, no watch mode until an end time and no 6-hour wait`, {
      type: 'watch.test_run',
      data: { surveyed, prs: prs.length },
    });
    output = { checks: prs.length > 0 ? 1 : 0, surveyed };
  } else {
    const survey = ctx.mode === 'dry-run' ? surveyOf(ctx) : undefined;
    const surveyWords = survey === undefined ? '' : `; the survey plan ranks ${String(survey.size)} files, and a dry run runs no Stryker`;
    ctx.log.say('watch', `${modeWords(ctx)}: no pull requests to watch${surveyWords}`, { type: 'watch.skipped' });
    output = { checks: 0, surveyed: 0 };
  }
  ctx.steps.finish('survey_watch', output);
  ctx.lastSaved = 'survey and watch';
  return output;
}

/** The work folders preflight made, from the step journal (they live under the work root, one per target). */
function workReposOf(ctx: NightContext): WorkRepo[] {
  const saved = ctx.steps.finished('preflight')?.repos;
  if (!Array.isArray(saved)) return [];
  return saved.map((item) => {
    const repo = asRecord(item);
    return { repo: String(repo.repo), workDir: String(repo.workDir), baseSha: String(repo.baseSha) };
  });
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
        `${String(counts.refused)} refused, ${String(counts.awaiting_approval)} waiting for a person's approval, ${String(counts.gave_up)} gave up, ` +
        `${String(counts.stopped)} stopped; ${pullRequestsText(files)}`,
      {
        type: 'report.summary',
        data: { files: files.length, ...counts, prs: files.flatMap((file) => (file.prNumber === undefined ? [] : [{ fileId: file.fileId, prNumber: file.prNumber, status: file.status }])) },
      },
    );
    const output = { files: files.length, ...counts };
    return finishReport(ctx, output);
  }
  if (!ctx.practice) {
    const planned = readPlan(join(ctx.runDir, PLAN_FILE)).files.length;
    ctx.log.say('reporter', `dry run: ${String(planned)} files planned (plan.md); no file jobs ran and no pull requests were opened`, {
      type: 'report.dry_run',
      data: { planned },
    });
    const output = { files: 0, planned, ...counts };
    return finishReport(ctx, output);
  }
  ctx.log.say(
    'reporter',
    `${String(files.length)} files: ${String(counts.fixed)} fixed, ${String(counts.refused)} refused, ` +
      `${String(counts.awaiting_approval)} waiting for a person's approval, ${String(counts.gave_up)} gave up, ${String(counts.stopped)} stopped`,
    { type: 'report.summary', data: { files: files.length, ...counts } },
  );
  const output = { files: files.length, ...counts };
  return finishReport(ctx, output);
}

/**
 * The morning report itself (docs/morning-report.md), after the night's own last lines: written to the run folder and
 * posted to Discord when the webhook is set. A dry run has nothing to report. It never fails the night.
 */
async function morningReport(ctx: NightContext): Promise<void> {
  if (ctx.mode === 'dry-run') return;
  const webhookEnv = ctx.config.report.discord_webhook_env;
  // Its own wait, past the night's end: the Reporter, Discord and the email each wait up to 15 minutes for the network.
  const network = new NetworkGuard({
    log: ctx.log,
    now: ctx.now,
    sleep: ctx.deps.sleep ?? defaultSleep,
    maxMs: Math.min(ctx.deps.intervals?.networkMaxMs ?? REPORT_NETWORK_WAIT_MAX_MS, REPORT_NETWORK_WAIT_MAX_MS),
    ...(ctx.deps.networkProbe === undefined ? {} : { probe: ctx.deps.networkProbe }),
    ...(ctx.deps.intervals?.networkEveryMs === undefined ? {} : { everyMs: ctx.deps.intervals.networkEveryMs }),
  });
  try {
    const result = await (ctx.deps.writeReport ?? writeMorningReport)({
      runDir: ctx.runDir,
      secrets: ctx.secrets,
      model: ctx.config.models.reporter,
      way: ctx.config.models.provider,
      webhookEnv,
      voice: ctx.config.report.voice,
      budget: ctx.budget,
      tracing: ctx.tracing,
      ...(ctx.approvals === undefined ? {} : { inbox: ctx.approvals }),
      // A test run (--only) and --no-post write the report but post nothing: no Discord message, no email.
      post: !ctx.practice && !ctx.testRun && !ctx.noPost,
      ...(ctx.testRun ? { notPostedWhy: 'a test run posts nothing' } : {}),
      network,
    });
    if (result.wordsBy === 'facts') {
      // The why names the stop reason when the answer was cut off at its output limit.
      ctx.log.say('reporter', `the report uses its facts-only wording: ${result.wordsWhy ?? 'no reason given'}`, {
        type: 'report.facts_only',
        data: { why: result.wordsWhy ?? null, stopReason: result.wordsStopReason ?? null },
      });
    }
    ctx.log.say('reporter', describeReport(result, webhookEnv), {
      type: 'report.written',
      data: { path: result.path, words: result.wordsBy, posted: result.posted?.ok ?? false, voice: result.voice.made },
    });
  } catch (error) {
    ctx.log.say('reporter', `the morning report could not be written: ${error instanceof Error ? error.message : String(error)}`, { type: 'report.failed' });
  }
}

/**
 * The Night Board as one page (night-board.html), after the morning report: the night as it ended, with the voice note
 * inside it, so it opens and plays from the repo with nothing running. A dry run has no board. It never fails the night.
 */
function nightBoard(ctx: NightContext): void {
  if (ctx.mode === 'dry-run') return;
  try {
    const path = saveNightBoard(ctx.runDir, { now: ctx.now, by: 'night' });
    ctx.log.say('reporter', `night board saved: ${withoutHome(path)} (one page, the voice note inside; opens with no server)`, { type: BOARD_SAVED, data: { path } });
  } catch (error) {
    ctx.log.say('reporter', `the night board could not be saved: ${error instanceof Error ? error.message : String(error)}`, { type: 'board.failed' });
  }
}

/** The report's last lines: the survey, whether work ran out, and how long the night ran; then the morning report. */
async function finishReport(ctx: NightContext, output: StepOutput): Promise<StepOutput> {
  const survey = surveyOf(ctx);
  const results = ctx.mode === 'real' && survey !== undefined ? survey.results() : [];
  if (results.length > 0 && survey !== undefined) {
    const done = results.filter((result) => result.status === 'done');
    const caught = done.reduce((sum, result) => sum + result.caught, 0);
    const notCaught = done.reduce((sum, result) => sum + result.notCaught, 0);
    const score = mutationScore(caught, notCaught);
    const tonight = survey.tonight();
    const partial = results.filter((result) => result.status === 'partial').length;
    const noTests = results.filter((result) => result.status === 'no_tests').length;
    const failed = results.filter((result) => result.status === 'failed').length;
    ctx.log.say(
      'reporter',
      `survey: tonight ${count(tonight.parts, 'part')} in ${durationText(tonight.durationMs)}, ${count(tonight.filesFinished, 'file')} finished; ` +
        `the map so far: ${String(done.length)} files measured (${String(partial)} partly, ${String(noTests)} that no test reaches, ${String(failed)} failed tonight), ` +
        `${String(caught + notCaught)} valid mutants, ${String(caught)} caught: mutation score ${score === null ? 'n/a' : `${String(score)}%`}; ` +
        `${String(survey.remaining().length)} of ${String(survey.size)} ranked files left; the test-strength map is in survey.md`,
      { type: 'report.survey', data: { surveyed: done.length, partial, noTests, failed, ranked: survey.size, caught, notCaught, parts: tonight.parts, durationMs: tonight.durationMs } },
    );
  }
  const noWork = readEvents(ctx.log.eventsPath).find((event) => event.type === 'night.no_work' && event.at >= ctx.night.startedAt);
  if (noWork !== undefined) {
    ctx.log.say('reporter', `no work left from ${hhmm(new Date(noWork.at))}: ${noWork.message?.replace(/^no work left: /, '') ?? ''}`, { type: 'report.no_work' });
  }
  const times = nightTimes(readEvents(ctx.log.eventsPath), new Date(ctx.night.startedAt), ctx.now());
  ctx.log.say('reporter', describeNightTimes(times), {
    type: 'report.times',
    data: { ranMs: times.ranMs, activeMs: times.activeMs, longestGapMs: times.longestGapMs, end: ctx.window.end.toISOString() },
  });
  await morningReport(ctx);
  nightBoard(ctx);
  ctx.steps.finish('report', output);
  return output;
}

/**
 * Every step of the night picks up its own work after a crash (the step journal, the file journal, the intent journal),
 * so Omega's tool journal may run a call that a crash cut off again; one that finished replays its saved output.
 */
const RESUMABLE_STEP = { idempotent: true } as const;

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
    annotations: RESUMABLE_STEP,
  });
  const scout = tool({
    name: 'scout',
    description: "Picks tonight's files and saves the plan; returns only ids.",
    inputSchema: { repos: { type: 'array' } },
    execute: (args: JsonObject) => scoutStep(ctx, args),
    annotations: RESUMABLE_STEP,
  });
  const job = tool({
    name: 'file_job',
    description: 'Runs the whole pipeline for one file. Never fails: returns gave_up instead.',
    inputSchema: FILE_ITEM_SCHEMA,
    execute: (args: JsonObject) => fileStep(ctx, args),
    annotations: RESUMABLE_STEP,
  });
  const surveyWatch = tool({
    name: 'survey_watch',
    description: "Until the night ends: the mutation survey and watch mode over the night's pull requests, with no new file.",
    inputSchema: { files: { type: 'array' }, scout: { type: 'object' } },
    execute: (args: JsonObject) => surveyWatchStep(ctx, args),
    annotations: RESUMABLE_STEP,
  });
  const report = tool({
    name: 'report',
    description: 'Writes the morning report from the files the night did.',
    inputSchema: { files: { type: 'array' } },
    execute: (args: JsonObject) => reportStep(ctx, args),
    annotations: RESUMABLE_STEP,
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
      toolStep('survey_watch', surveyWatch, { arguments: { files: '{{nodes.files}}', scout: '{{nodes.scout.content}}' } }),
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

/**
 * The folder a new night writes into: the one the shift handed it (`--run-dir`) when no other run owns it, else a free
 * one (runs/<date>, or runs/<date>-<HHMM> when another run owns that). Practice mode always uses runs/practice.
 */
export function firstRunDir(runsRoot: string, mode: NightMode, start: Date, asked?: string): string {
  if (mode === 'practice') return join(runsRoot, 'practice');
  if (asked !== undefined && isFreeFor(resolve(asked), undefined, true)) return resolve(asked);
  return pickRunDir(runsRoot, mode, start);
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
  if (options.stopAt !== undefined) {
    try {
      parseStopAt(options.stopAt);
    } catch (error) {
      return usage(`--stop-at: ${errorText(error).replace('stop_at must be', 'it must be')}`);
    }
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
  if (ctx.targets.every((target) => target.config.survey_only)) return `real night, survey only: the mutation survey, no pull requests; ${repos}${only}`;
  return `real night: one pull request per proven file, never merged; ${repos}${only}`;
}

async function runLocked(options: NightOptions, request: NightRequest, stateDir: string, staleLockPid: number | undefined): Promise<NightOutcome> {
  const now = options.now ?? (() => new Date());
  const deps = options.deps ?? {};
  const { mode, targets } = request;
  const [first] = targets as [ScoutTarget, ...ScoutTarget[]];
  const config = first.config;
  const stopAt = options.stopAt ?? config.stop_at;
  const testRun = options.only !== undefined;
  const runsRoot = options.runsRoot ?? join(REPO_ROOT, 'runs');
  let refusedRunDir: string | undefined;
  const { night, existing } = openNight(join(stateDir, CURRENT_NIGHT_FILE), {
    mode,
    now: now(),
    plan: (begin) => {
      const picked = firstRunDir(runsRoot, mode, begin, options.runDir);
      if (options.runDir !== undefined && resolve(options.runDir) !== picked) refusedRunDir = options.runDir;
      return { stopAt, minHours: config.min_hours, endsAt: nightWindow(begin, { stop_at: stopAt, min_hours: config.min_hours }).end.toISOString(), testRun, runDir: picked };
    },
  });
  const start = new Date(night.startedAt);
  // A night saved before run folders were recorded keeps the date folder it was writing into.
  const runDir = night.runDir ?? runDirFor(runsRoot, mode, start);
  if (mode !== 'practice') claimRunDir(runDir, { threadId: night.threadId }, now());
  const log = new NightLog({ dir: runDir, now, ...(options.echo === undefined ? {} : { echo: options.echo }) });
  if (refusedRunDir !== undefined) {
    log.say('night', `--run-dir ${refusedRunDir} is not used: another run owns it; this run writes into ${runDir}`, { type: 'night.run_dir_taken', data: { asked: refusedRunDir, runDir } });
  }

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

  // The end the first start worked out (decision 17): a restart never moves it, whatever the flags or settings say now.
  const window = nightWindow(start, { stop_at: night.stopAt ?? stopAt, min_hours: night.minHours ?? config.min_hours });
  if (existing && options.stopAt !== undefined && night.stopAt !== undefined && options.stopAt !== night.stopAt) {
    log.say('night', `--stop-at ${options.stopAt} is not used: this night started with stop_at ${night.stopAt} and still ends at ${hhmm(window.end)} (state/current-night.json)`, {
      type: 'night.stop_at_kept',
    });
  }
  const isTestRun = night.testRun ?? testRun;
  const secrets = options.secrets ?? (mode === 'practice' ? new Secrets({}) : Secrets.load());
  const tracing = deps.tracing ?? (mode === 'practice' ? NO_TRACING : futureAgiTracing(secrets));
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
    secrets,
    workRoot,
    log,
    runDir,
    stateDir,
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
            ...(options.drillAt === undefined ? {} : { at: options.drillAt }),
            sleep: deps.sleep ?? defaultSleep,
            ...(echo === undefined ? {} : { write: (text: string) => { echo(text.trimEnd()); } }),
          })
        : NO_PAUSE,
    deps,
    lastSaved: undefined,
    ...(options.tirionCommand === undefined ? {} : { tirionCommand: options.tirionCommand }),
    isNight: mode === 'real' && !isTestRun,
    testRun: isTestRun,
    noPost: options.noPost === true,
    budget: new NightBudget({ budgetUsd: config.budget_usd, eventsPath: log.eventsPath, since: night.startedAt, id: night.threadId, log }),
    tracing,
    pauseSwitch: new PauseSwitch({
      repoRoot: options.pauseRoot ?? REPO_ROOT,
      log,
      now,
      ...(deps.readNightSwitch !== undefined ? { readSwitch: deps.readNightSwitch } : defaultSwitchReader(mode, secrets)),
    }),
    ...(mode === 'real' ? { approvals: deps.approvals ?? new ApprovalInbox(join(options.stateRoot ?? join(REPO_ROOT, 'state'), APPROVALS_FILE)) } : {}),
    network: new NetworkGuard({
      log,
      now,
      sleep: deps.sleep ?? defaultSleep,
      endAt: window.end,
      ...(deps.networkProbe === undefined ? {} : { probe: deps.networkProbe }),
      ...(deps.intervals?.networkEveryMs === undefined ? {} : { everyMs: deps.intervals.networkEveryMs }),
      ...(deps.intervals?.networkMaxMs === undefined ? {} : { maxMs: deps.intervals.networkMaxMs }),
    }),
    seenIssues: new Map(),
    records: { runsRoot, historyPath: join(options.stateRoot ?? join(REPO_ROOT, 'state'), SURVEY_HISTORY_FILE) },
  };

  const store = await SqliteWorkflowRunStore.open(join(stateDir, RUN_STORE_FILE));
  // Omega's durable tool journal: each tool step's call is journaled under the night's thread, so after a restart a
  // step that finished replays its saved output instead of running again (and Omega no longer warns "tool calls re-run
  // on resume: no durable tool journal"). The crew's own stage journal still covers the work inside a file.
  const toolJournal = await SqliteOmegaDurableTaskJournalStore.open(join(dir, TOOL_JOURNAL_FILE));
  try {
    const checkpointer = createWorkflowCheckpointer({ store });
    const app = createOmega({ ...tracing.options, journal: { store: toolJournal, runId: night.threadId } });
    const snapshot = await app.getWorkflowState(night.threadId, { checkpointer });
    const resumed = snapshot?.status === 'running' || snapshot?.status === 'waiting';
    const commit = await (deps.crewCommit ?? (() => crewCommit(REPO_ROOT)))();
    const kept = `${ctx.isNight ? `; the night still ends at ${hhmm(window.end)}, as its first start worked out` : ''}; runs from ${describeCommit(commit)}`;
    if (resumed) {
      log.say('night', `picked up again: thread ${night.threadId}; ${describeStoppedRun(snapshot)}${kept}`, {
        type: 'night.picked_up',
        data: { threadId: night.threadId, runId: snapshot.runId, next: [...snapshot.nextNodeIds], end: window.end.toISOString(), timeZone: machineZone() },
      });
    } else if (existing) {
      log.say('night', `starting thread ${night.threadId} again: it has no run to resume${snapshot === undefined ? '' : ` (its last run ${snapshot.status})`}${kept}`, {
        type: 'night.restarted',
        data: { threadId: night.threadId, end: window.end.toISOString(), timeZone: machineZone() },
      });
    } else {
      log.say('night', `night started (${startLine(ctx)}); thread ${night.threadId}; ${endWords(ctx)}; runs from ${describeCommit(commit)}`, {
        type: 'night.started',
        // The zone the night's clock is in: the morning report says every time in it, wherever it is rebuilt.
        data: { threadId: night.threadId, end: window.end.toISOString(), commit: commit.sha, dirty: commit.dirty, night: ctx.isNight, timeZone: machineZone() },
      });
    }
    log.say('night', tracing.on ? `traces go to Future AGI (project ${tracing.project ?? ''})` : 'traces stay local: FI_API_KEY and FI_SECRET_KEY are not both in .env', { type: 'night.tracing' });
    clearStrykerSandboxes(ctx);
    if (options.drill === true) {
      const after = options.drillAt === undefined ? 'each saved step' : options.drillAt.join(', ');
      log.say('night', `drill: pausing ${String(options.drillSeconds ?? 30)} s after ${after}`, { type: 'drill.on' });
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
    await ctx.watch?.stop();
    store.close();
    toolJournal.close();
    intents?.close();
    await tracing.flush();
  }
}

/**
 * Removes the Stryker sandboxes an earlier process left in the work folders, when a night starts or picks up again: a
 * crash or a stop leaves them, and the target's test command would run their tests too. No Stryker runs yet.
 */
function clearStrykerSandboxes(ctx: NightContext): void {
  const folders = ctx.practice ? [ctx.workDir] : ctx.targets.map((target) => join(ctx.workRoot, target.idPrefix, target.config.package_path));
  const cleared = folders.filter((folder) => clearStrykerTemp(folder));
  if (cleared.length === 0) return;
  ctx.log.say('night', `removed the Stryker sandboxes an earlier run left behind (${STRYKER_TEMP_DIR} in ${cleared.join(', ')})`, {
    type: 'night.stryker_temp_cleared',
    data: { folders: cleared },
  });
}

/** When this run ends, for its first line. */
function endWords(ctx: NightContext): string {
  if (ctx.isNight) return describeNightEnd(ctx.window);
  if (ctx.practice) return 'practice mode is not a night: it ends when its files are done (no survey, no 6-hour wait)';
  if (ctx.mode === 'dry-run') return 'a dry run is not a night: it ends when the plan is written (no survey run, no 6-hour wait)';
  if (ctx.targets.every((target) => target.config.survey_only)) return 'a short test run (--only), not a night: it ends when its one survey file is done, with no other file and no 6-hour wait';
  return 'a short test run (--only), not a night: it ends when its files are done, with no survey and no 6-hour wait';
}

/** Reads the pinned "Night switch" issue of this repo with gh (real nights and dry runs; practice mode reads only STOP). */
function defaultSwitchReader(mode: NightMode, secrets: Secrets): { readSwitch?: () => Promise<SwitchIssue | undefined> } {
  if (mode === 'practice') return {};
  let slug: Promise<string | undefined> | undefined;
  return {
    readSwitch: async () => {
      slug ??= crewSlug();
      const found = await slug;
      // No GitHub remote: only the STOP file counts.
      return found === undefined ? undefined : readNightSwitch(found, undefined, ghEnv(secrets));
    },
  };
}

/** This repo's OWNER/NAME on GitHub, from its origin remote; undefined when it has none. */
async function crewSlug(): Promise<string | undefined> {
  try {
    return slugFromRemote(await git(REPO_ROOT, ['remote', 'get-url', 'origin'], { timeoutMs: 10_000 }));
  } catch {
    return undefined;
  }
}
