// The mutation survey: the night's long, honest job once the fixes are done, and while the Gatekeeper waits for CI.
// Mutation testing is too slow for CI, so it runs at night. The Breaker plants every mutant Stryker can make in a file
// and measures which ones the tests catch, down a ranked list of the target's riskiest files (cognitive complexity
// times the share the tests do not cover, from SonarQube's measures), including files with no SonarQube issue. Test
// support code (mocks, test helpers) is not product code and is left out. No model is called.
//
// Each file is surveyed in parts: line ranges of a few minutes each, sized from how long earlier parts of the same repo
// took (src/state/survey-history.ts). Every finished part is kept in the survey history in state/, keyed by repo, file,
// line range and the file's own content (its git blob hash; the commit is kept too), so a pause for a gate, the end of a
// run or a crash loses at most the part in progress, and a later run carries on where the last one stopped: a part is
// measured again only when its file changed, never because some other commit landed (a CI pull request, a morning
// merge). In a gate wait a part gets at most GATE_WAIT_PART_MS and stops as soon as the gate's result is in, so a part
// never holds up a gate (Run 4's gate waits took 20 minutes, behind parts of up to 19); a part that hits its own time
// limit is not started again in the same run.
//
// The result is a test-strength map (survey.md and survey.json in the run's folder): each file's mutation score, its
// weakest spots (the functions with the most surviving mutants) and the runs (and commits) that measured it, over every
// run so far: the tests may have changed since. A file no test reaches with the target's test command is said so plainly
// (and not tried again that night, whatever the commit, nor later at that commit); any other Stryker failure keeps the
// last lines of Stryker's output.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import type { GraveyardConfig } from '../config.ts';
import { isTestFile } from '../guards/diff-guard.ts';
import type { NightLog } from '../log.ts';
import { type BreakFileOptions, type BreakResult, breakFile } from '../roles/breaker.ts';
import { type DonePart, type FunctionSurvivors, type RedoReason, SurveyHistory, mergeFunctions } from '../state/survey-history.ts';
import { git, headSha } from '../tools/git.ts';
import type { EnvSettings } from '../tools/process.ts';
import type { FileMeasures } from '../tools/sonarqube.ts';
import { type LineRange, formatRange, mergeRanges, splitIntoParts, uncoveredRanges } from '../tools/source.ts';
import { type Mutant, type StrykerProgress, StrykerRunError, type TestRunner, describeMutant, describeProgress, reachesNoTests } from '../tools/stryker.ts';
import { durationText } from './clock.ts';
import { type Heartbeat, PROGRESS_EVERY_MS, withHeartbeat } from './heartbeat.ts';
import { fileIdFor } from './practice-scout.ts';

export const SURVEY_PLAN_FILE = 'survey-plan.json';
export const SURVEY_JSON_FILE = 'survey.json';
export const SURVEY_MARKDOWN_FILE = 'survey.md';
/** A survey part is not started with less time than this. */
export const MIN_SURVEY_SLICE_MS = 3 * 60_000;
/** How long one part should take: short enough that a gate is read soon after CI finishes. */
export const PART_TARGET_MS = 4 * 60_000;
/** The longest a part may run while the Gatekeeper waits for CI. */
export const GATE_WAIT_PART_MS = 5 * 60_000;
/** Lines per part before any part of the repo has been timed. */
export const DEFAULT_PART_LINES = 150;
const MIN_PART_LINES = 20;
const MAX_PART_LINES = 2_000;
/** The longest one part may run, whatever time is left. */
const MAX_PART_MS = 45 * 60_000;
/** How many lines of Stryker's output a failure keeps. */
const OUTPUT_TAIL_LINES = 15;
/** How many weak spots the map lists per file. */
const WEAK_SPOTS = 5;
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
/** Mocks and test helpers: code for the tests, not product code. */
const MOCKS_FOLDER = /(?:^|\/)(?:mocks|__mocks__)\//;
const TEST_HELPERS = /(?:^|\/)test-helpers?\.[cm]?[jt]sx?$/;

/** True for test-support code (src/mocks/, __mocks__/, test-helpers.ts): the survey leaves it out. */
export function isTestSupportFile(path: string): boolean {
  const normal = path.replaceAll('\\', '/');
  return MOCKS_FOLDER.test(normal) || TEST_HELPERS.test(normal);
}

/** One file of the survey's ranked list. */
export interface SurveyFile {
  readonly fileId: string;
  readonly repo: string;
  /** Relative to the package folder. */
  readonly file: string;
  /** Path in the SonarQube project. */
  readonly projectPath: string;
  readonly coverage: number | null;
  readonly cognitiveComplexity: number | null;
  readonly risk: number;
  /** Open SonarQube issues the crew may fix in it (0 for most). */
  readonly issues: number;
  readonly rank: number;
}

export interface SurveyPlan {
  readonly files: readonly SurveyFile[];
}

/** A function with surviving mutants. */
export type WeakSpot = FunctionSurvivors;

function folderPrefix(path: string): string {
  const normal = posix.normalize(path.replaceAll('\\', '/'));
  if (normal === '.' || normal === '' || normal === './') return '';
  return normal.endsWith('/') ? normal : `${normal}/`;
}

