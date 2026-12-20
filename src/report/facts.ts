// The morning report's facts (docs/morning-report.md): every number the report shows, computed in code from the run's
// own records: events.jsonl first, plus the files its events point to (the Breaker's mutants for a mutant's one-line
// description, survey.json for the test-strength map). The Reporter agent only writes words around these facts, and
// every number in its words must be one of them (src/roles/reporter.ts).
//
// A run folder can be from before the report existed (Run 1): old events are read as they were written, and where a
// newer field is missing the older one is used (a file that gave up while its mutants went to the approval inbox is
// "waiting for you", whatever its old status said).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { EVENTS_FILE, type JsonObject, type NightEvent, readEvents } from '../log.ts';
import type { MutantDecision } from '../state/approvals.ts';
import { type Mutant, describeMutant } from '../tools/stryker.ts';
import { nightTimes } from './night-time.ts';

export type RunKind = 'night' | 'test_run' | 'practice' | 'dry_run';

/** One planted-bug count: how many of `total` mutants the tests caught. */
export interface BreakCount {
  readonly caught: number;
  readonly total: number;
}

/** A mutant a person must decide on, or decided on. */
export interface MutantNote {
  readonly key: string;
  /** `src/a.ts:12:5 fn Mutator: a → b`, or the key alone when the run's files no longer have the mutant. */
  readonly description: string;
  /** The Prover agent's reason for this mutant, when its records give one. */
  readonly proverWhy?: string;
  /** Why the records hold no reason from the Prover agent, when they hold none. */
  readonly noReason?: string;
  /** Where the request stands in the approval inbox now (read when the report is written). */
  readonly decision?: Pick<MutantDecision, 'status' | 'reviewer' | 'reason' | 'decidedAt'>;
}

export interface GateFact {
  readonly state: string;
  readonly gate: string;
  readonly sha: string;
  readonly issues: number;
  readonly at: string;
}

export interface HandbackFact {
  readonly task: string;
  readonly count: number;
  /** The reason of the first hand-back. */
  readonly reason: string;
}

export interface FileFact {
  readonly fileId: string;
  readonly file: string;
  readonly repo: string;
  readonly issueKeys: readonly string[];
  /** Issues the fix changed nothing for (`file.issue_not_fixed`). */
  readonly notFixed: number;
  /** pr_ready, gate_pending, fixed, refused, awaiting_approval, gave_up, stopped, or unfinished. */
  readonly status: string;
  readonly reason?: string;
  readonly prNumber?: number;
  readonly prUrl?: string;
  /** When its file job finished (ISO-8601). */
  readonly finishedAt?: string;
  readonly minutes: number;
  readonly before?: BreakCount;
  readonly afterTests?: BreakCount;
  readonly afterFix?: BreakCount;
  /** The last verdict of each task: checks passed of all run. */
  readonly checks: readonly { readonly task: string; readonly passed: number; readonly failed: number; readonly skipped: number }[];
  readonly commits: readonly { readonly task: string; readonly sha: string }[];
  readonly gate?: GateFact;
  readonly handbacks: readonly HandbackFact[];
  readonly writerRuns: number;
  readonly costUsd: number;
  /** Mutants filed in the approval inbox by this run. */
  readonly waiting: readonly MutantNote[];
  /** Mutants the start-fix gate counted as approved by a person in this run. */
  readonly approved: readonly MutantNote[];
}

export interface HourFact {
  /** Local `HH:00`. */
  readonly hour: string;
  readonly tirionRuns: number;
  readonly tirionMinutes: number;
  readonly issuesRead: number;
  readonly rulesRead: number;
  readonly gatesRead: number;
  readonly gatesPassed: number;
  /** Settled model calls by agent: scout, prover, reporter. */
  readonly agentCalls: Readonly<Record<string, number>>;
  readonly mutantsPlanted: number;
  readonly watchChecks: number;
  readonly idle: boolean;
}

/** One thing that went wrong; repeated ones are one line with the first and last time. */
export interface Problem {
  readonly text: string;
  readonly count: number;
  readonly first: string;
  readonly last: string;
}

export interface WeakSpot {
  readonly repo: string;
  readonly file: string;
  readonly functionName: string;
  readonly notCaught: number;
  /** The function's own mutation score when the run kept its mutants; otherwise absent. */
  readonly score?: number;
  readonly fileScore: number;
  readonly example: string;
}

export interface SurveyFact {
  readonly filesMeasured: number;
  readonly mutants: number;
  readonly caught: number;
  readonly score: number | null;
  readonly failed: number;
  readonly notSurveyed: number;
  readonly weakest: readonly WeakSpot[];
  /** The sneakiest planted bug: the one the best-tested file's tests still missed. */
  readonly bugOfTheNight?: { readonly example: string; readonly file: string; readonly fileScore: number };
}

export interface CostFact {
  readonly tirionUsd: number;
  /** Undefined when no Writer run reported savings. */
  readonly savingsUsd?: number;
  readonly writerRuns: number;
  readonly agentUsd: Readonly<Record<string, number>>;
  readonly agentCalls: Readonly<Record<string, number>>;
  readonly totalUsd: number;
}

