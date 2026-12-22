// Watch mode (decision 18; docs/design.md "How it must use Omega" 7): every 15 minutes, with no model call, it reads
// each of the night's pull requests (the checks on its head commit, SonarQube's gate, what people said on it), each
// target's base branch upstream, and each target's quality gate on its main branch in SonarQube with the issues that
// are new since the last check, and logs one line for each. It runs the whole night: beside the file jobs (read only)
// and after them. It never starts a new file. What it finds goes back to
// the night: a green pull request still without its label gets `graveyard:ready`, and a failed reading (a failed check,
// a failed gate, or an open SonarQube issue in the fix) loses the label and is handed back to the Writer within the
// file's hand-backs and the budget.
import type { NightLog } from '../log.ts';
import { type GateReading, type GitHubPort, READY_LABEL, type SonarPort, describeReading, judgeChecks, readGateDetails, readingData } from '../roles/gatekeeper.ts';
import { describeCondition } from '../tools/sonarqube.ts';
import type { FileJobStatus } from './file-job.ts';

/** How often watch mode looks. */
export const WATCH_EVERY_MS = 15 * 60_000;

/** One of the night's pull requests. */
export interface WatchedPullRequest {
  readonly fileId: string;
  readonly file: string;
  readonly repo: string;
  readonly prNumber: number;
  /** What its file job ended with; `waiting` for the crew's pull request from an earlier run. */
  readonly status: FileJobStatus | 'waiting';
}

/** One target, as watch mode reads it. */
export interface WatchTarget {
  readonly repo: string;
  readonly baseBranch: string;
  /** The commit the night's branches start from. */
  readonly baseSha: string;
  readonly sonarProject: string;
  readonly github: Pick<GitHubPort, 'requiredChecks' | 'commitChecks' | 'pullRequestState' | 'branchHeadSha' | 'checkWhy'>;
  readonly sonar: SonarPort;
}

export type WatchState = 'passed' | 'failed' | 'pending' | 'merged' | 'closed' | 'unreadable';

export interface WatchFinding {
  readonly pr: WatchedPullRequest;
  readonly state: WatchState;
  readonly headSha?: string;
  readonly labelled: boolean;
  readonly reading?: GateReading;
  readonly reviewComments: number;
  readonly error?: string;
}

export interface WatchCheckInput {
  readonly prs: readonly WatchedPullRequest[];
  readonly targets: readonly WatchTarget[];
  readonly log: NightLog;
  /** The check's number tonight, for the log. */
  readonly number: number;
  /** Each target's open issue keys on its main branch at the last check (kept by the caller, updated here). */
  readonly seen?: Map<string, ReadonlySet<string>>;
  /** Gets every read that failed, in its own words (the night waits for the network when one names a network error). */
  readonly errors?: string[];
}

const MAX_NEW_ISSUES_SHOWN = 3;

/** One target's main branch in SonarQube: its quality gate and its open issues, with those new since the last check. */
async function mainBranchLine(target: WatchTarget, seen: Map<string, ReadonlySet<string>> | undefined): Promise<string> {
  const gate = await target.sonar.qualityGate(target.sonarProject);
  const issues = await target.sonar.openIssues(target.sonarProject);
  const before = seen?.get(target.repo);
  seen?.set(target.repo, new Set(issues.map((issue) => issue.key)));
  const failed = gate.conditions.filter((condition) => condition.status === 'ERROR').map(describeCondition);
  const gateWords = `quality gate ${gate.status}${failed.length === 0 ? '' : ` (${failed.join('; ')})`}`;
  if (before === undefined) return `${target.repo} main branch in SonarQube: ${gateWords}; ${plural(issues.length, 'open issue')} (the first look tonight)`;
  const fresh = issues.filter((issue) => !before.has(issue.key));
  const shown = fresh.slice(0, MAX_NEW_ISSUES_SHOWN).map((issue) => `${issue.key} ${issue.rule} in ${issue.component.slice(issue.component.indexOf(':') + 1)}`);
  const more = fresh.length > shown.length ? `, and ${String(fresh.length - shown.length)} more` : '';
  return `${target.repo} main branch in SonarQube: ${gateWords}; ${plural(issues.length, 'open issue')}, ${String(fresh.length)} new since the last check${shown.length === 0 ? '' : ` (${shown.join('; ')}${more})`}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

async function readPullRequest(pr: WatchedPullRequest, target: WatchTarget): Promise<WatchFinding> {
  try {
    const info = await target.github.pullRequestState(pr.prNumber);
    const base = { pr, headSha: info.headSha, labelled: info.labels.includes(READY_LABEL), reviewComments: info.reviewComments };
    if (info.state === 'MERGED') return { ...base, state: 'merged' };
    if (info.state === 'CLOSED') return { ...base, state: 'closed' };
    const required = await target.github.requiredChecks(target.baseBranch);
    const checks = judgeChecks(await target.github.commitChecks(info.headSha), required);
    const reading = await readGateDetails(target, pr.prNumber, { round: 0, sha: info.headSha, state: checks.state, checks, issues: [] });
    return { ...base, state: reading.state, reading };
  } catch (error) {
    return { pr, state: 'unreadable', labelled: false, reviewComments: 0, error: errorText(error) };
  }
}

function findingLine(finding: WatchFinding): string {
  const { pr } = finding;
  const head = `#${String(pr.prNumber)} (${pr.file})${finding.headSha === undefined ? '' : ` at ${finding.headSha.slice(0, 7)}`}`;
  if (finding.state === 'unreadable') return `${head}: could not be read (${finding.error ?? 'unknown error'}); next check in 15 min`;
  const people = `${plural(finding.reviewComments, 'comment')} by people`;
  if (finding.state === 'merged') return `${head}: merged by a person; ${people}`;
  if (finding.state === 'closed') return `${head}: closed without merging; ${people}`;
  const reading = finding.reading === undefined ? '' : ` (${describeReading(finding.reading)})`;
  return `${head}: ${finding.state.toUpperCase()}${reading}; ${people}${finding.labelled ? `; labelled ${READY_LABEL}` : ''}`;
}

