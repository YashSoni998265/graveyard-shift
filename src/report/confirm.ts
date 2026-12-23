// What SonarQube and GitHub say about a run's fixes after the night (`npm run confirm`): "fixed" is SonarQube's word,
// never the crew's. A pull request's analysis shows only new issues, so a passed gate with no open issue does not prove
// the old issue is gone (Run 3's hono #10 was merged, and its issue was still open on main). For every issue the run's
// plan had for the file of each of its pull requests (the ones the pull request lists under "Not fixed" too), this asks
// SonarQube for the issue by its key (api/issues/search, issues=<keys>), GitHub for the pull request (open, merged or
// closed, and its merge commit), and SonarQube which commit main's newest analysis is of (api/project_branches/list);
// GitHub's compare says whether that commit holds the merge. It saves runs/<run>/confirmed.json with the time and one
// answer per issue:
//
//   - "fixed": merged, and SonarQube closed the issue as FIXED;
//   - "still open": merged, main's newest analysis has the merge commit, and SonarQube has not closed it as FIXED;
//   - "waiting": merged, but main's newest analysis is older than the merge;
//   - "not merged": the pull request is open, or was closed without merging.
//
// A file the run gave up on, with no pull request from that run, whose issues SonarQube has all closed as FIXED was
// already fixed (an earlier run's merge that SonarQube had not analysed when the Scout planned): it is saved too.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { EVENTS_FILE, readEvents } from '../log.ts';
import { SONARCLOUD_URL, withoutTrailingSlashes } from '../tools/sonarqube.ts';

export const CONFIRMED_FILE = 'confirmed.json';

/** What SonarQube and GitHub say about one issue after the night. */
export type IssueAnswer = 'fixed' | 'fixed elsewhere' | 'still open' | 'waiting' | 'not merged';

/** The pull request SonarQube's FIXED belongs to, when it is another one than the issue's own. */
export interface FixedElsewhere {
  readonly repo: string;
  readonly number: number;
  readonly mergedAt: string;
  /** The run folder whose records opened it; absent for this run's own. */
  readonly run?: string;
}

export interface ConfirmedIssue {
  readonly key: string;
  readonly repo: string;
  readonly file: string;
  readonly prNumber: number;
  readonly answer: IssueAnswer;
  /** SonarQube's own status and resolution of the issue (`CLOSED`, `FIXED`). */
  readonly status: string;
  readonly resolution?: string;
  /** When SonarQube closed it (its closeDate). */
  readonly closedAt?: string;
  /**
   * `fixed elsewhere`: the merged pull request SonarQube's FIXED belongs to: of the merged ones that planned the issue,
   * the last one merged before SonarQube closed it (Run 1's cron-parser #5 planned two issues that Run 3's #8 fixed).
   */
  readonly fixedBy?: FixedElsewhere;
}

export interface ConfirmedPullRequest {
  readonly repo: string;
  readonly number: number;
  readonly url?: string;
  readonly file: string;
  /** GitHub's state: OPEN, MERGED or CLOSED (closed without merging). */
  readonly state: 'OPEN' | 'MERGED' | 'CLOSED';
  readonly mergeCommit?: string;
  /** When GitHub says it was merged. */
  readonly mergedAt?: string;
  /** When GitHub says it was closed without merging. */
  readonly closedAt?: string;
  /** Whether main's newest analysis holds the merge commit; absent when the pull request is not merged. */
  readonly analysed?: boolean;
}

/** A pull request that fixed an issue, from the run folder whose records opened it, with when GitHub says it was merged. */
export interface FixedBy {
  readonly repo: string;
  readonly number: number;
  readonly url?: string;
  /** The run folder whose records opened it. */
  readonly run: string;
  /** When it was merged (ISO-8601, GitHub's mergedAt). */
  readonly mergedAt: string;
}

/**
 * A file the run gave up on, with no pull request from it, that was fixed before the run started: SonarQube has closed
 * all its issues as FIXED, and the pull request that fixed each (an earlier run's) was merged before the run began.
 */
export interface AlreadyFixedFile {
  readonly repo: string;
  readonly file: string;
  readonly issues: readonly string[];
  /** The pull requests that fixed its issues, each merged before the run started. */
  readonly fixedBy: readonly FixedBy[];
}

