// The diff guard (enforced in code, not in prompts): after each Writer run, the work folder's changes must stay
// inside what the task allows.
//
// - Task A ("strengthen tests"): only test files, inside the package, none deleted; at most
//   `max_test_lines_per_file` test lines changed for the file's job.
// - Task B ("fix the issues"): only the job's own file, inside `allowed_paths`, modified (not added or deleted);
//   at most `max_lines_changed_per_fix` source lines changed.
// - Both: no binary files, and no new `Stryker disable` comment anywhere (decision 2).
//
// "Lines changed" counts added plus deleted lines, so a rewritten line counts twice. Paths in `allowed_paths` and
// the target file are relative to the package folder; git reports paths relative to the repo root.
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { minimalEnv, runProcess } from '../tools/process.ts';

export type Task = 'A' | 'B';

export interface FileChange {
  /** Relative to the repo root, with "/" separators. */
  readonly path: string;
  readonly status: 'added' | 'modified' | 'deleted';
  readonly binary: boolean;
  readonly addedLines: readonly string[];
  readonly deletedLineCount: number;
  /** The deleted lines themselves (a rewritten line is deleted and added), when the change came from a diff. */
  readonly deletedLines?: readonly string[];
}

export interface DiffRules {
  readonly task: Task;
  /** `package_path` from graveyard.yml; '.' for a single-package repo. */
  readonly packagePath: string;
  /** `allowed_paths`, relative to the package folder. */
  readonly allowedPaths: readonly string[];
  /** The job's file, relative to the package folder. */
  readonly targetFile: string;
  readonly maxLinesChangedPerFix: number;
  readonly maxTestLinesPerFile: number;
}

export type ViolationRule =
  | 'no_changes'
  | 'outside_package'
  | 'outside_allowed_paths'
  | 'not_a_test_file'
  | 'not_the_target_file'
  | 'deleted_file'
  | 'added_file'
  | 'binary_file'
  | 'line_cap'
  | 'stryker_disable';

export interface Violation {
  readonly rule: ViolationRule;
  readonly path?: string;
  readonly message: string;
}

export interface DiffVerdict {
  readonly ok: boolean;
  readonly violations: readonly Violation[];
  /** Added plus deleted lines over all changed files. */
  readonly linesChanged: number;
}

/** A Stryker disable comment in any form (`// Stryker disable next-line all`, `/* Stryker disable ... *\/`). */
const STRYKER_DISABLE = /Stryker\s+disable/i;
const TEST_DIR = /(^|\/)(__tests__|__snapshots__|tests?)\//;
const TEST_NAME = /\.(test|spec)\.[cm]?[jt]sx?(\.snap)?$/;

/** True for test files: `*.test.ts`, `*.spec.js`, ..., or anything under `test/`, `tests/` or `__tests__/`. */
export function isTestFile(path: string): boolean {
  return TEST_DIR.test(path) || TEST_NAME.test(path);
}

/** Normalises a folder like `./src/` or `src` to `src/`, and '.' or '' to ''. */
function folderPrefix(folder: string): string {
  // posix.normalize collapses repeated slashes, so at most one trailing slash is left to drop.
  const normalized = posix.normalize(folder.replaceAll('\\', '/')).replace(/^\.\/?/, '');
  const normal = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
  return normal === '' || normal === '.' ? '' : `${normal}/`;
}

