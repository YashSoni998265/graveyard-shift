// A whole real night on a fake clock (docs/plan.md §7): Tirion, Stryker, GitHub and SonarQube are faked, and every
// fake moves the clock forward by what the real thing would take. The 6-hour rule of the hackathon is checked on the
// night's own log: the fix files finish in minutes, the survey keeps working until start + 6 h, the report comes only
// after that, no line is ever more than 20 minutes after the one before while work remains, and a restart keeps the
// end time the first start worked out.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type NightEvent, readEvents } from '../src/log.ts';
import { EXIT, type NightOptions, type NightOutcome, runNight } from '../src/night.ts';
import { Secrets } from '../src/env.ts';
import { type BreakFileOptions, breakFile } from '../src/roles/breaker.ts';
import type { ScoutSources } from '../src/roles/scout.ts';
import { ApprovalInbox } from '../src/state/approvals.ts';
import { type CloneOptions, cloneWorkFolder } from '../src/state/workdir.ts';
import { readIssuesFile } from '../src/tools/issues.ts';
import type { FileMeasures } from '../src/tools/sonarqube.ts';
import { type Mutant, StrykerRunError, groupMutants, mutantKey, verdictOf } from '../src/tools/stryker.ts';
import type { WriterRunOptions } from '../src/roles/writer.ts';
import type { SonarPort } from '../src/roles/gatekeeper.ts';
import type { SonarIssue } from '../src/tools/issues.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { fakeNightDeps } from './helpers/night-fakes.ts';
import { repoTempDir as repoTempDirFor } from './helpers/repo-tmp.ts';

const MINUTE = 60_000;
const SECRETS = new Secrets({ SONARQUBE_TOKEN: 'sqa_fake', ANTHROPIC_API_KEY: 'sk-ant-fake' });
const ISSUES = readIssuesFile(join('practice', 'issues.json')).filter((item) => !item.impacts.some((impact) => impact.softwareQuality === 'SECURITY'));
/** The night starts at 03:00 local: stop_at 06:55 comes before start + 6 h, so it ends at 09:00. */
const START = new Date('2026-12-19T03:00:00');
const END = new Date('2026-12-19T09:00:00');
/** How long the fake Stryker takes to survey one part of a file. */
const SURVEY_FILE_MS = 35 * MINUTE;

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-full-night-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

class Clock {
  t: number;

  constructor(start: Date) {
    this.t = start.getTime();
  }

  now = (): Date => new Date(this.t);

  advance(ms: number): void {
    this.t += ms;
  }
}

/** practice/'s code plus `extra` generated files, as a local git repo standing in for the fork. */
function upstream(dir: string, extra: number): string {
  const repo = join(dir, 'upstream');
  cpSync(join('practice', 'src'), join(repo, 'src'), { recursive: true });
  for (let index = 1; index <= extra; index += 1) {
    writeFileSync(join(repo, 'src', `gen-${String(index).padStart(2, '0')}.ts`), `export function gen${String(index)}(a: number): number {\n  return a >= ${String(index)} ? a : -a;\n}\n`);
  }
  const git = (args: string[]): void => {
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args]);
  };
  git(['init', '-q', '-b', 'master']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'upstream']);
  return repo;
}

function measures(extra: number): Map<string, FileMeasures> {
  const map = new Map<string, FileMeasures>([
    ['src/pricing.ts', { path: 'src/pricing.ts', coverage: 60, cognitiveComplexity: 12 }],
    ['src/text.ts', { path: 'src/text.ts', coverage: 100, cognitiveComplexity: 1 }],
  ]);
  for (let index = 1; index <= extra; index += 1) {
    const path = `src/gen-${String(index).padStart(2, '0')}.ts`;
    map.set(path, { path, coverage: 50, cognitiveComplexity: 40 - index });
  }
  return map;
}

function sources(extra: number): ScoutSources {
  return {
    openIssues: () => Promise.resolve(ISSUES),
    fileMeasures: () => Promise.resolve(measures(extra)),
    openPullRequests: () => Promise.resolve([]),
    writeReasons: () => Promise.resolve('{"reasons": {}}'),
  };
}