/** Main's newest analysis of a repo's project. */
export interface MainAnalysis {
  readonly repo: string;
  readonly project: string;
  readonly branch: string;
  readonly commit?: string;
  readonly analysedAt?: string;
}

export interface Confirmed {
  /** When SonarQube and GitHub were asked (ISO-8601). */
  readonly at: string;
  readonly run: string;
  /** When the run started (ISO-8601): a file counts as already fixed only by a merge before it. */
  readonly runStartedAt: string;
  readonly issues: readonly ConfirmedIssue[];
  readonly pullRequests: readonly ConfirmedPullRequest[];
  readonly alreadyFixed: readonly AlreadyFixedFile[];
  readonly main: readonly MainAnalysis[];
}

/** One SonarQube issue as api/issues/search gives it: its key, status and resolution, and when it was closed. */
export interface SonarIssueState {
  readonly key: string;
  readonly status: string;
  readonly resolution?: string;
  readonly closeDate?: string;
}

/** A pull request as GitHub gives it. */
export interface PullRequestState {
  readonly state: 'OPEN' | 'MERGED' | 'CLOSED';
  readonly mergeCommit?: string;
  /** When it was merged (ISO-8601). */
  readonly mergedAt?: string;
  /** When it was closed (ISO-8601); for a merged one, its merge time. */
  readonly closedAt?: string;
}

/** How the command reaches SonarQube and GitHub; tests replace both. */
export interface ConfirmSources {
  /** The issues with these keys (all of them, in any order). */
  readonly issues: (keys: readonly string[]) => Promise<SonarIssueState[]>;
  /** Main's newest analysis of the project: its branch and the commit it is of. */
  readonly mainAnalysis: (project: string) => Promise<{ branch: string; commit?: string; analysedAt?: string }>;
  readonly pullRequest: (repo: string, number: number) => Promise<PullRequestState>;
  /** Whether `commit` holds `ancestor` (GitHub's compare: identical, or ahead). */
  readonly contains: (repo: string, commit: string, ancestor: string) => Promise<boolean>;
  /** The clock. */
  readonly now?: () => Date;
}

/** The statuses of a file the run gave up on (no pull request, and the crew stopped trying it this run). */
const GAVE_UP = new Set(['gave_up', 'awaiting_approval', 'refused']);

interface RunFile {
  readonly fileId: string;
  readonly repo: string;
  readonly file: string;
  readonly issues: string[];
  status?: string;
  prNumber?: number;
  prUrl?: string;
}

function text(data: Readonly<Record<string, unknown>> | undefined, key: string): string | undefined {
  const value = data?.[key];
  return typeof value === 'string' ? value : undefined;
}

/** The run's files from its own events: each with its plan's issues, its pull request and how it ended; and its start. */
export function runFiles(runDir: string): { files: RunFile[]; projects: Map<string, string>; startedAt: string } {
  const files = new Map<string, RunFile>();
  const projects = new Map<string, string>();
  const events = readEvents(join(runDir, EVENTS_FILE));
  const startedAt = (events.find((event) => event.type === 'night.started') ?? events[0])?.at ?? '';
  for (const event of events) {
    const data = event.data;
    const fileId = text(data, 'fileId');
    if (event.type === 'scout.repo') {
      const repo = text(data, 'repo');
      const project = text(data, 'project');
      if (repo !== undefined && project !== undefined) projects.set(repo, project);
    }
    if (fileId === undefined) continue;
    if (event.type === 'scout.file') {
      const issues = Array.isArray(data?.issues) ? data.issues.filter((key): key is string => typeof key === 'string') : [];
      files.set(fileId, { fileId, repo: text(data, 'repo') ?? '', file: text(data, 'file') ?? '', issues });
    }
    const file = files.get(fileId);
    if (file === undefined) continue;
    if (event.type === 'gatekeeper.pr' && typeof data?.prNumber === 'number') {
      file.prNumber = data.prNumber;
      const url = text(data, 'url');
      if (url !== undefined) file.prUrl = url;
    }
    const status = event.type === 'file.finished' ? text(data, 'status') : undefined;
    if (status !== undefined) file.status = status;
  }
  return { files: [...files.values()], projects, startedAt };
}