export interface NightWatchOptions {
  /** One watch check (it logs its own lines; read only). */
  readonly check: (number: number) => Promise<WatchFinding[]>;
  readonly now: () => Date;
  readonly everyMs?: number;
  /** How often the timer looks whether a check is due. */
  readonly tickMs?: number;
}

/**
 * The watch checks beside the file jobs: every 15 minutes, read only, from the first file to the last. Run 2 read
 * SonarQube only when a file reached its fix or its gate, so the hours spent writing tests or waiting read nothing. What a
 * check finds that needs the work folder (a failed gate to hand back) or a label waits until the files are done; then
 * the night's own watch mode carries on the same 15-minute rhythm (`nextDue`, `checks`).
 */
export class NightWatch {
  private readonly options: NightWatchOptions;
  private readonly every: number;
  private nextAt: number;
  private running: Promise<unknown> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  /** Checks run so far. */
  checks = 0;
  /** A check saw a failed gate or a green pull request without its label: watch mode acts at once after the files. */
  needsAction = false;

  constructor(options: NightWatchOptions) {
    this.options = options;
    this.every = options.everyMs ?? WATCH_EVERY_MS;
    this.nextAt = options.now().getTime();
  }

  /** When the next check is due (ms since the epoch). */
  get nextDue(): number {
    return this.nextAt;
  }

  /** Runs a check when one is due and none is running. Never throws. */
  async tick(): Promise<void> {
    if (this.running !== undefined || this.options.now().getTime() < this.nextAt) return;
    this.nextAt = this.options.now().getTime() + this.every;
    this.checks += 1;
    const run = this.options
      .check(this.checks)
      .then((found) => {
        if (found.some((finding) => finding.state === 'failed' || (finding.state === 'passed' && !finding.labelled))) this.needsAction = true;
      })
      .catch(() => {
        // A check logs what it could not read; the next one tries again.
      });
    this.running = run;
    try {
      await run;
    } finally {
      this.running = undefined;
    }
  }

  /** Checks now, then whenever one is due, until `stop`. */
  start(): void {
    if (this.timer !== undefined) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? 60_000);
    this.timer.unref();
  }

  get started(): boolean {
    return this.timer !== undefined;
  }

  /** Stops the timer and waits for a check that is running. */
  async stop(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

/** One watch check: a line per pull request, per target's base branch and per target's main-branch gate. Never throws. */
export async function watchCheck(input: WatchCheckInput): Promise<WatchFinding[]> {
  const { log } = input;
  const earlier = input.prs.filter((pr) => pr.status === 'waiting').length;
  const tonight = input.prs.length - earlier;
  const which = `${plural(tonight, 'pull request')} from tonight${earlier === 0 ? '' : `, ${plural(earlier, 'pull request')} from earlier runs`}`;
  log.say('watch', `watch check ${String(input.number)}: ${which}, ${plural(input.targets.length, 'base branch')} upstream and ${plural(input.targets.length, 'main-branch quality gate')} in SonarQube (every 15 min, no model calls)`, {
    type: 'watch.check',
    data: { number: input.number, prs: input.prs.length, earlier },
  });
  const findings: WatchFinding[] = [];
  for (const pr of input.prs) {
    const target = input.targets.find((candidate) => candidate.repo === pr.repo);
    if (target === undefined) continue;
    const finding = await readPullRequest(pr, target);
    findings.push(finding);
    if (finding.error !== undefined) input.errors?.push(finding.error);
    log.say('watch', findingLine(finding), {
      type: 'watch.pr',
      data: {
        fileId: pr.fileId,
        prNumber: pr.prNumber,
        // The checks, the gate and the open issues apart, like the Gatekeeper's own reading: the newest reading stands.
        ...(finding.reading === undefined ? {} : readingData(finding.reading)),
        state: finding.state,
        headSha: finding.headSha ?? null,
        reviewComments: finding.reviewComments,
        labelled: finding.labelled,
      },
    });
  }
  for (const target of input.targets) {
    let line: string;
    try {
      const head = await target.github.branchHeadSha(target.baseBranch);
      line =
        head === target.baseSha
          ? `${target.repo} ${target.baseBranch} upstream: unchanged at ${head.slice(0, 7)} since the night began`
          : `${target.repo} ${target.baseBranch} upstream: moved from ${target.baseSha.slice(0, 7)} to ${head.slice(0, 7)} since the night began; tonight's pull requests are checked against it by GitHub, and the crew never rebases`;
    } catch (error) {
      input.errors?.push(errorText(error));
      line = `${target.repo} ${target.baseBranch} upstream: could not be read (${errorText(error)})`;
    }
    log.say('watch', line, { type: 'watch.upstream', data: { repo: target.repo } });
    let sonar: string;
    try {
      sonar = await mainBranchLine(target, input.seen);
    } catch (error) {
      input.errors?.push(errorText(error));
      sonar = `${target.repo} main branch in SonarQube: could not be read (${errorText(error)}); next check in 15 min`;
    }
    log.say('watch', sonar, { type: 'watch.main', data: { repo: target.repo, project: target.sonarProject } });
  }
  return findings;
}
