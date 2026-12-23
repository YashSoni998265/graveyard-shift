// The results table (docs/design.md, "What sets us apart" 3; docs/plan.md §5 step 13): runs/results.md, one row per
// target repo, built from every run folder's records (events.jsonl and survey.json, through computeFacts), so each number
// can be traced to a run's log. A second table lists the runs it read. Practice runs are left out: practice/ is not a
// real repo. `npm run results` writes it again.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { EVENTS_FILE, readEvents } from '../log.ts';
import { durationText } from '../workflow/clock.ts';
import { type RunFacts, type RunKind, computeFacts } from './facts.ts';

export const RESULTS_FILE = 'results.md';

export interface PullRequestLink {
  readonly number: number;
  readonly url?: string;
}

export interface SurveyResult {
  /** The run whose survey.json it comes from: the newest, the test-strength map over every run so far. */
  readonly run: string;
  readonly files: number;
  readonly mutants: number;
  readonly caught: number;
  readonly score: number | null;
}

export interface RepoRow {
  /** `github.com/OWNER/NAME`. */
  readonly repo: string;
  readonly runs: Readonly<Partial<Record<RunKind, number>>>;
  readonly ranMs: number;
  /** Files the crew worked on (a file worked on in several runs counts once per run). */
  readonly files: number;
  /** Pull requests opened, one per file, each counted once. */
  readonly pullRequests: readonly PullRequestLink[];
  /** Of those, the ones whose gate was green when the run last looked. */
  readonly green: readonly PullRequestLink[];
  /** Issues SonarQube closed as FIXED after the merge (confirmed.json): "fixed" is SonarQube's word, never ours. */
  readonly issuesFixed: number;
  /** Runs of this repo with pull requests that `npm run confirm` has not asked SonarQube about: their fixes are not counted. */
  readonly unconfirmedRuns: number;
  /** Files refused, waiting for a person, given up or stopped (not one SonarQube had already fixed). */
  readonly notFixed: number;
  readonly planted: number;
  readonly survey?: SurveyResult;
  readonly costUsd: number;
}

export interface RunRow {
  readonly run: string;
  readonly kind: RunKind;
  readonly startedAt: string;
  readonly repos: readonly string[];
  readonly ranMs: number;
  readonly files: number;
  readonly green: number;
  /** Issues SonarQube closed as FIXED after the merge; undefined when the run opened pull requests and has no confirmed.json. */
  readonly fixed?: number;
  readonly planted: number;
  readonly costUsd: number;
}

export interface Results {
  readonly repos: readonly RepoRow[];
  readonly runs: readonly RunRow[];
  /** Folders with records that could not be read, with why. */
  readonly unreadable: readonly { readonly run: string; readonly why: string }[];
}

const GREEN_STATUSES = new Set(['pr_ready', 'fixed']);
const KIND_WORDS: Readonly<Record<RunKind, readonly [string, string]>> = {
  night: ['night', 'nights'],
  test_run: ['test run', 'test runs'],
  dry_run: ['dry run', 'dry runs'],
  practice: ['practice run', 'practice runs'],
};

interface SurveyFile {
  readonly repo?: string;
  readonly status?: string;
  readonly caught?: number;
  readonly notCaught?: number;
}

/** The survey of `repo` in a run folder's survey.json: the files measured and their mutants. */
function surveyOfRepo(runDir: string, repo: string, run: string): SurveyResult | undefined {
  const path = join(runDir, 'survey.json');
  if (!existsSync(path)) return undefined;
  const files = ((JSON.parse(readFileSync(path, 'utf8')) as { files?: SurveyFile[] }).files ?? []).filter((file) => file.repo === repo && file.status === 'done');
  if (files.length === 0) return undefined;
  const caught = files.reduce((sum, file) => sum + (file.caught ?? 0), 0);
  const mutants = caught + files.reduce((sum, file) => sum + (file.notCaught ?? 0), 0);
  return { run, files: files.length, mutants, caught, score: mutants === 0 ? null : Math.round((caught / mutants) * 1000) / 10 };
}

