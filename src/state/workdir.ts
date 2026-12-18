// The work folder: where the Writer edits and the tests and Stryker run. It lives outside $TMPDIR (docs/design.md,
// "How it must use Omega" 6), because the system may empty that folder while a night runs; by default it is
// ~/.graveyard/work/<name>. A new night copies the code in fresh; a resumed one resets each file's branch to the
// file's last journaled commit, never to the base (decision 20), so only committed, proven work survives a crash.
import { cpSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { cloneRepo, commitAll, git, headSha } from '../tools/git.ts';

/** `~/.graveyard/work`. */
export function defaultWorkRoot(home: string = homedir()): string {
  return join(home, '.graveyard', 'work');
}

/** The branch each file's work goes on (the Gatekeeper pushes it in step 9). */
export function fileBranch(fileId: string): string {
  return `graveyard/${fileId}`;
}

export const BASE_BRANCH = 'graveyard-base';

/** What git ignores in a work folder: installs, Stryker's own folders and test reports, never the Writer's work. */
export const WORK_EXCLUDES = 'node_modules\nreports/\n.stryker-tmp/\n.graveyard-stryker/\ntest-results/\n';

/** The real path of `path`, or of its nearest existing ancestor with the rest appended. */
function realish(path: string): string {
  const missing: string[] = [];
  let current = resolve(path);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    missing.unshift(current.slice(parent.length).replace(/^[/\\]/, ''));
    current = parent;
  }
  return join(realpathSync(current), ...missing);
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The temp folders a work folder must stay out of: the system's and $TMPDIR. */
export function tempRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [tmpdir(), env.TMPDIR].filter((root): root is string => root !== undefined && root !== '');
  return [...new Set(roots.map(realish))];
}

/** Throws when `workDir` is inside a temp folder. Returns its absolute path. */
export function assertOutsideTemp(workDir: string, roots: readonly string[] = tempRoots()): string {
  const real = realish(workDir);
  const inside = roots.find((root) => isInside(real, realish(root)));
  if (inside !== undefined) {
    throw new Error(`the work folder ${workDir} is inside the temp folder ${inside}; work folders live outside $TMPDIR`);
  }
  return resolve(workDir);
}

const NOT_COPIED = /[/\\](node_modules|reports|\.stryker-tmp|\.git)$/;

export interface PrepareOptions {
  /** The code to copy in (practice/). */
  readonly sourceDir: string;
  readonly workDir: string;
  /** The temp folders to stay out of; tests pass their own. */
  readonly tempRoots?: readonly string[];
}

export interface CloneOptions {
  /** What to clone: `https://github.com/OWNER/NAME.git`, or a local path in tests. */
  readonly url: string;
  /** The target's main branch (base_branch). */
  readonly branch: string;
  readonly workDir: string;
  readonly tempRoots?: readonly string[];
}

/** `https://github.com/OWNER/NAME.git` for `github.com/OWNER/NAME`. */
export function cloneUrl(repo: string): string {
  return `https://${repo}.git`;
}

/**
 * A fresh clone of the target's main branch at `workDir`, with its head on the local branch `graveyard-base` too.
 * Whatever was there before is removed. Returns the base commit's SHA.
 */
export async function cloneWorkFolder(options: CloneOptions): Promise<string> {
  const workDir = assertOutsideTemp(options.workDir, options.tempRoots);
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(dirname(workDir), { recursive: true });
  await cloneRepo(options.url, workDir, options.branch, dirname(workDir));
  writeFileSync(join(workDir, '.git', 'info', 'exclude'), WORK_EXCLUDES);
  await git(workDir, ['branch', '-f', BASE_BRANCH, 'HEAD']);
  return headSha(workDir);
}

/**
 * A fresh copy of `sourceDir` at `workDir` as a git repo with one commit on `graveyard-base`. `node_modules` is linked,
 * not copied. Returns the base commit's SHA.
 */
export async function prepareWorkFolder(options: PrepareOptions): Promise<string> {
  const workDir = assertOutsideTemp(options.workDir, options.tempRoots);
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(dirname(workDir), { recursive: true });
  cpSync(options.sourceDir, workDir, { recursive: true, filter: (source) => !NOT_COPIED.test(source) });
  const modules = join(options.sourceDir, 'node_modules');
  if (existsSync(modules)) symlinkSync(resolve(modules), join(workDir, 'node_modules'), 'dir');
  await git(workDir, ['init', '-q', '-b', BASE_BRANCH]);
  writeFileSync(join(workDir, '.git', 'info', 'exclude'), WORK_EXCLUDES);
  const sha = await commitAll(workDir, 'Graveyard Shift: base');
  if (sha === undefined) throw new Error(`${options.sourceDir} has no files to copy`);
  return sha;
}