/** A pull request a run opened for an issue: from the run folders beside this one. */
export interface Opened {
  readonly repo: string;
  readonly number: number;
  readonly url?: string;
  readonly run: string;
}

/** The pull requests the other run folders beside `runDir` opened, by issue key. */
function openedElsewhere(runDir: string): Map<string, Opened[]> {
  const byKey = new Map<string, Opened[]>();
  const root = dirname(runDir);
  const self = basename(runDir);
  let names: string[];
  try {
    names = readdirSync(root).filter((name) => name !== self && existsSync(join(root, name, EVENTS_FILE)));
  } catch {
    return byKey;
  }
  for (const run of names.sort((a, b) => a.localeCompare(b))) {
    let files: RunFile[];
    try {
      ({ files } = runFiles(join(root, run)));
    } catch {
      continue;
    }
    for (const file of files) {
      if (file.prNumber === undefined) continue;
      const opened: Opened = { repo: file.repo, number: file.prNumber, ...(file.prUrl === undefined ? {} : { url: file.prUrl }), run };
      for (const key of file.issues) byKey.set(key, [...(byKey.get(key) ?? []), opened]);
    }
  }
  return byKey;
}

/**
 * The pull request that fixed each issue of a file, merged before `before`; undefined when one of its issues has none
 * (not fixed by a pull request the run folders know, or merged only after the run started).
 */
async function fixedBefore(
  file: RunFile,
  opened: ReadonlyMap<string, readonly Opened[]>,
  before: string,
  state: (repo: string, number: number) => Promise<PullRequestState>,
): Promise<FixedBy[] | undefined> {
  const fixedBy = new Map<string, FixedBy>();
  for (const key of file.issues) {
    const candidates = (opened.get(key) ?? []).filter((pr) => pr.repo === file.repo);
    let earliest: FixedBy | undefined;
    for (const pr of candidates) {
      const github = await state(pr.repo, pr.number);
      if (github.state !== 'MERGED' || github.mergedAt === undefined) continue;
      if (earliest === undefined || github.mergedAt < earliest.mergedAt) earliest = { ...pr, mergedAt: github.mergedAt };
    }
    if (earliest === undefined || Date.parse(earliest.mergedAt) >= Date.parse(before)) return undefined;
    fixedBy.set(`${earliest.repo}#${String(earliest.number)}`, earliest);
  }
  return [...fixedBy.values()];
}