function addLinks(into: Map<number, PullRequestLink>, links: readonly PullRequestLink[]): void {
  for (const link of links) if (!into.has(link.number) || into.get(link.number)?.url === undefined) into.set(link.number, link);
}

interface RepoBuild {
  runs: Partial<Record<RunKind, number>>;
  ranMs: number;
  files: number;
  pullRequests: Map<number, PullRequestLink>;
  green: Map<number, PullRequestLink>;
  issuesFixed: number;
  unconfirmedRuns: number;
  notFixed: number;
  planted: number;
  costUsd: number;
  survey?: SurveyResult & { readonly startedAt: string };
}

function link(file: { readonly prNumber?: number; readonly prUrl?: string }): PullRequestLink[] {
  if (file.prNumber === undefined) return [];
  return [{ number: file.prNumber, ...(file.prUrl === undefined ? {} : { url: file.prUrl }) }];
}

/** The repo of each file job and survey file of a run, by its fileId (the folder its Stryker summaries go to). */
function reposByFileId(facts: RunFacts, runDir: string): Map<string, string> {
  const byId = new Map(facts.files.map((file) => [file.fileId, file.repo]));
  const path = join(runDir, 'survey.json');
  if (existsSync(path)) {
    for (const file of (JSON.parse(readFileSync(path, 'utf8')) as { files?: (SurveyFile & { fileId?: string })[] }).files ?? []) {
      if (file.fileId !== undefined && file.repo !== undefined) byId.set(file.fileId, file.repo);
    }
  }
  return byId;
}

/**
 * The bugs (mutants) each repo's Stryker runs planted: each breaker result belongs to the file job or survey file whose
 * folder its summary went to (`files/<fileId>/` or `survey/<fileId>/`).
 */
export function plantedByRepo(facts: RunFacts, runDir: string): Map<string, number> {
  const planted = new Map<string, number>();
  const [only] = facts.repos;
  if (facts.repos.length === 1 && only !== undefined) return new Map([[only, facts.planted]]);
  const byId = reposByFileId(facts, runDir);
  for (const event of readEvents(join(runDir, EVENTS_FILE))) {
    if (event.type !== 'breaker.result') continue;
    const summary = event.data?.summaryPath;
    const total = event.data?.total;
    if (typeof summary !== 'string' || typeof total !== 'number') continue;
    const fileId = /[/\\](?:files|survey)[/\\]([^/\\]+)[/\\]/.exec(summary)?.[1];
    const repo = fileId === undefined ? undefined : byId.get(fileId);
    if (repo !== undefined) planted.set(repo, (planted.get(repo) ?? 0) + total);
  }
  return planted;
}

/** Each repo's spend: its files' Writer runs, and an even share of what no file owns (the Scout, the Reporter). */
export function costByRepo(facts: RunFacts): Map<string, number> {
  const byRepo = new Map(facts.repos.map((repo) => [repo, 0]));
  let filesTotal = 0;
  for (const file of facts.files) {
    if (!byRepo.has(file.repo)) continue;
    byRepo.set(file.repo, (byRepo.get(file.repo) ?? 0) + file.costUsd);
    filesTotal += file.costUsd;
  }
  const shared = Math.max(facts.cost.totalUsd - filesTotal, 0) / Math.max(facts.repos.length, 1);
  for (const [repo, cost] of byRepo) byRepo.set(repo, cost + shared);
  return byRepo;
}

