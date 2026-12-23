// The survey history (state/survey-history.jsonl): every part of the mutation survey any run measured, so the survey
// carries on across runs instead of starting again at the top of the ranked list. A part is a line range of one file,
// keyed by the file's own content: its git blob hash at the commit it was measured at (the commit is kept too). A
// commit that does not change the file (a CI pull request, a morning merge of another file's fix) keeps its parts; a
// change to the file measures it again. The tests may have changed since a part was measured, so survey.md shows the
// whole test-strength map so far with the run (and commit) that measured each file.
//
// One JSON entry per line, appended synchronously, each keyed by repo, file, line range and blob:
//   - `started` before Stryker runs on a part; a `started` with nothing after it is a part a crash cut off;
//   - `done` with the part's counts and its functions with surviving mutants;
//   - `interrupted` when the run stopped the part on purpose (`gate`: paused to read a pull request's gate; `end`: the
//     run's time ran out), so the run that redoes it can say why; `hitLimit` when the part ran into its own time limit
//     (it is not started again in the same run);
//   - `no_tests` for a whole file no test reaches with the target's test command (not tried again in the same run,
//     whatever the commit, nor at that commit later; it is keyed by the commit, not the blob, because a new test
//     elsewhere can reach the file without changing it);
//   - `failed` for any other Stryker failure, with the last lines of its output (tried again by a later run).
//
// Entries written before parts were keyed by content have no `blob` and match nothing until `rekey` adds it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type LineRange, mergeRanges } from '../tools/source.ts';

export const SURVEY_HISTORY_FILE = 'survey-history.jsonl';

/** A function with surviving mutants in one part (or merged over a file's parts). */
export interface FunctionSurvivors {
  readonly functionName: string;
  readonly notCaught: number;
  readonly lines: readonly number[];
  /** One surviving mutant, as a one-line edit. */
  readonly example: string;
}

export type InterruptReason = 'gate' | 'end';

interface EntryKey {
  readonly repo: string;
  /** Relative to the package folder. */
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  /** The commit of the target the part was measured at. */
  readonly commit: string;
  /**
   * The git blob hash of the file as measured (`git rev-parse <commit>:<path>` for a clean work folder): what a part is
   * keyed by. Absent only on entries from before parts were keyed by content.
   */
  readonly blob?: string;
}

interface EntryBase extends EntryKey {
  /** ISO-8601. */
  readonly at: string;
  /** The run folder's name under runs/, like `2026-12-19-2300`. */
  readonly run: string;
  /** How many lines the file had at `commit`. */
  readonly fileLines: number;
}

export type SurveyEntry =
  | (EntryBase & { readonly event: 'started' })
  | (EntryBase & {
      readonly event: 'done';
      readonly total: number;
      readonly caught: number;
      readonly notCaught: number;
      readonly invalid: number;
      readonly durationMs: number;
      readonly functions: readonly FunctionSurvivors[];
    })
  | (EntryBase & { readonly event: 'interrupted'; readonly why: InterruptReason; readonly tested?: string; readonly hitLimit?: boolean })
  | (EntryBase & { readonly event: 'no_tests'; readonly detail: string })
  | (EntryBase & { readonly event: 'failed'; readonly reason: string; readonly outputTail: string });

export type DonePart = Extract<SurveyEntry, { event: 'done' }>;

/** Why a part that is measured again did not finish before. */
export type RedoReason = 'crash' | InterruptReason;

function overlaps(a: LineRange, b: LineRange): boolean {
  return a.startLine <= b.endLine && b.startLine <= a.endLine;
}

function sameFile(entry: EntryKey, repo: string, file: string): boolean {
  return entry.repo === repo && entry.file === file;
}

function sameRange(a: EntryKey, b: EntryKey): boolean {
  return a.startLine === b.startLine && a.endLine === b.endLine && a.blob !== undefined && a.blob === b.blob;
}


export class SurveyHistory {
  readonly path: string;
  private entries: SurveyEntry[];