function riskOf(measure: FileMeasures): number {
  const complexity = measure.cognitiveComplexity ?? 0;
  const uncovered = 1 - Math.min(Math.max(measure.coverage ?? 0, 0), 100) / 100;
  return Math.round(complexity * uncovered * 100) / 100;
}

/** Risk first, then complexity, then less coverage, then the path. */
function compareSurvey(a: Omit<SurveyFile, 'rank'>, b: Omit<SurveyFile, 'rank'>): number {
  return (
    b.risk - a.risk ||
    (b.cognitiveComplexity ?? 0) - (a.cognitiveComplexity ?? 0) ||
    (a.coverage ?? 0) - (b.coverage ?? 0) ||
    a.projectPath.localeCompare(b.projectPath) ||
    a.repo.localeCompare(b.repo)
  );
}

/** A survey file's id, which names its folder of parts in a run (`survey/<fileId>`): `actual-survey-src-x` for `src/x.ts`. */
export function surveyFileId(idPrefix: string, file: string): string {
  return fileIdFor(`${idPrefix}-survey`, file);
}

/**
 * One target's survey candidates: every source file SonarQube measured inside package_path and allowed_paths and not
 * in excluded_paths, test files, test-support code and type declarations left out, with its risk.
 */
export function surveyCandidates(
  target: {
    readonly config: Pick<GraveyardConfig, 'repo' | 'package_path' | 'allowed_paths'> & Partial<Pick<GraveyardConfig, 'excluded_paths'>>;
    readonly idPrefix: string;
  },
  measures: ReadonlyMap<string, FileMeasures>,
  issueCounts: ReadonlyMap<string, number> = new Map(),
): Omit<SurveyFile, 'rank'>[] {
  const prefix = folderPrefix(target.config.package_path);
  const allowed = target.config.allowed_paths.map(folderPrefix);
  const excluded = target.config.excluded_paths ?? [];
  const files: Omit<SurveyFile, 'rank'>[] = [];
  for (const [projectPath, measure] of measures) {
    if (!projectPath.startsWith(prefix)) continue;
    const file = projectPath.slice(prefix.length);
    if (!allowed.some((path) => path === '' || file.startsWith(path))) continue;
    if (excluded.some((path) => file === path || file.startsWith(folderPrefix(path)))) continue;
    if (!SOURCE.test(file) || file.endsWith('.d.ts') || isTestFile(file) || isTestSupportFile(file)) continue;
    files.push({
      fileId: surveyFileId(target.idPrefix, file),
      repo: target.config.repo,
      file,
      projectPath,
      coverage: measure.coverage ?? null,
      cognitiveComplexity: measure.cognitiveComplexity ?? null,
      risk: riskOf(measure),
      issues: issueCounts.get(projectPath) ?? 0,
    });
  }
  return files;
}

/** Every repo's candidates as one ranked list. */
export function rankSurvey(candidates: readonly Omit<SurveyFile, 'rank'>[]): SurveyFile[] {
  return [...candidates].sort(compareSurvey).map((item, index) => ({ ...item, rank: index + 1 }));
}

export function writeSurveyPlan(runDir: string, files: readonly SurveyFile[]): string {
  const path = join(runDir, SURVEY_PLAN_FILE);
  writeFileSync(path, `${JSON.stringify({ files } satisfies SurveyPlan, null, 2)}\n`);
  return path;
}

export function readSurveyPlan(path: string): SurveyPlan {
  return JSON.parse(readFileSync(path, 'utf8')) as SurveyPlan;
}

/** Every function with surviving mutants, most first. */
export function functionSurvivors(mutants: readonly Mutant[]): FunctionSurvivors[] {
  const byFunction = new Map<string, Mutant[]>();
  for (const mutant of mutants) {
    if (mutant.verdict !== 'not_caught') continue;
    byFunction.set(mutant.functionName, [...(byFunction.get(mutant.functionName) ?? []), mutant]);
  }
  return [...byFunction]
    .map(([functionName, list]) => ({
      functionName,
      notCaught: list.length,
      lines: [...new Set(list.map((mutant) => mutant.start.line))].sort((a, b) => a - b),
      example: describeMutant(list[0] as Mutant),
    }))
    .sort((a, b) => b.notCaught - a.notCaught || a.functionName.localeCompare(b.functionName));
}

/** The functions with the most surviving mutants. */
export function weakSpots(mutants: readonly Mutant[]): WeakSpot[] {
  return functionSurvivors(mutants).slice(0, WEAK_SPOTS);
}

/** caught / (caught + not caught), in percent with one decimal. */
export function mutationScore(caught: number, notCaught: number): number | null {
  const valid = caught + notCaught;
  return valid === 0 ? null : Math.round((caught / valid) * 1000) / 10;
}

function scoreText(score: number | null): string {
  return score === null ? 'no valid mutant' : `${String(score)}%`;
}