function addRun(build: RepoBuild, facts: RunFacts, repo: string, runDir: string, shares: { planted: Map<string, number>; cost: Map<string, number> }): void {
  build.runs[facts.kind] = (build.runs[facts.kind] ?? 0) + 1;
  // A run on several repos worked on each of them for its whole time.
  build.ranMs += facts.ranMs;
  build.planted += shares.planted.get(repo) ?? 0;
  build.costUsd += shares.cost.get(repo) ?? 0;
  const files = facts.files.filter((file) => file.repo === repo);
  build.files += files.length;
  if (facts.confirmed === undefined && files.some((file) => file.prNumber !== undefined)) build.unconfirmedRuns += 1;
  for (const file of files) {
    addLinks(build.pullRequests, link(file));
    build.issuesFixed += file.afterMerge?.fixed ?? 0;
    if (GREEN_STATUSES.has(file.status)) addLinks(build.green, link(file));
    else if (file.status !== 'gate_pending' && file.alreadyFixedBy === undefined) build.notFixed += 1;
  }
  const survey = surveyOfRepo(runDir, repo, facts.run);
  if (survey !== undefined && (build.survey === undefined || build.survey.startedAt < facts.startedAt)) build.survey = { ...survey, startedAt: facts.startedAt };
}

/** Every run folder under `runsRoot` with an events.jsonl, except practice runs, as rows by repo and by run. */
export function collectResults(runsRoot: string): Results {
  const builds = new Map<string, RepoBuild>();
  const runs: RunRow[] = [];
  const unreadable: { run: string; why: string }[] = [];
  const folders = existsSync(runsRoot)
    ? readdirSync(runsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(runsRoot, entry.name, EVENTS_FILE)))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b))
    : [];
  for (const run of folders) {
    const runDir = join(runsRoot, run);
    let facts: RunFacts;
    try {
      facts = computeFacts(runDir);
    } catch (error) {
      unreadable.push({ run, why: (error instanceof Error ? error.message : String(error)).replaceAll(`${runsRoot}${sep}`, '') });
      continue;
    }
    if (facts.kind === 'practice' || facts.repos.length === 0) continue;
    runs.push({
      run,
      kind: facts.kind,
      startedAt: facts.startedAt,
      repos: facts.repos,
      ranMs: facts.ranMs,
      files: facts.files.length,
      green: facts.files.filter((file) => GREEN_STATUSES.has(file.status) && file.prNumber !== undefined).length,
      ...(facts.confirmed === undefined && facts.openedPullRequests > 0 ? {} : { fixed: facts.confirmed?.fixed ?? 0 }),
      planted: facts.planted,
      costUsd: facts.cost.totalUsd,
    });
    const shares = { planted: plantedByRepo(facts, runDir), cost: costByRepo(facts) };
    for (const repo of facts.repos) {
      const build = builds.get(repo) ?? { runs: {}, ranMs: 0, files: 0, pullRequests: new Map(), green: new Map(), issuesFixed: 0, unconfirmedRuns: 0, notFixed: 0, planted: 0, costUsd: 0 };
      builds.set(repo, build);
      addRun(build, facts, repo, runDir, shares);
    }
  }
  const repos = [...builds.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([repo, build]): RepoRow => {
      const byNumber = (a: PullRequestLink, b: PullRequestLink): number => a.number - b.number;
      const survey = build.survey === undefined ? undefined : { run: build.survey.run, files: build.survey.files, mutants: build.survey.mutants, caught: build.survey.caught, score: build.survey.score };
      return {
        repo,
        runs: build.runs,
        ranMs: build.ranMs,
        files: build.files,
        pullRequests: [...build.pullRequests.values()].sort(byNumber),
        green: [...build.green.values()].sort(byNumber),
        issuesFixed: build.issuesFixed,
        unconfirmedRuns: build.unconfirmedRuns,
        notFixed: build.notFixed,
        planted: build.planted,
        ...(survey === undefined ? {} : { survey }),
        costUsd: Math.round(build.costUsd * 100) / 100,
      };
    });
  return { repos, runs, unreadable };
}

function runWords(runs: Readonly<Partial<Record<RunKind, number>>>): string {
  return (['night', 'test_run', 'dry_run'] as const)
    .filter((kind) => (runs[kind] ?? 0) > 0)
    .map((kind) => {
      const count = runs[kind] ?? 0;
      const [one, many] = KIND_WORDS[kind];
      return `${String(count)} ${count === 1 ? one : many}`;
    })
    .join(', ');
}