  constructor(path: string) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    this.entries = SurveyHistory.read(path);
  }

  private static read(path: string): SurveyEntry[] {
    if (!existsSync(path)) return [];
    const entries: SurveyEntry[] = [];
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      try {
        entries.push(JSON.parse(line) as SurveyEntry);
      } catch {
        // A line cut off by a crash: that part did not finish.
      }
    }
    return entries;
  }

  all(): readonly SurveyEntry[] {
    return this.entries;
  }

  add(entry: SurveyEntry): void {
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
    this.entries.push(entry);
  }

  /** The parts of a file measured with its content at `blob` (at any commit), oldest first. */
  doneParts(repo: string, file: string, blob: string): DonePart[] {
    return this.entries.filter((entry): entry is DonePart => entry.event === 'done' && sameFile(entry, repo, file) && entry.blob === blob);
  }

  /** The lines of a file measured with its content at `blob`, merged. */
  doneRanges(repo: string, file: string, blob: string): LineRange[] {
    const parts = this.doneParts(repo, file, blob);
    return parts.length === 0 ? [] : mergeRanges(parts.map((part) => ({ startLine: part.startLine, endLine: part.endLine })));
  }

  /**
   * The `no_tests` entry of a file at `commit`, if any run found that no test reaches it; with `run`, also one that run
   * found at any commit. In a gate wait the work folder stands on another pull request's commit, so a lookup by commit
   * alone measured the same file again and again in one night (Run 3: 133 times for 21 files; Run 4: 42 times).
   */
  noTests(repo: string, file: string, commit: string, run?: string): Extract<SurveyEntry, { event: 'no_tests' }> | undefined {
    return this.entries.findLast(
      (entry): entry is Extract<SurveyEntry, { event: 'no_tests' }> =>
        entry.event === 'no_tests' && sameFile(entry, repo, file) && (entry.commit === commit || (run !== undefined && entry.run === run)),
    );
  }

  /**
   * Why lines `range` of a file are measured again with its content at `blob`: the last unfinished attempt on lines that
   * overlap them (a crash, a pause for a gate, or the end of a run), with the run it happened in; undefined when none was
   * cut off.
   */
  redoReason(repo: string, file: string, blob: string, range: LineRange): { why: RedoReason; run: string } | undefined {
    const attempts = this.entries.filter((entry) => sameFile(entry, repo, file) && entry.blob === blob && overlaps(entry, range));
    const startIndex = attempts.findLastIndex((entry) => entry.event === 'started');
    const lastStart = attempts[startIndex];
    if (lastStart === undefined) return undefined;
    // What followed that start, in the order it was written (two entries can share a timestamp).
    const after = attempts.slice(startIndex + 1);
    // A part that ended with "no tests reach it" was not interrupted: its no_tests entry covers the whole file, so its
    // range is not the part's (Run 3's log said "a crash cut it off" 41 times, and nothing crashed).
    if (after.some((entry) => entry.event === 'no_tests')) return undefined;
    const ended = after.findLast((entry) => sameRange(entry, lastStart));
    if (ended === undefined) return { why: 'crash', run: lastStart.run };
    if (ended.event === 'interrupted') return { why: ended.why, run: ended.run };
    return undefined;
  }

  /**
   * How long a line of this repo's code took to survey, from the parts measured so far (milliseconds per line, the
   * Stryker set-up included); undefined before any part of the repo finished.
   */
  msPerLine(repo: string): number | undefined {
    let lines = 0;
    let ms = 0;
    for (const entry of this.entries) {
      if (entry.event !== 'done' || entry.repo !== repo || entry.durationMs <= 0) continue;
      lines += entry.endLine - entry.startLine + 1;
      ms += entry.durationMs;
    }
    return lines === 0 ? undefined : ms / lines;
  }

  /**
   * Keys the entries that have no blob yet by their file's content: `blobOf` gives the file's blob hash at the entry's
   * commit (undefined when it cannot be found: that entry is left as it was). Rewrites the file whole, through a
   * temporary file, so a crash leaves the old history or the new one. Returns how many entries it keyed.
   */
  rekey(blobOf: (entry: { readonly repo: string; readonly file: string; readonly commit: string }) => string | undefined): number {
    let keyed = 0;
    const entries = this.entries.map((entry) => {
      if (entry.blob !== undefined) return entry;
      const blob = blobOf(entry);
      if (blob === undefined) return entry;
      keyed += 1;
      return { ...entry, blob };
    });
    if (keyed === 0) return 0;
    const temporary = `${this.path}.rekey`;
    writeFileSync(temporary, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
    renameSync(temporary, this.path);
    this.entries = entries;
    return keyed;
  }
}