/** Where one repo's survey runs. */
export interface SurveyTarget {
  readonly repo: string;
  /** The work folder (repo root). */
  readonly workDir: string;
  readonly packagePath: string;
  readonly testRunner: TestRunner;
  /** test_command, for saying which command reaches no test. */
  readonly testCommand?: string;
  readonly env?: EnvSettings;
  /** The commit the work folder's base branch is at: which work counts as done before the first part runs. */
  readonly baseSha?: string;
}

export interface SurveyOptions {
  readonly planPath: string;
  readonly targets: readonly SurveyTarget[];
  readonly runDir: string;
  /** state/survey-history.jsonl: every part any run measured. */
  readonly historyPath: string;
  readonly log: NightLog;
  readonly now: () => Date;
  readonly breakFile?: (options: BreakFileOptions) => Promise<BreakResult>;
  /** The commit a work folder is at; `git rev-parse HEAD` by default. */
  readonly commitOf?: (workDir: string) => Promise<string>;
  /** Lines per part, whatever the timings say; tests set it. */
  readonly partLines?: number;
}

export interface RunNextOptions {
  /** The most this part may take: the time left in the night, or in a gate wait. */
  readonly limitMs: number;
  /** In a gate wait: a part cut off by the wait's end is redone later, "paused for a gate". */
  readonly inGateWait?: boolean;
  /** Called on Stryker's progress and by the timer: the night's watch checks. */
  readonly onBeat?: () => Promise<void>;
  /**
   * Asked on Stryker's progress and by the timer (in a gate wait: has the gate's result come in?): when it says true,
   * the part is stopped, and measured again later.
   */
  readonly stopWhen?: () => Promise<boolean>;
  /** Before the part: put the work folder on the base commit (after the fixes, not during a gate wait). */
  readonly onBase?: boolean;
}

/** What one part of the survey ended with. */
export type PartStatus = 'done' | 'interrupted' | 'no_tests' | 'failed';

export interface SurveyPartResult {
  readonly fileId: string;
  readonly repo: string;
  readonly file: string;
  readonly rank: number;
  readonly part: LineRange;
  readonly status: PartStatus;
  readonly total: number;
  readonly caught: number;
  readonly notCaught: number;
  readonly invalid: number;
  readonly durationMs: number;
  readonly commit: string;
  /** True when this part finished the file (every line measured, or no test reaches it). */
  readonly fileDone: boolean;
  readonly reason?: string;
  readonly outputTail?: string;
}

export type MapStatus = 'done' | 'partial' | 'no_tests' | 'failed';

/** One file of the test-strength map, over every run so far. */
export interface SurveyResult {
  readonly repo: string;
  readonly file: string;
  /** Its rank in tonight's list; absent for a file tonight's list no longer has. */
  readonly rank?: number;
  readonly status: MapStatus;
  /** The commit of the newest entry for the file's content. */
  readonly commit: string;
  /** The file's git blob hash its parts were measured at. */
  readonly blob?: string;
  readonly fileLines: number;
  readonly measuredLines: number;
  readonly total: number;
  readonly caught: number;
  readonly notCaught: number;
  readonly invalid: number;
  /** caught / (caught + not caught), 0-100 with one decimal; null with no valid mutant. */
  readonly score: number | null;
  readonly durationMs: number;
  /** The run folders whose parts measured it. */
  readonly runs: readonly string[];
  /** Each of those runs with the commit it measured at (the tests at that commit are the ones measured). */
  readonly measuredBy: readonly { readonly run: string; readonly commit: string }[];
  readonly weakest: readonly WeakSpot[];
  /** Why it is not measured (no tests reach it, or Stryker failed). */
  readonly reason?: string;
  readonly outputTail?: string;
}

/** What tonight's run surveyed. */
export interface SurveyTonight {
  readonly parts: number;
  readonly filesFinished: number;
  readonly durationMs: number;
}

function lineCount(path: string): number {
  return Math.max(1, readFileSync(path, 'utf8').split('\n').length);
}

/** The blob of a file the work folder does not have: no part has it. */
const MISSING_BLOB = 'missing';
/** How many paths one `git hash-object` call gets. */
const HASH_BATCH = 200;

/** The last lines of a failed run's output. */
export function outputTail(output: string, lines = OUTPUT_TAIL_LINES): string {
  return output.trim().split('\n').slice(-lines).join('\n');
}

function redoWords(why: RedoReason, run: string, thisRun: string): string {
  const where = run === thisRun ? 'earlier in this run' : `in run ${run}`;
  if (why === 'gate') return `it was paused for a gate ${where}`;
  if (why === 'end') return `the end of the run cut it off ${where}`;
  return `a crash cut it off ${where}`;
}

/** Why a part was stopped: the gate's result came in, or it hit its limit (in a gate wait, or at the run's end). */
function interruptWords(stop: { stopped: boolean; why: RedoReason; limitMs: number; leftMs: number }): string {
  if (stop.stopped) return "the gate's result is in (or its wait is over), so the Gatekeeper reads it now";
  if (stop.why === 'gate') return `it hit its limit of ${durationText(stop.limitMs)} in a gate wait`;
  return stop.leftMs <= stop.limitMs ? `the run's time ran out (${durationText(stop.limitMs)} left)` : `it hit its limit of ${durationText(stop.limitMs)}`;
}

