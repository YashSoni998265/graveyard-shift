// GitHub and SonarQube for the Gatekeeper, in memory: pull requests, labels, the checks on each commit and the PR's
// quality gate. Each call that changes something appends one line to an effects file (see night-fakes.ts), so a test
// can count what really happened, even across a crash.
import type { GitHubPort, SonarPort } from '../../src/roles/gatekeeper.ts';
import type { CommitCheck, PullRequestRef, PullRequestState } from '../../src/tools/github.ts';
import type { SonarIssue } from '../../src/tools/issues.ts';
import type { QualityGate } from '../../src/tools/sonarqube.ts';
import { record } from './night-fakes.ts';

export const REQUIRED_CHECKS = ['Tests, mutants and SonarQube Cloud', 'SonarCloud Code Analysis'];

/** What the checks on the n-th commit read: all passed, the gate failed, or still running. */
export type Round = 'success' | 'failure' | 'pending';

export class FakeGitHub implements GitHubPort {
  readonly slug: string;
  readonly prs: (PullRequestRef & { head: string; base: string; title: string; body: string })[] = [];
  readonly labels = new Set<string>();
  readonly prLabels = new Map<number, string[]>();
  /** Commits in the order the checks were first asked about; their round decides what the checks say. */
  readonly commits: string[] = [];
  private readonly rounds: readonly Round[];
  private readonly effects: string | undefined;
  private readonly readBody: (path: string) => string;

  constructor(options: { slug?: string; rounds?: readonly Round[]; effects?: string; readBody?: (path: string) => string } = {}) {
    this.slug = options.slug ?? 'o/n';
    this.rounds = options.rounds ?? ['success'];
    this.effects = options.effects;
    this.readBody = options.readBody ?? (() => '');
  }

  private note(what: string): void {
    if (this.effects !== undefined) record(this.effects, what);
  }

  authStatus(): Promise<{ ok: boolean; detail: string }> {
    return Promise.resolve({ ok: true, detail: 'signed in' });
  }

  findOpenPullRequest(head: string, base: string): Promise<PullRequestRef | undefined> {
    const pr = this.prs.find((item) => item.head === head && item.base === base);
    return Promise.resolve(pr === undefined ? undefined : { number: pr.number, url: pr.url, headSha: pr.headSha });
  }

  createPullRequest(options: { head: string; base: string; title: string; bodyFile: string }): Promise<PullRequestRef> {
    const number = this.prs.length + 7;
    const pr = { number, url: `https://github.com/${this.slug}/pull/${String(number)}`, headSha: '', head: options.head, base: options.base, title: options.title, body: this.readBody(options.bodyFile) };
    this.prs.push(pr);
    this.note(`gh:pr-create:${options.head}`);
    return Promise.resolve({ number, url: pr.url, headSha: '' });
  }

  requiredChecks(): Promise<string[] | undefined> {
    return Promise.resolve([...REQUIRED_CHECKS]);
  }

  /** The round of `sha`: by the order commits were first asked about. */
  roundOf(sha: string): Round {
    if (!this.commits.includes(sha)) this.commits.push(sha);
    const index = this.commits.indexOf(sha);
    return this.rounds[Math.min(index, this.rounds.length - 1)] ?? 'success';
  }

  commitChecks(sha: string): Promise<CommitCheck[]> {
    const round = this.roundOf(sha);
    return Promise.resolve(
      REQUIRED_CHECKS.map((name): CommitCheck => {
        if (round === 'pending') return { name, status: 'in_progress', conclusion: null };
        const failed = round === 'failure' && name === 'SonarCloud Code Analysis';
        return { name, status: 'completed', conclusion: failed ? 'failure' : 'success', ...(failed ? { summary: 'Quality Gate failed' } : {}) };
      }),
    );
  }

  labelExists(name: string): Promise<boolean> {
    return Promise.resolve(this.labels.has(name));
  }

  createLabel(name: string): Promise<void> {
    this.labels.add(name);
    this.note(`gh:label-create:${name}`);
    return Promise.resolve();
  }

  pullRequestLabels(number: number): Promise<string[]> {
    return Promise.resolve(this.prLabels.get(number) ?? []);
  }

  addLabel(number: number, name: string): Promise<void> {
    this.prLabels.set(number, [...(this.prLabels.get(number) ?? []), name]);
    this.note(`gh:label-add:${String(number)}:${name}`);
    return Promise.resolve();
  }

  removeLabel(number: number, name: string): Promise<void> {
    this.prLabels.set(number, (this.prLabels.get(number) ?? []).filter((label) => label !== name));
    this.note(`gh:label-remove:${String(number)}:${name}`);
    return Promise.resolve();
  }

  /** Pushed heads by branch, set by tests (the real head comes from git); else the last commit asked about. */
  readonly heads = new Map<string, string>();
  /** Comments by people on each pull request. */
  readonly comments = new Map<number, number>();
  /** The base branch's head on GitHub; `base` until a test moves it. */
  upstreamSha = 'base';

  pullRequestState(number: number): Promise<PullRequestState> {
    const pr = this.prs.find((item) => item.number === number);
    if (pr === undefined) return Promise.reject(new Error(`no pull request #${String(number)}`));
    this.note(`gh:pr-view:${String(number)}`);
    return Promise.resolve({
      state: 'OPEN',
      headSha: this.heads.get(pr.head) ?? this.commits.at(-1) ?? pr.headSha,
      labels: this.prLabels.get(number) ?? [],
      reviewComments: this.comments.get(number) ?? 0,
      changesRequested: false,
    });
  }

  branchHeadSha(): Promise<string> {
    return Promise.resolve(this.upstreamSha);
  }
}

/** SonarQube: the gate follows the checks of the commit asked about last; a failing gate has one issue. */
export function fakeSonar(github: FakeGitHub): SonarPort {
  const failing = (): boolean => {
    const sha = github.commits.at(-1);
    return sha !== undefined && github.roundOf(sha) === 'failure';
  };
  return {
    qualityGate: (): Promise<QualityGate> =>
      Promise.resolve(
        failing()
          ? { status: 'ERROR', conditions: [{ status: 'ERROR', metricKey: 'new_reliability_rating', comparator: 'GT', errorThreshold: '1', actualValue: '3' }] }
          : { status: 'OK', conditions: [{ status: 'OK', metricKey: 'new_coverage', comparator: 'LT', errorThreshold: '80', actualValue: '100' }] },
      ),
    openIssues: (): Promise<SonarIssue[]> =>
      Promise.resolve(
        failing()
          ? [{ key: 'AX1', rule: 'graveyard-shift:surviving-mutant', component: 'p:src/pricing.ts', message: 'A planted bug survived', line: 3, impacts: [{ softwareQuality: 'RELIABILITY', severity: 'HIGH' }] }]
          : [],
      ),
  };
}

