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
import { EVENTS_FILE, type JsonObject, NIGHT_LOG_FILE, type NightEvent, readEvents } from '../log.ts';
import type { MutantDecision } from '../state/approvals.ts';
import { SONARCLOUD_URL } from '../tools/sonarqube.ts';
import { RULE_ID as SURVIVING_MUTANT_RULE } from '../tools/stryker-to-sonar.ts';
import { type Mutant, describeMutant } from '../tools/stryker.ts';
import { durationText } from '../workflow/clock.ts';
import { idPrefixFor } from '../workflow/practice-scout.ts';
import { surveyFileId } from '../workflow/survey.ts';
import { type Confirmed, type FixedBy, type FixedElsewhere, type IssueAnswer, readConfirmed } from './confirm.ts';
import { nightTimes } from './night-time.ts';
import { dateIn, hhmmIn, hourIn, hourStartIn, isZone, machineZone, zoneForOffset, zoneName } from './when.ts';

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

/** A CI check that failed on a pull request's head commit, and why in its own words (its error annotation). */
export interface CheckFact {
  readonly name: string;
  readonly why?: string;
}

/** One open SonarQube issue on a pull request, as SonarQube words it. */
export interface GateIssue {
  readonly rule: string;
  readonly line?: number;
  readonly message: string;
}

/**
 * The newest reading of a pull request, by the Gatekeeper or by watch mode: the CI checks on its head commit and
 * SonarQube's quality gate are kept apart, with the open issues SonarQube shows on it.
 */
export interface GateFact {
  /** The reading as a whole: passed only when the checks passed, the gate passed and no issue is open. */
  readonly state: string;
  /** SonarQube's quality gate: OK, ERROR, NONE, or unknown when the records do not say. */
  readonly gate: string;
  readonly sha: string;
  /** Open SonarQube issues on the pull request. */
  readonly issues: number;
  readonly at: string;
  /** Who read it: the Gatekeeper or watch mode. */
  readonly by: 'gatekeeper' | 'watch';
  /** The CI checks on the head commit. */
  readonly checks: 'passed' | 'failed' | 'pending' | 'unknown';
  readonly failedChecks: readonly CheckFact[];
  /** The open issues one by one, when the records keep them. */
  readonly issueList: readonly GateIssue[];
}

/** One hand-back, with its own reason: each hand-back keeps its own, never another's. */
export interface HandbackItem {
  /** When the Writer run it started began (ISO-8601). */
  readonly at: string;
  /** The check that failed, in its own words (`only allowed files changed`). */
  readonly check: string;
  /** What that check said, in its own words (`task A changed nothing`); empty when it said nothing more. */
  readonly detail: string;
}

export interface HandbackFact {
  readonly task: string;
  readonly count: number;
  /** Each hand-back in order, with its own reason: one per extra Writer run. */
  readonly backs: readonly HandbackItem[];
  /**
   * The check the task's first failed verdict failed: the network's line names it when Tirion could not start. It is
   * no hand-back's reason; each hand-back's own is in `backs`.
   */
  readonly firstFailedCheck?: string;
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

/** What became of a pull request after the night, from confirmed.json (`npm run confirm`): SonarQube's word on its issues. */
export interface AfterMerge {
  /** GitHub's state when it was asked: OPEN, MERGED, or CLOSED (closed without merging). */
  readonly state: 'OPEN' | 'MERGED' | 'CLOSED';
  /** Issues SonarQube closed as FIXED after the merge. */
  readonly fixed: number;
  /** Issues still open on main, whose newest analysis has the merge. */
  readonly stillOpen: number;
  /** Issues whose merge main's newest analysis does not have yet. */
  readonly waiting: number;
  /** Issues SonarQube closed as FIXED, but after another pull request's merge: that one fixed them. */
  readonly fixedElsewhere?: number;
  /** When GitHub says it was merged, or closed without merging (ISO-8601). */
  readonly at?: string;
}

/** A Tirion run that stopped early (`writer.finished` with status failed). */
export interface WriterStop {
  readonly task: string;
  readonly at: string;
  /** It had left a command running in the background (its stderr or its transcript names one still running). */
  readonly background: boolean;
  readonly costUsd: number;
}

/** A cause found after the night (found-later.json): its files are taken out of the cause they were under. */
export interface FoundLater {
  readonly title: string;
  /** What happened, in plain words. */
  readonly whatHappened: string;
  /** The repo its files are in (`actual`, or `github.com/o/actual`); any repo when absent. */
  readonly repo?: string;
  readonly files: readonly string[];
}

export interface FileFact {
  readonly fileId: string;
  readonly file: string;
  readonly repo: string;
  readonly issueKeys: readonly string[];
  /** Issues the fix changed nothing for (`file.issue_not_fixed`). */
  readonly notFixed: number;
  /** The issues its fix is for, by rule (the run's plan.json says each issue's rule). */
  readonly rules: readonly RuleCount[];
  /**
   * The issues its fix is for, one by one, as SonarQube words them (no keys: the report shows none); with confirmed.json
   * every issue of the plan, each with SonarQube's answer after the merge.
   */
  readonly issues: readonly {
    readonly rule?: string;
    readonly line?: number;
    readonly message: string;
    readonly answer?: IssueAnswer;
    /** The answer in words, when it names another pull request: `still open after this merge, fixed later by cron-parser #8`. */
    readonly said?: string;
  }[];
  /** Its pull request after the night, when confirmed.json says. */
  readonly afterMerge?: AfterMerge;
  /**
   * The run gave it up with no pull request, and it was already fixed before the run started: these pull requests (an
   * earlier run's) fixed its issues and were merged before, but SonarQube's analysis of main was older than the merge.
   */
  readonly alreadyFixedBy?: readonly FixedBy[];
  /** The cause found after the night it belongs to, with its index in found-later.json. */
  readonly foundLater?: FoundLater & { readonly index: number };
  /** Why its pull request was closed without merging, as found-later.json says (`its new regex was as slow as the old one`). */
  readonly closedWhy?: string;
  /** Its Tirion runs that stopped early. */
  readonly writerStops: readonly WriterStop[];
  /** Its Tirion runs that finished, stopped early or not. */
  readonly writerFinished: number;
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
  /**
   * The provider each finished Writer run used, as Tirion's own stream names it (`claude_code`); empty for a run whose
   * stream does not say.
   */
  readonly writerProviders: readonly string[];
  readonly costUsd: number;
  /** Mutants filed in the approval inbox by this run. */
  readonly waiting: readonly MutantNote[];
  /** Mutants the start-fix gate counted as approved by a person in this run. */
  readonly approved: readonly MutantNote[];
  /** Its Writer runs that failed on a network error; absent when none did. */
  readonly network?: NetworkTrace;
  /** Why its pull request's gate fails, in plain words, when it does. */
  readonly gateFinding?: string;
  /** It did some work this run (planted bugs counted, a Writer run, a commit): a file the clock stopped was part-way. */
  readonly started: boolean;
  /** How far it got, in plain words, when it did not finish (`its tests were proven`). */
  readonly progress?: string;
  /** Its pull request is ready to merge: the checks passed, the gate passed and SonarQube shows no open issue. */
  readonly ready: boolean;
}

/** A file's Writer runs that could not reach the network (their stderr names a network error). */
export interface NetworkTrace {
  /** Each of those runs: when it ended (ISO-8601), its task, and its error in its own words (`host not found`). */
  readonly runs: readonly { readonly at: string; readonly task: string; readonly error: string }[];
  /** The most common error. */
  readonly error: string;
  /** The file ended with nothing, and its last Writer run was one of them. */
  readonly lost: boolean;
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
  /** Short lines of its own under it in the details, one each: every hand-back with its time, check and why. */
  readonly lines?: readonly string[];
  /** When it happened, said in place of its time span (`22 Dec 17:37`, a merge after the night). */
  readonly when?: string;
  /** The cause it belongs to (`CauseFact.kind`): the report groups the lines by it. */
  readonly cause: string;
  /** The crew working as designed (a hand-back that ended in a pass, a restart that redid nothing), not a problem. */
  readonly routine: boolean;
}

/** One cause of what went wrong: one line in the report, with how many files and what it cost. */
export interface CauseFact {
  readonly kind: string;
  /** What happened, in plain words. */
  readonly text: string;
  /** What it cost. */
  readonly cost: string;
  /** Whether it is fixed, or what happens next. */
  readonly outcome: string;
  /** The files it cost their pull request this run. */
  readonly files: readonly string[];
  /** What the Writer runs of those files cost. */
  readonly costUsd: number;
  readonly count: number;
  readonly first: string;
  readonly last: string;
  /** The report shows its time span (a network drop, a restart). */
  readonly timed: boolean;
  /** Of the files Stryker failed on: how many no test reaches (Stryker's own words, or the survey's records). */
  readonly unreached?: number;
}

/** One kind of the crew working as designed, counted. */
export interface RoutineFact {
  readonly kind: string;
  readonly text: string;
  readonly count: number;
}

/**
 * What one drop of the network stopped, counted for that drop alone: a number said beside a drop's time is that drop's
 * own number, never the night's (Run 3's 04:19 drop stopped 15 reads of a pull request, its 01:17 drop 1).
 */
export interface NetworkDropCounts {
  /** Writer runs that could not reach the network in this drop. */
  readonly writerRuns: number;
  /** Prover agent calls that failed on the network in this drop. */
  readonly agentErrors: number;
  /** Other things it stopped, said plainly with how often (`watch mode could not read a pull request 15 times`). */
  readonly others: readonly string[];
  /** The files the crew gave up on in this drop instead of waiting (`#15 (src/x.ts)`). */
  readonly gaveUp: readonly string[];
}

/** One of the shorter drops: when it began and ended, its error, and what it stopped. */
export interface NetworkDrop extends NetworkDropCounts {
  readonly at: string;
  readonly to: string;
  readonly error: string;
}

/**
 * When the network was down, and what it cost: from the Writer runs' stderr and the agents' errors. The top-level counts
 * are the longest drop's own; each shorter drop (`blips`) carries its own.
 */
export interface NetworkFact extends NetworkDropCounts {
  /** The longest drop. */
  readonly from: string;
  readonly to: string;
  /** The other, shorter drops, in time order: when each began, its error, and what it stopped. */
  readonly blips: readonly NetworkDrop[];
  readonly writerError?: string;
  readonly agentError?: string;
  /** The files it cost their pull request, over all the drops. */
  readonly lostFiles: readonly string[];
  /** A Writer run after the longest drop reached the network again. */
  readonly cameBack: boolean;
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
  /**
   * Set when the agents ran on Claude Code (models.provider: claude_code): their amounts are Claude Code's own
   * estimates, not charges (the Team plan pays for them).
   */
  readonly agentsOn?: 'claude_code';
  /**
   * The finished Writer runs by the provider Tirion said it ran on (`claude_code`: its Claude Code provider, on the Team
   * plan); the key is empty for runs whose stream does not say. Absent when no Writer run finished.
   */
  readonly tirionOn?: Readonly<Record<string, number>>;
}

/** A pull request whose newest reading shows planted bugs on its changed lines that no test catches. */
export interface MissedByCi {
  readonly prNumber: number;
  readonly repo: string;
  readonly prUrl?: string;
  readonly count: number;
}

/** A SonarQube issue of the Stryker converter's rule: a planted bug on the changed lines that no test catches. */
export function isSurvivingMutant(issue: Pick<GateIssue, 'rule'>): boolean {
  return issue.rule === SURVIVING_MUTANT_RULE || issue.rule.endsWith(`:${SURVIVING_MUTANT_RULE}`);
}

/** The pull requests whose newest reading has surviving-mutant issues, in the order they were opened. */
export function missedByCi(files: readonly Pick<FileFact, 'prNumber' | 'repo' | 'prUrl' | 'gate'>[]): MissedByCi[] {
  return files.flatMap((file) => {
    const count = (file.gate?.issueList ?? []).filter(isSurvivingMutant).length;
    if (file.prNumber === undefined || count === 0) return [];
    return [{ prNumber: file.prNumber, repo: file.repo, ...(file.prUrl === undefined ? {} : { prUrl: file.prUrl }), count }];
  });
}

/** What SonarQube and GitHub said after the night, counted. */
export interface ConfirmedFact {
  /** When they were asked (ISO-8601). */
  readonly at: string;
  /** Issues SonarQube closed as FIXED after the merge. */
  readonly fixed: number;
  readonly stillOpen: number;
  readonly waiting: number;
  readonly notMerged: number;
  /** The pull requests merged by then. */
  readonly merged: number;
  /** The pull requests closed without merging. */
  readonly closed: number;
  /** The files the run gave up on that SonarQube had already closed as FIXED. */
  readonly alreadyFixed: number;
}

export interface RunFacts {
  /** The run folder's name, like `2026-12-19-2129`. */
  readonly run: string;
  readonly kind: RunKind;
  /** What the report calls it: a night only when it was one and ran at night; a daytime run is a run. */
  readonly runWord: 'night' | 'run';
  /** The run's own time zone's short name, like `IST`. */
  readonly zone: string;
  /**
   * The run's own time zone, which every time in the report is said in (never the machine's): an IANA name
   * (`Asia/Kolkata`) or a fixed offset (`+05:30`), from `runZoneOf`.
   */
  readonly timeZone: string;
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
  /** The Breaker's Stryker runs on the files being fixed (`breaker.result`). */
  readonly breakerRuns: number;
  /** The survey parts the Breaker started (`survey.started`): the night's own "tonight 158 parts". */
  readonly surveyParts: number;
  /** Watch mode's checks (`watch.check`). */
  readonly watchChecks: number;
  /**
   * The SonarQube issues the crew's pull requests are for (green, or with the gate still pending). They are not fixed
   * yet: SonarQube confirms a fix only after the merge (`confirmed`).
   */
  readonly issuesInPullRequests: number;
  /** The pull requests still open for a person to merge (green, or with the gate still pending). */
  readonly pullRequests: number;
  /**
   * What SonarQube and GitHub said after the night (confirmed.json, `npm run confirm`); absent on a fresh morning. Only
   * `fixed` may be called fixed.
   */
  readonly confirmed?: ConfirmedFact;
  /** The causes found after the night (found-later.json); absent when there are none. */
  readonly foundLater?: readonly FoundLater[];
  /** Every pull request the crew opened, a failed gate's too. */
  readonly openedPullRequests: number;
  /** Of those, the ones ready to merge: the checks passed, the gate passed and no issue is open (newest reading). */
  readonly readyPullRequests: number;
  /** Of those, the ones whose SonarQube quality gate passed at the newest reading (the CI checks are counted apart). */
  readonly gatesPassed: number;
  /** The pull requests whose SonarQube quality gate failed at the newest reading. */
  readonly gatesFailed: readonly number[];
  /** The pull requests that need a look: a failed gate, a failed check, or new issues SonarQube found in the fix. */
  readonly needsLook: readonly number[];
  /** The best fix for the comic strip: a fix SonarQube confirmed after the merge, else a pull request ready to merge. */
  readonly bestFix?: { readonly prNumber: number; readonly repo: string; readonly file: string };
  /** The planted bugs that wait for a person's decision, and in how many files. */
  readonly waitingMutants: number;
  readonly waitingFiles: number;
  /** The planted bugs the tests caught before the Writer's tests, over the fixed files. */
  readonly testsBefore?: BreakCount;
  /** And after them. */
  readonly testsAfter?: BreakCount;
  /**
   * The planted bugs CI then found on the pull requests' changed lines that no test catches: the surviving-mutant issues
   * of each pull request's newest reading (its gate fails on them). Absent when no newest reading has one.
   */
  readonly testsMissedByCi?: { readonly count: number; readonly prs: readonly MissedByCi[] };
  /** Files the crew did not fix: refused, waiting for a person, gave up or stopped. */
  readonly refusedFiles: number;
  readonly files: readonly FileFact[];
  /** Every finding, file by file: the details under "What went wrong". */
  readonly problems: readonly Problem[];
  /** What went wrong, one line per cause, the costliest first. */
  readonly causes: readonly CauseFact[];
  /** The crew working as designed, counted. */
  readonly routine: readonly RoutineFact[];
  /** When the network was down; absent when it never was. */
  readonly network?: NetworkFact;
  readonly hours: readonly HourFact[];
  /** The clock hours in which Tirion, SonarQube and the Omega agents all worked. */
  readonly hoursAllWorked: number;
  readonly survey?: SurveyFact;
  readonly cost: CostFact;
  /** The things in "Needs you": pull requests to review, files with mutants to decide on, pull requests whose gate fails. */
  readonly needsYouItems: number;
  /** About how long "Needs you" takes a person, rounded to 5 minutes: an estimate is never more exact than that. */
  readonly needsYouMinutes: number;
  /** The same, in hours and minutes: `2 h 25 min`. */
  readonly needsYouTime: string;
  /** When the report is written again after the run: when, and when the first report was written and whether it was sent. */
  readonly rewrite?: { readonly at: string; readonly firstAt: string; readonly firstSent: boolean };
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
  /**
   * Why a failed check failed, in its own words, read from GitHub for a run whose records do not keep it: by
   * `checkKey(prUrl, sha, name)`.
   */
  readonly checkWhys?: ReadonlyMap<string, string>;
  /** When this report is written (ISO-8601): a run that already wrote its report says it is written again. */
  readonly writtenAt?: string;
  /** Only the records up to this moment (ISO-8601): the facts as they stood then, for the Night Board's replay. */
  readonly until?: string;
}

/** The key of one failed check in `FactsOptions.checkWhys`. */
export function checkKey(prUrl: string, sha: string, name: string): string {
  return `${prUrl}@${sha}:${name}`;
}

/** An estimate of minutes, rounded to 5: never more exact than an estimate can be. */
export function roundEstimate(minutes: number): number {
  return Math.round(minutes / 5) * 5;
}

/** `2 h 25 min`, `25 min`, `2 h`. */
export function minutesText(minutes: number): string {
  return durationText(Math.max(0, minutes) * 60_000);
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** A person's minutes for each item of "Needs you". */
export const REVIEW_MINUTES = { pullRequest: 10, mutant: 2, failedGate: 10 } as const;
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

/** A night only when it was one and started at night (18:00 to 05:59 in its own zone); any other run is a run. */
function runWordOf(kind: RunKind, start: Date, zone: string): 'night' | 'run' {
  const hour = hourIn(start, zone);
  return kind === 'night' && (hour >= 18 || hour < 6) ? 'night' : 'run';
}

// ---- the run's files ---------------------------------------------------------------------------------------------

interface Verdict {
  readonly task: string;
  /** When the Prover gave it (ms). */
  readonly at: number;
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
  /** Why it could not, the last time, in its own words. */
  agentDownWhy?: string;
  /** Each finished Writer run, in order, and whether it failed. */
  writerEnds: { task: string; label: string; at: number; failed: boolean }[];
  /** The findings the gate handed back last (`gatekeeper.handback`). */
  gateReasons: string[];
  /** Each gate hand-back: when, and its findings. */
  gateHandbacks: { at: number; reasons: string[] }[];
  /** It did some work: planted bugs counted, a Writer run, a commit. */
  worked: boolean;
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
    writerEnds: [],
    gateReasons: [],
    gateHandbacks: [],
    worked: false,
  };
}

/** A check's conclusion that is not a pass, as a reading's line names it (`"Tests" failure`). */
const FAILED_CHECK = /"([^"]+)" (failure|failed|cancelled|timed_out|action_required|startup_failure|stale)\b/g;
const CHECKS_PASSED = /\b(\d+) of (\d+) checks passed\b/;
const SONAR_GATE = /\bSonarQube gate (\w+)/;
const OPEN_ISSUES = /\b(\d+) open issues?\b/;

