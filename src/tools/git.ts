// The few git commands the night runs in its work folder: commits with the crew's own identity, the current SHA,
// and resets. Every command runs without a shell, with the minimal environment (no secrets).
// Real nights clone their target here. Pushes, branches on GitHub and pull requests come with the Gatekeeper
// (docs/plan.md §5 step 9).
import { minimalEnv, runProcess } from './process.ts';

/** The crew's commit identity; commits are never signed. */
const IDENTITY = ['-c', 'user.name=Graveyard Shift', '-c', 'user.email=crew@graveyard.invalid', '-c', 'commit.gpgsign=false'];

/** Runs `git -C <repoDir> <args>` and returns its stdout; throws with the output's tail on a non-zero exit. */
export async function git(repoDir: string, args: readonly string[]): Promise<string> {
  const result = await runProcess(['git', '-C', repoDir, ...IDENTITY, ...args], {
    cwd: repoDir,
    timeoutMs: 120_000,
    env: minimalEnv(),
    maxOutputChars: 5_000_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed (exit ${String(result.exitCode)}): ${result.output.slice(-1_000).trim()}`);
  }
  return result.stdout;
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
