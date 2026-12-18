// The mutation survey: the night's long, honest job once the fixes are done, and while the Gatekeeper waits for CI.
// Mutation testing is too slow for CI, so it runs at night. The Breaker plants every mutant Stryker can make in one
// whole file at a time and measures which ones the tests catch, down a ranked list of the target's riskiest files
// (cognitive complexity times the share the tests do not cover, from SonarQube's measures), including files with no
// SonarQube issue. No model is called.
//
// The result is a test-strength map (runs/<date>/survey.md and survey.json): each file's mutation score and its weakest
// spots (the functions with the most surviving mutants). Progress is journaled per file in
// state/nights/<thread>/survey.jsonl, like the file journal: a restart skips the files that finished and redoes the one
// a crash cut off. While Stryker runs, its tested/total count goes to night.log every few minutes.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { GraveyardConfig } from '../config.ts';
import { isTestFile } from '../guards/diff-guard.ts';
import type { JsonObject, NightLog } from '../log.ts';
import { type BreakFileOptions, type BreakResult, breakFile } from '../roles/breaker.ts';
import { type RedoCounter, StageJournal } from '../state/file-journal.ts';
import { git, headSha } from '../tools/git.ts';
import type { FileMeasures } from '../tools/sonarqube.ts';
import { type Mutant, type StrykerProgress, StrykerRunError, type TestRunner, describeMutant, describeProgress } from '../tools/stryker.ts';
import { durationText } from './clock.ts';
import { type Heartbeat, PROGRESS_EVERY_MS, withHeartbeat } from './heartbeat.ts';
import { fileIdFor } from './practice-scout.ts';

export const SURVEY_PLAN_FILE = 'survey-plan.json';
export const SURVEY_JSON_FILE = 'survey.json';
export const SURVEY_MARKDOWN_FILE = 'survey.md';
export const SURVEY_JOURNAL_FILE = 'survey.jsonl';
/** The longest one file's survey may run. */
export const MAX_SURVEY_FILE_MS = 90 * 60_000;
/** A survey file is not started with less time than this. */
export const MIN_SURVEY_SLICE_MS = 3 * 60_000;
/** How many weak spots the map lists per file. */
const WEAK_SPOTS = 5;
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;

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
export interface WeakSpot {
  readonly functionName: string;
  readonly notCaught: number;
  readonly lines: readonly number[];
  /** One surviving mutant, as a one-line edit. */
  readonly example: string;
}

export type SurveyStatus = 'done' | 'cut_off' | 'failed';

/** One surveyed file. */
export interface SurveyResult {
  readonly fileId: string;
  readonly repo: string;
  readonly file: string;
  readonly rank: number;
  readonly status: SurveyStatus;
  readonly total: number;
  readonly caught: number;
  readonly notCaught: number;
  readonly invalid: number;
  /** caught / (caught + not caught), 0-100 with one decimal; null with no valid mutant. */
  readonly score: number | null;
  readonly durationMs: number;
  /** The work folder's commit the file was measured at. */
  readonly commit?: string;
  readonly weakest: readonly WeakSpot[];
  /** Why it failed or was cut off. */
  readonly reason?: string;
  /** Stryker's last count when it was cut off. */
  readonly tested?: string;
}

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

/**
 * One target's survey candidates: every source file SonarQube measured inside package_path and allowed_paths, test
 * files and type declarations left out, with its risk.
 */
