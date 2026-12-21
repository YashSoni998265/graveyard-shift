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
import { SONARCLOUD_URL } from '../tools/sonarqube.ts';
import { type Mutant, describeMutant } from '../tools/stryker.ts';
import { durationText, hhmm } from '../workflow/clock.ts';
import { idPrefixFor } from '../workflow/practice-scout.ts';
import { surveyFileId } from '../workflow/survey.ts';
import { nightTimes } from './night-time.ts';
import { zoneName } from './when.ts';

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
  /** The Prover's check that failed first, in its own words (`full suite passes`). */
  readonly check: string;
  /** What the extra Writer runs cost (the ones that finished). */
  readonly costUsd: number;
  /** The task's last verdict passed. */
  readonly fixed: boolean;
  /** When the first and the last extra Writer run started. */
  readonly from: string;
  readonly to: string;
}

/** The SonarQube issues a file's fix is for, by rule. */
export interface RuleCount {
  readonly rule: string;
  /** The rule's name from SonarQube (Tirion's show_rule), else the first issue's message. */
  readonly name: string;
  readonly count: number;
}

export interface FileFact {
  readonly fileId: string;
  readonly file: string;
  readonly repo: string;
  readonly issueKeys: readonly string[];
  /** Issues the fix changed nothing for (`file.issue_not_fixed`). */
  readonly notFixed: number;
  /** The fixed issues by rule (the run's plan.json says each issue's rule). */
  readonly rules: readonly RuleCount[];
  /** The fixed issues one by one, as SonarQube words them (no keys: the report shows none). */
  readonly issues: readonly { readonly line?: number; readonly message: string }[];
  /** The pull request's page on SonarQube Cloud. */
  readonly sonarUrl?: string;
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

/**
 * One thing that went wrong, said in one sentence: what happened, what it cost and whether it is fixed. Repeated ones
 * are one line with how often, and the first and last time.
 */
export interface Problem {
  /** What kind of problem (`restart`, `prover_agent`, `survey_failed`, …): one line per kind and subject. */
  readonly kind: string;
  /** What happened, in plain words. */
  readonly text: string;
  /** What it cost: "it cost <cost>". */
  readonly cost: string;
  /** Whether it is fixed: "fixed: …", "not fixed: …". */
  readonly outcome: string;
  readonly count: number;
  readonly first: string;
  readonly last: string;
  /** The raw messages behind it, for the report's details. */
  readonly details: readonly string[];
}

/** A stop and the start that picked the run up again. */
export interface RestartFact {
  /** The run's last record before it stopped; absent when this run's records hold nothing before (it started over). */
  readonly stoppedAt?: string;
  readonly pickedUpAt: string;
  /** The step it picked up from, counted from 1 of `steps`; absent when it started over from the beginning. */
  readonly step?: number;
  readonly steps: number;
  readonly stepName?: string;
  /** The file stages it started again because the stop cut them off (`task-a of src/x.ts`). */
  readonly redoneStages: readonly string[];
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
  /** What the report calls it: a night only when it was one and ran at night; a daytime run is a run. */
  readonly runWord: 'night' | 'run';
  /** The local time zone's short name, like `IST`. */
  readonly zone: string;
  readonly repos: readonly string[];
  readonly startedAt: string;
  readonly endedAt: string;
  readonly crewCommit?: string;
  readonly ranMs: number;
  readonly activeMs: number;
  readonly longestGapMs: number;
  readonly longestGapFrom?: string;
  readonly downMs: number;
  readonly restarts: readonly RestartFact[];
  /** Bugs planted: every mutant every Stryker run of the run made. */
  readonly planted: number;
  /** SonarQube issues fixed in the crew's pull requests (green, or with the gate still pending). */
  readonly fixedIssues: number;
  /** The pull requests of the files the crew fixed. */
  readonly pullRequests: number;
  /** Of those, the ones whose SonarQube quality gate passed at the last read. */
  readonly gatesPassed: number;
  /** The planted bugs the tests caught before the Writer's tests, over the fixed files. */
  readonly testsBefore?: BreakCount;
  /** And after them. */
  readonly testsAfter?: BreakCount;
  /** Files the crew did not fix: refused, waiting for a person, gave up or stopped. */
  readonly refusedFiles: number;
  readonly files: readonly FileFact[];
  readonly problems: readonly Problem[];
  readonly hours: readonly HourFact[];
  /** The clock hours in which Tirion, SonarQube and the Omega agents all worked. */
  readonly hoursAllWorked: number;
  readonly survey?: SurveyFact;
  readonly cost: CostFact;
  /** The things in "Needs you": pull requests to review, files with mutants to decide on, files to look at. */
  readonly needsYouItems: number;
  /** About how long "Needs you" takes a person. */
  readonly needsYouMinutes: number;
  /** The parts of the facts that could not be worked out, with why; absent when every part was. */
  readonly unknown?: Readonly<Partial<Record<FactPart, string>>>;
}

/** The parts of the facts worked out one by one: one that throws leaves the others, and the report says why. */
export type FactPart = 'files' | 'restarts' | 'problems' | 'hours' | 'survey' | 'cost';

/** Each part in the words the report says it could not be worked out in. */
export const FACT_PART_WORDS: Readonly<Record<FactPart, string>> = {
  files: 'the files the crew worked on',
  restarts: 'the stops and restarts',
  problems: 'what went wrong',
  hours: 'the hours',
  survey: 'the test-strength map',
  cost: 'the cost',
};

/** An error's first line. */
export function whyOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.split('\n')[0] ?? text;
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
function runKind(started: NightEvent | undefined, run: string, events: readonly NightEvent[]): RunKind {
  const message = started?.message ?? '';
  if (message.includes('practice')) return 'practice';
  if (message.includes('dry run') || (started === undefined && run.endsWith('-dry-run'))) return 'dry_run';
  // A run that began by starting its thread over has no first line: its --only (scout.only) says it was a test run.
  const only = started === undefined && events.some((event) => event.type === 'scout.only' || event.type === 'watch.test_run');
  return started?.data?.night === false || /; only \S/.test(message) || only ? 'test_run' : 'night';
}

/** A night only when it was one and started at night (18:00 to 05:59 local); any other run is a run. */
function runWordOf(kind: RunKind, start: Date): 'night' | 'run' {
  const hour = start.getHours();
  return kind === 'night' && (hour >= 18 || hour < 6) ? 'night' : 'run';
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
  notFixedKeys: string[];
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
  writerLabels: { task: string; label: string; at: number }[];
  /** Each finished Writer run's cost, by task and label (`A:a-2`). */
  writerCosts: Map<string, number>;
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
    notFixedKeys: [],
    verdicts: [],
    commits: [],
    writerLabels: [],
    writerCosts: new Map(),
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
  'file.issue_not_fixed': (file, event) => {
    file.notFixed += 1;
    const key = str(event.data, 'key');
    if (key !== undefined) file.notFixedKeys.push(key);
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
  'writer.started': (file, event, at) => {
    file.writerLabels.push({ task: str(event.data, 'task') ?? '?', label: str(event.data, 'label') ?? '', at });
  },
  'writer.finished': (file, event) => {
    const cost = num(event.data, 'costUsdMicros') ?? 0;
    file.costMicros += cost;
    const label = `${str(event.data, 'task') ?? '?'}:${str(event.data, 'label') ?? ''}`;
    file.writerCosts.set(label, (file.writerCosts.get(label) ?? 0) + cost);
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

const FIRST_RUN = /-1$/;

function handbacksOf(build: FileBuild): HandbackFact[] {
  const found: HandbackFact[] = [];
  for (const task of ['A', 'B']) {
    const retries = build.writerLabels.filter((run) => run.task === task && !FIRST_RUN.test(run.label));
    const count = retries.length;
    if (count === 0) continue;
    const failed = build.verdicts.find((verdict) => verdict.task === task && !verdict.passed);
    const reason = failed?.reasons[0] ?? 'the Prover gave no reason';
    const costMicros = [...build.writerCosts].filter(([label]) => label.startsWith(`${task}:`) && !FIRST_RUN.test(label)).reduce((sum, [, cost]) => sum + cost, 0);
    found.push({
      task,
      count,
      reason,
      check: reason.split(': ')[0] ?? reason,
      costUsd: usd(costMicros),
      fixed: build.verdicts.findLast((verdict) => verdict.task === task)?.passed === true,
      from: new Date(retries[0]?.at ?? 0).toISOString(),
      to: new Date(retries.at(-1)?.at ?? 0).toISOString(),
    });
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

/** What the run knows about SonarQube beyond the events of one file: each issue's rule, the rules' names, the projects. */
interface PlanIssue {
  readonly rule: string;
  readonly message: string;
  readonly line?: number;
}

interface SonarContext {
  readonly issues: ReadonlyMap<string, PlanIssue>;
  readonly ruleNames: ReadonlyMap<string, string>;
  /** The SonarQube project of each repo (`scout.repo`). */
  readonly projects: ReadonlyMap<string, string>;
}

/** Each issue's rule and message, from the run's plan.json (the Scout's plan); empty when the run has none. */
function planIssues(runDir: string): Map<string, PlanIssue> {
  const found = new Map<string, PlanIssue>();
  try {
    const plan = JSON.parse(readFileSync(join(runDir, 'plan.json'), 'utf8')) as { files?: { issues?: { key?: unknown; rule?: unknown; message?: unknown; line?: unknown }[] }[] };
    for (const file of plan.files ?? []) {
      for (const issue of file.issues ?? []) {
        if (typeof issue.key !== 'string' || typeof issue.rule !== 'string') continue;
        const message = typeof issue.message === 'string' ? issue.message : '';
        found.set(issue.key, { rule: issue.rule, message, ...(typeof issue.line === 'number' ? { line: issue.line } : {}) });
      }
    }
  } catch {
    // No plan, or not one this code reads: the report gives the rules' keys alone.
  }
  return found;
}

const RULE_IN_RESULT = /"key":"([^"]+)","name":"((?:[^"\\]|\\.)+)"/;

/** The rules' names Tirion read with show_rule (the start of each result is kept in `writer.sonar_call`). */
function ruleNamesOf(events: readonly NightEvent[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const event of events) {
    if (event.type !== 'writer.sonar_call' || str(event.data, 'tool') !== 'show_rule') continue;
    const match = RULE_IN_RESULT.exec(str(event.data, 'result') ?? '');
    if (match?.[1] !== undefined && match[2] !== undefined) names.set(match[1], match[2].replaceAll(/\\(.)/g, '$1'));
  }
  return names;
}

/** The fixed issues by rule, the rule with the most issues first. */
function fixedKeys(build: FileBuild): string[] {
  return build.issueKeys.filter((issue) => !build.notFixedKeys.includes(issue));
}

function issuesOf(build: FileBuild, sonar: SonarContext): FileFact['issues'] {
  return fixedKeys(build)
    .map((key) => sonar.issues.get(key))
    .filter((issue): issue is PlanIssue => issue !== undefined)
    .map((issue) => ({ ...(issue.line === undefined ? {} : { line: issue.line }), message: issue.message }))
    .sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

function rulesOf(build: FileBuild, sonar: SonarContext): RuleCount[] {
  const byRule = new Map<string, RuleCount>();
  for (const key of fixedKeys(build)) {
    // An issue the plan does not describe (a run with no plan.json) has no rule to show.
    const issue = sonar.issues.get(key);
    if (issue === undefined) continue;
    const known = byRule.get(issue.rule);
    const name = sonar.ruleNames.get(issue.rule) ?? (issue.message.replace(/\.$/, '') || issue.rule);
    byRule.set(issue.rule, { rule: issue.rule, name: known?.name ?? name, count: (known?.count ?? 0) + 1 });
  }
  return [...byRule.values()].sort((a, b) => b.count - a.count);
}

function sonarUrlOf(build: FileBuild, sonar: SonarContext): string | undefined {
  const project = sonar.projects.get(build.repo);
  if (project === undefined || build.prNumber === undefined) return undefined;
  return `${SONARCLOUD_URL}/summary/new_code?id=${encodeURIComponent(project)}&pullRequest=${String(build.prNumber)}`;
}

function fileFact(build: FileBuild, runDir: string, decisions: ReadonlyMap<string, MutantDecision> | undefined, sonar: SonarContext): FileFact {
  const sonarUrl = sonarUrlOf(build, sonar);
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
    rules: rulesOf(build, sonar),
    issues: issuesOf(build, sonar),
    ...(sonarUrl === undefined ? {} : { sonarUrl }),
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

/** Tirion, SonarQube and the Omega agents all worked in this hour. */
function allWorked(hour: HourFact): boolean {
  const agents = Object.values(hour.agentCalls).reduce((sum, value) => sum + value, 0);
  return hour.tirionRuns + hour.tirionMinutes > 0 && hour.issuesRead + hour.rulesRead + hour.gatesRead > 0 && agents > 0;
}

// ---- what went wrong ---------------------------------------------------------------------------------------------

/** One problem as an event or a fact says it. */
interface ProblemWords {
  readonly kind: string;
  /** The line's subject within its kind (a file, a pull request): one line per kind and subject. */
  readonly subject?: string;
  readonly text: (count: number) => string;
  readonly cost: (count: number) => string;
  readonly outcome: string;
  /** The raw message; the line gets the problem's time. */
  readonly detail?: string;
  /** Raw messages that carry their own time already. */
  readonly detailLines?: readonly string[];
}

/** Problems grouped by kind and subject: a repeated one is one line with how often, and the first and last time. */
class Problems {
  private readonly byKey = new Map<string, { words: ProblemWords; count: number; first: string; last: string; details: string[] }>();

  add(words: ProblemWords, at: string, last = at): void {
    const key = `${words.kind}\u0000${words.subject ?? ''}`;
    const known = this.byKey.get(key);
    const own = words.detail === undefined || words.detail.trim() === '' ? [] : [`${localTime(at)} ${short(words.detail, MAX_DETAIL_CHARS)}`];
    const details = [...own, ...(words.detailLines ?? []).map((line) => short(line, MAX_DETAIL_CHARS))];
    if (known === undefined) this.byKey.set(key, { words, count: 1, first: at, last, details });
    // The latest outcome stands: a later event may have fixed it.
    else this.byKey.set(key, { words: { ...known.words, outcome: words.outcome }, count: known.count + 1, first: known.first, last, details: [...known.details, ...details] });
  }

  list(): Problem[] {
    return [...this.byKey.values()]
      .map(({ words, count, first, last, details }) => ({ kind: words.kind, text: words.text(count), cost: words.cost(count), outcome: words.outcome, count, first, last, details }))
      .sort((a, b) => Date.parse(a.first) - Date.parse(b.first));
  }
}

const MAX_DETAIL_CHARS = 600;

function short(text: string, max: number): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function localTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : hhmm(date);
}

function plural(count: number, word: string, many = `${word}s`): string {
  return `${String(count)} ${count === 1 ? word : many}`;
}

function times(count: number): string {
  return count === 1 ? 'once' : `${String(count)} times`;
}

/** Why an agent could not run, in plain words; the raw message goes to the details. */
function plainCause(text: string): string {
  return /price-table entry|no price for/.test(text) ? "its model has no price in the budget's price table" : 'of an error (its message is in the details)';
}

/** The file a survey line is about: its own `file`, else the path its message names, else its fileId. */
function surveyFile(event: NightEvent): string {
  const own = str(event.data, 'file');
  if (own !== undefined) return own;
  const named = /^survey: (?:redoing |measuring .+? of )?(\S+?)(?::| again| lines)/.exec(event.message ?? '');
  return named?.[1] ?? str(event.data, 'fileId') ?? 'a survey file';
}

/** A later survey line measured the file in full. */
function measuredLater(event: NightEvent, after: () => readonly NightEvent[]): boolean {
  const fileId = str(event.data, 'fileId');
  return after().some((later) => later.type === 'survey.file' && str(later.data, 'fileId') === fileId && str(later.data, 'status') === 'done');
}

/** The gate state a later read gave this pull request, when one did. */
function gateReadLater(event: NightEvent, after: () => readonly NightEvent[]): string | undefined {
  const pr = num(event.data, 'prNumber');
  const later = after().find(
    (item) => (item.type === 'gatekeeper.gate' || item.type === 'watch.pr') && num(item.data, 'prNumber') === pr && ['passed', 'failed'].includes(str(item.data, 'state') ?? ''),
  );
  return later === undefined ? undefined : str(later.data, 'state');
}

type WordsOf = (event: NightEvent, after: () => readonly NightEvent[]) => ProblemWords | undefined;

const NOT_FIXED = 'not fixed in this run';

const PROBLEM_WORDS: Readonly<Record<string, WordsOf>> = {
  'reaper.killed': (event) => ({ kind: 'reaper', text: () => 'the run killed processes an earlier run had left behind', cost: () => 'nothing', outcome: 'fixed: they are gone', ...detail(event) }),
  'prover.agent_unavailable': (event) => ({
    kind: 'prover_agent',
    text: (count) => `the Prover agent could not run ${times(count)}, because ${plainCause(event.message ?? '')}`,
    cost: () => "the hand-backs the agent's reasons (they carried the code's own check results only)",
    outcome: NOT_FIXED,
    ...detail(event),
  }),
  'scout.reasons_failed': (event) => ({
    kind: 'scout_reasons',
    text: () => `the Scout agent could not write its reason lines, because ${plainCause(event.message ?? '')}`,
    cost: () => 'the plan its reason lines',
    outcome: NOT_FIXED,
    ...detail(event),
  }),
  'scout.repo_failed': (event) => ({
    kind: 'scout_repo',
    subject: str(event.data, 'repo') ?? 'a repo',
    text: () => `the Scout could not read ${str(event.data, 'repo') ?? 'a repo'}`,
    cost: () => 'every file of that repo this run',
    outcome: NOT_FIXED,
    ...detail(event),
  }),
  'pause.unreadable': (event) => ({ kind: 'pause', text: (count) => `the pause switch could not be read ${times(count)}`, cost: () => 'nothing, though a pause asked for then went unseen', outcome: NOT_FIXED, ...detail(event) }),
  'breaker.invalid_mutant': (event) => ({
    kind: 'invalid_mutants',
    text: (count) => `Stryker planted ${plural(count, 'bug')} that would not compile or run`,
    cost: () => 'nothing: they count neither way',
    outcome: 'nothing to fix',
    ...detail(event),
  }),
  'survey.cut_off': (event, after) => ({
    kind: 'survey_cut_off',
    subject: surveyFile(event),
    text: () => `the survey cut ${surveyFile(event)} off part-way`,
    cost: () => 'the rest of its measurement',
    outcome: measuredLater(event, after) ? 'fixed: it was measured in full later' : 'not fixed: the next survey carries on',
    ...detail(event),
  }),
  'survey.redone': (event, after) => ({
    kind: 'survey_redone',
    subject: surveyFile(event),
    text: () => `the survey measured part of ${surveyFile(event)} again, because the earlier try was interrupted`,
    cost: () => 'the time of the interrupted try',
    outcome: measuredLater(event, after) ? 'fixed: the second try finished' : NOT_FIXED,
    ...detail(event),
  }),
  'survey.no_tests': (event) => ({
    kind: 'survey_no_tests',
    text: (count) => (count === 1 ? `no test reaches ${surveyFile(event)}` : `no test reaches ${String(count)} survey files`),
    cost: (count) => (count === 1 ? 'its place on the test-strength map' : 'their places on the test-strength map'),
    outcome: 'not fixed: they need tests first',
    detail: `${surveyFile(event)}: ${event.message ?? ''}`,
  }),
  'survey.error': (event) => ({ kind: 'survey_error', text: (count) => `the survey hit an error ${times(count)}`, cost: () => 'those survey parts', outcome: NOT_FIXED, ...detail(event) }),
  'survey.file': (event) =>
    str(event.data, 'status') === 'failed'
      ? {
          kind: 'survey_failed',
          text: (count) => (count === 1 ? `Stryker failed on the survey file ${surveyFile(event)}` : `Stryker failed on ${String(count)} survey files`),
          cost: (count) => (count === 1 ? 'its score on the test-strength map' : 'their scores on the test-strength map'),
          outcome: 'not fixed: survey.md keeps each failure',
          detail: `${surveyFile(event)}: ${event.message ?? ''}`,
        }
      : undefined,
  'watch.pr': (event, after) =>
    str(event.data, 'state') === 'unreadable'
      ? {
          kind: 'watch_unreadable',
          subject: String(num(event.data, 'prNumber') ?? '?'),
          text: (count) => `watch mode could not read pull request #${String(num(event.data, 'prNumber') ?? '?')} ${times(count)}`,
          cost: () => 'those gate re-checks',
          outcome: gateReadLater(event, after) === undefined ? NOT_FIXED : 'fixed: it was read again later',
          ...detail(event),
        }
      : undefined,
  'gatekeeper.gate': (event, after) => {
    if (str(event.data, 'state') !== 'pending') return undefined;
    const later = gateReadLater(event, after);
    return {
      kind: 'gate_pending',
      subject: String(num(event.data, 'prNumber') ?? '?'),
      text: () => `the checks of pull request #${String(num(event.data, 'prNumber') ?? '?')} had not finished within the wait`,
      cost: () => 'its gate status at the time',
      outcome: later === undefined ? 'not fixed: its gate is still unread' : `fixed: a later read found its gate ${later}`,
      ...detail(event),
    };
  },
};

function detail(event: NightEvent): { detail?: string } {
  return event.message === undefined ? {} : { detail: event.message };
}

/** The steps of the night's workflow, in order (`nightWorkflow` in src/night.ts), and their plain names. */
export const NIGHT_STEPS = ['preflight', 'scout', 'files', 'survey_watch', 'report'] as const;
const STEP_WORDS: Readonly<Record<string, string>> = {
  preflight: 'the preflight checks',
  scout: "the Scout's plan",
  files: 'the files',
  survey_watch: 'the survey and watch mode',
  report: 'the report',
};
/** Lines a new process writes before it says it picked the run up: they belong to the new start, not to the stop. */
const START_LINES = new Set(['lock.taken_over', 'reaper.killed', 'night.run_dir_taken', 'shift.started', 'shift.line']);
const RESTARTS = new Set(['night.picked_up', 'night.restarted']);

function stageWords(stage: string): string {
  return stage.replace(/^task-([ab])$/, (_match, task: string) => `task ${task.toUpperCase()}`);
}

/** Each stop and the start that picked the run up again, from `night.picked_up` and `night.restarted`. */
export function restartsOf(events: readonly NightEvent[]): RestartFact[] {
  const found: RestartFact[] = [];
  events.forEach((event, index) => {
    if (!RESTARTS.has(event.type)) return;
    const stopped = events.slice(0, index).findLast((before) => !START_LINES.has(before.type));
    const next = event.type === 'night.picked_up' ? strings(event.data, 'next')[0] : undefined;
    const step = next === undefined ? -1 : (NIGHT_STEPS as readonly string[]).indexOf(next);
    const rest = events.slice(index + 1);
    const until = rest.findIndex((later) => RESTARTS.has(later.type));
    const redoneStages = (until < 0 ? rest : rest.slice(0, until))
      .filter((later) => later.type === 'file.stage_redone')
      .map((later) => `${stageWords(str(later.data, 'stage') ?? 'a stage')} on ${str(later.data, 'file') ?? 'a file'}`);
    found.push({
      ...(stopped === undefined ? {} : { stoppedAt: stopped.at }),
      pickedUpAt: event.at,
      ...(step < 0 || next === undefined ? {} : { step: step + 1, stepName: STEP_WORDS[next] ?? next }),
      steps: NIGHT_STEPS.length,
      redoneStages,
    });
  });
  return found;
}

function restartWords(restart: RestartFact, events: readonly NightEvent[]): ProblemWords {
  const startLines = events.filter((event) => START_LINES.has(event.type) || RESTARTS.has(event.type) || event.type === 'file.stage_redone');
  const near = startLines.filter((event) => event.at >= (restart.stoppedAt ?? restart.pickedUpAt) && Date.parse(event.at) - Date.parse(restart.pickedUpAt) < MINUTE_MS);
  const detailLines = near.filter((event) => event.message !== undefined).map((event) => `${localTime(event.at)} ${event.message ?? ''}`);
  if (restart.stoppedAt === undefined) {
    const finished = events.some((event) => event.type === 'night.finished');
    return {
      kind: 'restart',
      subject: restart.pickedUpAt,
      text: () => 'the run started over: an earlier start of it had left nothing to pick up',
      cost: () => "nothing in this run's records",
      outcome: finished ? 'fixed: this start ran to the end' : NOT_FIXED,
      detailLines,
    };
  }
  const redone = events.findLast((event) => event.type === 'night.redone');
  const count = num(redone?.data, 'count') ?? 0;
  const from = restart.step === undefined ? 'from the beginning' : `from step ${String(restart.step)} of ${String(restart.steps)} (${restart.stepName ?? ''})`;
  const down = durationText(Math.max(0, Date.parse(restart.pickedUpAt) - Date.parse(restart.stoppedAt)));
  const stages = restart.redoneStages.length === 0 ? '' : `, and ${restart.redoneStages.join(', ')} started over`;
  return {
    kind: 'restart',
    subject: restart.pickedUpAt,
    text: () => `the run stopped (its last record at ${localTime(restart.stoppedAt ?? '')}) and picked up again ${from}`,
    cost: () => `${down} down${stages}`,
    outcome: count === 0 ? 'fixed: it carried on, and no finished step ran twice' : `fixed, but ${plural(count, 'finished step')} ran again`,
    detailLines,
  };
}

function handbackWords(file: FileFact, handback: HandbackFact): ProblemWords {
  return {
    kind: 'handback',
    subject: `${file.file} ${handback.task}`,
    text: () => `the Prover sent task ${handback.task} on ${file.file} back to the Writer ${times(handback.count)}, because its check \u201c${handback.check}\u201d failed`,
    cost: () => `${plural(handback.count, 'more Writer run')}${handback.costUsd > 0 ? ` ($${handback.costUsd.toFixed(2)})` : ''}`,
    outcome: handback.fixed ? 'fixed: the last try passed' : NOT_FIXED,
    detail: handback.reason,
  };
}

function fileProblems(file: FileFact): ProblemWords[] {
  const found: ProblemWords[] = [];
  const reason = file.reason ?? 'no reason recorded';
  const open = file.waiting.filter((note) => note.decision?.status !== 'approved').length;
  const status: Readonly<Record<string, Omit<ProblemWords, 'kind' | 'cost' | 'detail'>>> = {
    awaiting_approval: {
      text: () => `the file ${file.file} waits for a person: the tests cannot catch ${plural(file.waiting.length, 'planted bug')} in it`,
      outcome: open === 0 && file.waiting.length > 0 ? 'fixed since: a person decided on them' : 'not fixed: it waits for you (Needs you)',
    },
    gave_up: { text: () => `the crew gave up on ${file.file}`, outcome: 'not fixed (Needs you)' },
    refused: { text: () => `the crew refused ${file.file}`, outcome: 'not fixed (Needs you)' },
    stopped: { text: () => `the file ${file.file} was stopped part-way`, outcome: 'not fixed (Needs you)' },
    unfinished: { text: () => `the file ${file.file} never finished`, outcome: 'not fixed (Needs you)' },
  };
  const words = status[file.status];
  if (words !== undefined) found.push({ ...words, kind: 'file', subject: file.file, cost: () => 'its pull request this run', detail: reason });
  return found;
}

function problemsOf(events: readonly NightEvent[], files: readonly FileFact[], restarts: readonly RestartFact[]): Problem[] {
  const problems = new Problems();
  events.forEach((event, index) => {
    const words = PROBLEM_WORDS[event.type]?.(event, () => events.slice(index + 1));
    if (words !== undefined) problems.add(words, event.at);
  });
  for (const restart of restarts) problems.add(restartWords(restart, events), restart.stoppedAt ?? restart.pickedUpAt, restart.pickedUpAt);
  const at = (file: FileFact): string => file.finishedAt ?? events.findLast((event) => str(event.data, 'fileId') === file.fileId)?.at ?? '';
  for (const file of files) {
    for (const handback of file.handbacks) problems.add(handbackWords(file, handback), handback.from, handback.to);
    for (const words of fileProblems(file)) problems.add(words, at(file));
  }
  return problems.list();
}

// ---- the test-strength map ---------------------------------------------------------------------------------------

/** One file of survey.json as the survey writes it (`SurveyResult`): no file id, and shared across runs. */
interface SurveyJsonFile {
  readonly repo: string;
  readonly file: string;
  readonly status: string;
  readonly total: number;
  readonly caught: number;
  readonly notCaught: number;
  readonly score: number | null;
  readonly weakest?: readonly { readonly functionName: string; readonly notCaught: number; readonly example: string }[];
  /** The runs whose parts measured it: their folders keep the parts. */
  readonly runs?: readonly string[];
  readonly measuredBy?: readonly { readonly run: string }[];
}

function score(caught: number, notCaught: number): number | null {
  const total = caught + notCaught;
  return total === 0 ? null : Math.round((caught / total) * 1000) / 10;
}

/**
 * The folders that keep a survey file's parts: `survey/<fileId>` in each run that measured it, beside this run (a part
 * may be in an earlier run's folder), with the file id the survey names the folder with.
 */
function partFolders(runDir: string, file: SurveyJsonFile, repos: readonly string[]): string[] {
  const fileId = surveyFileId(idPrefixFor(file.repo, repos), file.file);
  const runs = file.measuredBy?.map((entry) => entry.run) ?? file.runs ?? [basename(runDir)];
  return [...new Set(runs)].map((run) => join(dirname(runDir), run, 'survey', fileId));
}

/** A function's own score from its file's survey parts; undefined when they cannot be found. */
function spotScore(runDir: string, file: SurveyJsonFile, repos: readonly string[], functionName: string): number | undefined {
  let folders: string[];
  try {
    folders = partFolders(runDir, file, repos);
  } catch {
    // A repo the file-id rule cannot name (not github.com/OWNER/NAME): no parts to find, the line stays without it.
    return undefined;
  }
  const found = new Map<string, Mutant>();
  for (const folder of folders) for (const [key, mutant] of mutantsOf(folder)) found.set(key, mutant);
  const mutants = [...found.values()].filter((mutant) => mutant.functionName === functionName);
  const caught = mutants.filter((mutant) => mutant.verdict === 'caught').length;
  const notCaught = mutants.filter((mutant) => mutant.verdict === 'not_caught').length;
  return score(caught, notCaught) ?? undefined;
}

/**
 * The test-strength map from the run's survey.json: the five weakest spots and the bug of the night. `repos` are the
 * run's targets (the file ids depend on them all); the survey's own repos count too.
 */
export function surveyOf(runDir: string, repos: readonly string[] = []): SurveyFact | undefined {
  const path = join(runDir, 'survey.json');
  if (!existsSync(path)) return undefined;
  const survey = JSON.parse(readFileSync(path, 'utf8')) as { files?: SurveyJsonFile[]; notSurveyed?: number | unknown[] };
  const files = survey.files ?? [];
  const targets = [...new Set([...repos, ...files.map((file) => file.repo)])];
  const done = files.filter((file) => file.status === 'done' && file.score !== null);
  const caught = done.reduce((sum, file) => sum + file.caught, 0);
  const mutants = done.reduce((sum, file) => sum + file.caught + file.notCaught, 0);
  const spots = done
    .flatMap((file) => (file.weakest ?? []).map((spot) => ({ file, spot })))
    .sort((a, b) => b.spot.notCaught - a.spot.notCaught)
    .slice(0, 5)
    .map(({ file, spot }): WeakSpot => {
      const own = spotScore(runDir, file, targets, spot.functionName);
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
  const unknown: Partial<Record<FactPart, string>> = {};
  // One part that throws is left out with why; the rest of the facts, and of the report, stand.
  const part = <T>(name: FactPart, fallback: T, work: () => T): T => {
    try {
      return work();
    } catch (error) {
      unknown[name] = whyOf(error);
      return fallback;
    }
  };
  const files = part<FileFact[]>('files', [], () => {
    const projects = new Map<string, string>();
    for (const event of events.filter((item) => item.type === 'scout.repo')) {
      const repo = str(event.data, 'repo');
      const project = str(event.data, 'project');
      if (repo !== undefined && project !== undefined) projects.set(repo, project);
    }
    const sonar: SonarContext = { issues: planIssues(runDir), ruleNames: ruleNamesOf(events), projects };
    return buildFiles(events).map((build) => fileFact(build, runDir, options.decisions, sonar));
  });
  // A pull request whose gate is still pending holds its fix too: the report counts it, and says the gate is pending.
  const fixed = files.filter((file) => FIXED_STATUSES.has(file.status));
  const repos = [...new Set([...events.filter((event) => event.type === 'scout.repo').map((event) => str(event.data, 'repo') ?? ''), ...files.map((file) => file.repo)])].filter(
    (repo) => repo !== '',
  );
  const waitingMutants = files.reduce((sum, file) => sum + file.waiting.filter((note) => note.decision?.status !== 'approved').length, 0);
  const notFixedFiles = files.filter((file) => !FIXED_STATUSES.has(file.status));
  const prs = files.filter((file) => file.prNumber !== undefined && FIXED_STATUSES.has(file.status));
  const survey = part('survey', undefined, () => surveyOf(runDir, repos));
  const crewCommit = str(started?.data, 'commit');
  const kind = runKind(started, basename(runDir), events);
  const restarts = part<RestartFact[]>('restarts', [], () => restartsOf(events));
  const hours = part<HourFact[]>('hours', [], () => hoursOf(events, startAt, endAt));
  const problems = part<Problem[]>('problems', [], () => problemsOf(events, files, restarts));
  const cost = part<CostFact>('cost', { tirionUsd: 0, writerRuns: 0, agentUsd: {}, agentCalls: {}, totalUsd: 0 }, () => costOf(events));
  const proven = prs.filter((file) => file.before !== undefined && file.afterTests !== undefined);
  const sum = (counts: (BreakCount | undefined)[]): BreakCount => ({
    caught: counts.reduce((total, count) => total + (count?.caught ?? 0), 0),
    total: counts.reduce((total, count) => total + (count?.total ?? 0), 0),
  });
  const otherFiles = notFixedFiles.filter((file) => file.status !== 'awaiting_approval').length;
  return {
    run: basename(runDir),
    kind,
    runWord: runWordOf(kind, new Date(startAt)),
    zone: zoneName(new Date(startAt)),
    repos,
    startedAt: new Date(startAt).toISOString(),
    endedAt: new Date(endAt).toISOString(),
    ...(crewCommit === undefined ? {} : { crewCommit }),
    ranMs: times.ranMs,
    activeMs: times.activeMs,
    longestGapMs: times.longestGapMs,
    ...(times.longestGapFrom === undefined ? {} : { longestGapFrom: times.longestGapFrom.toISOString() }),
    downMs: times.downMs,
    restarts,
    planted: events.filter((event) => event.type === 'breaker.result').reduce((total, event) => total + (num(event.data, 'total') ?? 0), 0),
    fixedIssues: fixed.reduce((total, file) => total + Math.max(file.issueKeys.length - file.notFixed, 0), 0),
    pullRequests: prs.length,
    gatesPassed: prs.filter((file) => file.gate?.state === 'passed').length,
    ...(proven.length === 0 ? {} : { testsBefore: sum(proven.map((file) => file.before)), testsAfter: sum(proven.map((file) => file.afterTests)) }),
    refusedFiles: notFixedFiles.length,
    files,
    problems,
    hours,
    hoursAllWorked: hours.filter(allWorked).length,
    ...(survey === undefined ? {} : { survey }),
    cost,
    needsYouItems: prs.length + files.filter((file) => file.waiting.some((note) => note.decision?.status !== 'approved')).length + otherFiles,
    needsYouMinutes: prs.length * REVIEW_MINUTES.pullRequest + waitingMutants * REVIEW_MINUTES.mutant + otherFiles * REVIEW_MINUTES.file,
    ...(Object.keys(unknown).length === 0 ? {} : { unknown }),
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
