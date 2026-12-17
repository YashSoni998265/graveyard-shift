// The file journal (decision 3): progress inside one mapStep item, which Omega cannot checkpoint. Omega's checkpoint
// skips the files that finished, but the file in flight starts its tool step over; the journal lets it skip the
// stages it had finished (Break #1, a proven task A with its commit, ...) instead of paying for them again.
//
// One JSONL file per journal, one entry per line, appended synchronously: `started`, then `finished` with the
// stage's small result (paths, counts, a commit SHA). The night's workflow steps use a journal of their own, and
// every journal reports to one RedoCounter: a stage that starts again after it had finished is a finished step
// redone, which a resume must never do.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JsonObject } from '../log.ts';

export interface JournalEntry {
  /** ISO-8601. */
  readonly at: string;
  readonly stage: string;
  readonly event: 'started' | 'finished';
  readonly data?: JsonObject;
}

/** Counts the finished stages a process started again; `finished steps redone: N` in night.log. */
export class RedoCounter {
  private readonly redone: string[] = [];

  add(what: string): void {
    this.redone.push(what);
  }

  get count(): number {
    return this.redone.length;
  }

  get stages(): readonly string[] {
    return this.redone;
  }
}

export interface StageJournalOptions {
  readonly now?: () => Date;
  readonly redo?: RedoCounter;
  /** Names the journal in the redo counter, like `practice-src-pricing`. */
  readonly scope?: string;
}

/** What `begin` found about a stage. */
export interface StageStart {
  /** It had started before and never finished: a crash cut it off, and it is being redone. */
  readonly interrupted: boolean;
  /** It had finished before: a finished stage redone. */
  readonly redone: boolean;
}

function readEntries(path: string): JournalEntry[] {
  if (!existsSync(path)) return [];
  const entries: JournalEntry[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    try {
      entries.push(JSON.parse(line) as JournalEntry);
    } catch {
      // A line cut off by a crash: that stage did not finish.
    }
  }
  return entries;
}

export class StageJournal {
  readonly path: string;
  readonly scope: string;
  private readonly now: () => Date;
  private readonly redo: RedoCounter | undefined;
  private entries: JournalEntry[];

  constructor(path: string, options: StageJournalOptions = {}) {
    this.path = path;
    this.scope = options.scope ?? 'journal';
    this.now = options.now ?? (() => new Date());
    this.redo = options.redo;
    mkdirSync(dirname(path), { recursive: true });
    this.entries = readEntries(path);
  }

  /** The data a finished stage recorded; undefined when it has not finished. */
  finished(stage: string): JsonObject | undefined {
    const entry = this.entries.findLast((item) => item.stage === stage && item.event === 'finished');
    return entry === undefined ? undefined : (entry.data ?? {});
  }

  isFinished(stage: string): boolean {
    return this.finished(stage) !== undefined;
  }

  /** The stages that finished, in order. */
  finishedStages(): string[] {
    return [...new Set(this.entries.filter((entry) => entry.event === 'finished').map((entry) => entry.stage))];
  }

  /** The newest `commit` any finished stage recorded: where a resume resets the work folder to. */
  lastCommit(): string | undefined {
    for (const entry of this.entries.toReversed()) {
      const commit = entry.event === 'finished' ? entry.data?.commit : undefined;
      if (typeof commit === 'string') return commit;
    }
    return undefined;
  }

  /** Records that a stage starts. */
  begin(stage: string): StageStart {
    const redone = this.isFinished(stage);
    const interrupted = !redone && this.entries.some((entry) => entry.stage === stage && entry.event === 'started');
    if (redone) this.redo?.add(`${this.scope}:${stage}`);
    this.append({ at: this.now().toISOString(), stage, event: 'started' });
    return { interrupted, redone };
  }

  /** Records that a stage finished, with its small result. */
  finish(stage: string, data: JsonObject = {}): void {
    this.append({ at: this.now().toISOString(), stage, event: 'finished', data });
  }

  private append(entry: JournalEntry): void {
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
    this.entries.push(entry);
  }
}

/** Where one night's journals live: `<stateDir>/nights/<threadId>`. */
export function journalDir(stateDir: string, threadId: string): string {
  return join(stateDir, 'nights', threadId);
}

/** The journal of the night's workflow steps. */
export function openStepJournal(dir: string, options: StageJournalOptions = {}): StageJournal {
  return new StageJournal(join(dir, 'steps.jsonl'), { ...options, scope: 'night' });
}

/** The journal of one file's stages. */
export function openFileJournal(dir: string, fileId: string, options: StageJournalOptions = {}): StageJournal {
  return new StageJournal(join(dir, 'files', `${fileId}.jsonl`), { ...options, scope: fileId });
}
