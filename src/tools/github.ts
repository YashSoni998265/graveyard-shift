// GitHub lookups through `gh`, run without a shell and with the minimal environment: gh signs in with its own stored
// login (under HOME), so no token from .env reaches it. For now only what the Scout needs: the files that open pull
// requests by people touch. Pushes, PRs, labels and CI status come with the Gatekeeper (docs/plan.md §5 step 9).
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