function checkFacts(data: JsonObject | undefined): CheckFact[] | undefined {
  if (!Array.isArray(data?.failedChecks)) return undefined;
  return objects(data, 'failedChecks').flatMap((item) => {
    const name = str(item, 'name');
    const why = str(item, 'why');
    return name === undefined ? [] : [{ name, ...(why === undefined ? {} : { why }) }];
  });
}

function issueFacts(data: JsonObject | undefined): GateIssue[] | undefined {
  const value = data?.issueDetails;
  if (!Array.isArray(value)) return undefined;
  return objects(data, 'issueDetails').map((item) => {
    const line = num(item, 'line');
    return { rule: str(item, 'rule') ?? '?', ...(line === undefined ? {} : { line }), message: str(item, 'message') ?? '' };
  });
}

/**
 * One reading of a pull request (`gatekeeper.gate` or `watch.pr`), from its data, or from its line where older records
 * kept less (`2 of 2 checks passed; "Tests" failure; SonarQube gate OK; 2 open issues`). What neither says is taken from
 * the reading before it on the same commit.
 */
export function readingOf(event: NightEvent, by: GateFact['by'], before: GateFact | undefined): GateFact {
  const data = event.data;
  const message = event.message ?? '';
  const state = str(data, 'state') ?? 'unknown';
  const sha = str(data, by === 'watch' ? 'headSha' : 'sha') ?? str(data, 'sha') ?? before?.sha ?? '';
  const same = before !== undefined && before.sha === sha ? before : undefined;
  const named = [...message.matchAll(FAILED_CHECK)].map((match) => match[1] ?? '');
  const failedNames = [...new Set([...strings(data, 'failed'), ...named])];
  const failedChecks = checkFacts(data) ?? failedNames.map((name) => ({ name, ...whyFrom(same, name) }));
  const counts = CHECKS_PASSED.exec(message);
  let checks: GateFact['checks'] = 'unknown';
  const saidChecks = str(data, 'checks');
  if (saidChecks === 'passed' || saidChecks === 'failed' || saidChecks === 'pending') checks = saidChecks;
  else if (failedChecks.length > 0) checks = 'failed';
  else if (state === 'pending') checks = 'pending';
  else if (counts !== null) checks = counts[1] === counts[2] ? 'passed' : 'pending';
  else if (state === 'passed') checks = 'passed';
  else if (same !== undefined) checks = same.checks;
  const rawGate = data?.gate;
  const gate = typeof rawGate === 'string' ? rawGate : (SONAR_GATE.exec(message)?.[1] ?? (rawGate === null ? 'unknown' : (same?.gate ?? 'unknown')));
  const rawIssues = data?.issues;
  const counted = OPEN_ISSUES.exec(message)?.[1];
  let issues = same?.issues ?? 0;
  if (Array.isArray(rawIssues)) issues = rawIssues.length;
  else if (typeof rawIssues === 'number') issues = rawIssues;
  else if (counted !== undefined) issues = Number(counted);
  const issueList = issueFacts(data) ?? (same !== undefined && same.issues === issues ? same.issueList : []);
  return { state, gate, sha, issues, at: event.at, by, checks, failedChecks, issueList };
}

function whyFrom(before: GateFact | undefined, name: string): { why?: string } {
  const why = before?.failedChecks.find((check) => check.name === name)?.why;
  return why === undefined ? {} : { why };
}

/** SonarQube's quality gate passed: OK, or not read where the checks (which carry the gate) passed. */
export function gatePassed(gate: GateFact): boolean {
  return gate.gate === 'OK' || (gate.gate === 'unknown' && gate.state === 'passed' && gate.checks !== 'failed');
}

/** Why a pull request is not ready, from its newest reading; undefined when it is ready, or its reading is not finished. */
export function pullRequestProblem(file: Pick<FileFact, 'prNumber' | 'gate'> & { readonly afterMerge?: AfterMerge }): 'gate_failed' | 'check_failed' | 'new_issues' | undefined {
  const gate = file.gate;
  // A pull request merged or closed since needs no look: what became of it is its own line.
  if (file.afterMerge !== undefined && file.afterMerge.state !== 'OPEN') return undefined;
  if (file.prNumber === undefined || gate === undefined || gate.state === 'pending' || gate.state === 'unknown') return undefined;
  if (gate.gate === 'ERROR') return 'gate_failed';
  if (gate.checks === 'failed') return 'check_failed';
  if (gate.issues > 0) return 'new_issues';
  return gate.state === 'failed' ? 'gate_failed' : undefined;
}

/** Ready to merge: its checks passed, its gate passed and SonarQube shows no open issue on it. */
export function isReady(file: Pick<FileFact, 'prNumber' | 'gate'>): boolean {
  const gate = file.gate;
  return file.prNumber !== undefined && gate !== undefined && gate.checks === 'passed' && gatePassed(gate) && gate.issues === 0;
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
    file.worked = true;
    const sha = str(event.data, 'commit');
    if (sha !== undefined) file.commits.push({ task: str(event.data, 'task') ?? '?', sha });
  },
  'gatekeeper.pr': (file, event) => {
    file.prNumber = num(event.data, 'prNumber') ?? file.prNumber;
    file.prUrl = str(event.data, 'url') ?? file.prUrl;
  },
  'gatekeeper.gate': (file, event) => {
    file.prNumber = num(event.data, 'prNumber') ?? file.prNumber;
    file.gate = readingOf(event, 'gatekeeper', file.gate);
  },
  // Watch mode's reading is as good as the Gatekeeper's: the newest one stands, whoever made it.
  'watch.pr': (file, event) => {
    const state = str(event.data, 'state');
    if (state === 'passed' || state === 'failed' || (state === 'pending' && file.gate === undefined)) {
      file.prNumber = num(event.data, 'prNumber') ?? file.prNumber;
      file.gate = readingOf(event, 'watch', file.gate);
    }
  },
  'breaker.result': (file, event) => {
    file.worked = true;
    const label = str(event.data, 'label') ?? '';
    if (!label.startsWith('mutants-b') && !label.startsWith('mutants-g')) return;
    const total = num(event.data, 'total') ?? 0;
    file.afterFix = { caught: num(event.data, 'caught') ?? 0, total };
  },
  'prover.verdict': (file, event, at) => {
    const counts = VERDICT_COUNTS.exec(event.message ?? '');
    file.verdicts.push({
      task: str(event.data, 'task') ?? '?',
      at,
      passed: event.data?.passed === true,
      reasons: strings(event.data, 'reasons'),
      counts: { passed: Number(counts?.[1] ?? 0), failed: Number(counts?.[2] ?? 0), skipped: Number(counts?.[3] ?? 0) },
    });
  },
  'prover.agent_reasons': (file, event) => {
    file.agentReasons = strings(event.data, 'reasons');
  },
  'prover.agent_unavailable': (file, event) => {
    file.agentDown = true;
    file.agentDownWhy = event.message ?? '';
  },
  'gatekeeper.handback': (file, event, at) => {
    file.gateReasons = strings(event.data, 'reasons');
    file.gateHandbacks.push({ at, reasons: file.gateReasons });
  },
  'prover.mutant_reasons': (file, event) => {
    for (const item of objects(event.data, 'mutants')) {
      const place = str(item, 'mutant');
      const why = str(item, 'why');
      if (place !== undefined && why !== undefined) file.mutantReasons.set(place, why);
    }
  },
  'writer.started': (file, event, at) => {
    file.worked = true;
    file.writerLabels.push({ task: str(event.data, 'task') ?? '?', label: str(event.data, 'label') ?? '', at });
  },
  'writer.finished': (file, event, at) => {
    const status = str(event.data, 'status');
    const failed = status === undefined ? (num(event.data, 'exitCode') ?? 0) !== 0 : status !== 'succeeded';
    file.writerEnds.push({ task: str(event.data, 'task') ?? '?', label: str(event.data, 'label') ?? '', at, failed });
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
    ? `the Prover agent gave no reason: ${agentDownWords(build.agentDownWhy ?? '')}; its check only says the tests still miss it`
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

/** Why the Prover agent could not run, in plain words. */
function agentDownWords(message: string): string {
  const network = networkError(message);
  if (network !== undefined) return `it could not be reached (“${network}”: the network was down)`;
  if (/max_tokens/.test(message)) return 'its answer was cut off at max_tokens';
  return /price-table entry|no price for/.test(message) ? "its model has no price in the budget's price table" : 'it could not run for this file';
}

/**
 * The words that name a network error. gh is written in Go, and a dropped connection reaches it as Go's own words: `read
 * tcp [::1]:60751->[::2]:443: read: connection reset by peer`, `dial tcp: lookup api.github.com: no such host`, `i/o
 * timeout`, `TLS handshake timeout` (Run 3, 01:17 and 06:35). `read tcp` also names the line the log cut short
 * (`read: connection rese…`).
 */
const NETWORK_ERROR =
  /host not found|error sending request|fetch failed|getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|socket hang up|network is unreachable|could not resolve host|check your internet connection|read tcp|dial tcp|write tcp|connection reset by peer|i\/o timeout|TLS handshake timeout|no such host/i;

/**
 * The words that name a network error in an agent's or a tool's own message (`host not found`); undefined for any other
 * error. The crew matches the full error; the report matches what the log kept, which may be cut short.
 */
export function networkError(text: string): string | undefined {
  return NETWORK_ERROR.exec(text)?.[0];
}

/** What a Writer run wrote to stderr: its result.json's stderr tails and its stderr files. */
function writerStderr(runDir: string, fileId: string, label: string): string {
  const dir = join(runDir, 'files', fileId, `writer-${label}`);
  if (!existsSync(dir)) return '';
  const texts: string[] = [];
  for (const name of readdirSync(dir)) {
    try {
      if (name.endsWith('.stderr.txt')) texts.push(readFileSync(join(dir, name), 'utf8'));
      if (name !== 'result.json') continue;
      const result = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { attempts?: { stderrTail?: unknown }[] };
      for (const attempt of result.attempts ?? []) if (typeof attempt.stderrTail === 'string') texts.push(attempt.stderrTail);
    } catch {
      // A file this code cannot read says nothing about the network.
    }
  }
  return texts.join('\n');
}

/** A transcript's own provider: the `provider` its `stream_header` names. */
function headerProvider(path: string): string | undefined {
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.includes('"stream_header"')) continue;
    try {
      const event = JSON.parse(line) as { type?: unknown; data?: { provider?: unknown } };
      if (event.type === 'stream_header' && typeof event.data?.provider === 'string') return event.data.provider;
    } catch {
      // A line that is not JSON names no provider.
    }
  }
  return undefined;
}

