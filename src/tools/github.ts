// GitHub through `gh`, run without a shell and with the minimal environment: gh signs in with its own stored login
// (under HOME). GITHUB_TOKEN in .env is optional: when it is set, only the Gatekeeper's gh calls get it, as GH_TOKEN
// (decision 13); it never reaches Tirion, the tests or Stryker.
//   - the Scout: the files that open pull requests by people touch;
//   - the Gatekeeper (`GitHubRepo`): pull requests, the checks on a commit, the base branch's required checks, labels.
import { z } from 'zod';
import { type ProcessResult, type RunProcessOptions, minimalEnv, runProcess } from './process.ts';

/** The crew's own branches (`graveyard/<fileId>`); a pull request from any other branch is a person's. */
export const CREW_BRANCH_PREFIX = 'graveyard/';
/** How many open pull requests the Scout reads. */
export const MAX_OPEN_PRS = 200;

export type GhRunner = (command: readonly string[], options: RunProcessOptions) => Promise<ProcessResult>;

export interface OpenPullRequest {
  readonly number: number;
  readonly author: string;
  readonly branch: string;
  /** Paths relative to the repo root. */
  readonly files: readonly string[];
}

const prListSchema = z.array(
  z.object({
    number: z.number().int(),
    author: z.object({ login: z.string() }).nullable().optional(),
    headRefName: z.string(),
    files: z.array(z.object({ path: z.string() })).nullable().optional(),
  }),
);

/** `OWNER/NAME` for `github.com/OWNER/NAME`. */
export function repoSlug(repo: string): string {
  const match = /^github\.com\/([\w.-]+)\/([\w.-]+)$/.exec(repo);
  if (match === null) throw new TypeError(`${repo} does not look like github.com/OWNER/NAME`);
  return `${match[1] ?? ''}/${match[2] ?? ''}`;
}

/** True when the pull request comes from one of the crew's branches. */
export function isCrewPullRequest(pr: Pick<OpenPullRequest, 'branch'>): boolean {
  return pr.branch.startsWith(CREW_BRANCH_PREFIX);
}