function repoCell(repo: string): string {
  const slug = repo.replace(/^github\.com\//, '');
  return `[${slug}](https://${repo})`;
}

function prList(links: readonly PullRequestLink[]): string {
  if (links.length === 0) return '0';
  return `${String(links.length)} (${links.map((item) => (item.url === undefined ? `#${String(item.number)}` : `[#${String(item.number)}](${item.url})`)).join(', ')})`;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${count === 1 ? word : `${word}s`}`;
}

function dollars(value: number): string {
  return `$${value.toFixed(2)}`;
}

/** runs/results.md from the collected results. */
export function renderResults(results: Results): string {
  const lines = [
    '# Results',
    '',
    'One row per target repo, built by `npm run results` from every run folder in runs/ (its events.jsonl and survey.json); practice runs are left out.',
    'A run on several repos counts its time in each of their rows; its planted bugs go to the repo whose files they were planted in, and the spend no file owns (the Scout, the Reporter) is shared evenly.',
    '"Fixed" is SonarQube\'s word: an issue counts only when SonarQube closed it as FIXED after the merge, as `npm run confirm` read it into the run\'s confirmed.json; a run with pull requests and no confirmed.json counts none.',
    '',
    '| Repo | Runs | Time run | Files worked on | Pull requests | Green | SonarQube issues fixed (confirmed by SonarQube after the merge) | Files not fixed | Bugs planted (mutants) | Survey: files, mutation score | Spend |',
    '| --- | --- | --- | ---: | --- | --- | ---: | ---: | ---: | --- | ---: |',
    ...results.repos.map((row) =>
      [
        repoCell(row.repo),
        runWords(row.runs),
        durationText(row.ranMs),
        String(row.files),
        prList(row.pullRequests),
        prList(row.green),
        `${String(row.issuesFixed)}${row.unconfirmedRuns === 0 ? '' : ` (${plural(row.unconfirmedRuns, 'run')} not confirmed yet)`}`,
        String(row.notFixed),
        String(row.planted),
        row.survey === undefined ? '—' : `${String(row.survey.files)} files, ${row.survey.score === null ? 'no score' : `${String(row.survey.score)} %`} (${String(row.survey.caught)} of ${String(row.survey.mutants)} caught; ${row.survey.run})`,
        dollars(row.costUsd),
      ]
        .join(' | ')
        .replace(/^/, '| ')
        .concat(' |'),
    ),
    '',
    '## The runs',
    '',
    '| Run folder | Kind | Started (UTC) | Repos | Time run | Files | Green PRs | Issues fixed (SonarQube) | Bugs planted | Spend |',
    '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ...results.runs.map(
      (run) =>
        `| [${run.run}](${run.run}/) | ${KIND_WORDS[run.kind][0]} | ${run.startedAt.slice(0, 16).replace('T', ' ')} | ${run.repos.map((repo) => repo.replace(/^github\.com\//, '')).join(', ')} | ${durationText(run.ranMs)} | ${String(run.files)} | ${String(run.green)} | ${run.fixed === undefined ? 'not confirmed yet' : String(run.fixed)} | ${String(run.planted)} | ${dollars(run.costUsd)} |`,
    ),
    ...(results.unreadable.length === 0 ? [] : ['', '## Not read', '', ...results.unreadable.map((item) => `- ${item.run}: ${item.why}`)]),
    '',
  ];
  return lines.join('\n');
}

/** Writes runs/results.md (or `outPath`) from the run folders under `runsRoot`; returns the path and what it holds. */
export function writeResults(runsRoot: string, outPath: string = join(runsRoot, RESULTS_FILE)): { path: string; results: Results } {
  const results = collectResults(runsRoot);
  writeFileSync(outPath, renderResults(results));
  return { path: outPath, results };
}