/** `o/n` for `github.com/o/n`. */
export function repoSlug(repo: string): string {
  return repo.replace(/^(?:https:\/\/)?github\.com\//, '');
}

/**
 * The merged pull request an issue SonarQube closed as FIXED belongs to: of the merged ones that planned it (this run's
 * `own` and the other run folders'), the last one merged before SonarQube's closeDate. Undefined when SonarQube gives no
 * close date or none was merged before it: the issue's own pull request keeps it.
 */
export async function fixedByWhich(
  key: string,
  own: Opened,
  opened: ReadonlyMap<string, readonly Opened[]>,
  closedAt: string | undefined,
  state: (repo: string, number: number) => Promise<PullRequestState>,
): Promise<FixedElsewhere | undefined> {
  if (closedAt === undefined || Number.isNaN(Date.parse(closedAt))) return undefined;
  const candidates = [own, ...(opened.get(key) ?? []).filter((pr) => pr.repo === own.repo && pr.number !== own.number)];
  let last: FixedElsewhere | undefined;
  for (const pr of candidates) {
    const github = await state(pr.repo, pr.number);
    if (github.state !== 'MERGED' || github.mergedAt === undefined || Date.parse(github.mergedAt) > Date.parse(closedAt)) continue;
    if (last === undefined || Date.parse(github.mergedAt) > Date.parse(last.mergedAt)) {
      last = { repo: pr.repo, number: pr.number, mergedAt: github.mergedAt, ...(pr.run === '' ? {} : { run: pr.run }) };
    }
  }
  return last;
}

/** The answer for one issue of a pull request. */
export function answerOf(pr: Pick<ConfirmedPullRequest, 'state' | 'analysed'>, issue: Pick<SonarIssueState, 'status' | 'resolution'>): IssueAnswer {
  if (pr.state !== 'MERGED') return 'not merged';
  if (issue.resolution === 'FIXED') return 'fixed';
  return pr.analysed === true ? 'still open' : 'waiting';
}

/** Asks SonarQube and GitHub about one run's issues; throws when SonarQube does not know one of them. */
export async function confirmRun(runDir: string, sources: ConfirmSources): Promise<Confirmed> {
  const { files, projects, startedAt } = runFiles(runDir);
  // GitHub is asked once per pull request.
  const asked = new Map<string, Promise<PullRequestState>>();
  const state = (repo: string, number: number): Promise<PullRequestState> => {
    const key = `${repo}#${String(number)}`;
    const known = asked.get(key) ?? sources.pullRequest(repo, number);
    asked.set(key, known);
    return known;
  };
  const withPr = files.filter((file) => file.prNumber !== undefined && file.issues.length > 0);
  const gaveUp = files.filter((file) => file.prNumber === undefined && GAVE_UP.has(file.status ?? '') && file.issues.length > 0);
  const keys = [...new Set([...withPr, ...gaveUp].flatMap((file) => file.issues))];
  const found = new Map((keys.length === 0 ? [] : await sources.issues(keys)).map((issue) => [issue.key, issue]));
  const missing = keys.filter((key) => !found.has(key));
  if (missing.length > 0) throw new Error(`SonarQube does not know ${String(missing.length)} of the run's issues: ${missing.join(', ')}`);
  const main = new Map<string, MainAnalysis>();
  for (const repo of new Set(withPr.map((file) => file.repo))) {
    const project = projects.get(repo);
    if (project === undefined) throw new Error(`the run's records name no SonarQube project for ${repo}`);
    main.set(repo, { repo, project, ...(await sources.mainAnalysis(project)) });
  }
  const pullRequests: ConfirmedPullRequest[] = [];
  const issues: ConfirmedIssue[] = [];
  // The pull requests the other run folders opened, read once when an issue's FIXED must be given to one of them.
  let opened: Map<string, Opened[]> | undefined;
  for (const file of withPr) {
    const number = file.prNumber ?? 0;
    const github = await state(file.repo, number);
    const analysedCommit = main.get(file.repo)?.commit;
    const analysed = github.state === 'MERGED' && github.mergeCommit !== undefined && analysedCommit !== undefined ? await sources.contains(file.repo, analysedCommit, github.mergeCommit) : undefined;
    const pr: ConfirmedPullRequest = {
      repo: file.repo,
      number,
      ...(file.prUrl === undefined ? {} : { url: file.prUrl }),
      file: file.file,
      state: github.state,
      ...(github.mergeCommit === undefined ? {} : { mergeCommit: github.mergeCommit }),
      ...(github.mergedAt === undefined ? {} : { mergedAt: github.mergedAt }),
      ...(github.state === 'CLOSED' && github.closedAt !== undefined ? { closedAt: github.closedAt } : {}),
      ...(analysed === undefined ? {} : { analysed }),
    };
    pullRequests.push(pr);
    for (const key of file.issues) {
      const sonar = found.get(key) ?? { key, status: 'UNKNOWN' };
      let answer = answerOf(pr, sonar);
      let fixedBy: FixedElsewhere | undefined;
      if (answer === 'fixed') {
        opened ??= openedElsewhere(runDir);
        const own: Opened = { repo: file.repo, number, ...(file.prUrl === undefined ? {} : { url: file.prUrl }), run: '' };
        const owner = await fixedByWhich(key, own, opened, sonar.closeDate, state);
        if (owner !== undefined && (owner.repo !== own.repo || owner.number !== own.number)) {
          answer = 'fixed elsewhere';
          fixedBy = owner;
        }
      }
      issues.push({
        key,
        repo: file.repo,
        file: file.file,
        prNumber: number,
        answer,
        status: sonar.status,
        ...(sonar.resolution === undefined ? {} : { resolution: sonar.resolution }),
        ...(sonar.closeDate === undefined ? {} : { closedAt: sonar.closeDate }),
        ...(fixedBy === undefined ? {} : { fixedBy }),
      });
    }
  }
  // Already fixed means fixed before the run started: SonarQube closed every issue as FIXED by now, and the pull request
  // that fixed each (another run's) was merged before this run began. A later run's fix does not count.
  const closed = gaveUp.filter((file) => file.issues.every((key) => found.get(key)?.resolution === 'FIXED'));
  if (closed.length > 0) opened ??= openedElsewhere(runDir);
  const alreadyFixed: AlreadyFixedFile[] = [];
  for (const file of closed) {
    const fixedBy = await fixedBefore(file, opened ?? new Map(), startedAt, state);
    if (fixedBy !== undefined) alreadyFixed.push({ repo: file.repo, file: file.file, issues: file.issues, fixedBy });
  }
  return {
    at: (sources.now?.() ?? new Date()).toISOString(),
    run: basename(runDir),
    runStartedAt: startedAt,
    issues,
    pullRequests,
    alreadyFixed,
    main: [...main.values()],
  };
}

/** Writes runs/<run>/confirmed.json; returns its path. */
export function writeConfirmed(runDir: string, confirmed: Confirmed): string {
  const path = join(runDir, CONFIRMED_FILE);
  writeFileSync(path, `${JSON.stringify(confirmed, null, 2)}\n`);
  return path;
}

const confirmedSchema = z.object({
  at: z.string(),
  run: z.string(),
  runStartedAt: z.string(),
  issues: z.array(
    z.object({
      key: z.string(),
      repo: z.string(),
      file: z.string(),
      prNumber: z.number(),
      answer: z.enum(['fixed', 'fixed elsewhere', 'still open', 'waiting', 'not merged']),
      status: z.string(),
      resolution: z.string().optional(),
      closedAt: z.string().optional(),
      fixedBy: z.object({ repo: z.string(), number: z.number(), mergedAt: z.string(), run: z.string().optional() }).optional(),
    }),
  ),
  pullRequests: z.array(
    z.object({
      repo: z.string(),
      number: z.number(),
      url: z.string().optional(),
      file: z.string(),
      state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
      mergeCommit: z.string().optional(),
      mergedAt: z.string().optional(),
      closedAt: z.string().optional(),
      analysed: z.boolean().optional(),
    }),
  ),
  alreadyFixed: z.array(
    z.object({
      repo: z.string(),
      file: z.string(),
      issues: z.array(z.string()),
      fixedBy: z.array(z.object({ repo: z.string(), number: z.number(), url: z.string().optional(), run: z.string(), mergedAt: z.string() })),
    }),
  ),
  main: z.array(z.object({ repo: z.string(), project: z.string(), branch: z.string(), commit: z.string().optional(), analysedAt: z.string().optional() })),
});

/** The run's confirmed.json; undefined when the run has none (a fresh morning). Throws on one this code cannot read. */
export function readConfirmed(runDir: string): Confirmed | undefined {
  let raw: string;
  try {
    raw = readFileSync(join(runDir, CONFIRMED_FILE), 'utf8');
  } catch {
    return undefined;
  }
  const parsed = confirmedSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`${CONFIRMED_FILE} cannot be read: ${parsed.error.issues[0]?.message ?? 'unexpected content'}`);
  return parsed.data as Confirmed;
}