/** A file of a run's survey.json from before the survey history: one whole file per entry. */
interface OldSurveyFile {
  readonly repo?: unknown;
  readonly file?: unknown;
  readonly status?: unknown;
  readonly commit?: unknown;
  readonly total?: unknown;
  readonly caught?: unknown;
  readonly notCaught?: unknown;
  readonly invalid?: unknown;
  readonly durationMs?: unknown;
  readonly weakest?: unknown;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** A file's line count and git blob hash at a commit. */
export interface FileAtCommit {
  readonly lines: number;
  readonly blob: string;
}

/**
 * Adds the files an earlier run surveyed whole (its survey.json, before the history existed) as one part each, keyed by
 * the file's blob at the commit it was measured at, so no later run measures them again until they change. Files it cut
 * off or that failed are not added: they are measured again. `fileAt` gives a file's line count and blob at a commit.
 * Returns how many files it added.
 */
export function importRunSurvey(history: SurveyHistory, surveyJson: unknown, run: string, fileAt: (repo: string, file: string, commit: string) => FileAtCommit): number {
  const files = (surveyJson as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) throw new TypeError('not a survey.json: it has no files list');
  let added = 0;
  for (const raw of files as OldSurveyFile[]) {
    if (raw.status !== 'done' || typeof raw.repo !== 'string' || typeof raw.file !== 'string' || typeof raw.commit !== 'string') continue;
    const { repo, file, commit } = raw;
    const { lines, blob } = fileAt(repo, file, commit);
    if (history.doneRanges(repo, file, blob).some((range) => range.startLine <= 1 && range.endLine >= lines)) continue;
    history.add({
      event: 'done',
      repo,
      file,
      startLine: 1,
      endLine: lines,
      commit,
      blob,
      run,
      fileLines: lines,
      at: new Date().toISOString(),
      total: count(raw.total),
      caught: count(raw.caught),
      notCaught: count(raw.notCaught),
      invalid: count(raw.invalid),
      durationMs: count(raw.durationMs),
      functions: Array.isArray(raw.weakest) ? (raw.weakest as FunctionSurvivors[]) : [],
    });
    added += 1;
  }
  return added;
}

/** Merges the functions of several parts: counts added, lines joined, the first example kept. */
export function mergeFunctions(parts: readonly { readonly functions: readonly FunctionSurvivors[] }[]): FunctionSurvivors[] {
  const byName = new Map<string, { notCaught: number; lines: Set<number>; example: string }>();
  for (const part of parts) {
    for (const fn of part.functions) {
      const known = byName.get(fn.functionName);
      if (known === undefined) byName.set(fn.functionName, { notCaught: fn.notCaught, lines: new Set(fn.lines), example: fn.example });
      else {
        known.notCaught += fn.notCaught;
        for (const line of fn.lines) known.lines.add(line);
      }
    }
  }
  return [...byName]
    .map(([functionName, value]) => ({ functionName, notCaught: value.notCaught, lines: [...value.lines].sort((a, b) => a - b), example: value.example }))
    .sort((a, b) => b.notCaught - a.notCaught || a.functionName.localeCompare(b.functionName));
}