function linesWord(range: LineRange): string {
  return range.startLine === range.endLine ? `line ${String(range.startLine)}` : `lines ${formatRange(range)}`;
}

/** The survey of one run, carrying on from the survey history. */
export class Survey {
  private readonly options: SurveyOptions;
  private readonly history: SurveyHistory;
  private readonly plan: SurveyPlan;
  private readonly run: string;
  /** The commit each repo's work folder was last measured at (its base commit until a part ran). */
  private readonly commits = new Map<string, string>();
  /** Files that failed tonight: not tried again in this run. */
  private readonly failedTonight = new Set<string>();
  /** Parts (by repo, file and first line) that hit their time limit tonight: not started again in this run. */
  private readonly limitHitTonight = new Set<string>();
  /** Each file's line count, by repo, file and the commit its work folder was at. */
  private readonly lineCounts = new Map<string, number>();
  /** Each file's git blob hash, by repo, file and commit (`git hash-object`, loaded by `ready` and `runNext`). */
  private readonly blobs = new Map<string, string>();
  private partsTonight = 0;
  private filesFinishedTonight = 0;
  private msTonight = 0;

  constructor(options: SurveyOptions) {
    this.options = options;
    this.plan = readSurveyPlan(options.planPath);
    this.history = new SurveyHistory(options.historyPath);
    this.run = basename(options.runDir);
    for (const target of options.targets) if (target.baseSha !== undefined) this.commits.set(target.repo, target.baseSha);
    for (const entry of this.history.all()) {
      if (entry.event === 'failed' && entry.run === this.run) this.failedTonight.add(`${entry.repo}\u0000${entry.file}`);
      if (entry.event === 'interrupted' && entry.hitLimit === true && entry.run === this.run) this.limitHitTonight.add(Survey.partKey(entry, entry.startLine));
    }
  }

  private static partKey(item: Pick<SurveyFile, 'repo' | 'file'>, startLine: number): string {
    return `${item.repo}\u0000${item.file}\u0000${String(startLine)}`;
  }

  get size(): number {
    return this.plan.files.length;
  }

  private target(repo: string): SurveyTarget {
    const target = this.options.targets.find((candidate) => candidate.repo === repo);
    if (target === undefined) throw new Error(`the survey has no work folder for ${repo}`);
    return target;
  }

  private sourcePath(item: Pick<SurveyFile, 'repo' | 'file'>): string {
    const target = this.target(item.repo);
    return join(target.workDir, target.packagePath, item.file);
  }

  private static key(item: Pick<SurveyFile, 'repo' | 'file'>, commit: string): string {
    return `${item.repo}\u0000${item.file}\u0000${commit}`;
  }

  /** The file's line count with its work folder at `commit` (read once per commit). */
  private fileLines(item: SurveyFile, commit: string): number {
    const key = Survey.key(item, commit);
    let lines = this.lineCounts.get(key);
    if (lines === undefined) {
      try {
        lines = lineCount(this.sourcePath(item));
      } catch {
        lines = 1;
      }
      this.lineCounts.set(key, lines);
    }
    return lines;
  }

  /**
   * Loads the git blob hash of each ranked file of the target with its work folder at `commit`: `git hash-object` on the
   * files as they are (the blob at the commit, for a clean work folder), one call per batch of files. Git computes it:
   * the crew never hashes file content itself.
   */
  private async loadBlobs(target: SurveyTarget, commit: string): Promise<void> {
    const unknown = this.plan.files.filter((item) => item.repo === target.repo && !this.blobs.has(Survey.key(item, commit)));
    const present = unknown.filter((item) => existsSync(this.sourcePath(item)));
    for (const item of unknown) if (!present.includes(item)) this.blobs.set(Survey.key(item, commit), MISSING_BLOB);
    for (let start = 0; start < present.length; start += HASH_BATCH) {
      const batch = present.slice(start, start + HASH_BATCH);
      const out = await git(target.workDir, ['hash-object', '--', ...batch.map((item) => posix.join(target.packagePath, item.file))]);
      const hashes = out.trim().split('\n');
      batch.forEach((item, index) => {
        const hash = hashes[index]?.trim();
        if (hash !== undefined && hash !== '') this.blobs.set(Survey.key(item, commit), hash);
      });
    }
  }

  /**
   * Loads every ranked file's blob at its repo's current commit, so `remaining()` knows which files a commit left
   * unchanged. `runNext` loads them too; call this before asking `remaining()` first.
   */
  async ready(): Promise<void> {
    for (const target of this.options.targets) {
      const commit = this.commits.get(target.repo) ?? (await (this.options.commitOf ?? headSha)(target.workDir));
      this.commits.set(target.repo, commit);
      await this.loadBlobs(target, commit);
    }
  }

