// The Scout (docs/design.md, "The crew"; docs/plan.md §4): an Omega agent that picks tonight's files.
//
// For each repo (one per --config, decision 21), in code:
//   1. reads the project's open issues from SonarQube (text ranges and impacts);
//   2. leaves out issues not on a file, any issue with a SECURITY impact (decision 10), issues with none of the
//      repo's issue_types, issues outside package_path or allowed_paths, and issues in excluded_paths;
//   3. leaves out files that open pull requests by people touch (gh), so the crew never races a person, and files that
//      already have one of the crew's own open pull requests from an earlier run (a graveyard/ branch): they are
//      "waiting for review in #N", the crew never force-pushes, and watch mode looks after those pull requests;
//   4. groups the rest by file and ranks the files by risk: cognitive complexity times the share of the file the tests
//      do not cover, so complex, poorly tested code comes first;
//   5. leaves out what earlier runs' records show cannot be proven (src/state/run-records.ts): files no test reaches,
//      and issues on lines no mutant reaches; plan.md says so; and, when SonarQube's newest analysis of main is of an
//      older commit than main's head (analyses can finish in another order than their merges), the issues in files that
//      changed between the two: they may be fixed already (Run 4 planned 3 such files);
//   6. keeps the repo's first max_prs_per_night files.
// Then it merges the repos into one list in which the repos take turns, each repo's files in its own ranking (Run 2
// ranked all 39 files together, and Hono's first file was #25 and cron-parser's #39), and has the model (models.scout)
// write one plain-English reason line per file. The model writes only that line; every choice above is made in code. The plan
// goes to plan.json (read by the file jobs) and plan.md (for people); the step returns only ids.
import { writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { type RunOutput, runAgent } from '@future-agi/omega-core';
import type { GraveyardConfig } from '../config.ts';
import type { Secrets } from '../env.ts';
import type { NightLog } from '../log.ts';
import type { ModelProviderName } from '../config.ts';
import { type ModelWayOptions, type NightBudget, agentModel, wayOf } from '../state/budget.ts';
import { NO_TRACING, type Tracing } from '../tracing.ts';
import { CREW_BRANCH_PREFIX, type OpenPullRequest, filesInCrewPullRequests, filesTouchedByPeople, isCrewPullRequest } from '../tools/github.ts';
import { isTestFile } from '../guards/diff-guard.ts';
import { NO_RECORDS, type NoMutantsRecord, type NoTestsRecord, type RunRecords } from '../state/run-records.ts';
import { type SonarIssue, issueFile, issueRange } from '../tools/issues.ts';
import type { FileMeasures } from '../tools/sonarqube.ts';
import { type PlanFile, waitingForApprovalText } from '../workflow/file-job.ts';
import { PLAN_FILE, fileIdFor } from '../workflow/practice-scout.ts';
import { SURVEY_PLAN_FILE, type SurveyFile, rankSurvey, surveyCandidates, writeSurveyPlan } from '../workflow/survey.ts';

export const PLAN_MARKDOWN_FILE = 'plan.md';
/** Said when a project has no coverage at all. */
export const NO_COVERAGE = 'SonarQube has no coverage for this project, so files rank by complexity alone';
/** The longest reason line kept from the model. */
export const MAX_REASON_CHARS = 200;
/** The longest issue message shown to the model. */
const MAX_MESSAGE_CHARS = 160;
/** The most files one repo's reason request can hold: max_prs_per_night goes up to 30 (targets/actual.yml). */
export const SCOUT_MAX_FILES_PER_REPO = 30;
/**
 * The output tokens one reason line may take: its fileId key, a sentence of at most 25 words (MAX_REASON_CHARS) and
 * the JSON around them come to under 100 tokens; 128 leaves room.
 */
const TOKENS_PER_REASON_LINE = 128;
/**
 * The room the Scout's answer has, in output tokens, per repo. P15's dry run cut Actual's 30 lines off at Omega's
 * default budget reserve of 1,024 (0 of 30 reasons written), as Run 2 did the Prover's answers: a line per file of the
 * largest repo, plus the JSON's opening and closing.
 */
export const SCOUT_MAX_OUTPUT_TOKENS = SCOUT_MAX_FILES_PER_REPO * TOKENS_PER_REASON_LINE + 256;

/** One repo of the night: its settings and the prefix of its file ids. */
export interface ScoutTarget {
  readonly config: GraveyardConfig;
  readonly configPath: string;
  readonly idPrefix: string;
}

/** What the Scout reads; the night wires SonarQube, gh and the model in, tests pass fakes. */
export interface ScoutSources {
  readonly openIssues: (projectKey: string) => Promise<SonarIssue[]>;
  readonly fileMeasures: (projectKey: string) => Promise<Map<string, FileMeasures>>;
  readonly openPullRequests: (repo: string) => Promise<OpenPullRequest[]>;
  /**
   * How many mutants of each file (relative to the package folder) wait in the approval inbox. Such a file waits for a
   * person, like one with the crew's own open pull request: it is not planned again until they decide.
   */
  readonly pendingApprovals?: (repo: string) => Promise<ReadonlyMap<string, number>>;
  /** Asks the model for the reason lines; returns its raw answer. */
  readonly writeReasons: (request: ReasonRequest) => Promise<string>;
  /**
   * Compares the commit of SonarQube's newest analysis of the base branch with the branch's head: undefined when they
   * are the same (or SonarQube names none), else the files that changed between them.
   */
  readonly analysisLag?: (target: ScoutTarget) => Promise<AnalysisLag | undefined>;
}

/** SonarQube's newest analysis of the base branch is of an older commit than the branch's head. */
export interface AnalysisLag {
  /** The commit SonarQube's newest analysis of the base branch is of. */
  readonly analysedCommit: string;
  /** The base branch's head tonight. */
  readonly headCommit: string;
  /** The paths from the repo's root (SonarQube's project paths) that changed between the two. */
  readonly changedFiles: readonly string[];
}

/** What the Scout left out of one repo because SonarQube's analysis of main was older than main (plain JSON). */
export type AnalysisLagLeftOut = {
  /** The base branch (SonarQube's main branch). */
  readonly branch: string;
  readonly analysedCommit: string;
  readonly headCommit: string;
  /** How many files changed between the two commits. */
  readonly changedFiles: number;
  /** The files left out, relative to the package folder. */
  readonly files: readonly string[];
  readonly issues: number;
};

export interface SkippedIssue {
  readonly repo: string;
  readonly key: string;
  readonly file: string;
  readonly why: string;
}

/** A file of tonight's plan, with what the ranking and the reason line used. */
export interface ScoutPlanFile extends PlanFile {
  /** github.com/OWNER/NAME. */
  readonly repo: string;
  /** 1 = first tonight. */
  readonly rank: number;
  /** Path inside the SonarQube project (package_path + file). */
  readonly projectPath: string;
  readonly coverage: number | null;
  readonly cognitiveComplexity: number | null;
  readonly risk: number;
  readonly reason: string;
  /** Who wrote the reason line: the model, or the code when the model gave none. */
  readonly reasonBy: 'model' | 'code';
}

export interface RepoSummary {
  readonly repo: string;
  readonly project: string;
  readonly configPath: string;
  readonly openIssues: number;
  readonly files: number;
  readonly skipped: number;
  readonly openPrsByPeople: number;
  /** False when SonarQube has no coverage for any file (no report imported): the ranking is by complexity alone. */
  readonly coverageMeasured: boolean;
  /** When SonarQube's newest analysis of main was older than main: what the Scout left out for it. */
  readonly analysisLag?: AnalysisLagLeftOut;
  /** Why the whole repo was left out tonight, when it was. */
  readonly error?: string;
}

/** One of the crew's own pull requests from an earlier run, still open: watch mode looks after it tonight. */
export interface WaitingPullRequest {
  readonly repo: string;
  readonly prNumber: number;
  readonly branch: string;
  /** The branch's file id (`graveyard/<fileId>`). */
  readonly fileId: string;
  /** The file it fixes, relative to the package folder. */
  readonly file: string;
}

export interface ScoutPlan {
  readonly source: 'sonarqube';
  readonly dryRun: boolean;
  readonly repos: readonly RepoSummary[];
  readonly files: readonly ScoutPlanFile[];
  readonly skipped: readonly SkippedIssue[];
  /** The crew's open pull requests from earlier runs. */
  readonly waiting?: readonly WaitingPullRequest[];
  /** What earlier runs' records left out tonight. */
  readonly fromRecords?: RecordsLeftOut;
}

/** The files and issues the Scout left out because earlier runs' records show they cannot be proven. */
export interface RecordsLeftOut {
  /** Files no test reaches, with the issues they had. */
  readonly noTests: readonly (NoTestsRecord & { readonly issues: number })[];
  /** Issues on lines no mutant reaches. */
  readonly noMutants: readonly (NoMutantsRecord & { readonly key: string })[];
}

/** A file waiting for its rank and reason line. */
export interface RankedFile {
  readonly repo: string;
  readonly fileId: string;
  readonly file: string;
  readonly projectPath: string;
  readonly issues: readonly SonarIssue[];
  readonly coverage: number | null;
  readonly cognitiveComplexity: number | null;
  readonly risk: number;
}

export interface ReasonRequest {
  readonly model: string;
  /** models.provider: how the Scout reaches its model; Anthropic's API by default. */
  readonly way?: ModelProviderName;
  readonly repo: string;
  readonly files: readonly RankedFile[];
}

function folderPrefix(path: string): string {
  const normal = posix.normalize(path.replaceAll('\\', '/'));
  if (normal === '.' || normal === '' || normal === './') return '';
  return normal.endsWith('/') ? normal : `${normal}/`;
}

function hasSecurityImpact(issue: SonarIssue): boolean {
  return issue.impacts.some((impact) => impact.softwareQuality === 'SECURITY');
}

function hasWantedType(issue: SonarIssue, types: readonly string[]): boolean {
  return issue.impacts.some((impact) => types.includes(impact.softwareQuality));
}

/** True when `file` (relative to the package folder) is one of `paths` or inside one of them. */
export function inPaths(file: string, paths: readonly string[]): boolean {
  return paths.some((path) => {
    const prefix = folderPrefix(path);
    return file === path || file.startsWith(prefix);
  });
}

/** The settings the Scout filters with; excluded_paths is none when left out. */
export type ScoutPaths = Pick<GraveyardConfig, 'issue_types' | 'package_path' | 'allowed_paths'> & Partial<Pick<GraveyardConfig, 'excluded_paths'>>;

/** The project path of an issue, or undefined when it is on the project rather than a file. */
function projectPathOf(issue: SonarIssue): string | undefined {
  try {
    return issueFile(issue);
  } catch {
    return undefined;
  }
}

/** Why the Scout leaves an issue out, or undefined when it keeps it. Checks run in the order the header lists. */
export function whyLeftOut(issue: SonarIssue, config: ScoutPaths): string | undefined {
  const projectPath = projectPathOf(issue);
  if (projectPath === undefined) return 'is on the project, not a file';
  if (hasSecurityImpact(issue)) return 'has a SECURITY impact: a person handles it';
  if (!hasWantedType(issue, config.issue_types)) {
    const found = issue.impacts.map((impact) => impact.softwareQuality).join(', ') || 'no impact';
    return `none of issue_types (${config.issue_types.join(', ')}); it has ${found}`;
  }
  const prefix = folderPrefix(config.package_path);
  if (!projectPath.startsWith(prefix)) return `outside package_path (${config.package_path})`;
  const file = projectPath.slice(prefix.length);
  if (!inPaths(file, config.allowed_paths)) return 'outside allowed_paths';
  if (inPaths(file, config.excluded_paths ?? [])) return 'in excluded_paths';
  return undefined;
}

export interface FilteredIssues {
  /** Kept issues by file (relative to the package folder), in SonarQube's order. */
  readonly byFile: Map<string, SonarIssue[]>;
  readonly skipped: SkippedIssue[];
}

/** Steps 2 and 3: filters one repo's issues and groups the rest by file. */
export function filterIssues(
  issues: readonly SonarIssue[],
  config: ScoutPaths & Pick<GraveyardConfig, 'repo'>,
  touched: ReadonlyMap<string, readonly OpenPullRequest[]> = new Map(),
  crew: ReadonlyMap<string, readonly OpenPullRequest[]> = new Map(),
): FilteredIssues {
  const prefix = folderPrefix(config.package_path);
  const byFile = new Map<string, SonarIssue[]>();
  const skipped: SkippedIssue[] = [];
  for (const issue of issues) {
    const projectPath = projectPathOf(issue) ?? issue.component;
    const why = whyLeftOut(issue, config) ?? touchedWhy(touched.get(projectPath)) ?? waitingWhy(crew.get(projectPath));
    if (why !== undefined) {
      skipped.push({ repo: config.repo, key: issue.key, file: projectPath, why });
      continue;
    }
    const file = projectPath.slice(prefix.length);
    const list = byFile.get(file) ?? [];
    list.push(issue);
    byFile.set(file, list);
  }
  return { byFile, skipped };
}

function touchedWhy(prs: readonly OpenPullRequest[] | undefined): string | undefined {
  if (prs === undefined || prs.length === 0) return undefined;
  const names = prs.map((pr) => `#${String(pr.number)} by ${pr.author}`).join(', ');
  return `open pull request ${names} touches it`;
}

function waitingWhy(prs: readonly OpenPullRequest[] | undefined): string | undefined {
  if (prs === undefined || prs.length === 0) return undefined;
  return `waiting for review in ${prs.map((pr) => `#${String(pr.number)}`).join(', ')} (the crew's own pull request from an earlier run)`;
}

/** The crew's open pull requests, each with the one source file it fixes (relative to the package folder). */
export function waitingPullRequests(prs: readonly OpenPullRequest[], config: Pick<GraveyardConfig, 'repo' | 'package_path'>): WaitingPullRequest[] {
  const prefix = folderPrefix(config.package_path);
  return prs.filter(isCrewPullRequest).flatMap((pr) => {
    const file = pr.files.find((path) => path.startsWith(prefix) && !isTestFile(path.slice(prefix.length)));
    if (file === undefined) return [];
    return [{ repo: config.repo, prNumber: pr.number, branch: pr.branch, fileId: pr.branch.slice(CREW_BRANCH_PREFIX.length), file: file.slice(prefix.length) }];
  });
}

/** Cognitive complexity times the uncovered share (0-1); a file with no coverage measure counts as uncovered. */
export function riskOf(measures: FileMeasures | undefined): number {
  const complexity = measures?.cognitiveComplexity ?? 0;
  const uncovered = 1 - Math.min(Math.max(measures?.coverage ?? 0, 0), 100) / 100;
  return Math.round(complexity * uncovered * 100) / 100;
}

/** Risk first, then complexity, then less coverage, then more issues, then the path. */
export function compareFiles(a: RankedFile, b: RankedFile): number {
  return (
    b.risk - a.risk ||
    (b.cognitiveComplexity ?? 0) - (a.cognitiveComplexity ?? 0) ||
    (a.coverage ?? 0) - (b.coverage ?? 0) ||
    b.issues.length - a.issues.length ||
    a.projectPath.localeCompare(b.projectPath) ||
    a.repo.localeCompare(b.repo)
  );
}

/** Step 4: one repo's files with their measures, ranked. */
export function rankFiles(target: ScoutTarget, byFile: ReadonlyMap<string, readonly SonarIssue[]>, measures: ReadonlyMap<string, FileMeasures>): RankedFile[] {
  const prefix = folderPrefix(target.config.package_path);
  const files: RankedFile[] = [];
  for (const [file, issues] of byFile) {
    const projectPath = `${prefix}${file}`;
    const measure = measures.get(projectPath);
    files.push({
      repo: target.config.repo,
      fileId: fileIdFor(target.idPrefix, file),
      file,
      projectPath,
      issues,
      coverage: measure?.coverage ?? null,
      cognitiveComplexity: measure?.cognitiveComplexity ?? null,
      risk: riskOf(measure),
    });
  }
  return files.sort(compareFiles);
}

/** Step 5: the repo's first `max` files; the issues of the rest are left out. */
export function capFiles(files: readonly RankedFile[], max: number): { kept: RankedFile[]; skipped: SkippedIssue[] } {
  const skipped = files.slice(max).flatMap((item) =>
    item.issues.map((issue) => ({ repo: item.repo, key: issue.key, file: item.projectPath, why: 'over max_prs_per_night' })),
  );
  return { kept: files.slice(0, max), skipped };
}

function percent(value: number | null): string {
  return value === null ? 'coverage unknown' : `${String(Math.round(value * 10) / 10)}% covered`;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

/** `typescript:S7773 ×13, typescript:S1 ×1`: each rule once, with its count, in first-seen order. */
export function ruleCounts(issues: readonly SonarIssue[]): string {
  const counts = new Map<string, number>();
  for (const issue of issues) counts.set(issue.rule, (counts.get(issue.rule) ?? 0) + 1);
  return [...counts].map(([rule, count]) => `${rule} ×${String(count)}`).join(', ');
}

function complexityText(value: number | null): string {
  return value === null ? 'no complexity measure' : `cognitive complexity ${String(value)}`;
}

function oneLine(text: string, max: number): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function issueLine(issue: SonarIssue): string {
  const range = issueRange(issue);
  const where = range === undefined ? 'file' : `line ${String(range.startLine)}`;
  const impacts = issue.impacts.map((impact) => `${impact.softwareQuality} ${impact.severity}`).join(', ');
  return `  - ${issue.rule} at ${where} (${impacts}): ${oneLine(issue.message, MAX_MESSAGE_CHARS)}`;
}

export const SCOUT_INSTRUCTIONS = [
  'You are the Scout of Graveyard Shift, a crew that fixes SonarQube issues overnight, one pull request per file.',
  'The files are already chosen and ranked. For each file, write ONE plain-English sentence (at most 25 words) that',
  'tells the person who merges in the morning why fixing these issues in this file matters. Be concrete about the',
  'issues and the risk (complexity, how much the tests cover); do not invent facts, numbers or behaviour.',
  'When coverage is unknown, say nothing about how well the file is tested: unknown is not the same as untested.',
  'Answer with JSON only, no prose and no code fence: {"reasons": {"<fileId>": "<sentence>", ...}} with every fileId.',
].join(' ');

/** The user turn for one repo's reason lines. */
export function reasonPrompt(request: ReasonRequest): string {
  const blocks = request.files.map((item) =>
    [
      `fileId: ${item.fileId}`,
      `file: ${item.projectPath} (${percent(item.coverage)}, ${complexityText(item.cognitiveComplexity)})`,
      `issues (${String(item.issues.length)}):`,
      ...item.issues.map(issueLine),
    ].join('\n'),
  );
  return `Repo: ${request.repo}\n\n${blocks.join('\n\n')}`;
}

function jsonObjectIn(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** The model's reason lines by file id: only known ids, each cut to one line; anything else is dropped. */
export function parseReasons(answer: string, fileIds: readonly string[]): Map<string, string> {
  const parsed = jsonObjectIn(answer);
  const reasons = new Map<string, string>();
  if (typeof parsed !== 'object' || parsed === null) return reasons;
  const inner = (parsed as { reasons?: unknown }).reasons;
  const table = typeof inner === 'object' && inner !== null ? (inner as Record<string, unknown>) : (parsed as Record<string, unknown>);
  for (const id of fileIds) {
    const value = table[id];
    if (typeof value !== 'string') continue;
    const line = oneLine(value, MAX_REASON_CHARS);
    if (line !== '') reasons.set(id, line);
  }
  return reasons;
}

/** The reason line the code writes when the model gave none. */
export function fallbackReason(item: RankedFile): string {
  const qualities = [...new Set(item.issues.flatMap((issue) => issue.impacts.map((impact) => impact.softwareQuality.toLowerCase())))];
  const kinds = qualities.length === 0 ? '' : `${qualities.join('/')} `;
  return `${plural(item.issues.length, `${kinds}issue`)} in code with ${complexityText(item.cognitiveComplexity)}, ${percent(item.coverage)}.`;
}

/** Reads the text of an Omega run's answer. */
export function contentText(content: RunOutput['content']): string {
  if (typeof content === 'string') return content;
  return content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

/**
 * The real reason writer: an Omega agent on its own model (models.scout) through Anthropic's API, keyed with
 * ANTHROPIC_API_KEY from .env, charged to the night's budget and traced when tracing is on.
 */
export function omegaReasonWriter(
  secrets: Secrets,
  options: Omit<ModelWayOptions, 'way'> & { readonly budget?: NightBudget; readonly tracing?: Tracing } = {},
): (request: ReasonRequest) => Promise<string> {
  return async (request) => {
    const base = agentModel({ secrets, model: request.model, agent: 'scout', maxTokens: SCOUT_MAX_OUTPUT_TOKENS, ...wayOf({ ...options, ...(request.way === undefined ? {} : { way: request.way }) }) });
    const provider = options.budget === undefined ? base : options.budget.budgeted(base, 'scout', { reserveOutputTokens: SCOUT_MAX_OUTPUT_TOKENS });
    const result = await runAgent(
      { id: 'scout', name: 'Scout', instructions: SCOUT_INSTRUCTIONS, model: provider.id },
      reasonPrompt(request),
      { providers: [provider], ...(options.tracing ?? NO_TRACING).options },
    );
    return contentText(result.content);
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface RepoResult {
  readonly target: ScoutTarget;
  readonly summary: RepoSummary;
  readonly files: RankedFile[];
  readonly skipped: SkippedIssue[];
  readonly waiting: WaitingPullRequest[];
  /** The repo's files for the mutation survey (every measured source file), not ranked yet. */
  readonly survey: Omit<SurveyFile, 'rank'>[];
  readonly fromRecords: RecordsLeftOut;
}

/** `src/x.ts` for `./src/x.ts`. */
function normalPath(path: string): string {
  return posix.normalize(path.replaceAll('\\', '/')).replace(/^\.\//, '');
}

/** `--only`: keeps the one file, by its path in the package folder or in the repo; logs what it left out. */
export function keepOnly(byFile: Map<string, SonarIssue[]>, only: string, config: Pick<GraveyardConfig, 'repo' | 'package_path'>, log: NightLog): Map<string, SonarIssue[]> {
  const wanted = normalPath(only);
  const prefix = folderPrefix(config.package_path);
  const kept = new Map([...byFile].filter(([file]) => file === wanted || `${prefix}${file}` === wanted));
  const keptIssues = [...kept.values()].reduce((sum, issues) => sum + issues.length, 0);
  log.say(
    'scout',
    `${config.repo}: --only ${wanted}: ${kept.size === 0 ? 'it has no open issue the crew may fix' : `kept its ${plural(keptIssues, 'issue')}`}, ` +
      `left out ${plural(byFile.size - kept.size, 'other file')}`,
    { type: 'scout.only', data: { repo: config.repo, only: wanted, kept: kept.size, leftOut: byFile.size - kept.size } },
  );
  return kept;
}

/**
 * Leaves out the files whose mutants wait in the approval inbox: "waiting for you: approve N mutants". Planning one
 * again only repeats task A's work and gives up the same way (P10c: months.ts, 36 minutes and about $0.48 a time).
 */
export async function leaveOutApprovals(filtered: FilteredIssues, target: ScoutTarget, sources: ScoutSources, log: NightLog): Promise<void> {
  if (sources.pendingApprovals === undefined) return;
  const { config } = target;
  const pending = await sources.pendingApprovals(config.repo);
  const prefix = folderPrefix(config.package_path);
  for (const [file, issues] of [...filtered.byFile]) {
    const count = pending.get(file) ?? 0;
    if (count === 0) continue;
    const why = waitingForApprovalText(count);
    filtered.byFile.delete(file);
    for (const issue of issues) filtered.skipped.push({ repo: config.repo, key: issue.key, file: `${prefix}${file}`, why });
    log.say('scout', `${file} (${config.repo}): ${why}: not planned again until a person decides`, {
      type: 'scout.waiting_approval',
      data: { repo: config.repo, file, mutants: count },
    });
  }
}

function short(sha: string): string {
  return sha.slice(0, 7);
}

/**
 * Leaves out the issues in files that changed since the commit of SonarQube's newest analysis of the base branch, when
 * that commit is not the branch's head: SonarQube's picture of them is older than the code (Run 4: five merges within
 * 77 seconds were analysed in the wrong order, and the Scout planned 3 files that were already fixed). Logs it; a failed
 * comparison is logged too, and the issues are kept. Returns what it left out.
 */
export async function leaveOutAnalysisLag(filtered: FilteredIssues, target: ScoutTarget, sources: ScoutSources, log: NightLog): Promise<AnalysisLagLeftOut | undefined> {
  if (sources.analysisLag === undefined) return undefined;
  const { config } = target;
  let lag: AnalysisLag | undefined;
  try {
    lag = await sources.analysisLag(target);
  } catch (error) {
    log.say('scout', `${config.repo}: could not compare SonarQube's newest analysis of ${config.base_branch} with its head (${errorText(error)}); its issues are planned as SonarQube shows them`, {
      type: 'scout.analysis_lag_unknown',
      data: { repo: config.repo, error: errorText(error) },
    });
    return undefined;
  }
  if (lag === undefined || lag.analysedCommit === lag.headCommit) return undefined;
  const changed = new Set(lag.changedFiles);
  const prefix = folderPrefix(config.package_path);
  const files: string[] = [];
  let issues = 0;
  const why = `changed since SonarQube's newest analysis of ${config.base_branch} (${short(lag.analysedCommit)}; ${config.base_branch} is at ${short(lag.headCommit)}): its issues may be fixed already`;
  for (const [file, list] of [...filtered.byFile]) {
    if (!changed.has(`${prefix}${file}`)) continue;
    filtered.byFile.delete(file);
    files.push(file);
    issues += list.length;
    for (const issue of list) filtered.skipped.push({ repo: config.repo, key: issue.key, file: `${prefix}${file}`, why });
  }
  const left: AnalysisLagLeftOut = { branch: config.base_branch, analysedCommit: lag.analysedCommit, headCommit: lag.headCommit, changedFiles: changed.size, files, issues };
  log.say(
    'scout',
    `${config.repo}: SonarQube's newest analysis of ${config.base_branch} is of ${short(lag.analysedCommit)}, older than its head ${short(lag.headCommit)} ` +
      `(${plural(changed.size, 'file')} changed between them): left out ${plural(issues, 'issue')} in ${plural(files.length, 'file')} that changed${files.length === 0 ? '' : ` (${files.join(', ')})`}, until SonarQube analyses ${config.base_branch} again`,
    { type: 'scout.analysis_lag', data: { repo: config.repo, ...left, files: [...files] } },
  );
  return left;
}

function rangeWords(range: { readonly startLine: number; readonly endLine: number }): string {
  return range.startLine === range.endLine ? `line ${String(range.startLine)}` : `lines ${String(range.startLine)}-${String(range.endLine)}`;
}

/**
 * Leaves out what earlier runs' records show cannot be proven: every issue of a file no test reaches (its file job gives
 * up in seconds: Stryker finds no test), and each issue whose lines no mutant reaches (start-fix refuses the file:
 * nothing to prove). Returns what it left out, for plan.md.
 */
export function leaveOutFromRecords(filtered: FilteredIssues, target: ScoutTarget, records: RunRecords, log: NightLog): RecordsLeftOut {
  const { config } = target;
  const prefix = folderPrefix(config.package_path);
  const noTests: (NoTestsRecord & { issues: number })[] = [];
  const noMutants: (NoMutantsRecord & { key: string })[] = [];
  for (const [file, issues] of [...filtered.byFile]) {
    const unreached = records.noTests.find((item) => item.repo === config.repo && item.file === file);
    if (unreached !== undefined) {
      filtered.byFile.delete(file);
      const why = `no test reaches it (run ${unreached.run}: ${unreached.detail}): its file job would give up at once; a person adds a test first`;
      for (const issue of issues) filtered.skipped.push({ repo: config.repo, key: issue.key, file: `${prefix}${file}`, why });
      noTests.push({ ...unreached, issues: issues.length });
      log.say('scout', `${file} (${config.repo}): ${why}: not planned`, { type: 'scout.no_tests', data: { repo: config.repo, file, run: unreached.run, issues: issues.length } });
      continue;
    }
    const kept = issues.filter((issue) => {
      const range = issueRange(issue);
      if (range === undefined) return true;
      const empty = records.noMutants.find((item) => item.repo === config.repo && item.file === file && item.range.startLine <= range.startLine && item.range.endLine >= range.endLine);
      if (empty === undefined) return true;
      const why = `no mutant reaches ${rangeWords(range)} (run ${empty.run}: ${empty.detail}): there is nothing to prove there`;
      filtered.skipped.push({ repo: config.repo, key: issue.key, file: `${prefix}${file}`, why });
      noMutants.push({ ...empty, key: issue.key });
      log.say('scout', `${issue.key} in ${file} (${config.repo}): ${why}: left out`, { type: 'scout.no_mutants', data: { repo: config.repo, file, key: issue.key, run: empty.run } });
      return false;
    });
    if (kept.length === 0) filtered.byFile.delete(file);
    else filtered.byFile.set(file, kept);
  }
  return { noTests, noMutants };
}

/**
 * The repos take turns: the first file of each repo (the repos in the order of their own first file), then the second
 * of each, and so on; each repo's files stay in its own ranking.
 */
export function takeTurns<T extends RankedFile>(files: readonly T[]): T[] {
  const byRepo = new Map<string, T[]>();
  for (const item of [...files].sort(compareFiles)) {
    const list = byRepo.get(item.repo) ?? [];
    list.push(item);
    byRepo.set(item.repo, list);
  }
  const queues = [...byRepo.values()];
  const order: T[] = [];
  for (let round = 0; order.length < files.length; round += 1) {
    for (const queue of queues) {
      const item = queue[round];
      if (item !== undefined) order.push(item);
    }
  }
  return order;
}

async function scoutRepo(target: ScoutTarget, sources: ScoutSources, log: NightLog, only?: string, records: RunRecords = NO_RECORDS): Promise<RepoResult> {
  const { config } = target;
  const base = { repo: config.repo, project: config.sonarqube_project, configPath: target.configPath };
  try {
    const issues = await sources.openIssues(config.sonarqube_project);
    const prs = await sources.openPullRequests(config.repo);
    const touched = filesTouchedByPeople(prs);
    const byPeople = prs.filter((pr) => !isCrewPullRequest(pr)).length;
    const waiting = config.survey_only ? [] : waitingPullRequests(prs, config);
    for (const pr of waiting) {
      log.say('scout', `${pr.file} (${config.repo}): waiting for review in #${String(pr.prNumber)} (${pr.branch}, the crew's own pull request from an earlier run): not planned again; watch mode checks it every 15 min`, {
        type: 'scout.waiting',
        data: { ...pr },
      });
    }
    const filtered = filterIssues(issues, config, touched, filesInCrewPullRequests(prs));
    const analysisLag = config.survey_only ? undefined : await leaveOutAnalysisLag(filtered, target, sources, log);
    if (!config.survey_only) await leaveOutApprovals(filtered, target, sources, log);
    const fromRecords = config.survey_only ? { noTests: [], noMutants: [] } : leaveOutFromRecords(filtered, target, records, log);
    const measures = await sources.fileMeasures(config.sonarqube_project);
    const issueCounts = new Map<string, number>();
    for (const issue of issues) {
      const path = projectPathOf(issue);
      if (path !== undefined) issueCounts.set(path, (issueCounts.get(path) ?? 0) + 1);
    }
    const survey = surveyCandidates(target, measures, issueCounts);
    if (config.survey_only) {
      log.say('scout', `${config.repo}: survey only (survey_only: true): no file jobs and no pull requests; ${plural(survey.length, 'file')} for the mutation survey`, {
        type: 'scout.survey_only',
        data: { repo: config.repo, survey: survey.length },
      });
    }
    let byFile = filtered.byFile;
    if (config.survey_only) byFile = new Map<string, SonarIssue[]>();
    else if (only !== undefined) byFile = keepOnly(filtered.byFile, only, config, log);
    const capped = capFiles(rankFiles(target, byFile, measures), config.max_prs_per_night);
    // A survey-only target works on no issue tonight, so none is "left out".
    const skipped = config.survey_only ? [] : [...filtered.skipped, ...capped.skipped];
    const coverageMeasured = [...measures.values()].some((measure) => measure.coverage !== undefined);
    const summary: RepoSummary = {
      ...base,
      openIssues: issues.length,
      files: capped.kept.length,
      skipped: skipped.length,
      openPrsByPeople: byPeople,
      coverageMeasured,
    };
    log.say(
      'scout',
      `${config.repo}: ${plural(issues.length, 'open issue')} in SonarQube (${config.sonarqube_project}), measures for ` +
        `${plural(measures.size, 'file')}${coverageMeasured ? '' : ` (${NO_COVERAGE})`}, ${plural(byPeople, 'open pull request')} by people; ` +
        `${plural(capped.kept.length, 'file')} kept (max_prs_per_night ${String(config.max_prs_per_night)}), ${plural(skipped.length, 'issue')} left out`,
      { type: 'scout.repo', data: { ...summary } },
    );
    // The scout.analysis_lag line logged what SonarQube's late analysis left out; plan.json keeps it with the repo.
    return { target, summary: { ...summary, ...(analysisLag === undefined ? {} : { analysisLag }) }, files: capped.kept, skipped, survey, waiting, fromRecords };
  } catch (error) {
    const why = errorText(error);
    log.say('scout', `${config.repo}: left out tonight: ${why}`, { type: 'scout.repo_failed', data: { ...base, error: why } });
    return {
      target,
      summary: { ...base, openIssues: 0, files: 0, skipped: 0, openPrsByPeople: 0, coverageMeasured: false, error: why },
      files: [],
      skipped: [],
      survey: [],
      waiting: [],
      fromRecords: { noTests: [], noMutants: [] },
    };
  }
}

async function reasonsFor(result: RepoResult, sources: ScoutSources, log: NightLog): Promise<Map<string, string>> {
  if (result.files.length === 0) return new Map();
  const model = result.target.config.models.scout;
  const ids = result.files.map((item) => item.fileId);
  try {
    const answer = await sources.writeReasons({ model, way: result.target.config.models.provider, repo: result.target.config.repo, files: result.files });
    const reasons = parseReasons(answer, ids);
    const missing = ids.filter((id) => !reasons.has(id));
    log.say(
      'scout',
      `${result.target.config.repo}: ${model} wrote ${String(reasons.size)} of ${String(ids.length)} reason lines` +
        (missing.length === 0 ? '' : `; the code wrote the rest (${missing.join(', ')})`),
      { type: 'scout.reasons', data: { repo: result.target.config.repo, model, written: reasons.size, missing } },
    );
    return reasons;
  } catch (error) {
    log.say('scout', `${result.target.config.repo}: ${model} wrote no reason lines (${errorText(error)}); the code writes them`, {
      type: 'scout.reasons_failed',
      data: { repo: result.target.config.repo, model, error: errorText(error) },
    });
    return new Map();
  }
}

function cell(text: string): string {
  return text.replaceAll('|', '\\|');
}

/** plan.md: the plan for people. */
export function renderPlan(plan: ScoutPlan, title: string): string {
  const lines = [`# ${title}`, ''];
  for (const repo of plan.repos) {
    const coverage = repo.coverageMeasured ? '' : `; ${NO_COVERAGE}`;
    const state =
      repo.error === undefined
        ? `${plural(repo.openIssues, 'open issue')}, ${plural(repo.files, 'file')} tonight, ${plural(repo.skipped, 'issue')} left out${coverage}`
        : `left out: ${repo.error}`;
    lines.push(`- **${repo.repo}** (SonarQube \`${repo.project}\`, ${repo.configPath}): ${state}`);
    const lag = repo.analysisLag;
    if (lag !== undefined) {
      lines.push(
        `  - SonarQube's newest analysis of ${lag.branch} is of ${short(lag.analysedCommit)}, older than its head ${short(lag.headCommit)} (${plural(lag.changedFiles, 'file')} changed between them): ` +
          `${plural(lag.issues, 'issue')} in ${plural(lag.files.length, 'file')} that changed are left out tonight, as they may be fixed already`,
      );
    }
  }
  lines.push('', '| # | File | Issues | Coverage | Cognitive complexity | Risk | Why |', '| --- | --- | --- | --- | --- | --- | --- |');
  for (const item of plan.files) {
    const coverage = item.coverage === null ? '—' : `${String(item.coverage)}%`;
    const complexity = item.cognitiveComplexity === null ? '—' : String(item.cognitiveComplexity);
    const issues = ruleCounts(item.issues);
    lines.push(`| ${String(item.rank)} | ${cell(`${item.repo.replace(/^github\.com\//, '')}: ${item.projectPath}`)} | ${String(item.issues.length)} (${cell(issues)}) | ${coverage} | ${complexity} | ${String(item.risk)} | ${cell(item.reason)}${item.reasonBy === 'code' ? ' *(written by the code)*' : ''} |`);
  }
  if (plan.files.length === 0) lines.push('| — | nothing to do tonight | | | | | |');
  const waiting = plan.waiting ?? [];
  if (waiting.length > 0) {
    lines.push('', `## Waiting for review (${plural(waiting.length, 'pull request')} from earlier runs; watch mode checks them every 15 min)`, '');
    for (const pr of waiting) lines.push(`- #${String(pr.prNumber)} ${pr.repo.replace(/^github\.com\//, '')}: ${pr.file} (${pr.branch})`);
  }
  const records = plan.fromRecords;
  const repos = new Set(plan.repos.map((repo) => repo.repo));
  if (records !== undefined && (records.noTests.length > 0 || records.noMutants.length > 0)) {
    lines.push('', "## Left out from earlier runs' records", '');
    if (repos.size > 1) lines.push('The files take turns between the repos, each repo\'s files in its own ranking.', '');
    if (records.noTests.length > 0) {
      lines.push(`No test reaches these files, so their file jobs would give up at once (a person adds a test first): ${plural(records.noTests.length, 'file')}.`, '');
      for (const item of records.noTests) lines.push(`- ${item.repo.replace(/^github\.com\//, '')}: ${item.file}: ${plural(item.issues, 'issue')}; run ${item.run}: ${item.detail}`);
      lines.push('');
    }
    if (records.noMutants.length > 0) {
      lines.push(`No mutant reaches these issues' lines, so there is nothing to prove there: ${plural(records.noMutants.length, 'issue')}.`, '');
      for (const item of records.noMutants) lines.push(`- ${cell(item.key)} in ${item.repo.replace(/^github\.com\//, '')}: ${item.file} ${rangeWords(item.range)}; run ${item.run}: ${item.detail}`);
    }
  } else if (repos.size > 1) {
    lines.push('', 'The files take turns between the repos, each repo\'s files in its own ranking.');
  }
  lines.push('', `## Left out (${String(plan.skipped.length)} issues)`, '');
  for (const skip of plan.skipped) lines.push(`- ${cell(skip.key)} in ${skip.repo.replace(/^github\.com\//, '')}: ${skip.file}: ${skip.why}`);
  return `${lines.join('\n')}\n`;
}

export interface ScoutOptions {
  readonly targets: readonly ScoutTarget[];
  readonly sources: ScoutSources;
  readonly runDir: string;
  readonly log: NightLog;
  readonly dryRun: boolean;
  /** `--only`: plan this one file (path in the package folder or the repo), if it has issues to fix. */
  readonly only?: string;
  /** Rank the mutation survey's files too (survey-plan.json). */
  readonly survey?: boolean;
  /** What earlier runs learned: files no test reaches and lines no mutant reaches are left out. */
  readonly records?: RunRecords;
}

/** `--only` on the survey: the one file, by its path in the package folder or the repo. */
function surveyOnly(files: readonly Omit<SurveyFile, 'rank'>[], only: string, prefixOf: (repo: string) => string): Omit<SurveyFile, 'rank'>[] {
  const wanted = normalPath(only);
  return files.filter((item) => item.file === wanted || `${prefixOf(item.repo)}${item.file}` === wanted || item.projectPath === wanted);
}

/** Plans the night: writes plan.json and plan.md (and survey-plan.json when asked) and returns the plan. */
export async function scout(options: ScoutOptions): Promise<{ planPath: string; plan: ScoutPlan; surveyPath?: string; survey?: SurveyFile[] }> {
  const { log } = options;
  const results: RepoResult[] = [];
  for (const target of options.targets) results.push(await scoutRepo(target, options.sources, log, options.only, options.records));

  const reasons = new Map<string, string>();
  for (const result of results) {
    for (const [id, line] of await reasonsFor(result, options.sources, log)) reasons.set(id, line);
  }
  const files: ScoutPlanFile[] = takeTurns(results.flatMap((result) => result.files)).map((item, index) => {
    const reason = reasons.get(item.fileId);
    return { ...item, rank: index + 1, reason: reason ?? fallbackReason(item), reasonBy: reason === undefined ? 'code' : 'model' };
  });
  const plan: ScoutPlan = {
    source: 'sonarqube',
    dryRun: options.dryRun,
    repos: results.map((result) => result.summary),
    files,
    skipped: results.flatMap((result) => result.skipped),
    waiting: results.flatMap((result) => result.waiting),
    fromRecords: { noTests: results.flatMap((result) => result.fromRecords.noTests), noMutants: results.flatMap((result) => result.fromRecords.noMutants) },
  };
  const planPath = join(options.runDir, PLAN_FILE);
  writeFileSync(planPath, `${JSON.stringify(plan, null, 2)}\n`);
  logPlan(plan, planPath, log);
  let markdown = renderPlan(plan, options.dryRun ? "Tonight's plan (dry run: no pull requests)" : "Tonight's plan");
  if (options.survey !== true) {
    writeFileSync(join(options.runDir, PLAN_MARKDOWN_FILE), markdown);
    return { planPath, plan };
  }
  const candidates = results.flatMap((result) => result.survey);
  const prefixOf = (repo: string): string => folderPrefix(options.targets.find((target) => target.config.repo === repo)?.config.package_path ?? '.');
  // A test run (--only) surveys its one file only on a survey-only target; elsewhere it is a fix.
  const surveyOnlyRepos = new Set(options.targets.filter((target) => target.config.survey_only).map((target) => target.config.repo));
  const picked = options.only === undefined ? candidates : surveyOnly(candidates.filter((item) => surveyOnlyRepos.has(item.repo)), options.only, prefixOf);
  const survey = rankSurvey(picked);
  const surveyPath = writeSurveyPlan(options.runDir, survey);
  markdown += renderSurveyPlan(survey);
  writeFileSync(join(options.runDir, PLAN_MARKDOWN_FILE), markdown);
  log.say('scout', `survey: ${plural(survey.length, 'file')} ranked by cognitive complexity and coverage for the mutation survey (${SURVEY_PLAN_FILE})${survey[0] === undefined ? '' : `; first ${survey[0].projectPath}`}`, {
    type: 'scout.survey',
    data: { surveyPath, files: survey.length },
  });
  return { planPath, plan, surveyPath, survey };
}

/** The survey's first files, for plan.md. */
function renderSurveyPlan(survey: readonly SurveyFile[]): string {
  const lines = ['', `## The mutation survey (${plural(survey.length, 'file')}, riskiest first)`, '', '| # | File | Coverage | Cognitive complexity | Risk | Open issues |', '| --- | --- | --- | --- | --- | --- |'];
  for (const item of survey.slice(0, 30)) {
    lines.push(`| ${String(item.rank)} | ${cell(`${item.repo.replace(/^github\.com\//, '')}: ${item.projectPath}`)} | ${item.coverage === null ? '—' : `${String(item.coverage)}%`} | ${item.cognitiveComplexity === null ? '—' : String(item.cognitiveComplexity)} | ${String(item.risk)} | ${String(item.issues)} |`);
  }
  if (survey.length > 30) lines.push(`| … | ${String(survey.length - 30)} more in ${SURVEY_PLAN_FILE} | | | | |`);
  if (survey.length === 0) lines.push('| — | nothing to survey | | | | |');
  return `${lines.join('\n')}\n`;
}

function logPlan(plan: ScoutPlan, planPath: string, log: NightLog): void {
  log.say('scout', `plan: ${plural(plan.files.length, 'file')} from ${plural(plan.repos.length, 'repo')}, ${plural(plan.skipped.length, 'issue')} left out (${PLAN_MARKDOWN_FILE})`, {
    type: 'scout.plan',
    data: { planPath, files: plan.files.map((item) => item.fileId), skipped: plan.skipped.length },
  });
  for (const item of plan.files) {
    log.say(
      'scout',
      `#${String(item.rank)} ${item.projectPath} (${item.repo.replace(/^github\.com\//, '')}): ${plural(item.issues.length, 'issue')}, ` +
        `${percent(item.coverage)}, ${complexityText(item.cognitiveComplexity)}, risk ${String(item.risk)} — ${item.reason}`,
      { type: 'scout.file', data: { fileId: item.fileId, repo: item.repo, file: item.file, rank: item.rank, issues: item.issues.map((issue) => issue.key), reasonBy: item.reasonBy } },
    );
  }
  for (const skip of plan.skipped) {
    log.say('scout', `left out ${skip.key} in ${skip.file}: ${skip.why}`, { type: 'scout.skipped', data: { ...skip } });
  }
}