export interface RunFacts {
  /** The run folder's name, like `2026-12-19-2129`. */
  readonly run: string;
  readonly kind: RunKind;
  readonly repos: readonly string[];
  readonly startedAt: string;
  readonly endedAt: string;
  readonly crewCommit?: string;
  readonly ranMs: number;
  readonly activeMs: number;
  readonly longestGapMs: number;
  readonly longestGapFrom?: string;
  readonly downMs: number;
  /** Bugs planted: every mutant every Stryker run of the run made. */
  readonly planted: number;
  /** SonarQube issues fixed in green pull requests. */
  readonly fixedIssues: number;
  /** Files the crew did not fix: refused, waiting for a person, gave up or stopped. */
  readonly refusedFiles: number;
  readonly files: readonly FileFact[];
  readonly problems: readonly Problem[];
  readonly hours: readonly HourFact[];
  readonly survey?: SurveyFact;
  readonly cost: CostFact;
  /** About how long "Needs you" takes a person. */
  readonly needsYouMinutes: number;
}

export interface FactsOptions {
  /** Where each mutant's request stands in the approval inbox, by key (`ApprovalInbox.decisions`). */
  readonly decisions?: ReadonlyMap<string, MutantDecision>;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** A person's minutes for each item of "Needs you". */
export const REVIEW_MINUTES = { pullRequest: 10, mutant: 2, file: 5 } as const;
const FIXED_STATUSES = new Set(['pr_ready', 'gate_pending', 'fixed']);
const AGENTS = ['scout', 'prover', 'reporter'] as const;

function str(data: JsonObject | undefined, key: string): string | undefined {
  const value = data?.[key];
  return typeof value === 'string' ? value : undefined;
}

function num(data: JsonObject | undefined, key: string): number | undefined {
  const value = data?.[key];
  return typeof value === 'number' ? value : undefined;
}

function strings(data: JsonObject | undefined, key: string): string[] {
  const value = data?.[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function objects(data: JsonObject | undefined, key: string): JsonObject[] {
  const value = data?.[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is JsonObject => typeof item === 'object' && item !== null && !Array.isArray(item));
}

/** Dollars from micro-dollars, kept to the cent's hundredth. */
function usd(micros: number): number {
  return Math.round(micros / 100) / 10_000;
}

/**
 * The kind of run, from its first line. Runs from before the first line said so: a `-dry-run` folder with no first line
 * was a dry run, and a real run with `only <file>` was a short test run.
 */
function runKind(started: NightEvent | undefined, run: string): RunKind {
  const message = started?.message ?? '';
  if (message.includes('practice')) return 'practice';
  if (message.includes('dry run') || (started === undefined && run.endsWith('-dry-run'))) return 'dry_run';
  return started?.data?.night === false || /; only \S/.test(message) ? 'test_run' : 'night';
}

// ---- the run's files ---------------------------------------------------------------------------------------------

interface Verdict {
  readonly task: string;
  readonly passed: boolean;
  readonly reasons: readonly string[];
  readonly counts: { passed: number; failed: number; skipped: number };
}

interface FileBuild {
  fileId: string;
  file: string;
  repo: string;
  issueKeys: string[];
  notFixed: number;
  status?: string | undefined;
  reason?: string;
  prNumber?: number | undefined;
  prUrl?: string | undefined;
  startedAt?: number;
  finishedAt?: number;
  afterFix?: BreakCount;
  verdicts: Verdict[];
  commits: { task: string; sha: string }[];
  gate?: GateFact;
  writerLabels: { task: string; label: string }[];
  costMicros: number;
  queued: string[];
  approvedKeys: Set<string>;
  agentReasons: string[];
  mutantReasons: Map<string, string>;
  queuedWhy: Map<string, string>;
  /** The Prover agent could not run for this file. */
  agentDown: boolean;
}

const VERDICT_COUNTS = /\((\d+) passed, (\d+) failed, (\d+) skipped\)/;

function newFile(fileId: string, file = '', repo = ''): FileBuild {
  return {
    fileId,
    file,
    repo,
    issueKeys: [],
    notFixed: 0,
    verdicts: [],
    commits: [],
    writerLabels: [],
    costMicros: 0,
    queued: [],
    approvedKeys: new Set(),
    agentReasons: [],
    mutantReasons: new Map(),
    queuedWhy: new Map(),
    agentDown: false,
  };
}

type FileHandler = (file: FileBuild, event: NightEvent, at: number) => void;

const FILE_HANDLERS: Readonly<Record<string, FileHandler>> = {
  'scout.file': (file, event) => {
    file.repo = str(event.data, 'repo') ?? file.repo;
    file.file = str(event.data, 'file') ?? file.file;
    file.issueKeys = strings(event.data, 'issues');
  },
  'file.started': (file, _event, at) => {
    file.startedAt ??= at;
  },
  'file.picked_up': (file, _event, at) => {
    file.startedAt ??= at;
  },
  'file.finished': (file, event, at) => {
    file.status = str(event.data, 'status') ?? file.status;
    file.finishedAt = at;
    const message = event.message ?? '';
    const cut = message.indexOf(`${file.status ?? ''}: `);
    if (cut >= 0) file.reason = message.slice(cut + (file.status ?? '').length + 2);
  },
  'file.issue_not_fixed': (file) => {
    file.notFixed += 1;
  },
  'file.committed': (file, event) => {
    const sha = str(event.data, 'commit');
    if (sha !== undefined) file.commits.push({ task: str(event.data, 'task') ?? '?', sha });
  },
  'gatekeeper.pr': (file, event) => {
    file.prNumber = num(event.data, 'prNumber') ?? file.prNumber;
    file.prUrl = str(event.data, 'url') ?? file.prUrl;
  },
  'gatekeeper.gate': (file, event) => {
    file.prNumber = num(event.data, 'prNumber') ?? file.prNumber;
    const issues = event.data?.issues;
    file.gate = {
      state: str(event.data, 'state') ?? 'unknown',
      gate: str(event.data, 'gate') ?? 'unknown',
      sha: str(event.data, 'sha') ?? '',
      issues: Array.isArray(issues) ? issues.length : 0,
      at: event.at,
    };
  },
  'watch.pr': (file, event) => {
    const state = str(event.data, 'state');
    const sha = str(event.data, 'headSha');
    if (state === undefined || sha === undefined || file.gate === undefined) return;
    if (state === 'passed' || state === 'failed') file.gate = { ...file.gate, state, sha, at: event.at };
  },
  'breaker.result': (file, event) => {
    const label = str(event.data, 'label') ?? '';
    if (!label.startsWith('mutants-b') && !label.startsWith('mutants-g')) return;
    const total = num(event.data, 'total') ?? 0;
    file.afterFix = { caught: num(event.data, 'caught') ?? 0, total };
  },
  'prover.verdict': (file, event) => {
    const counts = VERDICT_COUNTS.exec(event.message ?? '');
    file.verdicts.push({
      task: str(event.data, 'task') ?? '?',
      passed: event.data?.passed === true,
      reasons: strings(event.data, 'reasons'),
      counts: { passed: Number(counts?.[1] ?? 0), failed: Number(counts?.[2] ?? 0), skipped: Number(counts?.[3] ?? 0) },
    });
  },
  'prover.agent_reasons': (file, event) => {
    file.agentReasons = strings(event.data, 'reasons');
  },
  'prover.agent_unavailable': (file) => {
    file.agentDown = true;
  },
  'prover.mutant_reasons': (file, event) => {
    for (const item of objects(event.data, 'mutants')) {
      const place = str(item, 'mutant');
      const why = str(item, 'why');
      if (place !== undefined && why !== undefined) file.mutantReasons.set(place, why);
    }
  },
  'writer.started': (file, event) => {
    file.writerLabels.push({ task: str(event.data, 'task') ?? '?', label: str(event.data, 'label') ?? '' });
  },
  'writer.finished': (file, event) => {
    file.costMicros += num(event.data, 'costUsdMicros') ?? 0;
  },
  'approvals.queued': (file, event) => {
    file.queued.push(...strings(event.data, 'keys'));
    for (const item of objects(event.data, 'mutants')) {
      const key = str(item, 'key');
      const why = str(item, 'why');
      if (key !== undefined && why !== undefined) file.queuedWhy.set(key, why);
    }
  },
  'startfix.decision': (file, event) => {
    for (const key of strings(event.data, 'approved')) file.approvedKeys.add(key);
  },
};

/** The events of each file, in the order the night worked on them. */
function buildFiles(events: readonly NightEvent[]): FileBuild[] {
  const files = new Map<string, FileBuild>();
  let current: string | undefined;
  for (const event of events) {
    const handler = FILE_HANDLERS[event.type];
    const own = str(event.data, 'fileId');
    if (event.type === 'file.started' || event.type === 'file.picked_up') current = own;
    const fileId = own ?? (event.type === 'breaker.result' && str(event.data, 'label') === 'survey' ? undefined : current);
    if (handler !== undefined && fileId !== undefined && !fileId.includes('-survey-')) {
      let file = files.get(fileId);
      if (file === undefined) {
        file = newFile(fileId, str(event.data, 'file'), str(event.data, 'repo'));
        files.set(fileId, file);
      }
      handler(file, event, Date.parse(event.at));
    }
    if (event.type === 'file.finished') current = undefined;
  }
  return [...files.values()].filter((file) => file.startedAt !== undefined || file.status !== undefined);
}

/** The mutants the run's files folder holds for one file, by key (Breaker summaries and start-fix decisions). */
function mutantsOf(dir: string): Map<string, Mutant> {
  const found = new Map<string, Mutant>();
  if (!existsSync(dir)) return found;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json') || name.endsWith('.report.json') || name.endsWith('.stryker.json')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) continue;
    for (const list of ['mutants', 'inScope', 'approved', 'notCaught']) {
      const value = (parsed as Record<string, unknown>)[list];
      if (!Array.isArray(value)) continue;
      for (const mutant of value as Partial<Mutant>[]) if (typeof mutant.key === 'string' && typeof mutant.start === 'object') found.set(mutant.key, mutant as Mutant);
    }
  }
  return found;
}

/** A start-fix decision the file job saved: its in-scope count and the mutants it counted as approved. */
function readDecision(path: string): { count?: BreakCount; approved: Mutant[] } {
  if (!existsSync(path)) return { approved: [] };
  try {
    const decision = JSON.parse(readFileSync(path, 'utf8')) as { inScope?: Mutant[]; approved?: Mutant[] };
    const inScope = (decision.inScope ?? []).filter((mutant) => mutant.verdict !== 'invalid');
    const caught = inScope.filter((mutant) => mutant.verdict === 'caught').length;
    return { count: { caught, total: inScope.length }, approved: decision.approved ?? [] };
  } catch {
    return { approved: [] };
  }
}

function placeOf(mutant: Mutant): string {
  return `${mutant.file}:${String(mutant.start.line)}:${String(mutant.start.column)}`;
}

/** The sentences of the Prover agent's hand-back reasons that name this mutant's line. */
function agentWordsAbout(reasons: readonly string[], mutant: Mutant): string | undefined {
  const line = new RegExp(String.raw`(?<![\d.])${String(mutant.start.line)}(?![\d])`);
  const said = reasons.filter((reason) => line.test(reason));
  return said.length === 0 ? undefined : said.join(' ');
}

const PROVER_IN_REQUEST = ' — the Prover: ';

function noteFor(key: string, build: FileBuild, mutants: ReadonlyMap<string, Mutant>, decisions: ReadonlyMap<string, MutantDecision> | undefined): MutantNote {
  const mutant = mutants.get(key);
  const decision = decisions?.get(key);
  const fromRequest = decision?.requestReason.includes(PROVER_IN_REQUEST) === true ? decision.requestReason.split(PROVER_IN_REQUEST)[1] : undefined;
  const proverWhy =
    build.queuedWhy.get(key) ??
    (mutant === undefined ? undefined : build.mutantReasons.get(placeOf(mutant))) ??
    fromRequest ??
    (mutant === undefined ? undefined : agentWordsAbout(build.agentReasons, mutant));
  const noReason = build.agentDown
    ? 'the Prover agent could not run for this file, so it gave no reason; its check only says the tests still miss it'
    : 'the Prover agent gave no reason for this mutant in these records';
  return {
    key,
    description: mutant === undefined ? key : describeMutant(mutant),
    ...(proverWhy === undefined ? { noReason } : { proverWhy }),
    ...(decision === undefined
      ? {}
      : {
          decision: {
            status: decision.status,
            ...(decision.reviewer === undefined ? {} : { reviewer: decision.reviewer }),
            ...(decision.reason === undefined ? {} : { reason: decision.reason }),
            ...(decision.decidedAt === undefined ? {} : { decidedAt: decision.decidedAt }),
          },
        }),
  };
}

function handbacksOf(build: FileBuild): HandbackFact[] {
  const found: HandbackFact[] = [];
  for (const task of ['A', 'B']) {
    const count = build.writerLabels.filter((run) => run.task === task && !/-1$/.test(run.label)).length;
    if (count === 0) continue;
    const failed = build.verdicts.find((verdict) => verdict.task === task && !verdict.passed);
    found.push({ task, count, reason: failed?.reasons[0] ?? 'the Prover gave no reason' });
  }
  return found;
}

function lastChecks(build: FileBuild): FileFact['checks'] {
  const checks: { task: string; passed: number; failed: number; skipped: number }[] = [];
  for (const task of ['A', 'B']) {
    const last = build.verdicts.findLast((verdict) => verdict.task === task);
    if (last !== undefined) checks.push({ task, ...last.counts });
  }
  return checks;
}

/** The status the report gives a file: one whose mutants went to the inbox waits for a person, not "gave up". */
function statusOf(build: FileBuild): string {
  const status = build.status ?? 'unfinished';
  return status === 'gave_up' && build.queued.length > 0 ? 'awaiting_approval' : status;
}

/**
 * The Prover's reason for a mutant this run did not file itself (it was filed, and maybe approved, before): from the
 * run beside it whose `approvals.queued` filed it, with that run's name.
 */
function filedElsewhere(runDir: string, note: MutantNote): MutantNote {
  if (note.proverWhy !== undefined) return note;
  const runsRoot = dirname(runDir);
  let names: string[];
  try {
    names = readdirSync(runsRoot).filter((name) => name !== basename(runDir) && existsSync(join(runsRoot, name, EVENTS_FILE)));
  } catch {
    return note;
  }
  // Newest run first: run folders are named by date and time.
  for (const name of names.sort((a, b) => b.localeCompare(a))) {
    let builds: FileBuild[];
    try {
      builds = buildFiles(readEvents(join(runsRoot, name, EVENTS_FILE)));
    } catch {
      continue;
    }
    const build = builds.find((candidate) => candidate.queued.includes(note.key));
    if (build === undefined) continue;
    const there = noteFor(note.key, build, mutantsOf(join(runsRoot, name, 'files', build.fileId)), undefined);
    if (there.proverWhy === undefined) return note;
    return {
      key: note.key,
      description: note.description,
      proverWhy: `${there.proverWhy} (the Prover agent in run ${name}, which filed it)`,
      ...(note.decision === undefined ? {} : { decision: note.decision }),
    };
  }
  return note;
}

function fileFact(build: FileBuild, runDir: string, decisions: ReadonlyMap<string, MutantDecision> | undefined): FileFact {
  const dir = join(runDir, 'files', build.fileId);
  const mutants = mutantsOf(dir);
  const first = readDecision(join(dir, 'startfix-mutants-1.json'));
  const afterTests = readDecision(join(dir, 'startfix-after-task-a.json'));
  const approvedKeys = new Set([...build.approvedKeys, ...first.approved.map((mutant) => mutant.key), ...afterTests.approved.map((mutant) => mutant.key)]);
  const minutes = build.startedAt === undefined || build.finishedAt === undefined ? 0 : Math.round((build.finishedAt - build.startedAt) / MINUTE_MS);
  return {
    fileId: build.fileId,
    file: build.file,
    repo: build.repo,
    issueKeys: build.issueKeys,
    notFixed: build.notFixed,
    status: statusOf(build),
    ...(build.reason === undefined ? {} : { reason: build.reason }),
    ...(build.prNumber === undefined ? {} : { prNumber: build.prNumber }),
    ...(build.prUrl === undefined ? {} : { prUrl: build.prUrl }),
    ...(build.finishedAt === undefined ? {} : { finishedAt: new Date(build.finishedAt).toISOString() }),
    minutes,
    ...(first.count === undefined ? {} : { before: first.count }),
    ...(afterTests.count === undefined ? {} : { afterTests: afterTests.count }),
    ...(build.afterFix === undefined ? {} : { afterFix: build.afterFix }),
    checks: lastChecks(build),
    commits: build.commits,
    ...(build.gate === undefined ? {} : { gate: build.gate }),
    handbacks: handbacksOf(build),
    writerRuns: build.writerLabels.length,
    costUsd: usd(build.costMicros),
    waiting: [...new Set(build.queued)].map((key) => noteFor(key, build, mutants, decisions)),
    approved: [...approvedKeys].map((key) => filedElsewhere(runDir, noteFor(key, build, mutants, decisions))),
  };
}

// ---- the night hour by hour --------------------------------------------------------------------------------------

interface Interval {
  readonly from: number;
  readonly to: number;
}

/** Each Writer run's start and end: a `writer.started` and the next `writer.finished` of the same label. */
function writerIntervals(events: readonly NightEvent[], end: number): Interval[] {
  const open = new Map<string, number>();
  const intervals: Interval[] = [];
  for (const event of events) {
    const label = `${str(event.data, 'task') ?? ''}:${str(event.data, 'label') ?? ''}`;
    if (event.type === 'writer.started') open.set(label, Date.parse(event.at));
    if (event.type !== 'writer.finished') continue;
    const from = open.get(label);
    if (from !== undefined) intervals.push({ from, to: Date.parse(event.at) });
    open.delete(label);
  }
  for (const from of open.values()) intervals.push({ from, to: end });
  return intervals;
}

function overlapMs(interval: Interval, from: number, to: number): number {
  return Math.max(0, Math.min(interval.to, to) - Math.max(interval.from, from));
}

/** The agent a settled model call was for, from its provider id (`prover-claude-sonnet-5-5`). */
function agentOf(provider: string): string {
  return AGENTS.find((agent) => provider.startsWith(`${agent}-`)) ?? 'other';
}

interface HourCounts {
  tirionRuns: number;
  issuesRead: number;
  rulesRead: number;
  gatesRead: number;
  gatesPassed: number;
  agentCalls: Record<string, number>;
  mutantsPlanted: number;
  watchChecks: number;
}

function emptyHour(): HourCounts {
  return { tirionRuns: 0, issuesRead: 0, rulesRead: 0, gatesRead: 0, gatesPassed: 0, agentCalls: {}, mutantsPlanted: 0, watchChecks: 0 };
}

/** What one event adds to its hour. */
function countInto(hour: HourCounts, event: NightEvent): void {
  const state = str(event.data, 'state');
  switch (event.type) {
    case 'writer.started':
      hour.tirionRuns += 1;
      break;
    case 'writer.sonar_call': {
      const tool = str(event.data, 'tool');
      if (tool === 'search_sonar_issues_in_projects') hour.issuesRead += 1;
      if (tool === 'show_rule') hour.rulesRead += 1;
      break;
    }
    case 'scout.repo':
      if (typeof event.data?.openIssues === 'number' && event.data.openIssues > 0) hour.issuesRead += 1;
      break;
    case 'gatekeeper.gate':
    case 'watch.pr':
      if (state === 'passed' || state === 'failed') {
        hour.gatesRead += 1;
        hour.issuesRead += 1;
        if (state === 'passed') hour.gatesPassed += 1;
      }
      break;
    case 'budget.charge': {
      const agent = agentOf(str(event.data, 'provider') ?? '');
      hour.agentCalls[agent] = (hour.agentCalls[agent] ?? 0) + 1;
      break;
    }
    case 'breaker.result':
      hour.mutantsPlanted += num(event.data, 'total') ?? 0;
      break;
    case 'watch.check':
      hour.watchChecks += 1;
      break;
    default:
  }
}

function hourLabel(at: number): string {
  return `${String(new Date(at).getHours()).padStart(2, '0')}:00`;
}

/** The start of the local clock hour `at` is in. */
function hourStart(at: number): number {
  const date = new Date(at);
  date.setMinutes(0, 0, 0);
  return date.getTime();
}

/** The run hour by hour (local clock hours): what Tirion, SonarQube and each Omega agent did in each. */
export function hoursOf(events: readonly NightEvent[], start: number, end: number): HourFact[] {
  const writers = writerIntervals(events, end);
  const hours: HourFact[] = [];
  for (let from = hourStart(start); from < end; from += HOUR_MS) {
    const to = from + HOUR_MS;
    const counts = emptyHour();
    for (const event of events) {
      const at = Date.parse(event.at);
      if (at >= from && at < to) countInto(counts, event);
    }
    const tirionMinutes = Math.round(writers.reduce((sum, interval) => sum + overlapMs(interval, Math.max(from, start), Math.min(to, end)), 0) / MINUTE_MS);
    const agentTotal = Object.values(counts.agentCalls).reduce((sum, value) => sum + value, 0);
    const idle = counts.tirionRuns + tirionMinutes + counts.issuesRead + counts.rulesRead + counts.gatesRead + agentTotal + counts.mutantsPlanted === 0;
    hours.push({ hour: hourLabel(from), ...counts, tirionMinutes, idle });
  }
  return hours;
}

// ---- what went wrong ---------------------------------------------------------------------------------------------

/** Problems grouped by their words: a repeated one is one line with how often, and the first and last time. */
class Problems {
  private readonly byText = new Map<string, { count: number; first: string; last: string }>();

  add(text: string, at: string): void {
    const known = this.byText.get(text);
    if (known === undefined) this.byText.set(text, { count: 1, first: at, last: at });
    else this.byText.set(text, { count: known.count + 1, first: known.first, last: at });
  }

  list(): Problem[] {
    return [...this.byText].map(([text, seen]) => ({ text, ...seen }));
  }
}

const MAX_PROBLEM_CHARS = 240;

function short(text: string, max = MAX_PROBLEM_CHARS): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** The cause in a line like "… was not used for task A on src/x.ts: <cause>; the code's reasons stand". */
function causeIn(message: string | undefined): string {
  const text = message ?? '';
  const start = text.search(/ on [^ ]+: /);
  const cause = start < 0 ? text : text.slice(text.indexOf(': ', start) + 2);
  return short(cause.replace(/; the code's reasons stand$/, '').split(/(?<=\.) /)[0] ?? cause, 160);
}

const PROBLEM_WORDS: Readonly<Record<string, (event: NightEvent) => string | undefined>> = {
  'night.picked_up': () => 'the night crashed or stopped and was picked up again',
  'night.restarted': () => 'the night was restarted',
  'night.redone': (event) => ((num(event.data, 'count') ?? 0) > 0 ? `finished steps redone after a restart: ${String(num(event.data, 'count'))}` : undefined),
  'lock.taken_over': () => 'took over the lock of an earlier process that had died',
  'reaper.killed': () => 'killed processes an earlier night left behind',
  'prover.agent_unavailable': (event) => `the Prover agent could not run, so the code's own reasons stood: ${causeIn(event.message)}`,
  'scout.reasons_failed': (event) => `the Scout agent could not write its reason lines: ${short(str(event.data, 'error') ?? '', 160)}`,
  'scout.repo_failed': (event) => `the Scout could not read ${str(event.data, 'repo') ?? 'a repo'}: ${short(str(event.data, 'error') ?? '', 160)}`,
  'pause.unreadable': () => 'the pause switch could not be read',
  'breaker.invalid_mutant': () => 'Stryker made mutants that would not compile or run (they count neither way)',
  'survey.cut_off': (event) => `the survey cut off ${str(event.data, 'fileId') ?? 'a file'} part-way`,
  'survey.redone': (event) => `the survey measured part of ${str(event.data, 'fileId') ?? 'a file'} again (the earlier try was interrupted)`,
  'survey.no_tests': (event) => `no test reaches ${str(event.data, 'fileId') ?? 'a file'}, so the survey could not measure it`,
  'survey.error': (event) => `the survey hit an error: ${short(event.message ?? '', 160)}`,
  'survey.file': (event) => (str(event.data, 'status') === 'failed' ? `Stryker failed on ${str(event.data, 'fileId') ?? 'a survey file'} (survey.md keeps its output)` : undefined),
  'watch.pr': (event) => (str(event.data, 'state') === 'unreadable' ? `watch mode could not read pull request #${String(num(event.data, 'prNumber') ?? '?')}` : undefined),
  'gatekeeper.gate': (event) => (str(event.data, 'state') === 'pending' ? `pull request #${String(num(event.data, 'prNumber') ?? '?')}: its checks had not finished within the wait` : undefined),
};

const STATUS_WORDS: Readonly<Record<string, string>> = {
  awaiting_approval: 'waits for a person',
  gave_up: 'gave up',
  refused: 'refused',
  stopped: 'stopped',
  unfinished: 'never finished',
};

function problemsOf(events: readonly NightEvent[], files: readonly FileFact[]): Problem[] {
  const problems = new Problems();
  for (const event of events) {
    const words = PROBLEM_WORDS[event.type]?.(event);
    if (words !== undefined) problems.add(words, event.at);
  }
  const list = problems.list();
  const at = (file: FileFact): string => file.finishedAt ?? events.findLast((event) => str(event.data, 'fileId') === file.fileId)?.at ?? '';
  for (const file of files) {
    for (const handback of file.handbacks) {
      const text = `the Prover sent task ${handback.task} on ${file.file} back to the Writer ${String(handback.count)} time${handback.count === 1 ? '' : 's'}: ${short(handback.reason)}`;
      list.push({ text, count: 1, first: at(file), last: at(file) });
    }
    const words = STATUS_WORDS[file.status];
    if (words !== undefined) list.push({ text: `${file.file} ${words}: ${short(file.reason ?? 'no reason recorded')}`, count: 1, first: at(file), last: at(file) });
  }
  return list;
}

// ---- the test-strength map ---------------------------------------------------------------------------------------

interface SurveyJsonFile {
  readonly fileId: string;
  readonly repo: string;
  readonly file: string;
  readonly status: string;
  readonly total: number;
  readonly caught: number;
  readonly notCaught: number;
  readonly score: number | null;
  readonly weakest?: readonly { readonly functionName: string; readonly notCaught: number; readonly example: string }[];
}

function score(caught: number, notCaught: number): number | null {
  const total = caught + notCaught;
  return total === 0 ? null : Math.round((caught / total) * 1000) / 10;
}

/** A function's own score from the survey parts the run folder kept for its file (`survey/<fileId>/*.json`). */
function spotScore(runDir: string, fileId: string, functionName: string): number | undefined {
  const mutants = [...mutantsOf(join(runDir, 'survey', fileId)).values()].filter((mutant) => mutant.functionName === functionName);
  const caught = mutants.filter((mutant) => mutant.verdict === 'caught').length;
  const notCaught = mutants.filter((mutant) => mutant.verdict === 'not_caught').length;
  return score(caught, notCaught) ?? undefined;
}

/** The test-strength map from the run's survey.json: the five weakest spots and the bug of the night. */
export function surveyOf(runDir: string): SurveyFact | undefined {
  const path = join(runDir, 'survey.json');
  if (!existsSync(path)) return undefined;
  const survey = JSON.parse(readFileSync(path, 'utf8')) as { files?: SurveyJsonFile[]; notSurveyed?: number | unknown[] };
  const files = survey.files ?? [];
  const done = files.filter((file) => file.status === 'done' && file.score !== null);
  const caught = done.reduce((sum, file) => sum + file.caught, 0);
  const mutants = done.reduce((sum, file) => sum + file.caught + file.notCaught, 0);
  const spots = done
    .flatMap((file) => (file.weakest ?? []).map((spot) => ({ file, spot })))
    .sort((a, b) => b.spot.notCaught - a.spot.notCaught)
    .slice(0, 5)
    .map(({ file, spot }): WeakSpot => {
      const own = spotScore(runDir, file.fileId, spot.functionName);
      return {
        repo: file.repo,
        file: file.file,
        functionName: spot.functionName,
        notCaught: spot.notCaught,
        ...(own === undefined ? {} : { score: own }),
        fileScore: file.score ?? 0,
        example: spot.example,
      };
    });
  const best = [...done].filter((file) => (file.weakest ?? []).length > 0).sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
  const example = best?.weakest?.[0]?.example;
  return {
    filesMeasured: done.length,
    mutants,
    caught,
    score: score(caught, mutants - caught),
    failed: files.filter((file) => file.status === 'failed').length,
    notSurveyed: Array.isArray(survey.notSurveyed) ? survey.notSurveyed.length : (survey.notSurveyed ?? 0),
    weakest: spots,
    ...(best === undefined || example === undefined ? {} : { bugOfTheNight: { example, file: best.file, fileScore: best.score ?? 0 } }),
  };
}

// ---- cost --------------------------------------------------------------------------------------------------------

function costOf(events: readonly NightEvent[]): CostFact {
  let tirion = 0;
  let savings = 0;
  let saved = false;
  let writerRuns = 0;
  const agentMicros: Record<string, number> = {};
  const agentCalls: Record<string, number> = {};
  for (const event of events) {
    if (event.type === 'writer.finished') {
      writerRuns += 1;
      tirion += num(event.data, 'costUsdMicros') ?? 0;
      const value = num(event.data, 'savingsUsdMicros');
      if (value !== undefined) {
        savings += value;
        saved = true;
      }
    }
    if (event.type === 'budget.charge') {
      const agent = agentOf(str(event.data, 'provider') ?? '');
      agentMicros[agent] = (agentMicros[agent] ?? 0) + (num(event.data, 'usdMicros') ?? 0);
      agentCalls[agent] = (agentCalls[agent] ?? 0) + 1;
    }
  }
  const agentTotal = Object.values(agentMicros).reduce((sum, value) => sum + value, 0);
  return {
    tirionUsd: usd(tirion),
    ...(saved ? { savingsUsd: usd(savings) } : {}),
    writerRuns,
    agentUsd: Object.fromEntries(Object.entries(agentMicros).map(([agent, micros]) => [agent, usd(micros)])),
    agentCalls,
    totalUsd: usd(tirion + agentTotal),
  };
}

// ---- the whole run -----------------------------------------------------------------------------------------------

/** The facts of the run in `runDir`, from its events.jsonl and the files its events point to. */
export function computeFacts(runDir: string, options: FactsOptions = {}): RunFacts {
  const events = readEvents(join(runDir, EVENTS_FILE));
  if (events.length === 0) throw new Error(`${join(runDir, EVENTS_FILE)} has no events: is this a run folder?`);
  const started = events.find((event) => event.type === 'night.started');
  const startAt = Date.parse(started?.at ?? events[0]?.at ?? '');
  const endAt = Math.max(...events.map((event) => Date.parse(event.at)));
  const times = nightTimes(events, new Date(startAt), new Date(endAt));
  const files = buildFiles(events).map((build) => fileFact(build, runDir, options.decisions));
  const fixed = files.filter((file) => file.status === 'pr_ready' || file.status === 'fixed');
  const repos = [...new Set([...events.filter((event) => event.type === 'scout.repo').map((event) => str(event.data, 'repo') ?? ''), ...files.map((file) => file.repo)])].filter(
    (repo) => repo !== '',
  );
  const waitingMutants = files.reduce((sum, file) => sum + file.waiting.filter((note) => note.decision?.status !== 'approved').length, 0);
  const notFixedFiles = files.filter((file) => !FIXED_STATUSES.has(file.status));
  const prs = files.filter((file) => file.prNumber !== undefined && FIXED_STATUSES.has(file.status));
  const survey = surveyOf(runDir);
  const crewCommit = str(started?.data, 'commit');
  return {
    run: basename(runDir),
    kind: runKind(started, basename(runDir)),
    repos,
    startedAt: new Date(startAt).toISOString(),
    endedAt: new Date(endAt).toISOString(),
    ...(crewCommit === undefined ? {} : { crewCommit }),
    ranMs: times.ranMs,
    activeMs: times.activeMs,
    longestGapMs: times.longestGapMs,
    ...(times.longestGapFrom === undefined ? {} : { longestGapFrom: times.longestGapFrom.toISOString() }),
    downMs: times.downMs,
    planted: events.filter((event) => event.type === 'breaker.result').reduce((sum, event) => sum + (num(event.data, 'total') ?? 0), 0),
    fixedIssues: fixed.reduce((sum, file) => sum + Math.max(file.issueKeys.length - file.notFixed, 0), 0),
    refusedFiles: notFixedFiles.length,
    files,
    problems: problemsOf(events, files),
    hours: hoursOf(events, startAt, endAt),
    ...(survey === undefined ? {} : { survey }),
    cost: costOf(events),
    needsYouMinutes:
      prs.length * REVIEW_MINUTES.pullRequest +
      waitingMutants * REVIEW_MINUTES.mutant +
      notFixedFiles.filter((file) => file.status !== 'awaiting_approval').length * REVIEW_MINUTES.file,
  };
}

/** Every mutant key a run's report asks the approval inbox about: those it filed and those it counted as approved. */
export function approvalKeys(runDir: string): string[] {
  const keys = new Set<string>();
  for (const build of buildFiles(readEvents(join(runDir, EVENTS_FILE)))) {
    for (const key of [...build.queued, ...build.approvedKeys]) keys.add(key);
    const dir = join(runDir, 'files', build.fileId);
    for (const name of ['startfix-mutants-1.json', 'startfix-after-task-a.json']) for (const mutant of readDecision(join(dir, name)).approved) keys.add(mutant.key);
  }
  return [...keys];
}