  /**
   * The lines of a file still to measure with the work folder at `commit`: the lines no part measured with the file's
   * current content (at any commit); none when it is measured, or when no test reached it at this commit or tonight at
   * any commit. Before its blob is loaded, the whole file counts as left.
   */
  private leftAt(item: SurveyFile, commit: string): LineRange[] {
    if (this.history.noTests(item.repo, item.file, commit, this.run) !== undefined) return [];
    const whole = { startLine: 1, endLine: this.fileLines(item, commit) };
    const blob = this.blobs.get(Survey.key(item, commit));
    return blob === undefined ? [whole] : uncoveredRanges(whole, this.history.doneRanges(item.repo, item.file, blob));
  }

  /**
   * The files not measured yet (wholly) at their repo's commit, in rank order; files that failed tonight, and those
   * whose next part hit its time limit tonight, left out.
   */
  remaining(): SurveyFile[] {
    return this.plan.files.filter((item) => {
      if (this.failedTonight.has(`${item.repo}\u0000${item.file}`)) return false;
      const commit = this.commits.get(item.repo);
      if (commit === undefined) return true;
      const [next] = this.leftAt(item, commit);
      return next !== undefined && !this.limitHitTonight.has(Survey.partKey(item, next.startLine));
    });
  }

  /** What this run surveyed so far. */
  tonight(): SurveyTonight {
    return { parts: this.partsTonight, filesFinished: this.filesFinishedTonight, durationMs: this.msTonight };
  }

  /** Lines per part: about PART_TARGET_MS by the repo's earlier timings, and no more than `limitMs` allows. */
  private partLines(repo: string, limitMs: number): number {
    if (this.options.partLines !== undefined) return this.options.partLines;
    const msPerLine = this.history.msPerLine(repo);
    if (msPerLine === undefined) return DEFAULT_PART_LINES;
    const fit = Math.floor((Math.min(PART_TARGET_MS, limitMs * 0.8)) / msPerLine);
    return Math.min(Math.max(fit, MIN_PART_LINES), MAX_PART_LINES);
  }

  /** Surveys the next part of the next file; `none` when no file is left or the time is too short. */
  async runNext(asked: RunNextOptions): Promise<SurveyPartResult | 'none'> {
    const options = asked.inGateWait === true ? { ...asked, limitMs: Math.min(asked.limitMs, GATE_WAIT_PART_MS) } : asked;
    if (options.limitMs < MIN_SURVEY_SLICE_MS) return 'none';
    for (const item of this.remaining()) {
      const target = this.target(item.repo);
      if (options.onBase === true) {
        try {
          await git(target.workDir, ['checkout', '-q', 'graveyard-base']);
        } catch {
          // A work folder without the base branch (or with uncommitted work) is measured where it is; the commit says where.
        }
      }
      const commit = await (this.options.commitOf ?? headSha)(target.workDir);
      this.commits.set(item.repo, commit);
      await this.loadBlobs(target, commit);
      const left = this.leftAt(item, commit);
      const [next] = left;
      if (next === undefined || this.limitHitTonight.has(Survey.partKey(item, next.startLine))) continue;
      const source = readFileSync(this.sourcePath(item), 'utf8');
      const parts = splitIntoParts(source, item.file, next, this.partLines(item.repo, options.limitMs));
      return this.surveyPart(item, parts[0] as LineRange, commit, options, left);
    }
    return 'none';
  }