export function surveyCandidates(
  target: { readonly config: Pick<GraveyardConfig, 'repo' | 'package_path' | 'allowed_paths'>; readonly idPrefix: string },
  measures: ReadonlyMap<string, FileMeasures>,
  issueCounts: ReadonlyMap<string, number> = new Map(),
): Omit<SurveyFile, 'rank'>[] {
  const prefix = folderPrefix(target.config.package_path);
  const allowed = target.config.allowed_paths.map(folderPrefix);
  const files: Omit<SurveyFile, 'rank'>[] = [];
  for (const [projectPath, measure] of measures) {
    if (!projectPath.startsWith(prefix)) continue;
    const file = projectPath.slice(prefix.length);
    if (!allowed.some((path) => path === '' || file.startsWith(path))) continue;
    if (!SOURCE.test(file) || file.endsWith('.d.ts') || isTestFile(file)) continue;
    files.push({
      fileId: fileIdFor(`${target.idPrefix}-survey`, file),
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

/** The functions with the most surviving mutants. */
export function weakSpots(mutants: readonly Mutant[]): WeakSpot[] {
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
    .sort((a, b) => b.notCaught - a.notCaught || a.functionName.localeCompare(b.functionName))
    .slice(0, WEAK_SPOTS);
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
  readonly env?: Readonly<Record<string, string>>;
}

export interface SurveyOptions {
  readonly planPath: string;
  readonly targets: readonly SurveyTarget[];
  readonly runDir: string;
  /** state/nights/<threadId>. */
  readonly journalDir: string;
  readonly log: NightLog;
  readonly now: () => Date;
  readonly redo?: RedoCounter;
  readonly breakFile?: (options: BreakFileOptions) => Promise<BreakResult>;
  /** The commit a work folder is at; `git rev-parse HEAD` by default. */
  readonly commitOf?: (workDir: string) => Promise<string>;
}

export interface RunNextOptions {
  /** The most this file may take: the time left in the night, or in a gate wait. */
  readonly limitMs: number;
  /** In a gate wait: a cut-off file is not finished, it runs again later; files cut off before are skipped. */
  readonly inGateWait?: boolean;
  /** Called on Stryker's progress and by the timer: the night's watch checks. */
  readonly onBeat?: () => Promise<void>;
  /** Before the file: put the work folder on the base commit (after the fixes, not during a gate wait). */
  readonly onBase?: boolean;
}

/** The survey of one night. */
export class Survey {
  private readonly options: SurveyOptions;
  private readonly journal: StageJournal;
  private readonly plan: SurveyPlan;
  /** Files a gate wait cut off: they wait for the time after the fixes. */
  private readonly tooLongForWaits = new Set<string>();

  constructor(options: SurveyOptions) {
    this.options = options;
    this.plan = readSurveyPlan(options.planPath);
    this.journal = new StageJournal(join(options.journalDir, SURVEY_JOURNAL_FILE), {
      scope: 'survey',
      now: options.now,
      ...(options.redo === undefined ? {} : { redo: options.redo }),
    });
  }

  get size(): number {
    return this.plan.files.length;
  }

  /** The files not surveyed yet, in rank order. */
  remaining(inGateWait = false): SurveyFile[] {
    return this.plan.files.filter((item) => !this.journal.isFinished(item.fileId) && !(inGateWait && this.tooLongForWaits.has(item.fileId)));
  }

  /** The finished files, in rank order. */
  results(): SurveyResult[] {
    return this.plan.files.flatMap((item) => {
      const data = this.journal.finished(item.fileId);
      return data === undefined ? [] : [data as unknown as SurveyResult];
    });
  }

  private target(repo: string): SurveyTarget {
    const target = this.options.targets.find((candidate) => candidate.repo === repo);
    if (target === undefined) throw new Error(`the survey has no work folder for ${repo}`);
    return target;
  }

  /** Surveys the next file; `none` when no file is left (or none fits a gate wait). */
  async runNext(options: RunNextOptions): Promise<SurveyResult | 'none'> {
    const [next] = this.remaining(options.inGateWait === true);
    if (next === undefined || options.limitMs < MIN_SURVEY_SLICE_MS) return 'none';
    return this.surveyFile(next, options);
  }

  private async surveyFile(item: SurveyFile, options: RunNextOptions): Promise<SurveyResult> {
    const { log, now } = this.options;
    const target = this.target(item.repo);
    if (options.onBase === true) {
      try {
        await git(target.workDir, ['checkout', '-q', 'graveyard-base']);
      } catch {
        // A work folder without the base branch (or with uncommitted work) is measured where it is; the commit says where.
      }
    }
    const commit = await (this.options.commitOf ?? headSha)(target.workDir);
    if (this.journal.begin(item.fileId).interrupted) {
      log.say('breaker', `survey: redoing ${item.file}: a crash cut it off before it finished`, { type: 'survey.redone', data: { fileId: item.fileId } });
    }
    const limitMs = Math.min(options.limitMs, MAX_SURVEY_FILE_MS);
    const where = options.inGateWait === true ? ' while the Gatekeeper waits for CI' : '';
    log.say(
      'breaker',
      `survey #${String(item.rank)} of ${String(this.size)}: ${item.projectPath} (${item.repo.replace(/^github\.com\//, '')}), cognitive complexity ` +
        `${item.cognitiveComplexity === null ? 'unknown' : String(item.cognitiveComplexity)}, ${item.coverage === null ? 'coverage unknown' : `${String(item.coverage)}% covered`}, ` +
        `${String(item.issues)} open issue(s); every mutant in the file, at most ${durationText(limitMs)}${where}`,
      { type: 'survey.started', data: { fileId: item.fileId, rank: item.rank, commit } },
    );
    const started = now();
    let lastProgress: StrykerProgress | undefined;
    let lastLogged = started.getTime();
    const outDir = join(this.options.runDir, 'survey', item.fileId);
    const heartbeatOptions = {
      log,
      role: 'breaker' as const,
      now,
      what: () => `survey of ${item.file} (${lastProgress === undefined ? 'Stryker is setting up and running the tests once' : describeProgress(lastProgress)})`,
      ...(options.onBeat === undefined ? {} : { onBeat: options.onBeat }),
    };
    let result: SurveyResult;
    try {
      const broken = await withHeartbeat(heartbeatOptions, (heartbeat: Heartbeat) =>
        (this.options.breakFile ?? breakFile)({
          packageDir: join(target.workDir, target.packagePath),
          file: item.file,
          ranges: [{ startLine: 1, endLine: lineCount(join(target.workDir, target.packagePath, item.file)) }],
          testRunner: target.testRunner,
          outDir,
          label: 'survey',
          log,
          timeoutMs: limitMs,
          ...(target.env === undefined ? {} : { env: target.env }),
          onProgress: (progress) => {
            lastProgress = progress;
            const at = now().getTime();
            // Any line (a heartbeat, a watch check) counts: progress fills the quiet, it does not repeat what was just said.
            if (at - Math.max(lastLogged, log.lastLineAt?.getTime() ?? 0) >= PROGRESS_EVERY_MS) {
              lastLogged = at;
              log.say('breaker', `survey: ${item.file}: ${describeProgress(progress)}, ${durationText(at - started.getTime())} so far`, {
                type: 'survey.progress',
                data: { fileId: item.fileId, tested: progress.tested, total: progress.total, survived: progress.survived },
              });
            }
            void heartbeat.beat();
          },
        }),
      );
      const caught = broken.caught.length;
      const notCaught = broken.notCaught.length;
      result = {
        fileId: item.fileId,
        repo: item.repo,
        file: item.file,
        rank: item.rank,
        status: 'done',
        total: broken.mutants.length,
        caught,
        notCaught,
        invalid: broken.invalid.length,
        score: mutationScore(caught, notCaught),
        durationMs: now().getTime() - started.getTime(),
        commit,
        weakest: weakSpots(broken.mutants),
      };
    } catch (error) {
      const timedOut = error instanceof StrykerRunError && error.result.timedOut;
      const reason = error instanceof Error ? (error.message.split('\n')[0] ?? error.message) : String(error);
      const took = now().getTime() - started.getTime();
      if (timedOut && options.inGateWait === true) {
        this.tooLongForWaits.add(item.fileId);
        log.say('breaker', `survey: ${item.file} stopped after ${durationText(took)} to read the gate (${lastProgress === undefined ? 'no mutant tested yet' : describeProgress(lastProgress)}); it runs again after the fixes, with more time`, {
          type: 'survey.paused_for_gate',
          data: { fileId: item.fileId },
        });
        return this.unfinished(item, took, commit, lastProgress);
      }
      result = {
        fileId: item.fileId,
        repo: item.repo,
        file: item.file,
        rank: item.rank,
        status: timedOut ? 'cut_off' : 'failed',
        total: lastProgress?.total ?? 0,
        caught: 0,
        notCaught: 0,
        invalid: 0,
        score: null,
        durationMs: took,
        commit,
        weakest: [],
        reason: timedOut ? `its time limit ran out (${durationText(limitMs)}: ${limitMs === MAX_SURVEY_FILE_MS ? 'the most one file gets' : 'what was left of the night'})` : reason,
        ...(lastProgress === undefined ? {} : { tested: describeProgress(lastProgress) }),
      };
    }
    this.journal.finish(item.fileId, result as unknown as JsonObject);
    this.logResult(result);
    this.writeMap();
    return result;
  }

  private unfinished(item: SurveyFile, took: number, commit: string, progress: StrykerProgress | undefined): SurveyResult {
    return {
      fileId: item.fileId,
      repo: item.repo,
      file: item.file,
      rank: item.rank,
      status: 'cut_off',
      total: progress?.total ?? 0,
      caught: 0,
      notCaught: 0,
      invalid: 0,
      score: null,
      durationMs: took,
      commit,
      weakest: [],
      reason: 'stopped to read the gate',
    };
  }

  private logResult(result: SurveyResult): void {
    const took = durationText(result.durationMs);
    let message: string;
    if (result.status === 'done') {
      const weakest = result.weakest[0];
      message =
        `survey: ${result.file}: ${String(result.total)} mutants, ${String(result.caught)} caught, ${String(result.notCaught)} not caught, ` +
        `${String(result.invalid)} invalid: mutation score ${scoreText(result.score)} in ${took}` +
        (weakest === undefined ? '' : `; weakest: ${weakest.functionName} (${String(weakest.notCaught)} not caught, e.g. ${weakest.example})`);
    } else {
      message = `survey: ${result.file}: ${result.status === 'cut_off' ? 'cut off' : 'failed'} after ${took}: ${result.reason ?? ''}${result.tested === undefined ? '' : ` (${result.tested})`}`;
    }
    this.options.log.say('breaker', message, {
      type: 'survey.file',
      data: { fileId: result.fileId, status: result.status, total: result.total, caught: result.caught, notCaught: result.notCaught, score: result.score, durationMs: result.durationMs },
    });
  }

  /** Rewrites survey.json and survey.md: the test-strength map so far. */
  writeMap(): void {
    const results = this.results();
    const left = this.remaining().length;
    writeFileSync(join(this.options.runDir, SURVEY_JSON_FILE), `${JSON.stringify({ files: results, notSurveyed: left }, null, 2)}\n`);
    writeFileSync(join(this.options.runDir, SURVEY_MARKDOWN_FILE), renderSurvey(results, left));
  }
}

function lineCount(path: string): number {
  return Math.max(1, readFileSync(path, 'utf8').split('\n').length);
}

/** The first few lines of a weak spot, then how many more. */
function linesText(lines: readonly number[]): string {
  const shown = lines.slice(0, 6).join(', ');
  return lines.length > 6 ? `${shown} and ${String(lines.length - 6)} more` : shown;
}

function cell(text: string): string {
  return text.replaceAll('|', '\\|');
}

/** survey.md: the test-strength map for people. */
export function renderSurvey(results: readonly SurveyResult[], notSurveyed: number): string {
  const done = results.filter((result) => result.status === 'done');
  const caught = done.reduce((sum, result) => sum + result.caught, 0);
  const notCaught = done.reduce((sum, result) => sum + result.notCaught, 0);
  const lines = [
    '# Test-strength map (mutation survey)',
    '',
    `${String(done.length)} files surveyed, ${String(caught + notCaught)} valid mutants, ${String(caught)} caught: ` +
      `overall mutation score ${scoreText(mutationScore(caught, notCaught))}. ${String(notSurveyed)} ranked files not surveyed yet.`,
    '',
    '| # | File | Mutants | Caught | Not caught | Score | Weakest spots | Time |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const result of results) {
    const spots =
      result.status === 'done'
        ? result.weakest.map((spot) => `${spot.functionName} (${String(spot.notCaught)}, lines ${linesText(spot.lines)})`).join('; ') || '—'
        : `${result.status === 'cut_off' ? 'cut off' : 'failed'}: ${result.reason ?? ''}`;
    lines.push(
      `| ${String(result.rank)} | ${cell(`${result.repo.replace(/^github\.com\//, '')}: ${result.file}`)} | ${String(result.total)} | ${String(result.caught)} | ` +
        `${String(result.notCaught)} | ${scoreText(result.score)} | ${cell(spots)} | ${durationText(result.durationMs)} |`,
    );
  }
  if (results.length === 0) lines.push('| — | nothing surveyed yet | | | | | | |');
  return `${lines.join('\n')}\n`;
}