function normalFile(file: string): string {
  return posix.normalize(file.replaceAll('\\', '/')).replace(/^\.\//, '');
}

function lineCount(change: FileChange): number {
  return change.addedLines.length + change.deletedLineCount;
}

/** Checks one task's changes against its rules. */
export function checkDiff(changes: readonly FileChange[], rules: DiffRules): DiffVerdict {
  const violations: Violation[] = [];
  const packagePrefix = folderPrefix(rules.packagePath);
  const allowed = rules.allowedPaths.map(folderPrefix);
  const target = normalFile(rules.targetFile);
  const linesChanged = changes.reduce((sum, change) => sum + lineCount(change), 0);

  if (changes.length === 0) {
    violations.push({ rule: 'no_changes', message: `task ${rules.task} changed nothing` });
  }

  for (const change of changes) {
    const path = change.path;
    if (!path.startsWith(packagePrefix)) {
      violations.push({ rule: 'outside_package', path, message: `${path} is outside the package (${rules.packagePath})` });
      continue;
    }
    const inPackage = path.slice(packagePrefix.length);
    if (change.binary) {
      violations.push({ rule: 'binary_file', path, message: `${path} is a binary file` });
    }
    if (change.status === 'deleted') {
      violations.push({ rule: 'deleted_file', path, message: `${path} was deleted` });
    }
    if (rules.task === 'A') {
      if (!isTestFile(inPackage)) {
        violations.push({ rule: 'not_a_test_file', path, message: `task A may change test files only, not ${path}` });
      }
    } else {
      if (inPackage !== target) {
        violations.push({ rule: 'not_the_target_file', path, message: `task B may change ${target} only, not ${path}` });
      } else if (change.status === 'added') {
        violations.push({ rule: 'added_file', path, message: `${path} did not exist before task B` });
      }
      if (!allowed.some((prefix) => inPackage.startsWith(prefix))) {
        violations.push({
          rule: 'outside_allowed_paths',
          path,
          message: `${path} is outside allowed_paths (${rules.allowedPaths.join(', ')})`,
        });
      }
    }
    const disabled = change.addedLines.find((line) => STRYKER_DISABLE.test(line));
    if (disabled !== undefined) {
      violations.push({
        rule: 'stryker_disable',
        path,
        message: `${path} adds a Stryker disable comment: ${disabled.trim()}`,
      });
    }
  }

  const cap = rules.task === 'A' ? rules.maxTestLinesPerFile : rules.maxLinesChangedPerFix;
  const capName = rules.task === 'A' ? 'max_test_lines_per_file' : 'max_lines_changed_per_fix';
  if (linesChanged > cap) {
    violations.push({
      rule: 'line_cap',
      message: `task ${rules.task} changed ${String(linesChanged)} lines; ${capName} is ${String(cap)}`,
    });
  }
  return { ok: violations.length === 0, violations, linesChanged };
}

const DIFF_HEADER = 'diff --git a/';

/** The path in a `diff --git a/P b/P` line; with renames off, both halves are the same path. */
function headerPath(line: string): string {
  const rest = line.slice(DIFF_HEADER.length);
  return rest.slice(0, (rest.length - ' b/'.length) / 2);
}

/** Reads `git diff --no-renames --unified=0` output into file changes. */
export function parseUnifiedDiff(text: string): FileChange[] {
  const changes: FileChange[] = [];
  let current: { path: string; status: FileChange['status']; binary: boolean; addedLines: string[]; deletedLineCount: number; deletedLines: string[] } | undefined;
  let inHunk = false;
  for (const line of text.split('\n')) {
    if (line.startsWith(DIFF_HEADER)) {
      if (current !== undefined) changes.push(current);
      current = { path: headerPath(line), status: 'modified', binary: false, addedLines: [], deletedLineCount: 0, deletedLines: [] };
      inHunk = false;
      continue;
    }
    if (current === undefined) continue;
    if (inHunk) {
      if (line.startsWith('+')) current.addedLines.push(line.slice(1));
      else if (line.startsWith('-')) {
        current.deletedLineCount += 1;
        current.deletedLines.push(line.slice(1));
      }
      else if (line.startsWith('@@')) inHunk = true;
      continue;
    }
    if (line.startsWith('new file mode')) current.status = 'added';
    else if (line.startsWith('deleted file mode')) current.status = 'deleted';
    else if (line.startsWith('Binary files') || line.startsWith('GIT binary patch')) current.binary = true;
    else if (line.startsWith('@@')) inHunk = true;
  }
  if (current !== undefined) changes.push(current);
  return changes;
}

async function git(repoDir: string, args: readonly string[]): Promise<string> {
  const result = await runProcess(['git', '-C', repoDir, ...args], {
    cwd: repoDir,
    timeoutMs: 60_000,
    env: minimalEnv(),
    maxOutputChars: 50_000_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed (exit ${String(result.exitCode)}): ${result.output.slice(-1_000)}`);
  }
  return result.stdout;
}

/** An untracked file as an added change: all its lines, or binary when it holds a NUL byte. */
function untrackedChange(repoDir: string, path: string): FileChange {
  const content = readFileSync(join(repoDir, path));
  if (content.includes(0)) {
    return { path, status: 'added', binary: true, addedLines: [], deletedLineCount: 0 };
  }
  const lines = content.toString('utf8').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return { path, status: 'added', binary: false, addedLines: lines, deletedLineCount: 0 };
}

/**
 * The work folder's changes since `base` (default HEAD, the last journaled commit): tracked changes from
 * `git diff`, plus untracked files git does not ignore.
 */
export async function collectChanges(repoDir: string, base = 'HEAD'): Promise<FileChange[]> {
  const diff = await git(repoDir, [
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-renames',
    '--no-color',
    '--no-ext-diff',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--unified=0',
    base,
    '--',
  ]);
  const untracked = (await git(repoDir, ['ls-files', '--others', '--exclude-standard', '-z']))
    .split('\0')
    .filter((path) => path !== '');
  return [...parseUnifiedDiff(diff), ...untracked.map((path) => untrackedChange(repoDir, path))];
}
