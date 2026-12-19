// Watch mode (decision 18; docs/design.md "How it must use Omega" 7): every 15 minutes, with no model call, it reads
// each of the night's pull requests (the checks on its head commit, SonarQube's gate, what people said on it) and each
// target's base branch upstream, and logs one line for each. It never starts a new file. What it finds goes back to
// the night: a green pull request still without its label gets `graveyard:ready`, and a failed gate is handed back to
// Writer B within the file's hand-backs and the budget.
import type { NightLog } from '../log.ts';
import { type GateReading, type GitHubPort, READY_LABEL, type SonarPort, describeReading, judgeChecks, readGateDetails } from '../roles/gatekeeper.ts';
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
  readonly github: Pick<GitHubPort, 'requiredChecks' | 'commitChecks' | 'pullRequestState' | 'branchHeadSha'>;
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

/** One watch check: a line per pull request and per target's base branch. Never throws. */
export async function watchCheck(input: WatchCheckInput): Promise<WatchFinding[]> {
  const { log } = input;
  const earlier = input.prs.filter((pr) => pr.status === 'waiting').length;
  const tonight = input.prs.length - earlier;
  const which = `${plural(tonight, 'pull request')} from tonight${earlier === 0 ? '' : `, ${plural(earlier, 'pull request')} from earlier runs`}`;
  log.say('watch', `watch check ${String(input.number)}: ${which} and ${plural(input.targets.length, 'base branch')} upstream (every 15 min, no model calls)`, {
    type: 'watch.check',
    data: { number: input.number, prs: input.prs.length, earlier },
  });
  const findings: WatchFinding[] = [];
  for (const pr of input.prs) {
    const target = input.targets.find((candidate) => candidate.repo === pr.repo);
    if (target === undefined) continue;
    const finding = await readPullRequest(pr, target);
    findings.push(finding);
    log.say('watch', findingLine(finding), {
      type: 'watch.pr',
      data: { fileId: pr.fileId, prNumber: pr.prNumber, state: finding.state, headSha: finding.headSha ?? null, reviewComments: finding.reviewComments },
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
      line = `${target.repo} ${target.baseBranch} upstream: could not be read (${errorText(error)})`;
    }
    log.say('watch', line, { type: 'watch.upstream', data: { repo: target.repo } });
  }
  return findings;
}