/**
 * The provider a Writer run used, as Tirion itself said it: its result.json's stream, else its transcript's header; empty
 * when neither says.
 */
function tirionProvider(runDir: string, fileId: string, label: string): string {
  const dir = join(runDir, 'files', fileId, `writer-${label}`);
  if (!existsSync(dir)) return '';
  try {
    const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')) as { attempts?: { stream?: { provider?: unknown } }[] };
    const said = result.attempts?.map((attempt) => attempt.stream?.provider).findLast((provider) => typeof provider === 'string');
    if (typeof said === 'string') return said;
  } catch {
    // No result.json, or one this code cannot read: the transcripts may say.
  }
  const transcripts = readdirSync(dir)
    .filter((name) => /^tirion-\d+\.jsonl$/.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  // The last attempt first.
  for (const name of transcripts) {
    try {
      const provider = headerProvider(join(dir, name));
      if (provider !== undefined) return provider;
    } catch {
      // A transcript this code cannot read says nothing.
    }
  }
  return '';
}

/** Words a Tirion run's stderr uses for a command it left running (`1 background task (#23 shell running …)`). */
const BACKGROUND_STDERR = /background task/;
/** A transcript line for a task still running when the run ended (Tirion's `lingering_reason`). */
const LINGERING = '"lingering_reason"';

/** The Tirion run had left a command running in the background: its stderr or its transcript says one still ran. */
function leftRunning(runDir: string, fileId: string, label: string): boolean {
  if (BACKGROUND_STDERR.test(writerStderr(runDir, fileId, label))) return true;
  const dir = join(runDir, 'files', fileId, `writer-${label}`);
  if (!existsSync(dir)) return false;
  return readdirSync(dir)
    .filter((name) => /^tirion-\d+\.jsonl$/.test(name))
    .some((name) => {
      try {
        return readFileSync(join(dir, name), 'utf8').includes(LINGERING);
      } catch {
        return false;
      }
    });
}

/** The file's Tirion runs that stopped early (`writer.finished` with status failed), each with what it left running. */
function writerStopsOf(build: FileBuild, runDir: string): WriterStop[] {
  return build.writerEnds
    .filter((run) => run.failed)
    .map((run) => ({
      task: run.task,
      at: new Date(run.at).toISOString(),
      background: leftRunning(runDir, build.fileId, run.label),
      costUsd: usd(build.writerCosts.get(`${run.task}:${run.label}`) ?? 0),
    }));
}

function mostCommon(items: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/** The Writer runs of a file that failed on a network error (their stderr says so), and whether the file was lost to it. */
function networkOf(build: FileBuild, runDir: string): NetworkTrace | undefined {
  const failed = build.writerEnds.flatMap((run) => {
    const error = run.failed ? networkError(writerStderr(runDir, build.fileId, run.label)) : undefined;
    return error === undefined ? [] : [{ run, error }];
  });
  if (failed.length === 0) return undefined;
  const last = build.writerEnds.at(-1);
  // Lost: it ended with nothing, and its last Writer run could not reach the network.
  const lost = statusOf(build) === 'gave_up' && build.prNumber === undefined && failed.some((item) => item.run === last);
  return {
    runs: failed.map((item) => ({ at: new Date(item.run.at).toISOString(), task: item.run.task, error: item.error })),
    error: mostCommon(failed.map((item) => item.error)),
    lost,
  };
}

const SURVIVOR_FINDING = /surviving-mutant\) on line (\d+)\b.*?changing `(.+?)` to `(.+?)`/;

/** Why a pull request's gate fails, in plain words (no issue keys), from the findings the gate handed back. */
function gateFindingOf(build: FileBuild): string | undefined {
  if (build.gate?.state !== 'failed') return undefined;
  for (const reason of build.gateReasons) {
    const survivor = SURVIVOR_FINDING.exec(reason);
    if (survivor !== null) return `a planted bug the fix left uncaught (line ${survivor[1] ?? '?'}: \`${short(survivor[2] ?? '', 40)}\` → \`${short(survivor[3] ?? '', 40)}\`)`;
  }
  const first = build.gateReasons.find((reason) => !reason.startsWith('the check '));
  return first === undefined ? undefined : short(first.replaceAll(/\bissue \S+ /g, 'issue '), 160);
}

const FIRST_RUN = /-1$/;

const NO_REASON = 'the Prover gave no reason';

/** `only allowed files changed: task A changed nothing` as its check and what the check said. */
function splitReason(reason: string): { check: string; detail: string } {
  const cut = reason.indexOf(': ');
  return cut < 0 ? { check: reason, detail: '' } : { check: reason.slice(0, cut), detail: reason.slice(cut + 2) };
}

/**
 * Why the Writer run that started at `at` was handed back: the newest failed verdict of its task, or the newest gate
 * hand-back, before it. Each hand-back keeps its own reason (Run 4's test: the first for changing nothing, the second for
 * changing the source file).
 */
function handbackItem(build: FileBuild, task: string, at: number): HandbackItem {
  const verdict = build.verdicts.findLast((item) => item.task === task && item.at <= at);
  const gate = build.gateHandbacks.findLast((item) => item.at <= at);
  const iso = new Date(at).toISOString();
  if (gate !== undefined && (verdict === undefined || verdict.passed || gate.at > verdict.at)) {
    return { at: iso, check: 'the SonarQube gate passes', detail: gate.reasons[0] ?? '' };
  }
  if (verdict === undefined || verdict.passed) return { at: iso, check: NO_REASON, detail: '' };
  return { at: iso, ...splitReason(verdict.reasons[0] ?? NO_REASON) };
}

function handbacksOf(build: FileBuild): HandbackFact[] {
  const found: HandbackFact[] = [];
  for (const task of ['A', 'B']) {
    const retries = build.writerLabels.filter((run) => run.task === task && !FIRST_RUN.test(run.label));
    const count = retries.length;
    if (count === 0) continue;
    const costMicros = [...build.writerCosts].filter(([label]) => label.startsWith(`${task}:`) && !FIRST_RUN.test(label)).reduce((sum, [, cost]) => sum + cost, 0);
    found.push({
      task,
      count,
      backs: retries.map((run) => handbackItem(build, task, run.at)),
      firstFailedCheck: splitReason(build.verdicts.find((verdict) => verdict.task === task && !verdict.passed)?.reasons[0] ?? NO_REASON).check,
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

/** The open issues the Gatekeeper's own record of a reading keeps (`gate-N.json`), for the reading on `sha`. */
function savedIssues(dir: string, sha: string): GateIssue[] {
  if (!existsSync(dir)) return [];
  const rounds = readdirSync(dir)
    .filter((name) => /^gate-\d+\.json$/.test(name))
    .sort((a, b) => Number(/\d+/.exec(b)?.[0]) - Number(/\d+/.exec(a)?.[0]));
  for (const name of rounds) {
    try {
      const saved = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { sha?: unknown; issues?: { rule?: unknown; line?: unknown; message?: unknown }[] };
      if (saved.sha !== sha) continue;
      return (saved.issues ?? []).map((issue) => ({
        rule: typeof issue.rule === 'string' ? issue.rule : '?',
        ...(typeof issue.line === 'number' ? { line: issue.line } : {}),
        message: typeof issue.message === 'string' ? issue.message : '',
      }));
    } catch {
      // A record this code cannot read keeps no issue it can show.
    }
  }
  return [];
}

/** The newest reading, with the issues the Gatekeeper's records keep and why each failed check failed, where known. */
function fullReading(build: FileBuild, dir: string, checkWhys: ReadonlyMap<string, string> | undefined): GateFact | undefined {
  const gate = build.gate;
  if (gate === undefined) return undefined;
  const issueList = gate.issueList.length === 0 && gate.issues > 0 ? savedIssues(dir, gate.sha).slice(0, gate.issues) : gate.issueList;
  const failedChecks = gate.failedChecks.map((check) => {
    const why = check.why ?? (build.prUrl === undefined ? undefined : checkWhys?.get(checkKey(build.prUrl, gate.sha, check.name)));
    return { name: check.name, ...(why === undefined ? {} : { why }) };
  });
  return { ...gate, issueList, failedChecks };
}

/** How far a file got before it stopped, in plain words; undefined when it did nothing. */
function progressOf(build: FileBuild): string | undefined {
  if (build.commits.some((commit) => commit.task === 'B')) return 'its fix was proven';
  if (build.commits.some((commit) => commit.task === 'A')) return 'its tests were proven';
  if (build.writerLabels.length > 0) return `${plural(build.writerLabels.length, 'Writer run')} started`;
  return build.worked ? 'its planted bugs were counted' : undefined;
}

function fileFact(build: FileBuild, runDir: string, options: FactsOptions, sonar: SonarContext): FileFact {
  const { decisions } = options;
  const sonarUrl = sonarUrlOf(build, sonar);
  const dir = join(runDir, 'files', build.fileId);
  const gate = fullReading(build, dir, options.checkWhys);
  const progress = progressOf(build);
  const mutants = mutantsOf(dir);
  const first = readDecision(join(dir, 'startfix-mutants-1.json'));
  const afterTests = readDecision(join(dir, 'startfix-after-task-a.json'));
  const approvedKeys = new Set([...build.approvedKeys, ...first.approved.map((mutant) => mutant.key), ...afterTests.approved.map((mutant) => mutant.key)]);
  const minutes = build.startedAt === undefined || build.finishedAt === undefined ? 0 : Math.round((build.finishedAt - build.startedAt) / MINUTE_MS);
  const network = networkOf(build, runDir);
  const gateFinding = gateFindingOf(build);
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
    ...(gate === undefined ? {} : { gate }),
    handbacks: handbacksOf(build),
    writerRuns: build.writerLabels.length,
    writerStops: writerStopsOf(build, runDir),
    writerFinished: build.writerEnds.length,
    writerProviders: build.writerEnds.map((run) => tirionProvider(runDir, build.fileId, run.label)),
    costUsd: usd(build.costMicros),
    waiting: [...new Set(build.queued)].map((key) => noteFor(key, build, mutants, decisions)),
    approved: [...approvedKeys].map((key) => filedElsewhere(runDir, noteFor(key, build, mutants, decisions))),
    ...(network === undefined ? {} : { network }),
    ...(gateFinding === undefined ? {} : { gateFinding }),
    started: build.worked,
    ...(progress === undefined ? {} : { progress }),
    ready: isReady({ ...(build.prNumber === undefined ? {} : { prNumber: build.prNumber }), ...(gate === undefined ? {} : { gate }) }),
  };
}

// ---- after the night -------------------------------------------------------------------------------------------

export const FOUND_LATER_FILE = 'found-later.json';

/** The causes found after the night (runs/<run>/found-later.json); empty when the run has none. */
export function readFoundLater(runDir: string): FoundLater[] {
  const path = join(runDir, FOUND_LATER_FILE);
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { causes?: unknown };
  if (!Array.isArray(parsed.causes)) throw new Error(`${FOUND_LATER_FILE} has no causes list`);
  return parsed.causes.map((item: unknown, index): FoundLater => {
    const cause = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    const files = Array.isArray(cause.files) ? cause.files.filter((file): file is string => typeof file === 'string') : [];
    if (typeof cause.title !== 'string' || typeof cause.whatHappened !== 'string' || files.length === 0) {
      throw new Error(`${FOUND_LATER_FILE}: cause ${String(index + 1)} needs a title, whatHappened and its files`);
    }
    return { title: cause.title, whatHappened: cause.whatHappened, ...(typeof cause.repo === 'string' ? { repo: cause.repo } : {}), files };
  });
}

/** Why a pull request was closed without merging, found after the night (found-later.json's `closed`). */
export interface ClosedWhy {
  /** The repo (`hono`, or `github.com/o/hono`). */
  readonly repo: string;
  readonly number: number;
  /** In plain words, as a clause: `its new regex was as slow as the old one`. */
  readonly why: string;
}

/** The reasons found-later.json gives for pull requests closed without merging; empty when it gives none. */
export function readClosedWhys(runDir: string): ClosedWhy[] {
  const path = join(runDir, FOUND_LATER_FILE);
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { closed?: unknown };
  if (parsed.closed === undefined) return [];
  if (!Array.isArray(parsed.closed)) throw new Error(`${FOUND_LATER_FILE}: closed must be a list`);
  return parsed.closed.map((item: unknown, index): ClosedWhy => {
    const entry = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    if (typeof entry.repo !== 'string' || typeof entry.number !== 'number' || typeof entry.why !== 'string') {
      throw new Error(`${FOUND_LATER_FILE}: closed ${String(index + 1)} needs a repo, a number and why`);
    }
    return { repo: entry.repo, number: entry.number, why: entry.why };
  });
}

/** The repo `name` names: its last part (`actual`) or all of it (`github.com/o/actual`). */
function sameRepo(repo: string, name: string | undefined): boolean {
  return name === undefined || repo === name || repo.endsWith(`/${name}`) || repo === `github.com/${name}`;
}

/**
 * A file with what was learnt after the night: its pull request's state and SonarQube's answer for each issue
 * (confirmed.json), whether it was already fixed, and the cause found later it belongs to (found-later.json).
 */
function afterNight(file: FileFact, confirmed: Confirmed | undefined, foundLater: readonly FoundLater[], sonar: SonarContext, closedWhys: readonly ClosedWhy[] = []): FileFact {
  const later = foundLater.findIndex((cause) => sameRepo(file.repo, cause.repo) && cause.files.includes(file.file));
  const closedWhy = closedWhys.find((item) => item.number === file.prNumber && sameRepo(file.repo, item.repo))?.why;
  const pr = file.prNumber === undefined ? undefined : confirmed?.pullRequests.find((item) => item.number === file.prNumber && item.repo === file.repo);
  const answers = pr === undefined ? [] : (confirmed?.issues ?? []).filter((issue) => issue.prNumber === pr.number && issue.repo === file.repo);
  const count = (answer: IssueAnswer): number => answers.filter((issue) => issue.answer === answer).length;
  const already = file.prNumber === undefined ? confirmed?.alreadyFixed.find((item) => item.repo === file.repo && item.file === file.file) : undefined;
  const issues = answers.map((issue) => {
    const plan = sonar.issues.get(issue.key);
    const said = issue.fixedBy === undefined ? undefined : fixedElsewhereWords(pr?.mergedAt, issue.fixedBy);
    return {
      ...(plan === undefined ? {} : { rule: plan.rule, ...(plan.line === undefined ? {} : { line: plan.line }) }),
      message: plan?.message ?? issue.key,
      answer: issue.answer,
      ...(said === undefined ? {} : { said }),
    };
  });
  const elsewhere = count('fixed elsewhere');
  return {
    ...file,
    ...(pr === undefined
      ? {}
      : {
          afterMerge: {
            state: pr.state,
            fixed: count('fixed'),
            stillOpen: count('still open'),
            waiting: count('waiting'),
            ...(elsewhere === 0 ? {} : { fixedElsewhere: elsewhere }),
            ...afterMergeAt(pr),
          },
          issues: issues.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
        }),
    ...(already === undefined ? {} : { alreadyFixedBy: already.fixedBy }),
    ...(closedWhy === undefined || pr?.state !== 'CLOSED' ? {} : { closedWhy }),
    ...(later < 0 || foundLater[later] === undefined ? {} : { foundLater: { ...foundLater[later], index: later } }),
    // Merged or closed by then: no longer ready to merge.
    ready: file.ready && (pr === undefined || pr.state === 'OPEN'),
  };
}

/**
 * An issue SonarQube's FIXED belongs to another pull request: `still open after this merge, fixed later by cron-parser
 * #8` (Run 1's #5 planned it; SonarQube closed it right after Run 3's #8), or `fixed before this merge, by …`.
 */
export function fixedElsewhereWords(mergedAt: string | undefined, by: FixedElsewhere): string {
  const name = `${by.repo.split('/').at(-1) ?? by.repo} #${String(by.number)}`;
  if (mergedAt !== undefined && Date.parse(mergedAt) > Date.parse(by.mergedAt)) return `fixed before this merge, by ${name}`;
  return `still open after this merge, fixed later by ${name}`;
}

/** When a pull request was merged, or closed without merging, as GitHub says. */
function afterMergeAt(pr: Confirmed['pullRequests'][number]): { at?: string } {
  const at = pr.state === 'MERGED' ? pr.mergedAt : pr.state === 'CLOSED' ? pr.closedAt : undefined;
  return at === undefined ? {} : { at };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `22 Dec 17:37` in the run's own zone: a time after the night says its day. */
export function dayAndTime(iso: string, zone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const [, month, day] = dateIn(date, zone).split('-');
  return `${String(Number(day))} ${MONTHS[Number(month) - 1] ?? ''} ${hhmmIn(date, zone)}`;
}

/** What SonarQube and GitHub said after the night, counted. */
function confirmedFactOf(confirmed: Confirmed): ConfirmedFact {
  const count = (answer: IssueAnswer): number => confirmed.issues.filter((issue) => issue.answer === answer).length;
  return {
    at: confirmed.at,
    fixed: count('fixed'),
    stillOpen: count('still open'),
    waiting: count('waiting'),
    notMerged: count('not merged'),
    merged: confirmed.pullRequests.filter((pr) => pr.state === 'MERGED').length,
    closed: confirmed.pullRequests.filter((pr) => pr.state === 'CLOSED').length,
    alreadyFixed: confirmed.alreadyFixed.length,
  };
}

/** Its pull request is still open for a person: no later word says it was merged or closed. */
export function stillOpenPr(file: Pick<FileFact, 'prNumber' | 'afterMerge'>): boolean {
  return file.prNumber !== undefined && (file.afterMerge === undefined || file.afterMerge.state === 'OPEN');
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

function hourLabel(at: number, zone: string): string {
  return `${String(hourIn(new Date(at), zone)).padStart(2, '0')}:00`;
}

/** The run hour by hour (clock hours in the run's own zone): what Tirion, SonarQube and each Omega agent did in each. */
export function hoursOf(events: readonly NightEvent[], start: number, end: number, zone: string): HourFact[] {
  const writers = writerIntervals(events, end);
  const hours: HourFact[] = [];
  for (let from = hourStartIn(start, zone); from < end; from += HOUR_MS) {
    const to = from + HOUR_MS;
    const counts = emptyHour();
    for (const event of events) {
      const at = Date.parse(event.at);
      if (at >= from && at < to) countInto(counts, event);
    }
    const tirionMinutes = Math.round(writers.reduce((sum, interval) => sum + overlapMs(interval, Math.max(from, start), Math.min(to, end)), 0) / MINUTE_MS);
    const agentTotal = Object.values(counts.agentCalls).reduce((sum, value) => sum + value, 0);
    const idle = counts.tirionRuns + tirionMinutes + counts.issuesRead + counts.rulesRead + counts.gatesRead + agentTotal + counts.mutantsPlanted === 0;
    hours.push({ hour: hourLabel(from, zone), ...counts, tirionMinutes, idle });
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
  /** What the line counts (a survey file): `text` gets how many different ones, so repeats of one count once. */
  readonly item?: string;
  readonly text: (count: number, items: number) => string;
  readonly cost: (count: number, items: number) => string;
  readonly outcome: string;
  /** The cause it belongs to; its kind when absent. */
  readonly cause?: string;
  readonly routine?: boolean;
  /** The raw message; the line gets the problem's time. */
  readonly detail?: string;
  /** Raw messages that carry their own time already. */
  readonly detailLines?: readonly string[];
  /** Short lines of its own, one each, shown under it in the details (each hand-back: its time, check and why). */
  readonly lines?: readonly string[];
  /** When it happened, said in place of its time span: `22 Dec 17:37` for what happened after the night. */
  readonly when?: string;
}

interface ProblemEntry {
  words: ProblemWords;
  count: number;
  items: Set<string>;
  first: string;
  last: string;
  details: string[];
}

/** Problems grouped by kind and subject: a repeated one is one line with how often, and the first and last time. */
class Problems {
  private readonly byKey = new Map<string, ProblemEntry>();
  /** The run's own time zone, which a detail line's time is said in. */
  private readonly zone: string;

  constructor(zone: string) {
    this.zone = zone;
  }

  add(words: ProblemWords, at: string, last = at): void {
    const key = `${words.cause ?? words.kind}\u0000${words.kind}\u0000${words.subject ?? ''}`;
    const known = this.byKey.get(key);
    const own = words.detail === undefined || words.detail.trim() === '' ? [] : [`${localTime(at, this.zone)} ${short(words.detail, MAX_DETAIL_CHARS)}`];
    const details = [...own, ...(words.detailLines ?? []).map((line) => short(line, MAX_DETAIL_CHARS))];
    const items = new Set([...(known?.items ?? []), ...(words.item === undefined ? [] : [words.item])]);
    if (known === undefined) this.byKey.set(key, { words, count: 1, items, first: at, last, details });
    // The latest outcome stands: a later event may have fixed it.
    else this.byKey.set(key, { words: { ...known.words, outcome: words.outcome }, count: known.count + 1, items, first: known.first, last, details: [...known.details, ...details] });
  }

  list(): Problem[] {
    return [...this.byKey.values()]
      .map(({ words, count, items, first, last, details }) => ({
        kind: words.kind,
        text: words.text(count, items.size),
        cost: words.cost(count, items.size),
        outcome: words.outcome,
        count,
        first,
        last,
        details,
        ...(words.lines === undefined || words.lines.length === 0 ? {} : { lines: words.lines }),
        ...(words.when === undefined ? {} : { when: words.when }),
        cause: words.cause ?? words.kind,
        routine: words.routine === true,
      }))
      .sort((a, b) => Date.parse(a.first) - Date.parse(b.first));
  }
}

const MAX_DETAIL_CHARS = 600;

function short(text: string, max: number): string {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** `HH:MM` in the run's own zone; empty for a time the records do not have. */
function localTime(iso: string, zone: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : hhmmIn(date, zone);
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

/**
 * The gate state a later read gave this pull request, when one did. Numbers repeat across repos (actual #5, hono #5): a
 * read with a file id must be of the same file.
 */
function gateReadLater(event: NightEvent, after: () => readonly NightEvent[]): string | undefined {
  const pr = num(event.data, 'prNumber');
  const fileId = str(event.data, 'fileId');
  const same = (item: NightEvent): boolean => num(item.data, 'prNumber') === pr && (fileId === undefined || str(item.data, 'fileId') === undefined || str(item.data, 'fileId') === fileId);
  const later = after().find((item) => (item.type === 'gatekeeper.gate' || item.type === 'watch.pr') && same(item) && ['passed', 'failed'].includes(str(item.data, 'state') ?? ''));
  return later === undefined ? undefined : str(later.data, 'state');
}

/** ` on src/x.ts`: the file a watch line names (`#5 (src/x.ts): could not be read`), or nothing. */
function watchedFile(event: NightEvent): string {
  const file = /^#\d+ \(([^)]+)\)/.exec(event.message ?? '')?.[1];
  return file === undefined ? '' : ` on ${file}`;
}

type WordsOf = (event: NightEvent, after: () => readonly NightEvent[], zone: string) => ProblemWords | undefined;

/** The Prover agent's next answer after an event: the reasons it wrote for a hand-back or for its mutants. */
function proverAnsweredLater(after: () => readonly NightEvent[]): NightEvent | undefined {
  return after().find((later) => later.type === 'prover.agent_reasons' || later.type === 'prover.mutant_reasons');
}

/** A Prover agent call that came back empty (Run 4's 00:48: "claude -p gave neither tool calls nor content"). */
const NO_ANSWER = /neither tool calls nor content|no content|empty answer/i;

const NOT_FIXED = 'not fixed in this run';

const PROBLEM_WORDS: Readonly<Record<string, WordsOf>> = {
  'reaper.killed': (event) => ({
    kind: 'reaper',
    routine: true,
    text: () => 'the run killed processes an earlier run had left behind',
    cost: () => 'nothing',
    outcome: 'fixed: they are gone',
    ...detail(event),
  }),
  'prover.agent_unavailable': (event, after, zone) => {
    const message = event.message ?? '';
    const file = str(event.data, 'file');
    const item = file === undefined ? {} : { item: file };
    if (/max_tokens/.test(message)) {
      return {
        kind: 'prover_cut_off',
        ...item,
        text: (count, files) => `the Prover agent's answer was cut off at max_tokens ${times(count)}${files > 1 ? `, on ${plural(files, 'file')}` : ''}`,
        cost: () => "the agent's reasons on those hand-backs",
        outcome: NOT_FIXED,
        ...detail(event),
      };
    }
    // Run 4's 00:48: it gave no answer once, and at 00:56 it wrote its reasons again.
    const answered = proverAnsweredLater(after);
    const when = localTime(event.at, zone);
    const empty = NO_ANSWER.test(message);
    return {
      kind: 'prover_agent',
      ...item,
      text: (count) => {
        const once = count === 1 ? `once, at ${when}` : times(count);
        return empty ? `the Prover agent gave no answer ${once}` : `the Prover agent could not run ${once}, because ${plainCause(message)}`;
      },
      cost: (count) => (count === 1 ? 'its reason on one hand-back' : "the agent's reasons on those hand-backs"),
      outcome: answered === undefined ? NOT_FIXED : `fixed: it answered again at ${localTime(answered.at, zone)}`,
      ...detail(event),
    };
  },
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
  'scout.analysis_lag': (event) => {
    const repo = str(event.data, 'repo') ?? 'a repo';
    const issues = num(event.data, 'issues') ?? 0;
    const files = strings(event.data, 'files').length;
    return {
      kind: 'analysis_lag',
      subject: repo,
      text: () => `SonarQube's newest analysis of ${repo.replace(/^github\.com\//, '')}'s ${str(event.data, 'branch') ?? 'main branch'} was older than its head, so the Scout left out the files that changed since`,
      cost: () => `${plural(issues, 'issue')} in ${plural(files, 'file')}, which may be fixed already, this run`,
      outcome: 'not fixed: the next run plans them from a newer analysis',
      ...detail(event),
    };
  },
  'pause.unreadable': (event) => ({ kind: 'pause', text: (count) => `the pause switch could not be read ${times(count)}`, cost: () => 'nothing, though a pause asked for then went unseen', outcome: NOT_FIXED, ...detail(event) }),
  'breaker.invalid_mutant': (event) => ({
    kind: 'invalid_mutants',
    routine: true,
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
    routine: true,
    subject: surveyFile(event),
    text: (count) => `the survey measured ${count === 1 ? 'a part' : `${String(count)} parts`} of ${surveyFile(event)} again, because the earlier try was interrupted`,
    cost: () => 'the time of the interrupted try',
    outcome: measuredLater(event, after) ? 'fixed: the second try finished' : NOT_FIXED,
    ...detail(event),
  }),
  'survey.no_tests': (event) => ({
    kind: 'survey_no_tests',
    // One file can be said several times (each part, each start): it counts once.
    item: surveyFile(event),
    text: (_count, files) => (files === 1 ? `no test reaches ${surveyFile(event)}` : `no test reaches ${String(files)} survey files`),
    cost: (_count, files) => (files === 1 ? 'its place on the test-strength map' : 'their places on the test-strength map'),
    outcome: 'not fixed: they need tests first',
    detail: `${surveyFile(event)}: ${event.message ?? ''}`,
  }),
  'survey.error': (event) => ({ kind: 'survey_error', text: (count) => `the survey hit an error ${times(count)}`, cost: () => 'those survey parts', outcome: NOT_FIXED, ...detail(event) }),
  'survey.file': (event) =>
    str(event.data, 'status') === 'failed'
      ? {
          kind: 'survey_failed',
          item: surveyFile(event),
          text: (_count, files) => (files === 1 ? `Stryker failed on the survey file ${surveyFile(event)}` : `Stryker failed on ${String(files)} survey files`),
          cost: (_count, files) => (files === 1 ? 'its score on the test-strength map' : 'their scores on the test-strength map'),
          outcome: 'not fixed: survey.md keeps each failure',
          detail: `${surveyFile(event)}: ${event.message ?? ''}`,
        }
      : undefined,
  'watch.pr': (event, after) =>
    str(event.data, 'state') === 'unreadable'
      ? {
          kind: 'watch_unreadable',
          // One line per pull request: by its file, since numbers repeat across repos (actual #5 and hono #5 are two).
          subject: str(event.data, 'fileId') ?? String(num(event.data, 'prNumber') ?? '?'),
          text: (count) => `watch mode could not read pull request #${String(num(event.data, 'prNumber') ?? '?')}${watchedFile(event)} ${times(count)}`,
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
      cost: () => 'the gate status at the time',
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

function restartWords(restart: RestartFact, events: readonly NightEvent[], zone: string): ProblemWords {
  const startLines = events.filter((event) => START_LINES.has(event.type) || RESTARTS.has(event.type) || event.type === 'file.stage_redone');
  const near = startLines.filter((event) => event.at >= (restart.stoppedAt ?? restart.pickedUpAt) && Date.parse(event.at) - Date.parse(restart.pickedUpAt) < MINUTE_MS);
  const detailLines = near.filter((event) => event.message !== undefined).map((event) => `${localTime(event.at, zone)} ${event.message ?? ''}`);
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
  // A restart that redid nothing is the crew working as designed.
  const clean = count === 0 && restart.redoneStages.length === 0;
  return {
    kind: 'restart',
    routine: clean,
    subject: restart.pickedUpAt,
    text: () => `the run stopped (its last record at ${localTime(restart.stoppedAt ?? '', zone)}) and picked up again ${from}`,
    cost: () => `${down} down${stages}`,
    outcome: count === 0 ? 'fixed: it carried on, and no finished step ran twice' : `fixed, but ${plural(count, 'finished step')} ran again`,
    detailLines,
  };
}

/** The task's Writer runs failed on a network error: its hand-back is the network's, not the Writer's. */
function networkTask(file: FileFact, task: string): boolean {
  return file.network?.runs.some((run) => run.task === task) === true;
}

/** A hand-back's line in the details: at most this many characters, on one line. */
export const MAX_BACK_LINE_CHARS = 160;

/**
 * What a check said, as one short sentence: `110 test files and 1396 tests failed` from Vitest's summary, `the whole
 * suite timed out`, else its first line. The full output stays in night.log.
 */
export function backSentence(detail: string): string {
  const plain = detail.replaceAll(/\s+/g, ' ').trim();
  const files = /Test Files\s+([\d,]+) failed/.exec(plain)?.[1];
  const tests = /\bTests\s+([\d,]+) failed/.exec(plain)?.[1];
  if (files !== undefined && tests !== undefined) return `${files} test ${files === '1' ? 'file' : 'files'} and ${tests} ${tests === '1' ? 'test' : 'tests'} failed`;
  if (/timed out/.test(plain)) return 'the whole suite timed out';
  const first = detail.trim().split('\n')[0] ?? '';
  return first.replaceAll(/\s+/g, ' ').trim();
}

/**
 * `00:39 “full suite passes”: 110 test files and 1396 tests failed`: one hand-back, one line of at most 160 characters,
 * with its own reason: two hand-backs never share a reason the facts do not give each of them.
 */
export function backLine(back: HandbackItem, zone: string): string {
  const when = localTime(back.at, zone);
  if (back.check === NO_REASON) return `${when} ${NO_REASON}`;
  const why = backSentence(back.detail);
  return short(`${when} \u201c${back.check}\u201d${why === '' ? '' : `: ${why}`}`, MAX_BACK_LINE_CHARS);
}

function handbackWords(file: FileFact, handback: HandbackFact, zone: string): ProblemWords {
  const network = networkTask(file, handback.task);
  const passed = handback.fixed && !network;
  const runs = file.network?.runs.filter((run) => run.task === handback.task).length ?? 0;
  const firstCheck = handback.firstFailedCheck ?? NO_REASON;
  return {
    kind: passed ? 'handback_passed' : 'handback',
    routine: passed,
    cause: network ? 'network' : passed ? 'handback_passed' : (fileCause(file) ?? 'handback'),
    subject: `${file.file} ${handback.task}`,
    text: () =>
      network
        ? `task ${handback.task} on ${file.file}: Tirion could not start ${times(runs)} (\u201c${file.network?.error ?? ''}\u201d), so the Prover's check \u201c${firstCheck}\u201d failed`
        : `the Prover sent task ${handback.task} on ${file.file} back to the Writer ${times(handback.count)}`,
    // One line for each hand-back, its own reason in one short sentence: the full output stays in night.log.
    lines: handback.backs.map((back) => backLine(back, zone)),
    cost: () => `${plural(handback.count, 'more Writer run')}${handback.costUsd > 0 ? ` ($${handback.costUsd.toFixed(2)})` : ''}`,
    // The reason is the file's own line, or its planted bugs': it is not said twice.
    outcome: handback.fixed ? 'fixed: the last try passed' : NOT_FIXED,
  };
}

/** What the crew does with a file it did not finish, next run. */
const PLANNED_AGAIN = 'not fixed: the Scout can plan it again next run';
/** The kind of a cause found after the night, before its index in found-later.json. */
export const FOUND_LATER = 'found_later:';
/** Why the files SonarQube had already fixed were planned: `SonarQube's analysis of main was older than the merges`. */
export function alreadyFixedWhy(files: number): string {
  return `SonarQube's analysis of main was older than the ${files === 1 ? 'merge' : 'merges'}`;
}
/** What a cause found after the night is marked with. */
export const FOUND_NEXT_MORNING = 'found the next morning';

/**
 * `qif2json.ts was already fixed by actual #11, but SonarQube's analysis of main was older than that merge`: the pull
 * request merged before the run started. SonarQube still showed the issues open that night; it closed them later.
 */
export function alreadyFixedText(file: Pick<FileFact, 'file' | 'alreadyFixedBy'>): string {
  const prs = file.alreadyFixedBy ?? [];
  const name = file.file.split('/').at(-1) ?? file.file;
  const by = listOf(prs.map((pr) => repoPr({ repo: pr.repo, prNumber: pr.number })));
  return `${name} was already fixed by ${by}, but SonarQube's analysis of main was older than ${prs.length === 1 ? 'that merge' : 'those merges'}`;
}

/** A pull request with its file, as `prOrFile` says it: `actual #15 (src/x.ts)`. */
const PR_ITEM = /^(?:[\w.-]{1,100} )?#\d{1,6} \(/;

/** `hono #10`: the pull request with its repo. */
function repoPr(file: Pick<FileFact, 'repo' | 'prNumber'>): string {
  return `${file.repo.split('/').at(-1) ?? file.repo} #${String(file.prNumber ?? '?')}`;
}

/** `S1234, “message”, line 12`: one issue as SonarQube words it. */
function issueWords(issue: FileFact['issues'][number]): string {
  const rule = issue.rule === undefined ? '' : `${issue.rule.replace(/^\w+:/, '')}, `;
  return `${rule}\u201c${issue.message.replace(/\.$/, '')}\u201d${issue.line === undefined ? '' : `, line ${String(issue.line)}`}`;
}

/**
 * Why a file ended without a pull request to merge, as the kind of its cause; undefined when it has one. A pull
 * request whose gate fails counts here too: a person must close it or add the test.
 */
export function fileCause(file: FileFact): string | undefined {
  const after = file.afterMerge;
  if (after?.state === 'CLOSED') return 'pr_closed';
  if (after?.state === 'MERGED') return after.stillOpen > 0 ? 'still_open' : undefined;
  const pr = pullRequestProblem(file);
  if (pr !== undefined) return pr;
  if (FIXED_STATUSES.has(file.status)) return undefined;
  if (file.alreadyFixedBy !== undefined) return 'already_fixed';
  if (file.foundLater !== undefined) return `${FOUND_LATER}${String(file.foundLater.index)}`;
  if (file.status === 'awaiting_approval') return 'waiting';
  if (file.network?.lost === true || networkGaveUp(file)) return 'network';
  const reason = file.reason ?? '';
  if (file.status === 'stopped' && /time is up/.test(reason)) return 'clock';
  if (file.status === 'refused') return /nothing to prove/.test(reason) ? 'nothing_to_prove' : 'refused';
  if (file.status === 'gave_up') {
    if (/Stryker failed/.test(reason)) return 'stryker_failed';
    return /not proven/.test(reason) ? 'not_proven' : 'gave_up';
  }
  return file.status;
}

function afterColon(reason: string, marker: string): string {
  const cut = reason.indexOf(marker);
  return cut < 0 ? reason : reason.slice(cut + marker.length);
}

/** The crew gave up on the file because a call failed on the network, instead of waiting for it. */
export function networkGaveUp(file: Pick<FileFact, 'status' | 'reason'>): boolean {
  return file.status === 'gave_up' && networkError(file.reason ?? '') !== undefined;
}

/** `#15 (src/x.ts)`, or the file alone when it has no pull request. */
function prOrFile(file: FileFact): string {
  return file.prNumber === undefined ? file.file : `${repoPr(file)} (${file.file})`;
}

/** `“Remove this assignment of "i".” (S2310), lines 55 and 56`: the open issues, said once per message. */
export function issuesText(issues: readonly GateIssue[]): string {
  const byMessage = new Map<string, { rule: string; lines: number[] }>();
  for (const issue of issues) {
    const known = byMessage.get(issue.message) ?? { rule: issue.rule, lines: [] };
    if (issue.line !== undefined) known.lines.push(issue.line);
    byMessage.set(issue.message, known);
  }
  return [...byMessage]
    .map(([message, { rule, lines }]) => {
      const where = lines.length === 0 ? '' : `, ${lines.length === 1 ? 'line' : 'lines'} ${listOf(lines.map(String))}`;
      return `${rule.replace(/^\w+:/, '')}, \u201c${message.replace(/\.$/, '')}\u201d${where}`;
    })
    .join('; ');
}

/** `the check “Tests” failed: “Stryker did not finish”`. */
export function checksText(checks: readonly CheckFact[]): string {
  return checks.map((check) => `the check \u201c${check.name}\u201d failed${check.why === undefined ? '' : `: \u201c${check.why.replace(/\.$/, '')}\u201d`}`).join('; ');
}

/** What a pull request that needs a look found, in plain words: the failed checks, the gate, the new issues. */
function lookWords(file: FileFact): string {
  const gate = file.gate;
  const fixed = Math.max(file.issueKeys.length - file.notFixed, 0);
  const parts: string[] = [];
  if (gate !== undefined && gate.failedChecks.length > 0) parts.push(checksText(gate.failedChecks));
  if (gate?.gate === 'ERROR') parts.push(`its SonarQube gate fails${file.gateFinding === undefined ? '' : ` on ${file.gateFinding}`}`);
  if (gate !== undefined && gate.issues > 0) {
    const which = gate.issueList.length === 0 ? '' : ` (${issuesText(gate.issueList)})`;
    // Not "fixed": that is SonarQube's word, after the merge.
    parts.push(`a fix for ${plural(fixed, 'issue')}, but SonarQube found ${String(gate.issues)} new ${gate.issues === 1 ? 'one' : 'ones'} in it${which}`);
  }
  return parts.join('; ');
}

/** The Prover's reason as part of a sentence: no full stop at its end, and a lower-case first word (`The diff` → `the diff`). */
function reasonClause(reason: string): string {
  const plain = reason.trim().replace(/\.$/, '');
  return /^[A-Z][a-z]/.test(plain) ? plain.charAt(0).toLowerCase() + plain.slice(1) : plain;
}

/**
 * `the Prover gave up on task A (the tests) for src/x.ts after 3 Writer runs: <its reason>`: one sentence, whatever the
 * Prover's reason says.
 */
function gaveUpWords(file: FileFact, reason: string): string {
  const task = /task ([AB]) not proven/.exec(reason)?.[1];
  const why = reasonClause(afterColon(reason, 'not proven: '));
  if (task === undefined) return `the Prover gave up on ${file.file}: ${why}`;
  const runs = 1 + (file.handbacks.find((handback) => handback.task === task)?.count ?? 0);
  return `the Prover gave up on task ${task} (${task === 'A' ? 'the tests' : 'the fix'}) for ${file.file} after ${plural(runs, 'Writer run')}: ${why}`;
}

/** One file's line in the details, by its cause. */
function fileWords(file: FileFact, cause: string): Pick<ProblemWords, 'text' | 'outcome'> & { detail?: string } {
  const reason = file.reason ?? 'no reason recorded';
  const open = file.waiting.filter((note) => note.decision?.status !== 'approved').length;
  const later = file.foundLater;
  if (later !== undefined) {
    return { text: () => `${FOUND_NEXT_MORNING}: ${file.file}: ${reasonClause(later.title)}`, outcome: PLANNED_AGAIN, detail: reason };
  }
  switch (cause) {
    case 'pr_closed':
      return { text: () => `${repoPr(file)} on ${file.file} was closed without merging${file.closedWhy === undefined ? '' : `: ${file.closedWhy}`}`, outcome: 'not fixed' };
    case 'still_open':
      return {
        text: () => `${repoPr(file)} on ${file.file} was merged, but SonarQube still shows ${plural(file.afterMerge?.stillOpen ?? 0, 'issue')} open on main`,
        outcome: 'not fixed: it needs another fix',
      };
    case 'already_fixed':
      return { text: () => alreadyFixedText(file), outcome: 'nothing to fix', detail: reason };
    case 'new_issues':
      return { text: () => `pull request ${repoPr(file)} on ${file.file}: ${lookWords(file)}`, outcome: 'not fixed: fix it or close it (Needs you)' };
    case 'check_failed':
      return { text: () => `pull request ${repoPr(file)} on ${file.file}: ${lookWords(file)}`, outcome: 'not fixed: run the check again, or close it (Needs you)' };
    case 'gate_failed':
      return {
        text: () => `pull request ${repoPr(file)} on ${file.file} fails its SonarQube gate${file.gateFinding === undefined ? '' : ` on ${file.gateFinding}`}`,
        outcome: 'not fixed: close it, or add the test (Needs you)',
      };
    case 'waiting':
      return {
        text: () => `the tests cannot catch ${plural(file.waiting.length, 'planted bug')} in ${file.file}`,
        outcome: open === 0 && file.waiting.length > 0 ? 'fixed since: a person decided on them' : 'not fixed: they wait for you (Needs you)',
      };
    case 'network': {
      const trace = file.network;
      if (trace?.lost !== true) return { text: () => `the crew gave up on ${prOrFile(file)} instead of waiting for the network`, outcome: PLANNED_AGAIN, detail: reason };
      return { text: () => `lost to the network: ${file.file} (Tirion could not start ${times(trace.runs.length)}, \u201c${trace.error}\u201d)`, outcome: PLANNED_AGAIN };
    }
    case 'clock':
      return file.started
        ? { text: () => `stopped part-way: ${file.file} (${file.progress === undefined ? '' : `${file.progress}; `}${reason})`, outcome: PLANNED_AGAIN }
        : { text: () => `not started: ${file.file} (${reason})`, outcome: PLANNED_AGAIN };
    case 'nothing_to_prove':
      return { text: () => `the crew refused ${file.file}: ${reason}`, outcome: 'refused again next run unless its code changes' };
    case 'stryker_failed':
      return { text: () => `Stryker failed on ${file.file}`, outcome: PLANNED_AGAIN, detail: reason };
    case 'not_proven':
      return { text: () => gaveUpWords(file, reason), outcome: PLANNED_AGAIN };
    case 'refused':
      return { text: () => `the crew refused ${file.file}`, outcome: PLANNED_AGAIN, detail: reason };
    case 'stopped':
      return { text: () => `the file ${file.file} was stopped part-way`, outcome: PLANNED_AGAIN, detail: reason };
    case 'unfinished':
      return { text: () => `the file ${file.file} never finished`, outcome: PLANNED_AGAIN, detail: reason };
    default:
      return { text: () => `the crew gave up on ${file.file}`, outcome: PLANNED_AGAIN, detail: reason };
  }
}

function fileProblems(file: FileFact): ProblemWords[] {
  const cause = fileCause(file);
  if (cause === undefined) return [];
  return [{ ...fileWords(file, cause), kind: 'file', cause, subject: file.file, cost: () => 'its pull request this run' }];
}

/** The events whose message may name a network error, and what they stopped, in plain words. */
const NETWORK_PRONE: Readonly<Record<string, string>> = {
  'pause.unreadable': 'the pause switch could not be read',
  'scout.repo_failed': 'the Scout could not read a repo',
  'scout.reasons_failed': 'the Scout agent could not write its reasons',
  'watch.pr': 'watch mode could not read a pull request',
  'survey.error': 'the survey hit an error',
  'network.wait': 'the crew waited for the network (no tries used)',
  'network.still_down': 'the network was still down after the wait',
};

/**
 * A survey part measured again whose earlier try ended with "no tests reach it": it was not interrupted (Run 3's log says
 * "a crash cut it off" 41 times, and nothing crashed). The earlier run's records say so: a `survey.no_tests` of the same
 * file, in this run before the line or in the run the line names.
 */
export function redoneAfterNoTests(runDir: string): (event: NightEvent, before: readonly NightEvent[]) => boolean {
  const noTests = new Map<string, Set<string>>();
  const idsIn = (list: readonly NightEvent[]): Set<string> =>
    new Set(list.filter((item) => item.type === 'survey.no_tests').flatMap((item) => (str(item.data, 'fileId') === undefined ? [] : [str(item.data, 'fileId') ?? ''])));
  return (event, before) => {
    const fileId = str(event.data, 'fileId');
    const why = str(event.data, 'why');
    if (fileId === undefined || (why !== undefined && why !== 'crash')) return false;
    const run = str(event.data, 'run');
    if (run === undefined || run === basename(runDir)) return idsIn(before).has(fileId);
    let ids = noTests.get(run);
    if (ids === undefined) {
      try {
        ids = idsIn(readEvents(join(dirname(runDir), basename(run), EVENTS_FILE)));
      } catch {
        ids = new Set();
      }
      noTests.set(run, ids);
    }
    return ids.has(fileId);
  };
}

function problemsOf(events: readonly NightEvent[], files: readonly FileFact[], restarts: readonly RestartFact[], zone: string, runDir: string): Problem[] {
  const problems = new Problems(zone);
  const notInterrupted = redoneAfterNoTests(runDir);
  events.forEach((event, index) => {
    if (event.type === 'survey.redone' && notInterrupted(event, events.slice(0, index))) return;
    const words = PROBLEM_WORDS[event.type]?.(event, () => events.slice(index + 1), zone);
    if (words === undefined) return;
    const network = networkError(event.message ?? '');
    if (network === undefined) problems.add(words, event.at);
    else if (event.type === 'prover.agent_unavailable') {
      problems.add({ ...words, kind: 'prover_network', cause: 'network', text: (count) => `the Prover agent's calls failed ${times(count)} (\u201c${network}\u201d)` }, event.at);
    } else problems.add({ ...words, cause: 'network' }, event.at);
  });
  for (const restart of restarts) problems.add(restartWords(restart, events, zone), restart.stoppedAt ?? restart.pickedUpAt, restart.pickedUpAt);
  const at = (file: FileFact): string => file.finishedAt ?? events.findLast((event) => str(event.data, 'fileId') === file.fileId)?.at ?? '';
  for (const file of files) {
    for (const handback of file.handbacks) problems.add(handbackWords(file, handback, zone), handback.from, handback.to);
    // A pull request merged or closed after the night is said at that moment, with its day (GitHub's time).
    const after = fileCause(file) === 'still_open' || fileCause(file) === 'pr_closed' ? file.afterMerge?.at : undefined;
    for (const words of fileProblems(file)) problems.add(after === undefined ? words : { ...words, when: dayAndTime(after, zone) }, after ?? at(file));
    // A pull request the crew stopped waiting for when the network dropped: the network's line says so too.
    if (networkGaveUp(file) && fileCause(file) !== 'network') {
      const later = file.gate?.by === 'watch' ? `fixed since: watch mode read it at ${localTime(file.gate.at, zone)}` : NOT_FIXED;
      problems.add(
        {
          kind: 'network_gave_up',
          cause: 'network',
          subject: file.file,
          text: () => `the crew gave up on ${prOrFile(file)} instead of waiting for the network`,
          cost: () => 'its wait for the checks',
          outcome: later,
          ...(file.reason === undefined ? {} : { detail: file.reason }),
        },
        at(file),
      );
    }
  }
  const stops = files.flatMap((file) => file.writerStops).sort((a, b) => a.at.localeCompare(b.at));
  const [firstStop] = stops;
  if (firstStop !== undefined) problems.add(tirionStopWords(stops, files), firstStop.at, stops.at(-1)?.at ?? firstStop.at);
  return problems.list();
}

/** `22 of 55 Tirion runs stopped early; 20 of them had left a command running in the background`. */
export function tirionStopText(stopped: number, finished: number, background: number): string {
  const left = background === 0 ? '' : `; ${String(background)} of them had left a command running in the background`;
  return `${String(stopped)} of ${plural(finished, 'Tirion run')} stopped early${left}`;
}

function tirionStopWords(stops: readonly WriterStop[], files: readonly FileFact[]): ProblemWords {
  const finished = files.reduce((sum, file) => sum + file.writerFinished, 0);
  const background = stops.filter((stop) => stop.background).length;
  const usdTotal = Math.round(stops.reduce((sum, stop) => sum + stop.costUsd, 0) * 100) / 100;
  return {
    kind: 'tirion_stopped',
    text: () => tirionStopText(stops.length, finished, background),
    // What a stopped run left is not lost: the Prover checked it (Run 3's 5 files and Run 4's #16 and #12 still got their
    // pull request).
    cost: () => (usdTotal > 0 ? `$${usdTotal.toFixed(2)} was spent on them` : 'nothing was spent on them'),
    outcome: 'the Prover checked what each one left',
  };
}

// ---- the network ---------------------------------------------------------------------------------------------------

/** Network errors further apart than this are separate drops. */
const DROP_GAP_MS = 15 * MINUTE_MS;

interface Drop {
  readonly at: number;
  readonly source: 'writer' | 'agent' | 'other';
  readonly error: string;
  readonly what?: string;
  /** The file the crew gave up on (`#15 (src/x.ts)`). */
  readonly gaveUp?: string;
  /** For a pull request watch mode could not read: its watch check, and how many pull requests that check read. */
  readonly check?: { readonly number: number; readonly prs: number };
}

/** What a failed read of watch mode is said as: `NETWORK_PRONE['watch.pr']`. */
const WATCH_UNREADABLE = NETWORK_PRONE['watch.pr'] ?? 'watch mode could not read a pull request';

/**
 * Watch mode's failed reads in one drop: `watch mode could not read any of its 15 pull requests` when they are all the
 * reads of one watch check (Run 3's 04:19: the network dropped once, and that check read none of its 15); else how often.
 */
function watchWords(reads: readonly Drop[]): string {
  const checks = new Set(reads.map((read) => read.check?.number));
  const [check] = reads.map((read) => read.check);
  if (checks.size === 1 && check !== undefined && check.prs > 1 && reads.length === check.prs) return `watch mode could not read any of its ${String(check.prs)} pull requests`;
  return `${WATCH_UNREADABLE} ${times(reads.length)}`;
}

/** What one drop stopped, counted for that drop alone. */
function dropCounts(drop: readonly Drop[]): NetworkDropCounts {
  const others = new Map<string, number>();
  for (const error of drop) if (error.source === 'other' && error.what !== undefined) others.set(error.what, (others.get(error.what) ?? 0) + 1);
  const reads = drop.filter((error) => error.what === WATCH_UNREADABLE);
  return {
    writerRuns: drop.filter((error) => error.source === 'writer').length,
    agentErrors: drop.filter((error) => error.source === 'agent').length,
    others: [...others].map(([what, count]) => (what === WATCH_UNREADABLE ? watchWords(reads) : `${what} ${times(count)}`)),
    gaveUp: drop.flatMap((error) => (error.gaveUp === undefined ? [] : [error.gaveUp])),
  };
}

/** The drops, as runs of network errors no more than 15 minutes apart. */
function dropsOf(errors: readonly Drop[]): Drop[][] {
  const drops: Drop[][] = [];
  for (const error of [...errors].sort((a, b) => a.at - b.at)) {
    const last = drops.at(-1);
    const previous = last?.at(-1);
    if (last !== undefined && previous !== undefined && error.at - previous.at <= DROP_GAP_MS) last.push(error);
    else drops.push([error]);
  }
  return drops;
}

function spanOf(drop: readonly Drop[]): number {
  return (drop.at(-1)?.at ?? 0) - (drop[0]?.at ?? 0);
}

/**
 * When the network was down: every Writer run whose stderr names a network error, every Prover agent call that failed
 * on one, and every other unreadable thing that says so. Undefined when nothing did.
 */
function networkFactOf(events: readonly NightEvent[], files: readonly FileFact[]): NetworkFact | undefined {
  const errors: Drop[] = files.flatMap((file) => (file.network?.runs ?? []).map((run): Drop => ({ at: Date.parse(run.at), source: 'writer', error: run.error })));
  const gaveUp = files.filter((file) => networkGaveUp(file) && file.finishedAt !== undefined);
  for (const file of gaveUp) errors.push({ at: Date.parse(file.finishedAt ?? ''), source: 'other', error: networkError(file.reason ?? '') ?? '', gaveUp: prOrFile(file) });
  let check: { number: number; prs: number } | undefined;
  for (const event of events) {
    if (event.type === 'watch.check') {
      const prs = num(event.data, 'prs');
      check = prs === undefined ? undefined : { number: num(event.data, 'number') ?? 0, prs };
    }
    const error = networkError(event.message ?? '');
    if (error === undefined) continue;
    if (event.type === 'prover.agent_unavailable') errors.push({ at: Date.parse(event.at), source: 'agent', error });
    const what = NETWORK_PRONE[event.type];
    if (what !== undefined) errors.push({ at: Date.parse(event.at), source: 'other', error, what, ...(event.type === 'watch.pr' && check !== undefined ? { check } : {}) });
    // The end of a wait: it closes the drop, and is no problem of its own.
    else if (event.type === 'network.back') errors.push({ at: Date.parse(event.at), source: 'other', error });
  }
  if (errors.length === 0) return undefined;
  const drops = dropsOf(errors);
  const longest = [...drops].sort((a, b) => spanOf(b) - spanOf(a) || b.length - a.length)[0] ?? [];
  const from = longest[0]?.at ?? 0;
  const to = longest.at(-1)?.at ?? from;
  const of = (source: Drop['source']): Drop[] => errors.filter((error) => error.source === source);
  const writer = of('writer');
  const agent = of('agent');
  // The longest drop's own words: a short drop may have said something else, and says it with its time.
  const wordsOf = (items: readonly Drop[]): string => mostCommon(items.filter((error) => longest.includes(error)).map((error) => error.error)) || mostCommon(items.map((error) => error.error));
  // It came back when a later Writer run finished or a later model call was charged.
  const cameBack = events.some((event) => Date.parse(event.at) > to && ((event.type === 'writer.finished' && str(event.data, 'status') === 'succeeded') || event.type === 'budget.charge'));
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    blips: drops
      .filter((drop) => drop !== longest)
      .map((drop) => ({
        at: new Date(drop[0]?.at ?? 0).toISOString(),
        to: new Date(drop.at(-1)?.at ?? 0).toISOString(),
        error: mostCommon(drop.map((error) => error.error)),
        ...dropCounts(drop),
      })),
    ...dropCounts(longest),
    ...(writer.length === 0 ? {} : { writerError: wordsOf(writer) }),
    ...(agent.length === 0 ? {} : { agentError: wordsOf(agent) }),
    lostFiles: files.filter((file) => file.network?.lost === true).map((file) => file.file),
    cameBack,
  };
}

// ---- the causes ----------------------------------------------------------------------------------------------------

/** At most this many causes are shown; the rest wait in the details. */
export const MAX_CAUSES = 8;

/** The causes that keep an opened pull request from its merge: the costliest of all, since the work is done. */
export const PULL_REQUEST_CAUSES: ReadonlySet<string> = new Set(['gate_failed', 'new_issues', 'check_failed']);
const FILE_CAUSES = new Set([...PULL_REQUEST_CAUSES, 'waiting', 'network', 'clock', 'nothing_to_prove', 'stryker_failed', 'not_proven', 'refused', 'gave_up', 'stopped', 'unfinished']);

/** How costly each kind of cause is, before its numbers: opened pull requests that cannot merge, lost ones, the agents, the survey. */
function tierOf(kind: string): number {
  // A cause found the next morning is the biggest loss of its night: it comes first.
  if (kind.startsWith(FOUND_LATER)) return -2;
  if (PULL_REQUEST_CAUSES.has(kind) || kind === 'still_open' || kind === 'pr_closed') return -1;
  if (kind === 'already_fixed') return 0;
  if (kind.startsWith('survey_')) return 2;
  return FILE_CAUSES.has(kind) || kind === 'scout_repo' ? 0 : 1;
}

function sumUsd(files: readonly FileFact[]): number {
  return Math.round(files.reduce((sum, file) => sum + file.costUsd, 0) * 100) / 100;
}

function filesCost(files: readonly FileFact[]): string {
  const usdText = sumUsd(files) > 0 ? ` ($${sumUsd(files).toFixed(2)} spent)` : '';
  return `${plural(files.length, 'pull request')}${usdText}`;
}

function prList(files: readonly FileFact[]): string {
  return files.map(repoPr).join(', ');
}

/** What the tasks a file group could not prove were: the tests (task A), the fix (task B), or both. */
function provenTasks(files: readonly FileFact[]): string {
  const tasks = new Set(files.map((file) => /task ([AB]) not proven/.exec(file.reason ?? '')?.[1] ?? ''));
  if (tasks.has('A') && tasks.has('B')) return 'the tests or the fix';
  return tasks.has('A') ? 'the tests' : 'the fix';
}

/** One line for the files of one cause: what happened, what it cost, and what happens next. */
function fileCauseWords(
  kind: string,
  group: readonly FileFact[],
  network: NetworkFact | undefined,
  unreached: (file: FileFact) => boolean,
  zone: string,
): Pick<CauseFact, 'text' | 'cost' | 'outcome' | 'timed' | 'unreached'> {
  const n = group.length;
  const files = plural(n, 'file');
  // What happens to them next run is said once, under Needs you.
  const again = 'not fixed';
  const later = group[0]?.foundLater;
  if (kind.startsWith(FOUND_LATER) && later !== undefined) {
    return { text: `${FOUND_NEXT_MORNING}: ${reasonClause(later.title)}`, cost: filesCost(group), outcome: `what happened: ${reasonClause(later.whatHappened)}`, timed: false };
  }
  switch (kind) {
    case 'already_fixed': {
      const spent = sumUsd(group) > 0 ? `$${sumUsd(group).toFixed(2)} spent on them` : 'nothing';
      return { text: `${files} ${n === 1 ? 'was' : 'were'} already fixed: ${alreadyFixedWhy(n)}`, cost: spent, outcome: 'nothing to fix', timed: false };
    }
    case 'new_issues':
    case 'check_failed': {
      const text = group.map((file) => `${repoPr(file)}: ${lookWords(file)}`).join('; ');
      const spent = sumUsd(group) > 0 ? ` ($${sumUsd(group).toFixed(2)} spent)` : '';
      return { text, cost: `${n === 1 ? 'its merge' : 'their merge'}${spent}`, outcome: `${n === 1 ? 'it waits' : 'they wait'} for you`, timed: false };
    }
    case 'gate_failed': {
      const [only] = group;
      const text =
        n === 1 && only !== undefined
          ? `${repoPr(only)} fails its SonarQube gate${only.gateFinding?.startsWith('a planted bug the fix left uncaught') === true ? ' on a planted bug the fix left uncaught' : ''}`
          : `${plural(n, 'pull request')} fail their SonarQube gate (${prList(group)})`;
      const spent = sumUsd(group) > 0 ? ` ($${sumUsd(group).toFixed(2)} spent)` : '';
      return { text, cost: `${n === 1 ? 'its merge' : 'their merge'}${spent}`, outcome: `${n === 1 ? 'it waits' : 'they wait'} for you`, timed: false };
    }
    case 'waiting': {
      const mutants = group.reduce((sum, file) => sum + file.waiting.length, 0);
      const open = group.some((file) => file.waiting.some((note) => note.decision?.status !== 'approved'));
      return {
        text: `the tests could not catch ${plural(mutants, 'planted bug')} in ${files}`,
        cost: filesCost(group),
        outcome: open ? `${n === 1 ? 'it waits' : 'they wait'} for you` : 'fixed since: a person decided on them',
        timed: false,
      };
    }
    case 'network':
      return networkWords(network, group, zone);
    case 'clock': {
      const end = /ended at (\d{1,2}:\d{2})/.exec(group[0]?.reason ?? '')?.[1];
      return { text: `time ran out${end === undefined ? '' : ` at ${end}`} with ${partWay(group)}`, cost: `no pull request for ${n === 1 ? 'it' : 'them'} this run${sumUsd(group) > 0 ? ` ($${sumUsd(group).toFixed(2)} spent)` : ''}`, outcome: again, timed: false };
    }
    case 'nothing_to_prove':
      return {
        text: `${files} had nothing to prove: no planted bug lands on ${n === 1 ? 'its' : 'their'} issue lines`,
        cost: filesCost(group),
        outcome: `refused again unless the code changes`,
        timed: false,
      };
    case 'stryker_failed': {
      // The log keeps only the start of each error; the survey's records say it for a file whose message was cut short.
      const none = group.filter((file) => /failed to find test files related/.test(file.reason ?? '') || unreached(file)).length;
      let why = '';
      if (none === n) why = n === 1 ? ': no test reaches it' : `: no test reaches any of the ${String(n)}`;
      else if (none > 0) why = ` (no test reaches ${String(none)} of them)`;
      return { text: `Stryker failed on ${files}${why}`, cost: filesCost(group), outcome: again, timed: false, unreached: none };
    }
    case 'not_proven':
      return { text: `the Prover could not prove ${provenTasks(group)} on ${files}`, cost: filesCost(group), outcome: again, timed: false };
    case 'refused':
      return { text: `the crew refused ${files}`, cost: filesCost(group), outcome: again, timed: false };
    case 'stopped':
      return { text: `${files} ${n === 1 ? 'was' : 'were'} stopped part-way`, cost: filesCost(group), outcome: again, timed: false };
    case 'unfinished':
      return { text: `${files} never finished`, cost: filesCost(group), outcome: again, timed: false };
    default:
      return { text: `the crew gave up on ${files}`, cost: filesCost(group), outcome: again, timed: false };
  }
}

/** `1 file part-way and 9 not started`: part-way means started. */
export function partWay(group: readonly Pick<FileFact, 'started'>[]): string {
  const started = group.filter((file) => file.started).length;
  const waiting = group.length - started;
  if (waiting === 0) return `${plural(started, 'file')} part-way`;
  if (started === 0) return `${plural(waiting, 'file')} not started`;
  return `${plural(started, 'file')} part-way and ${String(waiting)} not started`;
}

/**
 * What one drop stopped, each with that drop's own count. The rest it stopped (the pause switch) wait in the details,
 * unless nothing else says the network was down then. `errors` quotes the Writer's and the agent's words.
 */
function dropWhat(drop: NetworkDropCounts, errors?: { readonly writer?: string; readonly agent?: string }): string[] {
  const quote = (words: string | undefined): string => (errors === undefined ? '' : ` (\u201c${words ?? ''}\u201d)`);
  // In an aside the pull request is enough (`#15`): its file is in the details.
  const gaveUp = (item: string): string => (errors === undefined && PR_ITEM.test(item) ? (item.split(' (')[0] ?? item) : item);
  return [
    ...(drop.writerRuns === 0 ? [] : [`Tirion could not start ${times(drop.writerRuns)}${quote(errors?.writer)}`]),
    ...(drop.agentErrors === 0 ? [] : [`the Prover agent's calls failed ${times(drop.agentErrors)}${quote(errors?.agent)}`]),
    ...(drop.writerRuns + drop.agentErrors === 0 ? drop.others : []),
    ...drop.gaveUp.map((item) => `the crew gave up on ${gaveUp(item)} instead of waiting for it`),
  ];
}

/**
 * The network's line: when it dropped, for how long, what it stopped, and which files it cost. Each drop says its own
 * count beside its own time: `the network dropped (and briefly at 01:17, “read tcp”, when watch mode could not read a
 * pull request once): watch mode could not read a pull request 15 times`.
 */
function networkWords(network: NetworkFact | undefined, lost: readonly FileFact[], zone: string): Pick<CauseFact, 'text' | 'cost' | 'outcome' | 'timed'> {
  if (network === undefined) return { text: 'the network was down', cost: filesCost(lost), outcome: NOT_FIXED, timed: false };
  const span = Date.parse(network.to) - Date.parse(network.from);
  const blipText = (blip: NetworkDrop): string => {
    const what = listOf(dropWhat(blip));
    return `${localTime(blip.at, zone)}, \u201c${blip.error}\u201d${what === '' ? '' : `, when ${what}`}`;
  };
  const blips = network.blips.length === 0 ? '' : ` (and briefly at ${network.blips.map(blipText).join('; at ')})`;
  const what = dropWhat(network, { ...(network.writerError === undefined ? {} : { writer: network.writerError }), ...(network.agentError === undefined ? {} : { agent: network.agentError }) });
  const down = span < MINUTE_MS ? 'the network dropped' : `the network was down for ${durationText(span)}`;
  const files = lost.filter((file) => file.network?.lost === true).map((file) => file.file);
  const allGaveUp = [...network.blips, network].sort((a, b) => Date.parse('at' in a ? a.at : a.from) - Date.parse('at' in b ? b.at : b.from)).flatMap((drop) => drop.gaveUp);
  const waits = listOf(allGaveUp.map((item) => (PR_ITEM.test(item) ? `${item.split(' (')[0] ?? item}'s wait for its checks` : item)));
  let cost = files.length === 0 ? 'no file' : `${plural(files.length, 'file')}: ${files.join(', ')}`;
  if (waits !== '') cost = files.length === 0 ? waits : `${cost}, and ${waits}`;
  return {
    text: `${down}${blips}${what.length === 0 ? '' : `: ${listOf(what)}`}`,
    cost,
    outcome: network.cameBack ? 'fixed: it came back' : 'not fixed: it was still down at the end',
    timed: true,
  };
}

/** `a`, `a and b`, `a, b and c`. */
function listOf(items: readonly string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
}

/** Several lines of one event cause, said as one. */
const MANY_WORDS: Readonly<Record<string, (lines: number) => string>> = {
  survey_cut_off: (lines) => `the survey cut ${String(lines)} files off part-way`,
  watch_unreadable: (lines) => `watch mode could not read ${String(lines)} pull requests`,
  gate_pending: (lines) => `the checks of ${String(lines)} pull requests had not finished within the wait`,
  scout_repo: (lines) => `the Scout could not read ${String(lines)} repos`,
  restart: (lines) => `the run stopped and picked up again ${String(lines)} times`,
};

/** The causes of what went wrong, one each, the costliest first: lost pull requests, then dollars, then how often. */
/**
 * The files the survey found no test reaches (`survey.no_tests`): a survey file's id is its file job's id with `-survey-`
 * after the repo, so a file is matched by its id, or by its path when the line names no id.
 */
export function surveyUnreached(events: readonly NightEvent[]): (file: FileFact) => boolean {
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const event of events.filter((item) => item.type === 'survey.no_tests')) {
    const id = str(event.data, 'fileId');
    if (id === undefined) paths.add(surveyFile(event));
    else ids.add(id.replace('-survey-', '-'));
  }
  return (file) => ids.has(file.fileId) || paths.has(file.file);
}

function causesOf(
  problems: readonly Problem[],
  files: readonly FileFact[],
  network: NetworkFact | undefined,
  unreached: (file: FileFact) => boolean,
  zone: string,
): CauseFact[] {
  const causes: CauseFact[] = [];
  const byCause = new Map<string, FileFact[]>();
  for (const file of files) {
    const cause = fileCause(file);
    if (cause !== undefined) byCause.set(cause, [...(byCause.get(cause) ?? []), file]);
  }
  if (network !== undefined && !byCause.has('network')) byCause.set('network', []);
  for (const [kind, group] of byCause) {
    // What became of a pull request after the night: a line for each issue still open, and for each one closed.
    if (kind === 'still_open' || kind === 'pr_closed') {
      causes.push(...afterMergeCauses(kind, group));
      continue;
    }
    const finished = group.map((file) => file.finishedAt ?? '').filter((at) => at !== '').sort((a, b) => a.localeCompare(b));
    const first = kind === 'network' && network !== undefined ? network.from : (finished[0] ?? '');
    const last = kind === 'network' && network !== undefined ? network.to : (finished.at(-1) ?? first);
    // The network's count is every drop's together: what it stopped all night.
    const drops = network === undefined ? [] : [network, ...network.blips];
    const count = kind === 'network' && network !== undefined ? drops.reduce((sum, drop) => sum + drop.writerRuns + drop.agentErrors + drop.others.length + drop.gaveUp.length, 0) : group.length;
    causes.push({ kind, ...fileCauseWords(kind, group, network, unreached, zone), files: group.map((file) => file.file), costUsd: sumUsd(group), count: Math.max(count, 1), first, last });
  }
  // The causes no file carries: the agents, the tools, the survey.
  const lines = problems.filter((problem) => !problem.routine && !byCause.has(problem.cause));
  for (const kind of [...new Set(lines.map((problem) => problem.cause))]) {
    const own = lines.filter((problem) => problem.cause === kind);
    const [head] = own;
    if (head === undefined) continue;
    const fixed = own.every((problem) => problem.outcome.startsWith('fixed'));
    const outcome = (fixed ? head : (own.find((problem) => !problem.outcome.startsWith('fixed')) ?? head)).outcome;
    const many = MANY_WORDS[kind];
    const text = own.length === 1 ? head.text : many === undefined ? `${head.text} (and ${plural(own.length - 1, 'more like it')})` : many(own.length);
    causes.push({
      kind,
      text,
      cost: head.cost,
      outcome,
      files: [],
      costUsd: 0,
      count: own.reduce((sum, problem) => sum + problem.count, 0),
      first: head.first,
      last: own.map((problem) => problem.last).sort((a, b) => a.localeCompare(b)).at(-1) ?? head.last,
      timed: kind === 'restart',
    });
  }
  // A tie in files goes to the cause that struck more often (the network's every failed call counts).
  return causes.sort((a, b) => tierOf(a.kind) - tierOf(b.kind) || b.files.length - a.files.length || b.count - a.count || b.costUsd - a.costUsd || a.first.localeCompare(b.first));
}

/** One line for each issue still open after its merge, or for each pull request closed without merging. */
function afterMergeCauses(kind: 'still_open' | 'pr_closed', group: readonly FileFact[]): CauseFact[] {
  return group.flatMap((file) => {
    const at = file.afterMerge?.at ?? file.finishedAt ?? '';
    const base = { kind, files: [file.file], costUsd: file.costUsd, count: 1, first: at, last: at, timed: false };
    if (kind === 'pr_closed') {
      const issues = Math.max(file.issueKeys.length - file.notFixed, 0);
      return [{ ...base, text: `${repoPr(file)} was closed without merging${file.closedWhy === undefined ? '' : `: ${file.closedWhy}`}`, cost: `the fix for its ${plural(issues, 'SonarQube issue')}`, outcome: 'not fixed' }];
    }
    return file.issues
      .filter((issue) => issue.answer === 'still open')
      .map((issue) => ({
        ...base,
        text: `${repoPr(file)} was merged, but SonarQube still shows its issue open on main (${issueWords(issue)})`,
        cost: 'the fix it was for',
        outcome: 'not fixed: it needs another fix',
      }));
  });
}

/** Plain words for each kind of routine work, from how often and on how many things. */
const ROUTINE_WORDS: Readonly<Record<string, (count: number, lines: number) => string>> = {
  survey_redone: (count, lines) => `the survey measured ${plural(count, 'interrupted part')} of ${plural(lines, 'file')} again`,
  invalid_mutants: (count) => `Stryker planted ${plural(count, 'bug')} that would not compile; ${count === 1 ? 'it counts' : 'they count'} neither way`,
  reaper: () => 'the run killed processes an earlier run had left behind',
};

/** The crew working as designed: hand-backs that ended in a pass, restarts that redid nothing, survey parts redone. */
function routineOf(problems: readonly Problem[], files: readonly FileFact[], restarts: readonly RestartFact[], events: readonly NightEvent[], zone: string): RoutineFact[] {
  const found: RoutineFact[] = [];
  const passed = files.flatMap((file) => file.handbacks.filter((handback) => handback.fixed && !networkTask(file, handback.task)).map((handback) => ({ file, handback })));
  if (passed.length > 0) {
    const runs = passed.reduce((sum, item) => sum + item.handback.count, 0);
    const usdTotal = passed.reduce((sum, item) => sum + item.handback.costUsd, 0);
    const onFiles = new Set(passed.map((item) => item.file.file)).size;
    found.push({
      kind: 'handback_passed',
      text: `${plural(passed.length, 'hand-back')} from the Prover${onFiles === passed.length ? '' : ` on ${plural(onFiles, 'file')}`} ended in a pass (${plural(runs, 'more Writer run')}${usdTotal > 0 ? `, $${usdTotal.toFixed(2)}` : ''})`,
      count: passed.length,
    });
  }
  const redone = num(events.findLast((event) => event.type === 'night.redone')?.data, 'count') ?? 0;
  for (const restart of restarts) {
    if (restart.stoppedAt === undefined || redone > 0 || restart.redoneStages.length > 0) continue;
    const down = durationText(Math.max(0, Date.parse(restart.pickedUpAt) - Date.parse(restart.stoppedAt)));
    const from = restart.step === undefined ? '' : ` from step ${String(restart.step)} of ${String(restart.steps)}`;
    found.push({ kind: 'restart', text: `the restart at ${localTime(restart.stoppedAt, zone)} redid nothing (${down} down, picked up${from})`, count: 1 });
  }
  for (const kind of Object.keys(ROUTINE_WORDS)) {
    const own = problems.filter((problem) => problem.routine && problem.kind === kind);
    if (own.length === 0) continue;
    const count = own.reduce((sum, problem) => sum + problem.count, 0);
    found.push({ kind, text: ROUTINE_WORDS[kind]?.(count, own.length) ?? kind, count });
  }
  return found;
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

function costOf(events: readonly NightEvent[], files: readonly FileFact[]): CostFact {
  let tirion = 0;
  let savings = 0;
  let saved = false;
  let writerRuns = 0;
  const agentMicros: Record<string, number> = {};
  const agentCalls: Record<string, number> = {};
  let onClaudeCode = false;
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
      if (str(event.data, 'via') === 'claude_code') onClaudeCode = true;
    }
  }
  const agentTotal = Object.values(agentMicros).reduce((sum, value) => sum + value, 0);
  const tirionOn: Record<string, number> = {};
  for (const provider of files.flatMap((file) => file.writerProviders)) tirionOn[provider] = (tirionOn[provider] ?? 0) + 1;
  return {
    tirionUsd: usd(tirion),
    ...(saved ? { savingsUsd: usd(savings) } : {}),
    writerRuns,
    agentUsd: Object.fromEntries(Object.entries(agentMicros).map(([agent, micros]) => [agent, usd(micros)])),
    agentCalls,
    totalUsd: usd(tirion + agentTotal),
    ...(onClaudeCode ? { agentsOn: 'claude_code' as const } : {}),
    ...(writerRuns === 0 ? {} : { tirionOn }),
  };
}

// ---- the best fix --------------------------------------------------------------------------------------------------

/**
 * The best fix: once SonarQube and GitHub were asked after the night (`confirmed`), only a pull request with an issue
 * SonarQube closed as FIXED after its merge; before, only a pull request ready to merge. Of those, the one whose tests
 * gained the most, then the one with the most issues.
 */
export function bestFixOf(files: readonly FileFact[], confirmed = false): FileFact | undefined {
  const ready = confirmed ? files.filter((file) => (file.afterMerge?.fixed ?? 0) > 0) : files.filter((file) => file.ready && fileCause(file) === undefined);
  const gain = (file: FileFact): number => (file.afterTests?.caught ?? file.before?.caught ?? 0) - (file.before?.caught ?? 0);
  const issues = (file: FileFact): number => (confirmed ? (file.afterMerge?.fixed ?? 0) : Math.max(file.issueKeys.length - file.notFixed, 0));
  return [...ready].sort((a, b) => gain(b) - gain(a) || issues(b) - issues(a) || (a.prNumber ?? 0) - (b.prNumber ?? 0))[0];
}

// ---- the run's own time zone -----------------------------------------------------------------------------------

const DAY_MINUTES = 24 * 60;
const ENDS_AT = /the night ends at (\d{1,2}):(\d{2})/;
const LOG_TIME = /^(\d{2}):(\d{2}) {2}/;
/** The events that may record the run's zone, or its end on its own clock. */
const ZONE_EVENTS: ReadonlySet<string> = new Set(['night.started', 'night.picked_up', 'night.restarted', 'shift.started']);

/** Minutes ahead of UTC that the wall clock `hours:minutes` was at the instant `at` (a whole minute off UTC's). */
function offsetFrom(hours: number, minutes: number, at: number): number {
  const utc = new Date(at);
  const ahead = (((hours * 60 + minutes - (utc.getUTCHours() * 60 + utc.getUTCMinutes())) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  // Zones run from 12 hours behind UTC to 14 ahead.
  return ahead > 14 * 60 ? ahead - DAY_MINUTES : ahead;
}

/**
 * The time zone the run's own clock was in, from its records, never the machine reading them: the zone the night
 * recorded when it started (`timeZone`, since P16); else the offset between a time the night wrote on its own clock and
 * the same moment in UTC: the night's end (`the night ends at 06:55` beside `end`), or the first night.log line beside
 * its event. Only a run whose records say neither is read in the machine's zone. An offset is named by the zone that
 * has it (`+05:30` is IST).
 */
export function runZoneOf(events: readonly NightEvent[], runDir: string): string {
  const starts = events.filter((event) => ZONE_EVENTS.has(event.type));
  const recorded = starts.map((event) => str(event.data, 'timeZone')).find((zone) => zone !== undefined && isZone(zone));
  if (recorded !== undefined) return recorded;
  for (const event of starts) {
    const end = Date.parse(str(event.data, 'end') ?? '');
    const clock = ENDS_AT.exec(event.message ?? '');
    if (clock !== null && !Number.isNaN(end)) return zoneForOffset(offsetFrom(Number(clock[1]), Number(clock[2]), end), end);
  }
  const logPath = join(runDir, NIGHT_LOG_FILE);
  const first = events.find((event) => event.message !== undefined);
  const line = existsSync(logPath) ? LOG_TIME.exec(readFileSync(logPath, 'utf8')) : null;
  if (first !== undefined && line !== null) {
    const at = Date.parse(first.at);
    return zoneForOffset(offsetFrom(Number(line[1]), Number(line[2]), at), at);
  }
  return machineZone();
}

// ---- the whole run -----------------------------------------------------------------------------------------------

/** The facts of the run in `runDir`, from its events.jsonl and the files its events point to. */
export function computeFacts(runDir: string, options: FactsOptions = {}): RunFacts {
  const recorded = readEvents(join(runDir, EVENTS_FILE));
  const until = options.until === undefined ? Number.POSITIVE_INFINITY : Date.parse(options.until);
  // A replay that reached the run's last record is the run as it ended.
  const asEnded = options.until === undefined || until >= Math.max(...recorded.map((event) => Date.parse(event.at)));
  const events = recorded.filter((event) => Date.parse(event.at) <= until);
  if (events.length === 0) throw new Error(`${join(runDir, EVENTS_FILE)} has no events: is this a run folder?`);
  const started = events.find((event) => event.type === 'night.started');
  const startAt = Date.parse(started?.at ?? events[0]?.at ?? '');
  const endAt = Math.max(...events.map((event) => Date.parse(event.at)));
  const times = nightTimes(events, new Date(startAt), new Date(endAt));
  const zone = runZoneOf(events, runDir);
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
  // What was learnt after the night counts only for the run as it ended, not for a replay of the night so far.
  const confirmed = asEnded ? part<Confirmed | undefined>('files', undefined, () => readConfirmed(runDir)) : undefined;
  const foundLater = asEnded ? part<FoundLater[]>('problems', [], () => readFoundLater(runDir)) : [];
  const files = part<FileFact[]>('files', [], () => {
    const projects = new Map<string, string>();
    for (const event of events.filter((item) => item.type === 'scout.repo')) {
      const repo = str(event.data, 'repo');
      const project = str(event.data, 'project');
      if (repo !== undefined && project !== undefined) projects.set(repo, project);
    }
    const sonar: SonarContext = { issues: planIssues(runDir), ruleNames: ruleNamesOf(events), projects };
    const closedWhys = asEnded ? readClosedWhys(runDir) : [];
    return buildFiles(events).map((build) => afterNight(fileFact(build, runDir, options, sonar), confirmed, foundLater, sonar, closedWhys));
  });
  // A pull request whose gate is still pending holds its fix too: the report counts it, and says the gate is pending.
  // One that needs a look at its newest reading (a failed gate, a failed check, new issues in the fix) holds no fix a
  // person can merge: it is counted apart, and named.
  const fixed = files.filter((file) => FIXED_STATUSES.has(file.status) && fileCause(file) === undefined);
  const opened = files.filter((file) => file.prNumber !== undefined);
  const failedGates = opened.filter((file) => fileCause(file) === 'gate_failed');
  const needsLook = opened.filter((file) => PULL_REQUEST_CAUSES.has(fileCause(file) ?? ''));
  const repos = [...new Set([...events.filter((event) => event.type === 'scout.repo').map((event) => str(event.data, 'repo') ?? ''), ...files.map((file) => file.repo)])].filter(
    (repo) => repo !== '',
  );
  const waitingMutants = files.reduce((sum, file) => sum + file.waiting.filter((note) => note.decision?.status !== 'approved').length, 0);
  const notFixedFiles = files.filter((file) => !FIXED_STATUSES.has(file.status) && file.alreadyFixedBy === undefined);
  // Only the pull requests still open for a person: one merged or closed since is no longer to review.
  const prs = fixed.filter(stillOpenPr);
  const waitingFiles = files.filter((file) => file.waiting.some((note) => note.decision?.status !== 'approved')).length;
  const survey = part('survey', undefined, () => surveyOf(runDir, repos));
  const crewCommit = str(started?.data, 'commit');
  const kind = runKind(started, basename(runDir), events);
  const restarts = part<RestartFact[]>('restarts', [], () => restartsOf(events));
  const hours = part<HourFact[]>('hours', [], () => hoursOf(events, startAt, endAt, zone));
  const problems = part<Problem[]>('problems', [], () => problemsOf(events, files, restarts, zone, runDir));
  const network = part<NetworkFact | undefined>('problems', undefined, () => networkFactOf(events, files));
  const causes = part<CauseFact[]>('problems', [], () => causesOf(problems, files, network, surveyUnreached(events), zone));
  const routine = part<RoutineFact[]>('problems', [], () => routineOf(problems, files, restarts, events, zone));
  const cost = part<CostFact>('cost', { tirionUsd: 0, writerRuns: 0, agentUsd: {}, agentCalls: {}, totalUsd: 0 }, () => costOf(events, files));
  // A file whose tests caught every planted bug before needs no new tests: its count after is its count before.
  const afterOf = (file: FileFact): BreakCount | undefined => file.afterTests ?? (file.before !== undefined && file.before.caught === file.before.total ? file.before : undefined);
  // The tests count over every pull request the crew opened: its tests were proven, whatever its reading says now.
  const proven = opened.filter((file) => file.before !== undefined && afterOf(file) !== undefined);
  const needsYouMinutes = roundEstimate(prs.length * REVIEW_MINUTES.pullRequest + waitingMutants * REVIEW_MINUTES.mutant + needsLook.length * REVIEW_MINUTES.failedGate);
  const bestFix = bestFixOf(files, confirmed !== undefined);
  const missed = missedByCi(opened);
  const firstReport = events.find((event) => event.type === 'report.written');
  const rewrite =
    firstReport === undefined || options.writtenAt === undefined ? undefined : { at: options.writtenAt, firstAt: firstReport.at, firstSent: firstReport.data?.posted === true };
  const sum = (counts: (BreakCount | undefined)[]): BreakCount => ({
    caught: counts.reduce((total, count) => total + (count?.caught ?? 0), 0),
    total: counts.reduce((total, count) => total + (count?.total ?? 0), 0),
  });
  return {
    run: basename(runDir),
    kind,
    runWord: runWordOf(kind, new Date(startAt), zone),
    zone: zoneName(new Date(startAt), zone),
    timeZone: zone,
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
    breakerRuns: events.filter((event) => event.type === 'breaker.result').length,
    surveyParts: events.filter((event) => event.type === 'survey.started').length,
    watchChecks: events.filter((event) => event.type === 'watch.check').length,
    issuesInPullRequests: fixed.reduce((total, file) => total + Math.max(file.issueKeys.length - file.notFixed, 0), 0),
    pullRequests: prs.length,
    ...(confirmed === undefined ? {} : { confirmed: confirmedFactOf(confirmed) }),
    ...(foundLater.length === 0 ? {} : { foundLater }),
    openedPullRequests: opened.length,
    readyPullRequests: opened.filter((file) => file.ready).length,
    gatesPassed: opened.filter((file) => file.gate !== undefined && gatePassed(file.gate)).length,
    gatesFailed: failedGates.map((file) => file.prNumber ?? 0),
    needsLook: needsLook.map((file) => file.prNumber ?? 0),
    ...(bestFix === undefined ? {} : { bestFix: { prNumber: bestFix.prNumber ?? 0, repo: bestFix.repo, file: bestFix.file } }),
    waitingMutants,
    waitingFiles,
    ...(proven.length === 0 ? {} : { testsBefore: sum(proven.map((file) => file.before)), testsAfter: sum(proven.map(afterOf)) }),
    ...(missed.length === 0 ? {} : { testsMissedByCi: { count: missed.reduce((total, item) => total + item.count, 0), prs: missed } }),
    refusedFiles: notFixedFiles.length,
    files,
    problems,
    causes,
    routine,
    ...(network === undefined ? {} : { network }),
    hours,
    hoursAllWorked: hours.filter(allWorked).length,
    ...(survey === undefined ? {} : { survey }),
    cost,
    // Only what needs a person: the pull requests to review, the planted bugs to decide on, the pull requests to look at.
    needsYouItems: prs.length + waitingFiles + needsLook.length,
    needsYouMinutes,
    needsYouTime: minutesText(needsYouMinutes),
    ...(rewrite === undefined ? {} : { rewrite }),
    ...(Object.keys(unknown).length === 0 ? {} : { unknown }),
  };
}

/** The failed checks whose reason the run's records do not keep: the report reads each from GitHub (its error annotation). */
export function unexplainedChecks(facts: Pick<RunFacts, 'files'>): { repo: string; prUrl: string; sha: string; name: string }[] {
  return facts.files.flatMap((file) => {
    const gate = file.gate;
    if (gate === undefined || file.prUrl === undefined) return [];
    const prUrl = file.prUrl;
    return gate.failedChecks.filter((check) => check.why === undefined).map((check) => ({ repo: file.repo, prUrl, sha: gate.sha, name: check.name }));
  });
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