/** The repo's open pull requests with the files each one changes. */
export async function openPullRequests(repo: string, run: GhRunner = runProcess): Promise<OpenPullRequest[]> {
  const slug = repoSlug(repo);
  const command = ['gh', 'pr', 'list', '--repo', slug, '--state', 'open', '--limit', String(MAX_OPEN_PRS), '--json', 'number,author,headRefName,files'];
  const result = await run(command, { cwd: process.cwd(), timeoutMs: 120_000, env: minimalEnv(), maxOutputChars: 20_000_000 });
  if (result.exitCode !== 0 || result.timedOut) {
    const why = result.timedOut ? 'timed out' : `exit ${String(result.exitCode)}`;
    throw new Error(`gh pr list --repo ${slug} failed (${why}): ${result.output.trim().split('\n').at(-1) ?? ''}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(result.stdout);
  } catch {
    throw new Error(`gh pr list --repo ${slug} did not print JSON`);
  }
  const parsed = prListSchema.safeParse(data);
  if (!parsed.success) throw new Error(`gh pr list --repo ${slug} printed an unexpected list: ${parsed.error.issues[0]?.message ?? ''}`);
  return parsed.data.map((pr) => ({
    number: pr.number,
    author: pr.author?.login ?? '(unknown)',
    branch: pr.headRefName,
    files: (pr.files ?? []).map((file) => file.path),
  }));
}

/** A pull request the Gatekeeper opened or found. */
export interface PullRequestRef {
  readonly number: number;
  readonly url: string;
  readonly headSha: string;
}

/** A check on a commit: a check run (GitHub Actions, SonarCloud) or a commit status, in one shape. */
export interface CommitCheck {
  readonly name: string;
  /** `completed`, or still running (`queued`, `in_progress`, `pending`, ...). */
  readonly status: string;
  /** For completed checks: `success`, `failure`, `neutral`, `skipped`, `cancelled`, `timed_out`, ... */
  readonly conclusion: string | null;
  readonly url?: string;
  /** The check's own one-line summary, when it gives one. */
  readonly summary?: string;
  /** A check run's id (its annotations hang on it); absent for a commit status. */
  readonly id?: number;
  /** Why it failed, in its own words: its error annotation (read for a failed check only). */
  readonly why?: string;
}

/** One annotation of a check run: where GitHub Actions and the target's CI say why a step failed. */
export interface CheckAnnotation {
  readonly level: string;
  readonly message: string;
}

/** The runner's own line for a step that failed, which says nothing of why (`Process completed with exit code 1.`). */
const EXIT_CODE_LINE = /^Process completed with exit code \d+\.?$/;

/**
 * Why a check failed, in its own words: its first failure annotation that is not the runner's exit-code line (Run 3's
 * #15: “Stryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step.”), else the
 * first annotation, else its summary.
 */
export function checkWhyOf(annotations: readonly CheckAnnotation[], summary?: string): string | undefined {
  const failures = annotations.filter((item) => item.level === 'failure');
  const words = failures.find((item) => !EXIT_CODE_LINE.test(item.message.trim())) ?? failures[0] ?? annotations[0];
  return oneLine(words?.message) ?? summary;
}

export interface GitHubRepoOptions {
  readonly run?: GhRunner;
  /** Added to gh's minimal environment: `{ GH_TOKEN }` when GITHUB_TOKEN is set. */
  readonly env?: Readonly<Record<string, string>>;
  /** Where gh runs; the current folder by default. */
  readonly cwd?: string;
}

const prRefListSchema = z.array(z.object({ number: z.number().int(), url: z.string(), headRefOid: z.string() }));
const checkRunsSchema = z.object({
  check_runs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      html_url: z.string().nullable().optional(),
      output: z.object({ title: z.string().nullable().optional(), summary: z.string().nullable().optional() }).nullable().optional(),
    }),
  ),
});
const annotationsSchema = z.array(z.object({ annotation_level: z.string().nullable().optional(), message: z.string().nullable().optional() }));
const statusesSchema = z.object({
  statuses: z.array(z.object({ id: z.number(), context: z.string(), state: z.string(), description: z.string().nullable().optional(), target_url: z.string().nullable().optional() })),
});
const requiredChecksSchema = z.object({
  contexts: z.array(z.string()).optional(),
  checks: z.array(z.object({ context: z.string() })).optional(),
});
const labelsSchema = z.object({ labels: z.array(z.object({ name: z.string() })) });
const authorSchema = z.object({ login: z.string() }).nullable().optional();
const prViewSchema = z.object({
  state: z.string(),
  headRefOid: z.string(),
  labels: z.array(z.object({ name: z.string() })),
  comments: z.array(z.object({ author: authorSchema })),
  reviews: z.array(z.object({ author: authorSchema, state: z.string() })),
});
const branchSchema = z.object({ commit: z.object({ sha: z.string() }) });

/** Accounts whose comments are machines' (SonarQube Cloud's summary, Actions), not a person's review. */
const BOT_LOGIN = /\[bot\]$|^sonarqubecloud$|^sonarcloud$|^github-actions$/i;

/** What watch mode reads about one pull request. */
export interface PullRequestState {
  /** OPEN, MERGED or CLOSED. */
  readonly state: string;
  readonly headSha: string;
  readonly labels: readonly string[];
  /** Comments and reviews by people (bots left out). */
  readonly reviewComments: number;
  readonly changesRequested: boolean;
}

/** Thrown when gh fails; `notFound` when GitHub said HTTP 404. */
export class GhError extends Error {
  readonly notFound: boolean;

  constructor(what: string, why: string, notFound: boolean) {
    super(`${what} failed (${why})`);
    this.name = 'GhError';
    this.notFound = notFound;
  }
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1)?.trim() ?? '';
}

function oneLine(text: string | null | undefined, max = 200): string | undefined {
  if (text === null || text === undefined) return undefined;
  const line = text.replaceAll(/\s+/g, ' ').trim();
  if (line === '') return undefined;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Newest first by id, then one per name: a re-run replaces the run before it. */
function newestByName<T extends { readonly id: number; readonly name: string }>(items: readonly T[]): T[] {
  const byName = new Map<string, T>();
  for (const item of [...items].sort((a, b) => b.id - a.id)) {
    if (!byName.has(item.name)) byName.set(item.name, item);
  }
  return [...byName.values()];
}

/** A commit status's state as a check's status and conclusion. */
function statusAsCheck(state: string): { status: string; conclusion: string | null } {
  if (state === 'pending') return { status: 'pending', conclusion: null };
  return { status: 'completed', conclusion: state === 'error' ? 'failure' : state };
}

/** One repo on GitHub, through gh. */
export class GitHubRepo {
  readonly slug: string;
  readonly #run: GhRunner;
  readonly #env: Readonly<Record<string, string>>;
  readonly #cwd: string;

  constructor(repo: string, options: GitHubRepoOptions = {}) {
    this.slug = repoSlug(repo);
    this.#run = options.run ?? runProcess;
    this.#env = options.env ?? {};
    this.#cwd = options.cwd ?? process.cwd();
  }

  private async gh(args: readonly string[], what: string): Promise<string> {
    const result = await this.#run(['gh', ...args], {
      cwd: this.#cwd,
      timeoutMs: 120_000,
      env: minimalEnv(process.env, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', ...this.#env }),
      maxOutputChars: 5_000_000,
    });
    if (result.exitCode !== 0 || result.timedOut) {
      const why = result.timedOut ? 'timed out' : `exit ${String(result.exitCode)}: ${lastLine(result.output)}`;
      throw new GhError(what, why, /HTTP 404/.test(result.output));
    }
    return result.stdout;
  }

  private async ghJson<T>(args: readonly string[], what: string, schema: z.ZodType<T>): Promise<T> {
    const out = await this.gh(args, what);
    let data: unknown;
    try {
      data = JSON.parse(out);
    } catch {
      throw new GhError(what, 'it did not print JSON', false);
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new GhError(what, `unexpected answer: ${parsed.error.issues[0]?.message ?? ''}`, false);
    return parsed.data;
  }

  /** `gh auth status`: whether gh can sign in to github.com, with gh's last line. Never throws. */
  async authStatus(): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.gh(['auth', 'status', '--hostname', 'github.com'], 'gh auth status');
      return { ok: true, detail: 'signed in' };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The open pull request from `head` into `base`, if there is one. */
  async findOpenPullRequest(head: string, base: string): Promise<PullRequestRef | undefined> {
    const list = await this.ghJson(
      ['pr', 'list', '--repo', this.slug, '--head', head, '--base', base, '--state', 'open', '--json', 'number,url,headRefOid'],
      `gh pr list --head ${head}`,
      prRefListSchema,
    );
    const [first] = list;
    return first === undefined ? undefined : { number: first.number, url: first.url, headSha: first.headRefOid };
  }

  /** Opens a pull request from `head` into `base`; never a draft, never auto-merged. */
  async createPullRequest(options: { head: string; base: string; title: string; bodyFile: string }): Promise<PullRequestRef> {
    await this.gh(
      ['pr', 'create', '--repo', this.slug, '--head', options.head, '--base', options.base, '--title', options.title, '--body-file', options.bodyFile],
      `gh pr create --head ${options.head}`,
    );
    const opened = await this.findOpenPullRequest(options.head, options.base);
    if (opened === undefined) throw new GhError(`gh pr create --head ${options.head}`, 'the new pull request is not listed', false);
    return opened;
  }

  /** The checks the branch's protection requires, or undefined when it has none or gh may not read them. */
  async requiredChecks(branch: string): Promise<string[] | undefined> {
    try {
      const data = await this.ghJson(
        ['api', `repos/${this.slug}/branches/${encodeURIComponent(branch)}/protection/required_status_checks`],
        `gh api required_status_checks of ${branch}`,
        requiredChecksSchema,
      );
      const names = new Set([...(data.contexts ?? []), ...(data.checks ?? []).map((check) => check.context)]);
      return names.size === 0 ? undefined : [...names];
    } catch (error) {
      if (error instanceof GhError && (error.notFound || /HTTP 403/.test(error.message))) return undefined;
      throw error;
    }
  }

  /** Every check on `sha`: its check runs and commit statuses, the newest of each name. */
  async commitChecks(sha: string): Promise<CommitCheck[]> {
    const runs = await this.ghJson(['api', `repos/${this.slug}/commits/${sha}/check-runs?per_page=100`], `gh api check-runs of ${sha.slice(0, 7)}`, checkRunsSchema);
    const statuses = await this.ghJson(['api', `repos/${this.slug}/commits/${sha}/status`], `gh api status of ${sha.slice(0, 7)}`, statusesSchema);
    const fromRuns = newestByName(runs.check_runs).map((run): CommitCheck => {
      const summary = oneLine(run.output?.title) ?? oneLine(run.output?.summary);
      return {
        name: run.name,
        status: run.status,
        conclusion: run.conclusion,
        id: run.id,
        ...(run.html_url === null || run.html_url === undefined ? {} : { url: run.html_url }),
        ...(summary === undefined ? {} : { summary }),
      };
    });
    const fromStatuses = newestByName(statuses.statuses.map((item) => ({ ...item, name: item.context }))).map((item): CommitCheck => {
      const summary = oneLine(item.description);
      return {
        name: item.name,
        ...statusAsCheck(item.state),
        ...(item.target_url === null || item.target_url === undefined ? {} : { url: item.target_url }),
        ...(summary === undefined ? {} : { summary }),
      };
    });
    return [...fromRuns, ...fromStatuses];
  }

  async labelExists(name: string): Promise<boolean> {
    try {
      await this.gh(['api', `repos/${this.slug}/labels/${encodeURIComponent(name)}`], `gh api label ${name}`);
      return true;
    } catch (error) {
      if (error instanceof GhError && error.notFound) return false;
      throw error;
    }
  }

  async createLabel(name: string, color: string, description: string): Promise<void> {
    await this.gh(['label', 'create', name, '--repo', this.slug, '--color', color, '--description', description], `gh label create ${name}`);
  }

  async pullRequestLabels(number: number): Promise<string[]> {
    const data = await this.ghJson(['pr', 'view', String(number), '--repo', this.slug, '--json', 'labels'], `gh pr view ${String(number)}`, labelsSchema);
    return data.labels.map((label) => label.name);
  }

  /** A pull request's state, head commit, labels and what people said on it. */
  async pullRequestState(number: number): Promise<PullRequestState> {
    const data = await this.ghJson(
      ['pr', 'view', String(number), '--repo', this.slug, '--json', 'state,headRefOid,labels,comments,reviews'],
      `gh pr view ${String(number)}`,
      prViewSchema,
    );
    const byPerson = (author: { login: string } | null | undefined): boolean => author !== null && author !== undefined && !BOT_LOGIN.test(author.login);
    return {
      state: data.state,
      headSha: data.headRefOid,
      labels: data.labels.map((label) => label.name),
      reviewComments: data.comments.filter((comment) => byPerson(comment.author)).length + data.reviews.filter((review) => byPerson(review.author)).length,
      changesRequested: data.reviews.some((review) => byPerson(review.author) && review.state === 'CHANGES_REQUESTED'),
    };
  }

  /** The commit a branch is at on GitHub. */
  async branchHeadSha(branch: string): Promise<string> {
    const data = await this.ghJson(['api', `repos/${this.slug}/branches/${encodeURIComponent(branch)}`], `gh api branch ${branch}`, branchSchema);
    return data.commit.sha;
  }

  async addLabel(number: number, name: string): Promise<void> {
    await this.gh(['pr', 'edit', String(number), '--repo', this.slug, '--add-label', name], `gh pr edit ${String(number)} --add-label ${name}`);
  }

  async removeLabel(number: number, name: string): Promise<void> {
    await this.gh(['pr', 'edit', String(number), '--repo', this.slug, '--remove-label', name], `gh pr edit ${String(number)} --remove-label ${name}`);
  }

  /** A check run's annotations. */
  async checkAnnotations(checkRunId: number): Promise<CheckAnnotation[]> {
    const list = await this.ghJson(['api', `repos/${this.slug}/check-runs/${String(checkRunId)}/annotations?per_page=50`], `gh api annotations of check run ${String(checkRunId)}`, annotationsSchema);
    return list.map((item) => ({ level: item.annotation_level ?? '', message: item.message ?? '' }));
  }

  /** Why a failed check failed, in its own words (`checkWhyOf`); undefined when it says nothing. */
  async checkWhy(check: CommitCheck): Promise<string | undefined> {
    if (check.id === undefined) return check.summary;
    return checkWhyOf(await this.checkAnnotations(check.id), check.summary);
  }

  /** Why the newest check run named `name` on `sha` failed, in its own words; undefined when it did not fail or says nothing. */
  async failedCheckWhy(sha: string, name: string): Promise<string | undefined> {
    const check = (await this.commitChecks(sha)).find((item) => item.name === name);
    if (check?.status !== 'completed' || check.conclusion === 'success') return undefined;
    return this.checkWhy(check);
  }
}

/** Each file the crew's own open pull requests (graveyard/ branches, from earlier runs) change, with those pull requests. */
export function filesInCrewPullRequests(prs: readonly OpenPullRequest[]): Map<string, OpenPullRequest[]> {
  const byFile = new Map<string, OpenPullRequest[]>();
  for (const pr of prs) {
    if (!isCrewPullRequest(pr)) continue;
    for (const file of pr.files) byFile.set(file, [...(byFile.get(file) ?? []), pr]);
  }
  return byFile;
}

/** Each file that open pull requests by people touch, with those pull requests. */
export function filesTouchedByPeople(prs: readonly OpenPullRequest[]): Map<string, OpenPullRequest[]> {
  const byFile = new Map<string, OpenPullRequest[]>();
  for (const pr of prs) {
    if (isCrewPullRequest(pr)) continue;
    for (const file of pr.files) {
      const list = byFile.get(file) ?? [];
      list.push(pr);
      byFile.set(file, list);
    }
  }
  return byFile;
}