/** One line for the command line: what SonarQube confirmed. */
export function describeConfirmed(runDir: string, confirmed: Confirmed): string {
  const count = (answer: IssueAnswer): number => confirmed.issues.filter((issue) => issue.answer === answer).length;
  const closed = confirmed.pullRequests.filter((pr) => pr.state === 'CLOSED').length;
  const parts = [
    `${String(count('fixed'))} fixed`,
    ...(count('fixed elsewhere') === 0 ? [] : [`${String(count('fixed elsewhere'))} fixed by another run's pull request`]),
    `${String(count('still open'))} still open`,
    `${String(count('waiting'))} waiting for SonarQube's analysis of main`,
    `${String(count('not merged'))} not merged`,
  ];
  const already = confirmed.alreadyFixed.length === 0 ? '' : `; ${String(confirmed.alreadyFixed.length)} given-up ${confirmed.alreadyFixed.length === 1 ? 'file was' : 'files were'} already fixed`;
  return `${runDir}: ${String(confirmed.issues.length)} issues of ${String(confirmed.pullRequests.length)} pull requests: ${parts.join(', ')}${closed === 0 ? '' : ` (${String(closed)} closed without merging)`}${already}`;
}

// ---- the real sources ------------------------------------------------------------------------------------------------

const issuesAnswer = z.object({ issues: z.array(z.object({ key: z.string(), status: z.string(), resolution: z.string().optional(), closeDate: z.string().optional() })) });
const branchesAnswer = z.object({
  branches: z.array(z.object({ name: z.string(), isMain: z.boolean().optional(), analysisDate: z.string().optional(), commit: z.object({ sha: z.string() }).optional() })),
});
const prAnswer = z.object({
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  mergeCommit: z.object({ oid: z.string() }).nullable().optional(),
  mergedAt: z.string().nullable().optional(),
  closedAt: z.string().nullable().optional(),
});
const compareAnswer = z.object({ status: z.string() });