  private async surveyPart(item: SurveyFile, part: LineRange, commit: string, options: RunNextOptions, left: readonly LineRange[]): Promise<SurveyPartResult> {
    const { log, now } = this.options;
    const target = this.target(item.repo);
    const fileLines = this.fileLines(item, commit);
    const blob = this.blobs.get(Survey.key(item, commit)) ?? MISSING_BLOB;
    const key = { repo: item.repo, file: item.file, startLine: part.startLine, endLine: part.endLine, commit, blob, run: this.run, fileLines };
    const redo = this.history.redoReason(item.repo, item.file, blob, part);
    if (redo !== undefined) {
      log.say('breaker', `survey: measuring ${linesWord(part)} of ${item.file} again: ${redoWords(redo.why, redo.run, this.run)}`, {
        type: 'survey.redone',
        data: { fileId: item.fileId, startLine: part.startLine, endLine: part.endLine, why: redo.why, run: redo.run },
      });
    }
    const limitMs = Math.min(options.limitMs, MAX_PART_MS);
    const measured = fileLines - left.reduce((sum, range) => sum + range.endLine - range.startLine + 1, 0);
    const where = options.inGateWait === true ? ' while the Gatekeeper waits for CI' : '';
    log.say(
      'breaker',
      `survey #${String(item.rank)} of ${String(this.size)}: ${item.projectPath} (${item.repo.replace(/^github\.com\//, '')}) ${linesWord(part)} of ${String(fileLines)}` +
        `${measured > 0 ? ` (${String(measured)} lines measured before)` : ''}, cognitive complexity ${item.cognitiveComplexity === null ? 'unknown' : String(item.cognitiveComplexity)}, ` +
        `${item.coverage === null ? 'coverage unknown' : `${String(item.coverage)}% covered`}; at most ${durationText(limitMs)}${where}`,
      { type: 'survey.started', data: { fileId: item.fileId, rank: item.rank, commit, startLine: part.startLine, endLine: part.endLine } },
    );
    this.history.add({ ...key, event: 'started', at: now().toISOString() });
    const started = now();
    let lastProgress: StrykerProgress | undefined;
    let lastLogged = started.getTime();
    const label = `part-${String(part.startLine)}-${String(part.endLine)}`;
    const base = { fileId: item.fileId, repo: item.repo, file: item.file, rank: item.rank, part, commit };
    const { onBeat, stopWhen } = options;
    const stop = new AbortController();
    const beat = async (): Promise<void> => {
      await onBeat?.();
      if (stopWhen !== undefined && !stop.signal.aborted && (await stopWhen())) stop.abort();
    };
    const heartbeatOptions = {
      log,
      role: 'breaker' as const,
      now,
      what: () => `survey of ${item.file} ${linesWord(part)} (${lastProgress === undefined ? 'Stryker is setting up and running the tests once' : describeProgress(lastProgress)})`,
      ...(onBeat === undefined && stopWhen === undefined ? {} : { onBeat: beat }),
    };
    try {
      const broken = await withHeartbeat(heartbeatOptions, (heartbeat: Heartbeat) =>
        (this.options.breakFile ?? breakFile)({
          packageDir: join(target.workDir, target.packagePath),
          file: item.file,
          ranges: [part],
          testRunner: target.testRunner,
          outDir: join(this.options.runDir, 'survey', item.fileId),
          label,
          log,
          timeoutMs: limitMs,
          ...(target.env === undefined ? {} : { env: target.env }),
          ...(stopWhen === undefined ? {} : { signal: stop.signal }),
          onProgress: (progress) => {
            lastProgress = progress;
            const at = now().getTime();
            // Any line (a heartbeat, a watch check) counts: progress fills the quiet, it does not repeat what was just said.
            if (at - Math.max(lastLogged, log.lastLineAt?.getTime() ?? 0) >= PROGRESS_EVERY_MS) {
              lastLogged = at;
              log.say('breaker', `survey: ${item.file} ${linesWord(part)}: ${describeProgress(progress)}, ${durationText(at - started.getTime())} so far`, {
                type: 'survey.progress',
                data: { fileId: item.fileId, tested: progress.tested, total: progress.total, survived: progress.survived },
              });
            }
            void heartbeat.beat();
          },
        }),
      );
      const durationMs = now().getTime() - started.getTime();
      const counts = { total: broken.mutants.length, caught: broken.caught.length, notCaught: broken.notCaught.length, invalid: broken.invalid.length };
      this.history.add({ ...key, event: 'done', at: now().toISOString(), ...counts, durationMs, functions: functionSurvivors(broken.mutants) });
      this.count(durationMs);
      const fileDone = this.leftAt(item, commit).length === 0;
      const result: SurveyPartResult = { ...base, status: 'done', ...counts, durationMs, fileDone };
      this.finishPart(result);
      return result;
    } catch (error) {
      const durationMs = now().getTime() - started.getTime();
      this.count(durationMs);
      const output = error instanceof StrykerRunError ? error.result.output : '';
      const stopped = error instanceof StrykerRunError && error.result.stopped === true;
      const timedOut = error instanceof StrykerRunError && error.result.timedOut && !stopped;
      const empty = { total: lastProgress?.total ?? 0, caught: 0, notCaught: 0, invalid: 0, durationMs };
      if (stopped || timedOut) {
        const why = options.inGateWait === true ? 'gate' : 'end';
        const tested = lastProgress === undefined ? 'no mutant tested yet' : describeProgress(lastProgress);
        // A part that ran into its own limit would only run into it again: it is not started again tonight.
        const hitLimit = timedOut;
        this.history.add({ ...key, event: 'interrupted', at: now().toISOString(), why, tested, ...(hitLimit ? { hitLimit } : {}) });
        if (hitLimit) this.limitHitTonight.add(Survey.partKey(item, part.startLine));
        const reason = interruptWords({ stopped, why, limitMs, leftMs: options.limitMs });
        const next = hitLimit ? 'it is not started again tonight' : 'only this part is measured again later';
        log.say('breaker', `survey: ${item.file} ${linesWord(part)} stopped after ${durationText(durationMs)}: ${reason} (${tested}); ${next}, the parts before it are kept`, {
          type: why === 'gate' ? 'survey.paused_for_gate' : 'survey.cut_off',
          data: { fileId: item.fileId, startLine: part.startLine, endLine: part.endLine, why, hitLimit },
        });
        return { ...base, status: 'interrupted', ...empty, fileDone: false, reason };
      }
      if (reachesNoTests(output)) {
        const command = target.testCommand === undefined ? "this target's test command" : `this target's test command (${target.testCommand})`;
        const detail = `no tests reach it with ${command}: Stryker's test run found no test that imports it`;
        this.history.add({ ...key, startLine: 1, endLine: fileLines, event: 'no_tests', at: now().toISOString(), detail });
        log.say('breaker', `survey: ${item.file}: ${detail}; it is not tried again tonight, nor later at ${commit.slice(0, 7)}`, {
          type: 'survey.no_tests',
          data: { fileId: item.fileId, file: item.file, commit },
        });
        this.filesFinishedTonight += 1;
        this.writeMap();
        return { ...base, status: 'no_tests', ...empty, fileDone: true, reason: detail };
      }
      const reason = error instanceof Error ? (error.message.split('\n')[0] ?? error.message) : String(error);
      const tail = outputTail(output);
      this.history.add({ ...key, event: 'failed', at: now().toISOString(), reason, outputTail: tail });
      this.failedTonight.add(`${item.repo}\u0000${item.file}`);
      log.say('breaker', `survey: ${item.file} ${linesWord(part)}: failed after ${durationText(durationMs)}: ${reason}${tail === '' ? '' : `; Stryker's last lines: ${tail.split('\n').join(' / ')}`}`, {
        type: 'survey.failed',
        data: { fileId: item.fileId, file: item.file, reason, outputTail: tail },
      });
      this.writeMap();
      return { ...base, status: 'failed', ...empty, fileDone: false, reason, ...(tail === '' ? {} : { outputTail: tail }) };
    }
  }

  private count(durationMs: number): void {
    this.partsTonight += 1;
    this.msTonight += durationMs;
  }

  private finishPart(result: SurveyPartResult): void {
    const { log } = this.options;
    log.say(
      'breaker',
      `survey: ${result.file} ${linesWord(result.part)}: ${String(result.total)} mutants, ${String(result.caught)} caught, ${String(result.notCaught)} not caught, ` +
        `${String(result.invalid)} invalid, in ${durationText(result.durationMs)} (kept)`,
      {
        type: 'survey.part',
        data: { fileId: result.fileId, startLine: result.part.startLine, endLine: result.part.endLine, total: result.total, caught: result.caught, notCaught: result.notCaught, durationMs: result.durationMs },
      },
    );
    if (result.fileDone) {
      this.filesFinishedTonight += 1;
      const row = this.results().find((candidate) => candidate.repo === result.repo && candidate.file === result.file);
      if (row !== undefined) {
        const weakest = row.weakest[0];
        log.say(
          'breaker',
          `survey: ${row.file}: ${String(row.total)} mutants, ${String(row.caught)} caught, ${String(row.notCaught)} not caught, ${String(row.invalid)} invalid: ` +
            `mutation score ${scoreText(row.score)} in ${durationText(row.durationMs)} (${row.runs.length === 1 ? `run ${row.runs[0] ?? ''}` : `runs ${row.runs.join(', ')}`})` +
            (weakest === undefined ? '' : `; weakest: ${weakest.functionName} (${String(weakest.notCaught)} not caught, e.g. ${weakest.example})`),
          {
            type: 'survey.file',
            data: { fileId: result.fileId, status: row.status, total: row.total, caught: row.caught, notCaught: row.notCaught, score: row.score, durationMs: row.durationMs, runs: [...row.runs] },
          },
        );
      }
    }
    this.writeMap();
  }

  /** The test-strength map over every run so far: each file at the newest content (blob) any run measured it at. */
  results(): SurveyResult[] {
    const repos = new Set(this.options.targets.map((target) => target.repo));
    const newest = new Map<string, { repo: string; file: string; commit: string; blob: string | undefined; at: string }>();
    for (const entry of this.history.all()) {
      if (!repos.has(entry.repo) || entry.event === 'started' || entry.event === 'interrupted' || isTestSupportFile(entry.file)) continue;
      if (entry.event === 'failed' && entry.run !== this.run) continue;
      const id = `${entry.repo}\u0000${entry.file}`;
      const known = newest.get(id);
      if (known === undefined || entry.at >= known.at) newest.set(id, { repo: entry.repo, file: entry.file, commit: entry.commit, blob: entry.blob, at: entry.at });
    }
    const rankOf = new Map(this.plan.files.map((item) => [`${item.repo}\u0000${item.file}`, item.rank]));
    const rows = [...newest.values()].map((found) => this.row(found, rankOf.get(`${found.repo}\u0000${found.file}`)));
    return rows.sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) || a.repo.localeCompare(b.repo) || a.file.localeCompare(b.file));
  }

  private row(found: { readonly repo: string; readonly file: string; readonly commit: string; readonly blob: string | undefined }, rank: number | undefined): SurveyResult {
    const { repo, file, commit, blob } = found;
    // The file's entries for this content; an entry from before blobs (never re-keyed) stands alone, by its commit.
    const entries = this.history
      .all()
      .filter((entry) => entry.repo === repo && entry.file === file && (blob === undefined ? entry.blob === undefined && entry.commit === commit : entry.blob === blob));
    const parts = entries.filter((entry): entry is DonePart => entry.event === 'done');
    const fileLines = Math.max(0, ...entries.map((entry) => entry.fileLines));
    const noTests = this.history.noTests(repo, file, commit);
    const failed = entries.findLast((entry) => entry.event === 'failed' && entry.run === this.run);
    const measuredLines = mergeRanges(parts.map((part) => ({ startLine: part.startLine, endLine: part.endLine }))).reduce((sum, range) => sum + range.endLine - range.startLine + 1, 0);
    const measuredBy = new Map<string, string>();
    for (const part of parts) if (!measuredBy.has(part.run)) measuredBy.set(part.run, part.commit);
    const caught = parts.reduce((sum, part) => sum + part.caught, 0);
    const notCaught = parts.reduce((sum, part) => sum + part.notCaught, 0);
    let status: MapStatus = measuredLines >= fileLines && parts.length > 0 ? 'done' : 'partial';
    if (noTests !== undefined) status = 'no_tests';
    else if (status === 'partial' && failed !== undefined) status = 'failed';
    return {
      repo,
      file,
      ...(rank === undefined ? {} : { rank }),
      status,
      commit,
      ...(blob === undefined ? {} : { blob }),
      fileLines,
      measuredLines,
      total: parts.reduce((sum, part) => sum + part.total, 0),
      caught,
      notCaught,
      invalid: parts.reduce((sum, part) => sum + part.invalid, 0),
      score: mutationScore(caught, notCaught),
      durationMs: parts.reduce((sum, part) => sum + part.durationMs, 0),
      runs: [...measuredBy.keys()],
      measuredBy: [...measuredBy].map(([run, at]) => ({ run, commit: at })),
      weakest: mergeFunctions(parts).slice(0, WEAK_SPOTS),
      ...(noTests === undefined ? {} : { reason: noTests.detail }),
      ...(noTests === undefined && failed?.event === 'failed' ? { reason: failed.reason, outputTail: failed.outputTail } : {}),
    };
  }

  /** Rewrites survey.json and survey.md: the test-strength map so far, over every run. */
  writeMap(): void {
    const results = this.results();
    const left = this.remaining().length;
    writeFileSync(join(this.options.runDir, SURVEY_JSON_FILE), `${JSON.stringify({ files: results, notSurveyed: left, tonight: this.tonight() }, null, 2)}\n`);
    writeFileSync(join(this.options.runDir, SURVEY_MARKDOWN_FILE), renderSurvey(results, left));
  }
}

