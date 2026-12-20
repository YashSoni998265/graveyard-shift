// The target's own formatter (`format_command` in its settings file), so every change reads like its team wrote it.
// The crew runs it on the files a Writer run changed, before the Prover's checks and the commit; the Prover runs it
// once more and fails the change when it still changes a file (what the project's own `--check` would report).
//
// The command is plain words (it runs without a shell, like test_command), run from the repo root, where projects
// keep their formatter's settings and ignore files; the changed files' paths, relative to the repo root, go after it.
// Like the tests, it never gets the crew's secrets.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FileChange } from '../guards/diff-guard.ts';
import { type ProcessResult, type RunProcessOptions, minimalEnv, runProcess, splitCommand } from './process.ts';

/** How long one run of the formatter may take: 5 minutes. */
export const FORMAT_TIMEOUT_MS = 5 * 60_000;

export interface FormatOptions {
  /** The repo root: the formatter runs here. */
  readonly workDir: string;
  /** `format_command`. */
  readonly command: string;
  /** The files to format, relative to the repo root. */
  readonly files: readonly string[];
  readonly timeoutMs?: number;
  /** Runs the formatter; runProcess by default (tests pass a fake). */
  readonly run?: (command: readonly string[], options: RunProcessOptions) => Promise<ProcessResult>;
}

export interface FormatRun {
  /** True when the formatter ran and ended with exit code 0 (or there was nothing to format). */
  readonly ok: boolean;
  /** The files it was given. */
  readonly files: readonly string[];
  /** The files whose contents it changed. */
  readonly changed: readonly string[];
  /** One line for the log; the end of the formatter's output when it failed. */
  readonly detail: string;
}

export interface FormatCheck {
  /** True when the formatter ran, ended well and changed nothing. */
  readonly formatted: boolean;
  /** The files it would change. */
  readonly unformatted: readonly string[];
  readonly detail: string;
}

/** The files of a change the formatter is given: every text file the change added or modified. */
export function formattableFiles(changes: readonly FileChange[]): string[] {
  return changes.filter((change) => change.status !== 'deleted' && !change.binary).map((change) => change.path);
}

/** A path as an argument: one that looks like an option (`-x`) or an exclusion (`!x`) gets `./` in front. */
export function pathArgument(path: string): string {
  return path.startsWith('-') || path.startsWith('!') ? `./${path}` : path;
}

function outputTail(text: string): string {
  const tail = text.trim().split('\n').slice(-12).join('\n');
  return tail === '' ? '(no output)' : tail;
}

function snapshot(workDir: string, files: readonly string[]): Map<string, string | undefined> {
  const contents = new Map<string, string | undefined>();
  for (const file of files) {
    const path = join(workDir, file);
    contents.set(file, existsSync(path) ? readFileSync(path, 'utf8') : undefined);
  }
  return contents;
}

function changedSince(workDir: string, before: ReadonlyMap<string, string | undefined>): string[] {
  const changed: string[] = [];
  for (const [file, content] of before) {
    const path = join(workDir, file);
    const now = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    if (now !== content) changed.push(file);
  }
  return changed;
}

/** Runs the formatter on the files, in place. Never throws for a formatter that fails or cannot start: `ok` says. */
export async function formatFiles(options: FormatOptions): Promise<FormatRun> {
  const files = [...options.files];
  if (files.length === 0) return { ok: true, files, changed: [], detail: 'no changed files to format' };
  const words = splitCommand(options.command);
  const before = snapshot(options.workDir, files);
  const run = options.run ?? runProcess;
  let result: ProcessResult;
  try {
    result = await run([...words, ...files.map(pathArgument)], {
      cwd: options.workDir,
      timeoutMs: options.timeoutMs ?? FORMAT_TIMEOUT_MS,
      env: minimalEnv(process.env),
    });
  } catch (error) {
    return { ok: false, files, changed: [], detail: `${options.command} could not start: ${error instanceof Error ? error.message : String(error)}` };
  }
  const changed = changedSince(options.workDir, before);
  const ok = result.exitCode === 0 && !result.timedOut;
  if (!ok) {
    const why = result.timedOut ? 'timed out' : `exit ${String(result.exitCode)}`;
    return { ok, files, changed, detail: `${options.command} failed (${why}):\n${outputTail(result.output)}` };
  }
  const what = changed.length === 0 ? 'already formatted' : `formatted ${changed.join(', ')}`;
  return { ok, files, changed, detail: `${options.command}: ${String(files.length)} file(s), ${what}` };
}

/**
 * Whether the files are formatted the project's way: the formatter runs once more, and a file it changes was not.
 * What it changed is put back, so the check itself edits nothing.
 */
export async function checkFormatted(options: FormatOptions): Promise<FormatCheck> {
  const before = snapshot(options.workDir, options.files);
  const run = await formatFiles(options);
  for (const file of run.changed) {
    const content = before.get(file);
    if (content !== undefined) writeFileSync(join(options.workDir, file), content);
  }
  if (!run.ok) return { formatted: false, unformatted: run.changed, detail: run.detail };
  if (run.changed.length > 0) {
    return {
      formatted: false,
      unformatted: run.changed,
      detail: `not formatted the project's way: ${run.changed.join(', ')} (\`${options.command}\` changes them)`,
    };
  }
  return { formatted: true, unformatted: [], detail: run.files.length === 0 ? 'no changed files to check' : `${String(run.files.length)} file(s) formatted (\`${options.command}\` changes nothing)` };
}