/** Four mutants on the file's first lines, one of them surviving. */
function surveyMutants(file: string): Mutant[] {
  return [0, 1, 2, 3].map((index) => {
    const status = index === 3 ? 'Survived' : 'Killed';
    const original = `a >= ${String(index)}`;
    const replacement = `a > ${String(index)}`;
    return {
      key: mutantKey({ file, functionName: 'f', mutator: 'EqualityOperator', original, replacement }),
      file,
      functionName: 'f',
      mutator: 'EqualityOperator',
      original,
      replacement,
      status,
      verdict: verdictOf(status),
      start: { line: 2, column: 1 + index },
      end: { line: 2, column: 2 + index },
      killedBy: [],
      coveredBy: [],
    };
  });
}

interface Scenario {
  readonly dir: string;
  readonly clock: Clock;
  readonly options: NightOptions;
  readonly runDir: string;
}

/**
 * A real night on targets/cron-parser.yml. Fix-file stages take a minute or three of the fake clock; a survey file
 * takes SURVEY_FILE_MS, printing Stryker's progress every 4 minutes, and is cut off where its time limit ends.
 */
function scenario(extra: number, overrides: { sleep?: (clock: Clock, ms: number) => Promise<void>; dir?: string; clock?: Clock } = {}): Scenario {
  counter += 1;
  const dir = overrides.dir ?? join(root, `night-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  const clock = overrides.clock ?? new Clock(START);
  const effects = join(dir, 'effects.jsonl');
  const github = new FakeGitHub({ slug: 'YashSoni998265/cron-parser', effects, readBody: (path) => readFileSync(path, 'utf8') });
  const base = fakeNightDeps(effects, { github });
  const source = overrides.dir === undefined ? upstream(dir, extra) : join(dir, 'upstream');
  const sleep = overrides.sleep;
  const deps = {
    ...base,
    approvals: new ApprovalInbox(join(dir, 'approvals.json')),
    cloneRepo: (options: CloneOptions) => cloneWorkFolder({ ...options, url: source }),
    scoutSources: sources(extra),
    sleep: (ms: number): Promise<void> => {
      if (sleep !== undefined) return sleep(clock, ms);
      clock.advance(ms);
      return Promise.resolve();
    },
    runWriter: (options: WriterRunOptions) => {
      clock.advance(3 * MINUTE);
      return base.runWriter(options);
    },
    breakFile: async (options: BreakFileOptions) => {
      if (!options.label.startsWith('part-')) {
        clock.advance(MINUTE);
        return base.breakFile(options);
      }
      const total = 40;
      let elapsed = 0;
      while (elapsed < SURVEY_FILE_MS) {
        const step = Math.min(4 * MINUTE, SURVEY_FILE_MS - elapsed);
        if (elapsed + step > (options.timeoutMs ?? Number.MAX_SAFE_INTEGER)) {
          clock.advance((options.timeoutMs ?? 0) - elapsed);
          throw new StrykerRunError('Stryker timed out on the survey', { command: [], exitCode: null, signal: 'SIGTERM', timedOut: true, durationMs: options.timeoutMs ?? 0, output: '', stdout: '' });
        }
        clock.advance(step);
        elapsed += step;
        options.onProgress?.({ tested: Math.round((total * elapsed) / SURVEY_FILE_MS), total, survived: 1, timedOut: 0 });
        await new Promise((resolve) => setImmediate(resolve));
      }
      const mutants = surveyMutants(options.file);
      return breakFile({ ...options, stryker: () => Promise.resolve({ mutants, ...groupMutants(mutants), reportPath: join(options.outDir, 'survey.report.json'), durationMs: SURVEY_FILE_MS, mutate: options.file }) });
    },
  };
  const options: NightOptions = {
    practice: false,
    configPaths: ['targets/cron-parser.yml'],
    secrets: SECRETS,
    stateRoot: join(dir, 'state'),
    runsRoot: join(dir, 'runs'),
    workRoot: join(dir, 'work'),
    pauseRoot: dir,
    tempRoots: [],
    now: clock.now,
    deps,
  };
  return { dir, clock, options, runDir: join(dir, 'runs', '2026-12-19') };
}

function at(event: NightEvent): number {
  return Date.parse(event.at);
}

function first(events: readonly NightEvent[], type: string): NightEvent {
  const found = events.find((event) => event.type === type);
  if (found === undefined) throw new Error(`no ${type} event`);
  return found;
}

/** The longest time between two night.log lines from `from` up to `to`. */
function longestGap(events: readonly NightEvent[], from: number, to: number): number {
  const times = events.filter((event) => event.message !== undefined && at(event) >= from && at(event) <= to).map(at);
  let longest = 0;
  for (let index = 1; index < times.length; index += 1) longest = Math.max(longest, (times[index] ?? 0) - (times[index - 1] ?? 0));
  return longest;
}

describe('a real night on a fake clock', () => {
  let s: Scenario;
  let outcome: NightOutcome;
  let events: NightEvent[];
  let log: string;

  beforeAll(async () => {
    s = scenario(12);
    outcome = await runNight(s.options);
    events = readEvents(join(s.runDir, 'events.jsonl'));
    log = readFileSync(join(s.runDir, 'night.log'), 'utf8');
  }, 60_000);

  it('starts with the end time and the commit, finishes the fix files in minutes, surveys until start + 6 h and reports only after it', () => {
    expect(outcome.exitCode).toBe(EXIT.ok);
    expect(log.split('\n')[0]).toMatch(/^03:00 +night +night started \(real night: .*\); thread night-2026-12-19-real-\S+; the night ends at 09:00 \(start 03:00 \+ 6 h = 09:00, later than stop_at 06:55\); runs from graveyard-shift abc1234$/);

    const fixesDone = events.filter((event) => event.type === 'file.finished');
    expect(fixesDone.map((event) => event.data?.status)).toEqual(['pr_ready', 'refused']);
    expect(Math.max(...fixesDone.map(at)) - START.getTime()).toBeLessThan(30 * MINUTE);

    const surveyed = events.filter((event) => event.type === 'survey.file');
    expect(surveyed.length).toBeGreaterThanOrEqual(9);
    expect(surveyed.filter((event) => event.data?.status === 'done').length).toBeGreaterThanOrEqual(9);
    // The survey ran to the end: its last part ended less than one survey slice (3 min) before the end time.
    const last = events.filter((event) => event.type === 'survey.part' || event.type === 'survey.cut_off').at(-1);
    expect(at(last as NightEvent)).toBeGreaterThan(END.getTime() - 3 * MINUTE);
    expect(log).toMatch(/breaker +survey: src\/gen-\d\d\.ts lines 1-4: \d+\/40 mutants tested \(1 survived\), \d+ min so far/);
    expect(log).toContain('mutation score 75%');

    const report = first(events, 'report.summary');
    expect(at(report)).toBeGreaterThanOrEqual(END.getTime());
    expect(at(first(events, 'night.finished'))).toBeGreaterThanOrEqual(END.getTime());
    expect(log).toMatch(new RegExp(`reporter +survey: tonight \\d+ parts in \\d+ h( \\d+ min)?, ${String(surveyed.length)} files finished; the map so far: ${String(surveyed.length)} files measured`));
    expect(readFileSync(join(s.runDir, 'survey.md'), 'utf8')).toContain('# Test-strength map (mutation survey)');
  });

  it('watches the pull request every 15 minutes alongside the survey, and logs each check with its time', () => {
    const checks = events.filter((event) => event.type === 'watch.check').map(at);
    expect(checks.length).toBeGreaterThanOrEqual(20);
    for (let index = 1; index < checks.length; index += 1) {
      expect((checks[index] ?? 0) - (checks[index - 1] ?? 0)).toBeLessThanOrEqual(20 * MINUTE);
    }
    expect(log).toMatch(/\d\d:\d\d {2}watch +#7 \(src\/pricing\.ts\) at [0-9a-f]{7}: PASSED/);
    expect(log).toMatch(/watch +github\.com\/YashSoni998265\/cron-parser master upstream: moved from [0-9a-f]{7} to base since the night began/);
  });

  it('never leaves night.log quiet for more than 20 minutes while work remains, and says how the night went', () => {
    const report = first(events, 'report.summary');
    expect(longestGap(events, START.getTime(), at(report))).toBeLessThanOrEqual(20 * MINUTE);
    expect(log).toMatch(/reporter +ran 6 h \d* ?(min )?unattended \(03:00 to 09:\d\d\); active \d+ h( \d+ min)?; longest quiet gap \d+ min/);
    const noWork = events.filter((event) => event.type === 'night.no_work');
    expect(noWork.every((event) => at(event) > END.getTime() - 3 * MINUTE)).toBe(true);
  });

  it('cuts a survey file off at the end time when it is still running then', async () => {
    const s2 = scenario(12);
    // With --stop-at 09:20 the night ends at 09:20, while a survey file is still running.
    const outcome2 = await runNight({ ...s2.options, stopAt: '09:20' });
    expect(outcome2.exitCode).toBe(EXIT.ok);
    const events2 = readEvents(join(s2.runDir, 'events.jsonl'));
    const last = events2.filter((event) => event.type === 'survey.part' || event.type === 'survey.cut_off').at(-1);
    expect(last?.type).toBe('survey.cut_off');
    expect(at(last as NightEvent)).toBe(new Date('2026-12-19T09:20:00').getTime());
    expect(readFileSync(join(s2.runDir, 'night.log'), 'utf8')).toMatch(
      /breaker +survey: src\/gen-\d\d\.ts lines 1-4 stopped after \d+ min: the run's time ran out \(\d+ min left\) \(\d+\/40 mutants tested \(1 survived\)\); only this part is measured again later, the parts before it are kept/,
    );
  }, 60_000);

  it('files the fix file\u2019s surviving mutants nowhere when task A killed them all', async () => {
    expect(await new ApprovalInbox(join(s.dir, 'approvals.json')).pending()).toEqual([]);
  });
});

describe('a real night that runs out of work', () => {
  it('says so plainly, keeps watching every 15 minutes until the end, and reports after it', async () => {
    const s = scenario(1);
    const outcome = await runNight(s.options);
    expect(outcome.exitCode).toBe(EXIT.ok);
    const events = readEvents(join(s.runDir, 'events.jsonl'));
    const log = readFileSync(join(s.runDir, 'night.log'), 'utf8');
    expect(log).toMatch(/night +no work left: the survey covered all 3 ranked files and no pull request needs anything; watch mode keeps checking every 15 min until the night ends at 09:00/);
    expect(log).toMatch(/reporter +no work left from \d\d:\d\d: the survey covered all 3 ranked files/);
    expect(at(first(events, 'report.summary'))).toBeGreaterThanOrEqual(END.getTime());
    expect(longestGap(events, START.getTime(), END.getTime())).toBeLessThanOrEqual(15 * MINUTE);
    // Waiting with nothing to do is not active time.
    const times = first(events, 'report.times');
    expect(times.data?.activeMs).toBeLessThan(3 * 60 * MINUTE);
    expect(times.data?.ranMs).toBe(6 * 60 * MINUTE);
  });
});

describe('watch mode in a night', () => {
  it('hands a gate that failed after the file job back to Writer B, pushes the proven fix, and labels it once green', async () => {
    const s = scenario(1);
    const deps = s.options.deps as { github: () => FakeGitHub };
    const github = deps.github();
    // The first commit's checks run past the Gatekeeper's wait, then fail; the hand-back's commit passes.
    const reads = new Map<string, number>();
    const original = github.commitChecks.bind(github);
    github.commitChecks = (sha: string) => {
      const count = (reads.get(sha) ?? 0) + 1;
      reads.set(sha, count);
      if (reads.size === 1 && count <= 2) return Promise.resolve([{ name: 'SonarCloud Code Analysis', status: 'in_progress', conclusion: null }, { name: 'Tests, mutants and SonarQube Cloud', status: 'in_progress', conclusion: null }]);
      if (reads.size === 1) return Promise.resolve([{ name: 'SonarCloud Code Analysis', status: 'completed', conclusion: 'failure', summary: 'Quality Gate failed' }, { name: 'Tests, mutants and SonarQube Cloud', status: 'completed', conclusion: 'success' }]);
      return original(sha);
    };
    // GitHub's head of the pull request is whatever the crew pushed to the branch (the local upstream here).
    const state = github.pullRequestState.bind(github);
    github.pullRequestState = async (number: number) => {
      const head = execFileSync('git', ['-C', join(s.dir, 'upstream'), 'rev-parse', 'graveyard/cron-parser-src-pricing'], { encoding: 'utf8' }).trim();
      return { ...(await state(number)), headSha: head };
    };
    const outcome = await runNight(s.options);
    expect(outcome.exitCode).toBe(EXIT.ok);
    const log = readFileSync(join(s.runDir, 'night.log'), 'utf8');
    expect(log).toContain('src/pricing.ts: gate_pending');
    expect(log).toMatch(/watch +#7 \(src\/pricing\.ts\) at [0-9a-f]{7}: FAILED/);
    expect(log).toMatch(/watch +pull request #7: the gate failed on [0-9a-f]{7}; handing 1 finding back to Writer B/);
    expect(log).toMatch(/gatekeeper +pull request #7: hand-back 1 proven and pushed as [0-9a-f]{7}; watch mode reads its gate next/);
    expect(log).toContain('pull request #7 turned green: labelled graveyard:ready for a person to review and merge');
    expect(github.prLabels.get(7)).toEqual(['graveyard:ready']);
    expect(execFileSync('git', ['-C', join(s.dir, 'upstream'), 'log', '--format=%s', 'graveyard/cron-parser-src-pricing'], { encoding: 'utf8' })).toContain(
      'fix(src/pricing.ts): address SonarQube findings on pull request #7',
    );
  }, 60_000);
});

describe('the ready label in a night', () => {
  it('takes graveyard:ready off a pull request whose fix SonarQube finds new issues in, hands them to Writer B, and labels it again once clean (Run 3, #14)', async () => {
    const s = scenario(1);
    const deps = s.options.deps as { github: () => FakeGitHub; gateSonar: SonarPort };
    const github = deps.github();
    // The Gatekeeper reads no issue; watch mode then finds 2 in the fix (S2310), until the hand-back's commit.
    let reads = 0;
    const s2310 = (key: string, line: number): SonarIssue => ({ key, rule: 'typescript:S2310', component: 'p:src/pricing.ts', message: 'Remove this assignment of "i".', line, impacts: [{ softwareQuality: 'RELIABILITY', severity: 'MEDIUM' }] });
    const sonar = deps.gateSonar;
    const openIssues = sonar.openIssues.bind(sonar);
    sonar.openIssues = (project, scope) => {
      if (scope?.pullRequest === undefined) return openIssues(project, scope);
      reads += 1;
      return Promise.resolve(reads === 1 || github.commits.length > 1 ? [] : [s2310('N1', 55), s2310('N2', 56)]);
    };
    const state = github.pullRequestState.bind(github);
    github.pullRequestState = async (number: number) => {
      const head = execFileSync('git', ['-C', join(s.dir, 'upstream'), 'rev-parse', 'graveyard/cron-parser-src-pricing'], { encoding: 'utf8' }).trim();
      return { ...(await state(number)), headSha: head };
    };
    const outcome = await runNight(s.options);
    expect(outcome.exitCode).toBe(EXIT.ok);
    const log = readFileSync(join(s.runDir, 'night.log'), 'utf8');
    expect(log).toContain('pull request #7 is green and labelled graveyard:ready');
    expect(log).toMatch(/watch +#7 \(src\/pricing\.ts\) at [0-9a-f]{7}: FAILED \(2 of 2 checks passed; SonarQube gate OK; 2 open issues\)/);
    expect(log).toContain('pull request #7 is no longer ready: took graveyard:ready off');
    expect(log).toMatch(/watch +pull request #7: the gate failed on [0-9a-f]{7}; handing 2 findings back to Writer B/);
    expect(log).toContain('pull request #7 turned green: labelled graveyard:ready for a person to review and merge');
    expect(github.prLabels.get(7)).toEqual(['graveyard:ready']);
    // Never labelled while an issue was open: removed once, added back only after the clean reading.
    const order = readFileSync(join(s.dir, 'effects.jsonl'), 'utf8').split('\n').filter((line) => line.includes('label-'));
    expect(order.map((line) => /gh:label-(\w+):7/.exec(line)?.[1]).filter(Boolean)).toEqual(['add', 'remove', 'add']);
  }, 60_000);
});

describe('the pause switch in a night', () => {
  it('holds every step while the STOP file is there, and carries on once it is gone', async () => {
    const s = scenario(1);
    writeFileSync(join(s.dir, 'STOP'), '');
    let slept = 0;
    const deps = s.options.deps as Record<string, unknown>;
    const options: NightOptions = {
      ...s.options,
      deps: {
        ...s.options.deps,
        sleep: (ms: number) => {
          slept += ms;
          s.clock.advance(ms);
          if (slept >= 30 * MINUTE) rmSync(join(s.dir, 'STOP'), { force: true });
          return Promise.resolve();
        },
      },
    };
    expect(deps.sleep).toBeDefined();
    const outcome = await runNight(options);
    expect(outcome.exitCode).toBe(EXIT.ok);
    const log = readFileSync(join(s.runDir, 'night.log'), 'utf8');
    expect(log).toContain(`paused by the STOP file in ${s.dir}: preflight waits until it is lifted; the night still ends at 09:00`);
    expect(log).toMatch(/the pause switch is off again after 30 min: preflight starts/);
    expect(log).toContain('src/pricing.ts: pr_ready');
  }, 60_000);

  it('ends a test run at once when it is paused: it has no night to wait in', async () => {
    const s = scenario(1);
    writeFileSync(join(s.dir, 'STOP'), '');
    const outcome = await runNight({ ...s.options, only: 'src/pricing.ts' });
    expect(outcome.exitCode).toBe(EXIT.failed);
    expect(readFileSync(join(s.runDir, 'night.log'), 'utf8')).toContain('paused by the STOP file');
  }, 60_000);
});

describe('a test run on a survey-only target', () => {
  it('surveys its one file, opens no pull request, and ends when it is done', async () => {
    const s = scenario(3);
    const config = join(repoTempDirFor('survey-only-'), 'survey-only.yml');
    writeFileSync(config, readFileSync('targets/cron-parser.yml', 'utf8').replace('dry_run: false', 'dry_run: false\nsurvey_only: true'));
    const outcome = await runNight({ ...s.options, configPaths: [config], only: 'src/gen-02.ts' });
    expect(outcome.exitCode).toBe(EXIT.ok);
    const log = readFileSync(join(s.runDir, 'night.log'), 'utf8');
    expect(log).toContain('real night, survey only: the mutation survey, no pull requests; github.com/YashSoni998265/cron-parser; only src/gen-02.ts');
    expect(log).toContain('a short test run (--only), not a night: it ends when its one survey file is done, with no other file and no 6-hour wait');
    expect(log).toContain('survey only (survey_only: true): no file jobs and no pull requests; 5 files for the mutation survey');
    expect(log).toContain("every target is survey only: no Writer runs tonight, so Tirion's preflight checks are skipped");
    expect(log).toMatch(/survey #1 of 1: src\/gen-02\.ts/);
    expect(log).toContain('survey: src/gen-02.ts: 4 mutants, 3 caught, 1 not caught, 0 invalid: mutation score 75% in 35 min (run 2026-12-19)');
    expect(log).toContain('test run (--only): not a night, so it ends now that its files are done');
    expect(log).toMatch(/reporter +ran 3\d min unattended \(03:00 to 03:3\d\)/);
    const effects = readFileSync(join(s.dir, 'effects.jsonl'), 'utf8');
    expect(effects).not.toContain('gh:pr-create');
    expect(effects).not.toContain('writer:');
  }, 60_000);
});

describe('a restarted night', () => {
  it('keeps the end time of its first start, whatever --stop-at says now', async () => {
    let crashed = false;
    const first1 = scenario(1, {
      sleep: (clock, ms) => {
        if (!crashed) {
          crashed = true;
          return Promise.reject(new Error('the Mac went to sleep'));
        }
        clock.advance(ms);
        return Promise.resolve();
      },
    });
    const one = await runNight(first1.options);
    expect(one.exitCode).toBe(EXIT.failed);
    const saved = JSON.parse(readFileSync(join(first1.dir, 'state', 'current-night.json'), 'utf8')) as { endsAt: string; stopAt: string };
    expect(new Date(saved.endsAt).getTime()).toBe(END.getTime());
    expect(saved.stopAt).toBe('06:55');

    const clock = new Clock(new Date(first1.clock.t + 10 * MINUTE));
    const again = scenario(1, { dir: first1.dir, clock });
    const two = await runNight({ ...again.options, stopAt: '05:00' });
    expect(two.exitCode).toBe(EXIT.ok);
    const log = readFileSync(join(first1.runDir, 'night.log'), 'utf8');
    expect(log).toContain('--stop-at 05:00 is not used: this night started with stop_at 06:55 and still ends at 09:00 (state/current-night.json)');
    expect(log).toMatch(/starting thread night-2026-12-19-real-\S+ again: it has no run to resume \(its last run failed\); the night still ends at 09:00, as its first start worked out/);
    const events = readEvents(join(first1.runDir, 'events.jsonl'));
    const reports = events.filter((event) => event.type === 'report.summary');
    expect(reports).toHaveLength(1);
    expect(at(reports[0] as NightEvent)).toBeGreaterThanOrEqual(END.getTime());
    expect(log).toMatch(/reporter +ran 6 h \S* ?(min )?unattended \(03:00 to 09:00\)/);
  }, 60_000);
});