/** How many keys one api/issues/search call asks for. */
const KEYS_PER_CALL = 100;

/** A GET on SonarQube's Web API; the token is sent only when one is set (the projects are public). */
export type SonarGet = (endpoint: string, params: Readonly<Record<string, string>>) => Promise<unknown>;

export function sonarGet(token: string | undefined, fetcher: typeof fetch = fetch, baseUrl = SONARCLOUD_URL): SonarGet {
  return async (endpoint, params) => {
    const url = new URL(`${withoutTrailingSlashes(baseUrl)}/${endpoint}`);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token !== undefined && token.trim() !== '') headers.Authorization = `Bearer ${token.trim()}`;
    const response = await fetcher(url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`SonarQube ${endpoint} (HTTP ${String(response.status)})`);
    return response.json();
  };
}

/** Runs gh with these arguments and returns its JSON. */
export type GhJson = (args: readonly string[]) => Promise<unknown>;

/** SonarQube's and GitHub's answers, through the Web API and gh. */
export function liveSources(get: SonarGet, gh: GhJson): ConfirmSources {
  return {
    issues: async (keys) => {
      const found: SonarIssueState[] = [];
      for (let start = 0; start < keys.length; start += KEYS_PER_CALL) {
        const data = issuesAnswer.parse(await get('api/issues/search', { issues: keys.slice(start, start + KEYS_PER_CALL).join(','), ps: '500' }));
        found.push(
          ...data.issues.map((issue) => ({
            key: issue.key,
            status: issue.status,
            ...(issue.resolution === undefined ? {} : { resolution: issue.resolution }),
            ...(issue.closeDate === undefined ? {} : { closeDate: issue.closeDate }),
          })),
        );
      }
      return found;
    },
    mainAnalysis: async (project) => {
      const data = branchesAnswer.parse(await get('api/project_branches/list', { project }));
      const main = data.branches.find((branch) => branch.isMain === true);
      if (main === undefined) throw new Error(`SonarQube names no main branch of ${project}`);
      return { branch: main.name, ...(main.commit === undefined ? {} : { commit: main.commit.sha }), ...(main.analysisDate === undefined ? {} : { analysedAt: main.analysisDate }) };
    },
    pullRequest: async (repo, number) => {
      const data = prAnswer.parse(await gh(['pr', 'view', String(number), '--repo', repoSlug(repo), '--json', 'state,mergeCommit,mergedAt,closedAt']));
      return {
        state: data.state,
        ...(data.mergeCommit === null || data.mergeCommit === undefined ? {} : { mergeCommit: data.mergeCommit.oid }),
        ...(data.mergedAt === null || data.mergedAt === undefined || data.mergedAt === '' ? {} : { mergedAt: data.mergedAt }),
        ...(data.closedAt === null || data.closedAt === undefined || data.closedAt === '' ? {} : { closedAt: data.closedAt }),
      };
    },
    contains: async (repo, commit, ancestor) => {
      if (commit === ancestor) return true;
      const data = compareAnswer.parse(await gh(['api', `repos/${repoSlug(repo)}/compare/${ancestor}...${commit}`, '--jq', '{status: .status}']));
      return data.status === 'identical' || data.status === 'ahead';
    },
  };
}