/** The first few lines of a weak spot, then how many more. */
function linesText(lines: readonly number[]): string {
  const shown = lines.slice(0, 6).join(', ');
  return lines.length > 6 ? `${shown} and ${String(lines.length - 6)} more` : shown;
}

function cell(text: string): string {
  return text.replaceAll('|', '\\|');
}

function notes(result: SurveyResult): string {
  if (result.status === 'no_tests') return result.reason ?? 'no tests reach it';
  if (result.status === 'failed') return `Stryker failed: ${result.reason ?? ''}`;
  const spots = result.weakest.map((spot) => `${spot.functionName} (${String(spot.notCaught)}, lines ${linesText(spot.lines)})`).join('; ') || '—';
  return result.status === 'partial' ? `${spots} (so far)` : spots;
}

/** `2026-12-19 at 189c74f, 2026-12-20-2300 at 5d1e0a2`: each run that measured the file, at its commit. */
function measuredByText(result: SurveyResult): string {
  if (result.measuredBy.length === 0) return `— at ${result.commit.slice(0, 7)}`;
  return result.measuredBy.map((entry) => `${entry.run} at ${entry.commit.slice(0, 7)}`).join(', ');
}

/** survey.md: the test-strength map for people, over every run so far. */
export function renderSurvey(results: readonly SurveyResult[], notSurveyed: number): string {
  const done = results.filter((result) => result.status === 'done');
  const caught = done.reduce((sum, result) => sum + result.caught, 0);
  const notCaught = done.reduce((sum, result) => sum + result.notCaught, 0);
  const partial = results.filter((result) => result.status === 'partial').length;
  const noTests = results.filter((result) => result.status === 'no_tests').length;
  const lines = [
    '# Test-strength map (mutation survey)',
    '',
    `${String(done.length)} files surveyed, ${String(caught + notCaught)} valid mutants, ${String(caught)} caught: ` +
      `overall mutation score ${scoreText(mutationScore(caught, notCaught))}. ${String(notSurveyed)} ranked files not surveyed yet` +
      `${partial > 0 ? ` (${String(partial)} of them partly)` : ''}${noTests > 0 ? `; ${String(noTests)} that no test reaches` : ''}.`,
    '',
    'Every run adds to this map. A file is measured again only when its content changes (each part is kept by the file\'s git blob),',
    'so a commit that does not touch it keeps its numbers. The tests may have changed since: "Measured by" says which run',
    'measured each file, and at which commit.',
    '',
    '| # | File | Lines measured | Mutants | Caught | Not caught | Score | Weakest spots | Measured by | Time |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const result of results) {
    lines.push(
      `| ${result.rank === undefined ? '—' : String(result.rank)} | ${cell(`${result.repo.replace(/^github\.com\//, '')}: ${result.file}`)} | ${String(result.measuredLines)} of ${String(result.fileLines)} | ` +
        `${String(result.total)} | ${String(result.caught)} | ${String(result.notCaught)} | ${result.status === 'done' ? scoreText(result.score) : '—'} | ${cell(notes(result))} | ` +
        `${measuredByText(result)} | ${durationText(result.durationMs)} |`,
    );
  }
  if (results.length === 0) lines.push('| — | nothing surveyed yet | | | | | | | | |');
  return `${lines.join('\n')}\n`;
}
