// What earlier runs learned about the targets' files that the Scout should not learn again the hard way (Run 2: 6 files
// gave up in seconds because no test reaches them, and 3 were refused because an issue's line has no mutants):
//
//   - files no test reaches: a file job that gave up because Stryker found no test for the file ("Vitest failed to find
//     test files related to mutated files"), and the survey history's `no_tests` entries;
//   - lines no mutant reaches: the empty ranges of a start-fix decision that refused a file with "nothing to prove"
//     (no mutants on the line, even in its enclosing function, or outside every function).
//
// Read from the runs/ folders (each run's plan.json, events.jsonl and files/<fileId>/startfix-mutants-1.json) and the
// survey history. Nothing here writes; a folder or line it cannot read says nothing.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { EVENTS_FILE, readEvents } from '../log.ts';
import type { LineRange } from '../tools/source.ts';
import { NO_TESTS_OUTPUT } from '../tools/stryker.ts';

/** A file an earlier run found no test reaches. */
export interface NoTestsRecord {
  readonly repo: string;
  /** Relative to the package folder. */
  readonly file: string;
  /** The run folder's name, like `2026-12-20-2245`. */
  readonly run: string;
  /** Why, in a few words. */
  readonly detail: string;
}

/** Lines of a file an earlier run found no mutant reaches. */
export interface NoMutantsRecord {
  readonly repo: string;
  readonly file: string;
  readonly range: LineRange;
  readonly run: string;
  readonly detail: string;
}

export interface RunRecords {
  readonly noTests: readonly NoTestsRecord[];
  readonly noMutants: readonly NoMutantsRecord[];
}

export const NO_RECORDS: RunRecords = { noTests: [], noMutants: [] };

export interface ReadRunRecordsOptions {
  /** The runs/ folder. */
  readonly runsRoot: string;
  /** state/survey-history.jsonl, when there is one. */
  readonly historyPath?: string;
  /** Tonight's own run folder: not an earlier run. */
  readonly exclude?: string;
}

interface PlanEntry {
  readonly fileId: string;
  readonly repo: string;
  readonly file: string;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function planEntries(runDir: string): PlanEntry[] {
  const files = record(readJson(join(runDir, 'plan.json'))).files;
  if (!Array.isArray(files)) return [];
  return files.flatMap((item: unknown) => {
    const { fileId, repo, file } = record(item);
    return typeof fileId === 'string' && typeof repo === 'string' && typeof file === 'string' ? [{ fileId, repo, file }] : [];
  });
}

function isRange(value: unknown): value is LineRange {
  const { startLine, endLine } = record(value);
  return typeof startLine === 'number' && typeof endLine === 'number' && startLine <= endLine;
}

/** `no mutants, outside every function` from `refused x: nothing to prove on line 53 (no mutants, outside every function)`. */
function refusalWords(message: unknown): string {
  const text = typeof message === 'string' ? message : '';
  return /\(([^()]*)\)\s*$/.exec(text)?.[1] ?? 'no mutants';
}

function oneRun(runDir: string): RunRecords {
  const run = basename(runDir);
  const plan = planEntries(runDir);
  if (plan.length === 0) return NO_RECORDS;
  const noTests: NoTestsRecord[] = [];
  const noMutants: NoMutantsRecord[] = [];
  for (const event of readEvents(join(runDir, EVENTS_FILE))) {
    if (event.type !== 'file.finished' || event.data?.status !== 'gave_up') continue;
    const words = NO_TESTS_OUTPUT.exec(event.message ?? '')?.[0];
    const entry = plan.find((item) => item.fileId === event.data?.fileId);
    if (words === undefined || entry === undefined) continue;
    noTests.push({ repo: entry.repo, file: entry.file, run, detail: `Stryker: \u201c${words}\u201d` });
  }
  for (const entry of plan) {
    const decision = record(readJson(join(runDir, 'files', entry.fileId, 'startfix-mutants-1.json')));
    if (decision.reason !== 'nothing_to_prove' || !Array.isArray(decision.emptyRanges)) continue;
    const detail = refusalWords(decision.message);
    for (const range of decision.emptyRanges.filter(isRange)) noMutants.push({ repo: entry.repo, file: entry.file, range: { startLine: range.startLine, endLine: range.endLine }, run, detail });
  }
  return { noTests, noMutants };
}

function historyNoTests(path: string): NoTestsRecord[] {
  if (!existsSync(path)) return [];
  const found: NoTestsRecord[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    let entry: Record<string, unknown>;
    try {
      entry = record(JSON.parse(line));
    } catch {
      continue;
    }
    const { event, repo, file, run, detail } = entry;
    if (event !== 'no_tests' || typeof repo !== 'string' || typeof file !== 'string') continue;
    found.push({ repo, file, run: typeof run === 'string' ? run : '?', detail: typeof detail === 'string' ? `the survey: ${detail}` : 'the survey found no test that reaches it' });
  }
  return found;
}

/** What every earlier run's records say; the newest record of each file (or line range) wins. */
export function readRunRecords(options: ReadRunRecordsOptions): RunRecords {
  const noTests = new Map<string, NoTestsRecord>();
  const noMutants = new Map<string, NoMutantsRecord>();
  const exclude = options.exclude === undefined ? undefined : resolve(options.exclude);
  const runs = existsSync(options.runsRoot) ? readdirSync(options.runsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) : [];
  // Oldest first, so a newer run's record replaces an older one (folder names start with the date).
  const history = options.historyPath === undefined ? [] : historyNoTests(options.historyPath);
  for (const item of [...history].sort((a, b) => a.run.localeCompare(b.run))) noTests.set(`${item.repo}\n${item.file}`, item);
  for (const name of runs.sort((a, b) => a.localeCompare(b))) {
    const dir = join(options.runsRoot, name);
    if (exclude !== undefined && resolve(dir) === exclude) continue;
    const found = oneRun(dir);
    for (const item of found.noTests) noTests.set(`${item.repo}\n${item.file}`, item);
    for (const item of found.noMutants) noMutants.set(`${item.repo}\n${item.file}\n${String(item.range.startLine)}-${String(item.range.endLine)}`, item);
  }
  return { noTests: [...noTests.values()], noMutants: [...noMutants.values()] };
}
