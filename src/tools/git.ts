// The git commands the night runs in its work folder: commits with the crew's own identity, the current SHA,
// resets, and the Gatekeeper's remote side: what a branch is on GitHub, fetching it, and pushing it. Every command
// runs without a shell, with the minimal environment (no secrets). A push signs in with gh's own login through
// `gh auth git-credential` (or GH_TOKEN, when the crew passes one), never prompts, and is never forced.
import { type ProcessResult, minimalEnv, runProcess } from './process.ts';

/** The crew's commit identity; commits are never signed. */
const IDENTITY = ['-c', 'user.name=Graveyard Shift', '-c', 'user.email=crew@graveyard.invalid', '-c', 'commit.gpgsign=false'];
/** git asks gh for github.com credentials, and only gh: other helpers are switched off. */
export const GH_CREDENTIALS = ['-c', 'credential.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential'] as const;
/** The remote every work folder is cloned from. */
export const REMOTE = 'origin';

export interface GitOptions {
  /** Added to the minimal environment, like `{ GH_TOKEN }` for a push. */
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

async function gitResult(repoDir: string, args: readonly string[], options: GitOptions = {}): Promise<ProcessResult> {
  return runProcess(['git', '-C', repoDir, ...IDENTITY, ...args], {
    cwd: repoDir,
    timeoutMs: options.timeoutMs ?? 120_000,
    env: minimalEnv(process.env, { GIT_TERMINAL_PROMPT: '0', ...options.env }),
    maxOutputChars: 5_000_000,
  });
}

/** Runs `git -C <repoDir> <args>` and returns its stdout; throws with the output's tail on a non-zero exit. */
export async function git(repoDir: string, args: readonly string[], options: GitOptions = {}): Promise<string> {
  const result = await gitResult(repoDir, args, options);
  if (result.exitCode !== 0) {
    const why = result.timedOut ? 'timed out' : `exit ${String(result.exitCode)}`;
    const shown = args.filter((arg) => !(GH_CREDENTIALS as readonly string[]).includes(arg));
    throw new Error(`git ${shown.join(' ')} failed (${why}): ${result.output.slice(-1_000).trim()}`);
  }
  return result.stdout;
}

/** The SHA `branch` points at on the remote, or undefined when the remote has no such branch. */
export async function remoteBranchSha(repoDir: string, branch: string, options: GitOptions = {}): Promise<string | undefined> {
  const out = await git(repoDir, [...GH_CREDENTIALS, 'ls-remote', '--heads', REMOTE, `refs/heads/${branch}`], options);
  const line = out.split('\n').find((item) => item.endsWith(`\trefs/heads/${branch}`));
  return line?.split('\t')[0];
}

/** Fetches the remote's `branch` into `refs/remotes/origin/<branch>`, so its commits can be compared with ours. */
export async function fetchBranch(repoDir: string, branch: string, options: GitOptions = {}): Promise<void> {
  await git(repoDir, [...GH_CREDENTIALS, 'fetch', '-q', REMOTE, `+refs/heads/${branch}:refs/remotes/${REMOTE}/${branch}`], options);
}

/** True when `ancestor` is `descendant` or one of its ancestors. */
export async function isAncestor(repoDir: string, ancestor: string, descendant: string): Promise<boolean> {
  const result = await gitResult(repoDir, ['merge-base', '--is-ancestor', ancestor, descendant]);
  if (result.exitCode === 0) return true;
  if (result.exitCode === 1) return false;
  throw new Error(`git merge-base --is-ancestor ${ancestor} ${descendant} failed (exit ${String(result.exitCode)}): ${result.output.trim()}`);
}

/** Pushes the local `branch` to the remote branch of the same name. Never forced: a remote that moved elsewhere refuses it. */
export async function pushBranch(repoDir: string, branch: string, options: GitOptions = {}): Promise<void> {
  await git(repoDir, [...GH_CREDENTIALS, 'push', '-q', REMOTE, `refs/heads/${branch}:refs/heads/${branch}`], { timeoutMs: 300_000, ...options });
}

/** `git clone --branch <branch> <url> <dir>`, run from `dir`'s parent; throws with the output's tail on failure. */
export async function cloneRepo(url: string, dir: string, branch: string, parentDir: string): Promise<void> {
  const result = await runProcess(['git', ...IDENTITY, 'clone', '--quiet', '--single-branch', '--branch', branch, '--', url, dir], {
    cwd: parentDir,
    timeoutMs: 600_000,
    env: minimalEnv(),
  });
  if (result.exitCode !== 0) {
    throw new Error(`git clone ${url} (${branch}) failed (exit ${String(result.exitCode)}): ${result.output.slice(-1_000).trim()}`);
  }
}

/** The paths (from the repo's root) that differ between commits `from` and `to`. */
export async function changedFiles(repoDir: string, from: string, to: string): Promise<string[]> {
  const out = await git(repoDir, ['diff', '--name-only', '--no-renames', from, to, '--']);
  return out.split('\n').filter((line) => line.trim() !== '');
}

/** The SHA of HEAD. */
export async function headSha(repoDir: string): Promise<string> {
  return (await git(repoDir, ['rev-parse', 'HEAD'])).trim();
}

/** Stages everything and commits it; returns the new SHA, or undefined when there was nothing to commit. */
export async function commitAll(repoDir: string, message: string): Promise<string | undefined> {
  await git(repoDir, ['add', '-A']);
  const staged = await git(repoDir, ['diff', '--cached', '--name-only']);
  if (staged.trim() === '') return undefined;
  await git(repoDir, ['commit', '-q', '-m', message]);
  return headSha(repoDir);
}

/** The staged and unstaged changes against HEAD, untracked files included, as one patch. */
export async function diffAgainstHead(repoDir: string): Promise<string> {
  await git(repoDir, ['add', '-A']);
  const diff = await git(repoDir, ['diff', '--cached', '--no-color', '--no-ext-diff']);
  await git(repoDir, ['reset', '-q']);
  return diff;
}

/** Puts `branch` on `sha`, checks it out and throws away every uncommitted change (ignored files stay). */
export async function resetBranch(repoDir: string, branch: string, sha: string): Promise<void> {
  await git(repoDir, ['checkout', '-q', '-f', '-B', branch, sha]);
  await git(repoDir, ['reset', '-q', '--hard', sha]);
  await git(repoDir, ['clean', '-q', '-f', '-d']);
}

/** Throws away every uncommitted change on the current branch. */
export async function discardChanges(repoDir: string): Promise<void> {
  await git(repoDir, ['reset', '-q', '--hard', 'HEAD']);
  await git(repoDir, ['clean', '-q', '-f', '-d']);
}
