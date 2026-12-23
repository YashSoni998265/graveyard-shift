// The night as an Omega workflow, in practice mode, with Tirion, Stryker and the Prover faked
// (test/helpers/night-fakes.ts). Each test gets its own state, runs and work folders.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type NightEvent, readEvents } from '../src/log.ts';
import {
  EXIT,
  FINAL_EXIT_CODES,
  type NightOptions,
  ghEnv,
  installTarget,
  neededSecrets,
  nightRequest,
  practiceSettings,
  pullRequestsFrom,
  repoSettings,
  runDirFor,
  runNight,
  scoutTargets,
  spentSince,
  stateDirFor,
} from '../src/night.ts';
import { ConfigError, loadConfig } from '../src/config.ts';
import { Secrets } from '../src/env.ts';
import type { ScoutSources } from '../src/roles/scout.ts';
import { type CloneOptions, cloneWorkFolder } from '../src/state/workdir.ts';
import { type SonarIssue, readIssuesFile } from '../src/tools/issues.ts';
import { LOCK_FILE } from '../src/state/lock.ts';
import { CURRENT_NIGHT_FILE } from '../src/state/thread.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { type FakeBehaviour, effectCounts, fakeNightDeps } from './helpers/night-fakes.ts';
import { repoTempDir } from './helpers/repo-tmp.ts';

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-night-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

interface Setup {
  readonly dir: string;
  readonly effects: string;
  readonly options: NightOptions;
  readonly logPath: string;
  readonly workDir: string;
  readonly stateDir: string;
}

function setup(behaviour: FakeBehaviour = {}, extra: Partial<NightOptions> = {}): Setup {
  counter += 1;
  const dir = join(root, `night-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  const effects = join(dir, 'effects.jsonl');
  const options: NightOptions = {
    practice: true,
    stateRoot: join(dir, 'state'),
    runsRoot: join(dir, 'runs'),
    workRoot: join(dir, 'work'),
    // The work folder sits in the test's temp folder; the rule against $TMPDIR has its own tests.
    tempRoots: [],
    deps: fakeNightDeps(effects, behaviour),
    ...extra,
  };
  return {
    dir,
    effects,
    options,
    logPath: join(dir, 'runs', 'practice', 'night.log'),
    workDir: join(dir, 'work', 'practice'),
    stateDir: join(dir, 'state', 'practice'),
  };
}

function gitLog(workDir: string, branch: string): string[] {
  return execFileSync('git', ['-C', workDir, 'log', '--format=%s', branch], { encoding: 'utf8' }).trim().split('\n');
}

describe('a practice night', () => {
  it('runs preflight → scout → files → watch → report, fixes one file and refuses the other', async () => {
    const s = setup();
    const lines: string[] = [];
    const outcome = await runNight({ ...s.options, echo: (line) => lines.push(line) });

    expect(outcome.exitCode).toBe(EXIT.ok);
    expect(outcome.resumed).toBe(false);
    const log = readFileSync(s.logPath, 'utf8');
    expect(lines.join('\n')).toBe(log.trimEnd());
    expect(log).toMatch(/night started \(practice mode: GitHub and SonarQube projects skipped\); thread night-\d{4}-\d{2}-\d{2}-practice-/);
    expect(log).toContain('preflight: ok — tirion mcp test sonarqube');
    expect(log).toContain('preflight: ok — tirion permissions check mcp --target mcp__sonarqube__show_rule (Allow)');
    expect(log).toContain('practice mode: issues from practice/issues.json, not SonarQube; 2 files tonight');
    expect(log).toContain('src/pricing.ts: task A proven and committed as');
    expect(log).toContain('src/pricing.ts: task B proven and committed as');
    expect(log).toContain('practice mode: no push, no pull request and no SonarQube gate for src/pricing.ts');
    expect(log).toContain('src/pricing.ts: fixed');
    expect(log).toContain('src/text.ts: refused: nothing to prove on line 3 (no mutants, outside every function)');
    expect(log).not.toContain('refused: refused');
    expect(log).toContain('practice mode is not a night: it ends when its files are done (no survey, no 6-hour wait); runs from graveyard-shift abc1234');
    expect(log).toContain('practice mode: no pull requests to watch');
    expect(log).toContain("2 files: 1 fixed, 1 refused, 0 waiting for a person's approval, 0 gave up, 0 stopped");
    expect(log).toMatch(/night finished: run \S+ succeeded/);
    expect(log).not.toContain('picked up again');

    expect(existsSync(join(s.stateDir, CURRENT_NIGHT_FILE))).toBe(false);
    expect(existsSync(join(s.stateDir, LOCK_FILE))).toBe(false);
    expect(gitLog(s.workDir, 'graveyard/practice-src-pricing')).toEqual([
      'fix(src/pricing.ts): SonarQube issues PRACTICE-0001, PRACTICE-0002, PRACTICE-0003',
      'test(src/pricing.ts): catch 2 surviving mutants',
      'Graveyard Shift: base',
    ]);
    expect(effectCounts(s.effects)).toEqual({
      'preflight:mcp': 1,
      'preflight:permission': 1,
      'break:mutants-1:src/pricing.ts': 1,
      'writer:a-1:src/pricing.ts': 1,
      'prove:A:mutants-2:src/pricing.ts': 1,
      'writer:b-1:src/pricing.ts': 1,
      'prove:B:mutants-b-1:src/pricing.ts': 1,
      'break:mutants-1:src/text.ts': 1,
      report: 1,
    });
    const runDir = join(s.dir, 'runs', 'practice');
    expect(existsSync(join(runDir, 'plan.json'))).toBe(true);
    // The morning report comes after the night's own last lines, from the same records.
    const report = readFileSync(join(runDir, 'morning-report.md'), 'utf8');
    // The refused file had nothing to prove: no to-do for a person, and practice opens no pull request to review.
    expect(report).toMatch(/^# \u2600\ufe0f Morning report \u00b7 /);
    expect(report).toContain('- **Fixes for 3 SonarQube issues**, with no pull requests (practice mode opens none)');
    expect(report).toContain('> I made fixes for 3 SonarQube issues, with no pull requests, and nothing needs you.');
    expect(log).toMatch(/reporter +morning report written: \S+morning-report\.md \(facts-only wording \(the Reporter agent was not asked \(--no-model\)\)\); not posted: posting is off/);
    // A fallback to the facts-only wording is said in its own line, with why.
    expect(log).toMatch(/reporter +the report uses its facts-only wording: the Reporter agent was not asked \(--no-model\)\n/);
    expect(readFileSync(join(runDir, 'morning-report-short.md'), 'utf8')).toMatch(/^## \u2600\ufe0f Hello\nHere is what happened during the run\.\n-# /);
    // The Night Board as one page, after the morning report: it opens with no server.
    expect(readFileSync(join(runDir, 'night-board.html'), 'utf8')).toContain('Hello. Here is what happened during the run.');
    expect(log).toMatch(/reporter +night board saved: \S+night-board\.html \(one page, the voice note inside; opens with no server\)\n/);
    expect(existsSync(join(runDir, 'files', 'practice-src-pricing', 'task-a.diff'))).toBe(true);
    expect(existsSync(join(runDir, 'files', 'practice-src-pricing', 'task-b.diff'))).toBe(true);
    expect(existsSync(join(runDir, 'files', 'practice-src-pricing', 'writer-a-1', 'task.md'))).toBe(true);
  });

  it('hands back to the same Tirion session, and gives a file up when task B cannot be proven', async () => {
    const s = setup({ proveA: [false, true], proveB: [false] });
    const outcome = await runNight(s.options);

    expect(outcome.exitCode).toBe(EXIT.ok);
    const counts = effectCounts(s.effects);
    expect(counts['writer:a-2:src/pricing.ts']).toBe(1);
    expect(counts['prove:A:mutants-3:src/pricing.ts']).toBe(1);
    // One budget of 2 hand-backs per file (decision 9): task A used one, so task B gets the other.
    expect(counts['writer:b-2:src/pricing.ts']).toBe(1);
    expect(counts['writer:b-3:src/pricing.ts']).toBeUndefined();
    const log = readFileSync(s.logPath, 'utf8');
    expect(log).toContain('hand-back, resuming sess_fake');
    expect(log).toMatch(/src\/pricing\.ts: gave_up: task B not proven: fake prover: task B not proven/);
    expect(log).toContain("2 files: 0 fixed, 1 refused, 0 waiting for a person's approval, 1 gave up, 0 stopped");
    // The unproven fix is thrown away; the proven tests stay committed.
    expect(gitLog(s.workDir, 'graveyard/practice-src-pricing')).toEqual(['test(src/pricing.ts): catch 2 surviving mutants', 'Graveyard Shift: base']);
    expect(execFileSync('git', ['-C', s.workDir, 'status', '--porcelain'], { encoding: 'utf8' })).toBe('');
  });

  it('gives a file up when task A cannot be proven, and goes on with the next file', async () => {
    const s = setup({ proveA: [false] });
    const outcome = await runNight(s.options);
    expect(outcome.exitCode).toBe(EXIT.ok);
    const log = readFileSync(s.logPath, 'utf8');
    expect(log).toMatch(/src\/pricing\.ts: gave_up: task A not proven/);
    expect(effectCounts(s.effects)['break:mutants-1:src/text.ts']).toBe(1);
    expect(effectCounts(s.effects)['writer:b-1:src/pricing.ts']).toBeUndefined();
  });

  it('turns an exception inside a file into gave_up instead of failing the night', async () => {
    const s = setup({ breakThrowsOn: 'src/pricing.ts' });
    const outcome = await runNight(s.options);
    expect(outcome.exitCode).toBe(EXIT.ok);
    const log = readFileSync(s.logPath, 'utf8');
    expect(log).toContain('src/pricing.ts: gave_up: unexpected error: Stryker blew up');
    expect(log).toContain("2 files: 0 fixed, 1 refused, 0 waiting for a person's approval, 1 gave up, 0 stopped");
  });

  it('pauses with a countdown after each saved step in a drill', async () => {
    const s = setup();
    const lines: string[] = [];
    const outcome = await runNight({ ...s.options, drill: true, drillSeconds: 2, echo: (line) => lines.push(line) });
    expect(outcome.exitCode).toBe(EXIT.ok);
    const pauses = readEvents(join(s.dir, 'runs', 'practice', 'events.jsonl'))
      .filter((event) => event.type === 'drill.pause')
      .map((event) => event.data?.what);
    expect(pauses).toEqual([
      'preflight',
      'scout',
      'src/pricing.ts break-1',
      'src/pricing.ts task-a',
      'src/pricing.ts start-fix',
      'src/pricing.ts task-b',
      'file src/pricing.ts',
      'src/text.ts break-1',
      'file src/text.ts',
      'survey and watch',
    ]);
    expect(lines).toContain('drill: 2…');
    expect(lines).toContain('drill: carrying on');
    expect(readFileSync(s.logPath, 'utf8')).toContain('drill: preflight saved; pull the plug now (2 s)');
  });
});

describe('the night stops on purpose', () => {
  it('stops before any model call when preflight fails, and keeps the thread for the next start', async () => {
    const s = setup({ mcpExit: 1, permission: 'Ask' });
    const outcome = await runNight(s.options);
    expect(outcome.exitCode).toBe(EXIT.preflight);
    expect(outcome.message).toContain('the server turned down its sign-in (HTTP 401)');
    expect(outcome.message).toContain('says Ask, not Allow');
    const counts = effectCounts(s.effects);
    expect(Object.keys(counts).filter((key) => !key.startsWith('preflight'))).toEqual([]);
    expect(readFileSync(s.logPath, 'utf8')).toContain('the night stops before any model call');
    expect(existsSync(join(s.stateDir, CURRENT_NIGHT_FILE))).toBe(true);

    // The next start of the same thread starts a new run: a failed run is not resumed.
    const next = await runNight({ ...s.options, deps: fakeNightDeps(s.effects) });
    expect(next.exitCode).toBe(EXIT.ok);
    expect(next.threadId).toBe(outcome.threadId);
    expect(next.runId).not.toBe(outcome.runId);
    expect(readFileSync(s.logPath, 'utf8')).toMatch(/starting thread \S+ again: it has no run to resume \(its last run failed\)/);
  });

  it('refuses to run while another night holds the lock', async () => {
    const s = setup();
    mkdirSync(s.stateDir, { recursive: true });
    writeFileSync(join(s.stateDir, LOCK_FILE), JSON.stringify({ pid: process.ppid, since: '2026-12-18T00:00:00.000Z' }));
    const outcome = await runNight(s.options);
    expect(outcome.exitCode).toBe(EXIT.locked);
    expect(outcome.message).toContain(`another night is running (pid ${String(process.ppid)}`);
    expect(existsSync(s.logPath)).toBe(false);
  });

  it('takes over a lock whose owner is gone, and says so', async () => {
    const s = setup();
    mkdirSync(s.stateDir, { recursive: true });
    writeFileSync(join(s.stateDir, LOCK_FILE), JSON.stringify({ pid: 999_999_999, since: '2026-12-18T00:00:00.000Z' }));
    const outcome = await runNight(s.options);
    expect(outcome.exitCode).toBe(EXIT.ok);
    expect(readFileSync(s.logPath, 'utf8')).toContain('took over the lock of pid 999999999, which is gone');
  });

  it('logs the leftovers the reaper killed', async () => {
    const s = setup();
    const deps = { ...s.options.deps, reap: () => Promise.resolve([{ pid: 4242, command: 'tirion' }]) };
    const outcome = await runNight({ ...s.options, deps });
    expect(outcome.exitCode).toBe(EXIT.ok);
    expect(readFileSync(s.logPath, 'utf8')).toContain('killed 1 leftover processes: 4242 (tirion)');
  });

  it('refuses mixed or doubled modes', async () => {
    const s = setup();
    const dir = repoTempDir('mixed-');
    try {
      const dry = join(dir, 'dry.yml');
      writeFileSync(dry, readFileSync('targets/cron-parser.yml', 'utf8').replace('dry_run: false', 'dry_run: true').replace('YashSoni998265/cron-parser', 'o/other'));
      const mixed = nightRequest({ practice: false, configPaths: ['targets/cron-parser.yml', dry] });
      expect(mixed).toMatchObject({ exitCode: EXIT.usage, message: expect.stringContaining('say dry_run: true and the others do not') as string });
      expect(nightRequest({ practice: false, configPaths: ['targets/cron-parser.yml'] })).toMatchObject({ mode: 'real' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const both = await runNight({ ...s.options, dryRun: true });
    expect(both).toMatchObject({ exitCode: EXIT.usage, message: expect.stringContaining('do not go together') as string });
    const two = await runNight({ ...s.options, configPaths: ['graveyard.yml', 'targets/cron-parser.yml'] });
    expect(two).toMatchObject({ exitCode: EXIT.usage, message: expect.stringContaining('--practice takes one --config') as string });
  });

  it('refuses settings that do not validate', async () => {
    const s = setup();
    const dir = repoTempDir('night-');
    try {
      const configPath = join(dir, 'bad.yml');
      writeFileSync(configPath, 'repo: nowhere\n');
      const outcome = await runNight({ ...s.options, configPaths: [configPath] });
      expect(outcome.exitCode).toBe(EXIT.usage);
      expect(outcome.message).toContain('bad.yml is invalid');
      expect(outcome.message).toContain('repo: must look like github.com/OWNER/NAME');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a settings file outside the repository', async () => {
    const s = setup();
    const configPath = join(s.dir, 'elsewhere.yml');
    writeFileSync(configPath, 'repo: nowhere\n');
    const outcome = await runNight({ ...s.options, configPaths: [configPath] });
    expect(outcome.exitCode).toBe(EXIT.usage);
    expect(outcome.message).toContain('elsewhere.yml is invalid');
    expect(outcome.message).toContain('is outside the repository');
  });

  it('stops each file once the night is over', async () => {
    const s = setup();
    const late = new Date('2026-12-19T12:00:00');
    let calls = 0;
    // The night starts at 23:00 (the first reading); every later reading is past its end.
    const now = (): Date => {
      calls += 1;
      return calls === 1 ? new Date('2026-12-18T23:00:00') : late;
    };
    const outcome = await runNight({ ...s.options, now });
    expect(outcome.exitCode).toBe(EXIT.ok);
    const log = readFileSync(s.logPath, 'utf8');
    expect(log).toMatch(/src\/pricing\.ts: stopped: time is up: the night ended at/);
    expect(log).toContain("2 files: 0 fixed, 0 refused, 0 waiting for a person's approval, 0 gave up, 2 stopped");
  });

  it('lists every deliberate exit code for the supervisor', () => {
    expect([...FINAL_EXIT_CODES].sort()).toEqual([0, 2, 3, 4, 5]);
  });
});

describe('pullRequestsFrom (watch mode)', () => {
  it('watches two pull requests with the same number in two repos, keyed by repo and number (Run 4: hono #16 and actual #16)', () => {
    const plan = {
      files: [
        { fileId: 'a-src-x', file: 'src/x.ts', repo: 'github.com/o/actual', issues: [] },
        { fileId: 'h-src-y', file: 'src/y.ts', repo: 'github.com/o/hono', issues: [] },
        { fileId: 'h-src-z', file: 'src/z.ts', repo: 'github.com/o/hono', issues: [] },
      ],
      waiting: [{ repo: 'github.com/o/cron-parser', prNumber: 16, branch: 'graveyard/c-src-w', fileId: 'c-src-w', file: 'src/w.ts' }],
    } as unknown as Parameters<typeof pullRequestsFrom>[1];
    const opened = (at: string, fileId: string, prNumber: number): NightEvent => ({ at, role: 'gatekeeper', type: 'gatekeeper.pr', message: `pull request #${String(prNumber)}`, data: { fileId, prNumber } });
    const events = [
      opened('2026-12-22T22:00:00.000Z', 'h-src-z', 9),
      opened('2026-12-23T00:10:00.000Z', 'a-src-x', 16),
      opened('2026-12-23T01:20:00.000Z', 'h-src-y', 16),
    ];
    const prs = pullRequestsFrom(events, plan, '2026-12-23T00:00:00.000Z');
    expect(prs.map((pr) => [pr.repo, pr.prNumber, pr.status])).toEqual([
      ['github.com/o/actual', 16, 'gate_pending'],
      ['github.com/o/hono', 16, 'gate_pending'],
      ['github.com/o/cron-parser', 16, 'waiting'],
    ]);
  });
});

describe('spentSince', () => {
  it('adds the Writer runs reported since the night started', () => {
    const dir = join(root, 'spent');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'events.jsonl');
    const event = (at: string, type: string, cost?: number): string =>
      JSON.stringify({ at, role: 'writer', type, data: cost === undefined ? {} : { costUsdMicros: cost } });
    writeFileSync(
      path,
      [
        event('2026-12-17T23:00:00.000Z', 'writer.finished', 9_000_000),
        event('2026-12-18T01:00:00.000Z', 'writer.finished', 250_000),
        event('2026-12-18T01:10:00.000Z', 'writer.started', 1_000_000),
        event('2026-12-18T01:20:00.000Z', 'writer.finished'),
        event('2026-12-18T02:00:00.000Z', 'writer.finished', 50_000),
      ].join('\n'),
    );
    expect(spentSince(path, '2026-12-18T00:00:00.000Z')).toBeCloseTo(0.3);
  });
});

describe('practiceSettings', () => {
  it("runs practice/ with its own commands and graveyard.yml's caps and models", () => {
    const config = loadConfig();
    expect(practiceSettings(config)).toMatchObject({
      packagePath: '.',
      testCommand: 'npx vitest run',
      testRunner: 'vitest',
      allowedPaths: config.allowed_paths,
      writerModel: config.models.writer,
    });
    expect(practiceSettings(config).sonarProject).toBeUndefined();
  });
});

describe('repoSettings and scoutTargets', () => {
  const cron = loadConfig('targets/cron-parser.yml');

  it("runs a target with every command and cap from its own settings file", () => {
    expect(repoSettings(cron)).toMatchObject({
      packagePath: '.',
      testCommand: 'npx jest',
      testRunner: 'jest',
      allowedPaths: ['src/'],
      sonarProject: 'YashSoni998265_cron-parser',
      writerModel: 'claude-sonnet-5-5',
      env: { TZ: 'UTC' },
      formatCommand: 'npx prettier --write --ignore-unknown',
    });
    expect(repoSettings({ ...cron, format_command: undefined })).not.toHaveProperty('formatCommand');
  });

  it('names file ids after the repo, adding the owner when two repos share a name, and refuses a repo twice', () => {
    const other = { ...cron, repo: 'github.com/Someone/Cron-Parser' };
    expect(scoutTargets([{ config: cron, path: 'a.yml' }]).map((target) => target.idPrefix)).toEqual(['cron-parser']);
    expect(scoutTargets([{ config: cron, path: 'a.yml' }, { config: other, path: 'b.yml' }]).map((target) => target.idPrefix)).toEqual([
      'yashsoni998265-cron-parser',
      'someone-cron-parser',
    ]);
    expect(() => scoutTargets([{ config: cron, path: 'a.yml' }, { config: cron, path: 'b.yml' }])).toThrow(ConfigError);
    expect(() => scoutTargets([{ config: cron, path: 'a.yml' }, { config: cron, path: 'b.yml' }])).toThrow(
      'repo: github.com/YashSoni998265/cron-parser is already in a.yml',
    );
  });

  it('keeps each kind of night in its own state and run folders', () => {
    const start = new Date('2026-12-18T00:30:00');
    expect(stateDirFor('/s', 'practice')).toBe(join('/s', 'practice'));
    expect(stateDirFor('/s', 'dry-run')).toBe(join('/s', 'dry-run'));
    expect(stateDirFor('/s', 'real')).toBe('/s');
    expect(runDirFor('/r', 'practice', start)).toBe(join('/r', 'practice'));
    expect(runDirFor('/r', 'dry-run', start)).toBe(join('/r', '2026-12-18-dry-run'));
    expect(runDirFor('/r', 'real', start)).toBe(join('/r', '2026-12-18'));
  });
});

describe('a real night', () => {
  const SECRETS = new Secrets({ SONARQUBE_TOKEN: 'sqa_fake', ANTHROPIC_API_KEY: 'sk-ant-fake' });
  const ISSUES = readIssuesFile(join('practice', 'issues.json'));

  /** practice/'s code as a local git repo with a master branch, standing in for the fork on GitHub. */
  function upstream(dir: string): string {
    const repo = join(dir, 'upstream');
    cpSync(join('practice', 'src'), join(repo, 'src'), { recursive: true });
    const git = (args: string[]): void => {
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args]);
    };
    git(['init', '-q', '-b', 'master']);
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'upstream']);
    return repo;
  }

  function sources(): ScoutSources {
    return {
      openIssues: () => Promise.resolve(ISSUES.filter((item) => !item.impacts.some((impact) => impact.softwareQuality === 'SECURITY'))),
      fileMeasures: () => Promise.resolve(new Map()),
      openPullRequests: () => Promise.resolve([]),
      writeReasons: () => Promise.resolve('{"reasons": {}}'),
    };
  }

  it('runs one file (--only) through the Gatekeeper to a green, labelled pull request, and opens it only once', async () => {
    let s = setup();
    const github = new FakeGitHub({ slug: 'YashSoni998265/cron-parser', effects: s.effects, readBody: (path) => readFileSync(path, 'utf8') });
    s = { ...s, options: { ...s.options, deps: fakeNightDeps(s.effects, { github }) } };
    const source = upstream(s.dir);
    const posts: (boolean | undefined)[] = [];
    const writeReport = s.options.deps?.writeReport;
    const deps = {
      ...s.options.deps,
      cloneRepo: (options: CloneOptions) => cloneWorkFolder({ ...options, url: source }),
      scoutSources: sources(),
      ...(writeReport === undefined
        ? {}
        : {
            writeReport: (report: Parameters<typeof writeReport>[0]) => {
              posts.push(report.post);
              return writeReport(report);
            },
          }),
    };
    const options: NightOptions = { ...s.options, practice: false, configPaths: ['targets/cron-parser.yml'], only: 'src/pricing.ts', secrets: SECRETS, deps };
    const outcome = await runNight(options);

    expect(outcome.exitCode).toBe(EXIT.ok);
    const runs = join(s.dir, 'runs');
    const [runName] = readdirSync(runs);
    expect(runName).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const log = readFileSync(join(runs, runName ?? '', 'night.log'), 'utf8');
    expect(log).toContain('night started (real night: one pull request per proven file, never merged; github.com/YashSoni998265/cron-parser; only src/pricing.ts)');
    expect(log).toContain("preflight: ok — gh auth status for YashSoni998265/cron-parser (signed in (gh's own login))");
    expect(log).toContain('preflight: ok — install github.com/YashSoni998265/cron-parser (npm ci) (npm ci done; Stryker already there)');
    expect(log).toContain('preflight: ok — tirion mcp test sonarqube');
    // The agents run on Claude Code (models.provider: claude_code): installed and signed in, the account never named.
    expect(log).toContain('preflight: ok — claude --version (2.1.355 (Claude Code))');
    expect(log).toContain('preflight: ok — claude auth status (signed in (claude.ai, team plan))');
    // A test run writes its report but posts nothing: no Discord message, no email. It was not run with --no-post.
    expect(posts).toEqual([false]);
    expect(log).toContain('not posted: a test run posts nothing; not emailed: a test run posts nothing;');
    expect(log).not.toContain('posting is off (--no-post)');
    expect(log).toContain('github.com/YashSoni998265/cron-parser: --only src/pricing.ts: kept its 3 issues, left out 1 other file');
    expect(log).toContain('pull request #7 for src/pricing.ts: https://github.com/YashSoni998265/cron-parser/pull/7');
    expect(log).toContain('pull request #7 is green and labelled graveyard:ready');
    expect(log).toContain('src/pricing.ts: pr_ready');
    expect(log).toContain("1 file: 1 pull request ready, 0 gate pending, 0 refused, 0 waiting for a person's approval, 0 gave up, 0 stopped; pull requests #7 (cron-parser-src-pricing, pr_ready)");
    expect(log).toContain('a short test run (--only), not a night: it ends when its files are done, with no survey and no 6-hour wait; runs from graveyard-shift abc1234');
    expect(log).toContain('watch check 1: 1 pull request from tonight, 1 base branch upstream and 1 main-branch quality gate in SonarQube');
    expect(log).toMatch(/watch +#7 \(src\/pricing\.ts\) at [0-9a-f]{7}: PASSED \(2 of 2 checks passed; SonarQube gate OK; 0 open issues\); 0 comments by people; labelled graveyard:ready/);
    expect(log).toContain('test run (--only): not a night, so it ends now that its files are done');
    expect(log).toMatch(/reporter +ran \d+ min unattended \(\d\d:\d\d to \d\d:\d\d\); active \d+ min; longest quiet gap \d+ min/);
    expect(log).toMatch(/night finished: run \S+ succeeded/);
    expect(gitLog(source, 'graveyard/cron-parser-src-pricing')).toEqual([
      'fix(src/pricing.ts): SonarQube issues PRACTICE-0001, PRACTICE-0002, PRACTICE-0003',
      'test(src/pricing.ts): catch 2 surviving mutants',
      'upstream',
    ]);
    expect(github.prs.map((pr) => `${pr.head} → ${pr.base}`)).toEqual(['graveyard/cron-parser-src-pricing → master']);
    expect(github.prLabels.get(7)).toEqual(['graveyard:ready']);
    expect(effectCounts(s.effects)).toMatchObject({ 'install:npm ci': 1, 'gatekeep:src/pricing.ts': 1, 'gh:pr-create:graveyard/cron-parser-src-pricing': 1 });
    expect(effectCounts(s.effects)['break:mutants-1:src/text.ts']).toBeUndefined();
    const threads = readdirSync(join(s.dir, 'state', 'nights'));
    expect(existsSync(join(s.dir, 'state', 'nights', threads[0] ?? '', 'intents.sqlite'))).toBe(true);
    expect(existsSync(join(s.dir, 'state', CURRENT_NIGHT_FILE))).toBe(false);

    // The same night again (a new thread): the open pull request is found, not opened twice.
    const again = await runNight(options);
    expect(again.exitCode).toBe(EXIT.ok);
    expect(effectCounts(s.effects)['gh:pr-create:graveyard/cron-parser-src-pricing']).toBe(1);
  });

  it('stops before cloning when gh is signed out', async () => {
    const s = setup();
    let clones = 0;
    const signedOut = new FakeGitHub();
    signedOut.authStatus = () => Promise.resolve({ ok: false, detail: 'gh auth status failed (exit 1: not logged in)' });
    const deps = { ...s.options.deps, github: () => signedOut, cloneRepo: () => Promise.resolve(String(++clones)), scoutSources: sources() };
    const outcome = await runNight({ ...s.options, practice: false, configPaths: ['targets/cron-parser.yml'], secrets: SECRETS, deps });
    expect(outcome.exitCode).toBe(EXIT.preflight);
    expect(outcome.message).toBe("preflight failed: gh auth status for YashSoni998265/cron-parser: gh auth status failed (exit 1: not logged in) (gh's own login)");
    expect(clones).toBe(0);
  });

  it('stops before any model call when the install fails', async () => {
    const s = setup();
    const source = upstream(s.dir);
    const deps = {
      ...s.options.deps,
      installTarget: () => Promise.reject(new Error('npm ci failed (exit 1): npm ERR! lockfile out of date')),
      cloneRepo: (options: CloneOptions) => cloneWorkFolder({ ...options, url: source }),
      scoutSources: sources(),
    };
    const outcome = await runNight({ ...s.options, practice: false, configPaths: ['targets/cron-parser.yml'], secrets: SECRETS, deps });
    expect(outcome.exitCode).toBe(EXIT.preflight);
    expect(outcome.message).toContain('install github.com/YashSoni998265/cron-parser (npm ci): npm ci failed (exit 1): npm ERR! lockfile out of date');
    expect(effectCounts(s.effects)['preflight:mcp']).toBeUndefined();
  });

  it("installs a target's dependencies with its own command, then makes sure Stryker is there", async () => {
    const practice = join(import.meta.dirname, '..', 'practice');
    expect(await installTarget({ packageDir: practice, command: 'node --version', testRunner: 'vitest' })).toBe('node --version done; Stryker already there');
    await expect(installTarget({ packageDir: practice, command: 'node --no-such-flag', testRunner: 'vitest' })).rejects.toThrow(/^node --no-such-flag failed \(exit 9\): /);
  });

  it('passes GITHUB_TOKEN to gh as GH_TOKEN only when .env has it', () => {
    expect(ghEnv(new Secrets({}))).toEqual({});
    expect(ghEnv(new Secrets({ GITHUB_TOKEN: 'ghp_x' }))).toEqual({ GH_TOKEN: 'ghp_x' });
  });
});

describe('a dry-run night', () => {
  const SECRETS = new Secrets({ SONARQUBE_TOKEN: 'sqa_fake', ANTHROPIC_API_KEY: 'sk-ant-fake' });

  /** A local git repo with a master branch, standing in for a fork on GitHub. */
  function upstream(dir: string): string {
    const repo = join(dir, 'upstream');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    const git = (args: string[]): void => {
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args]);
    };
    git(['init', '-q', '-b', 'master']);
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'upstream']);
    return repo;
  }

  function issue(key: string, path: string): SonarIssue {
    return { key, rule: 'typescript:S1', component: `p:${path}`, message: 'm', line: 1, impacts: [{ softwareQuality: 'MAINTAINABILITY', severity: 'LOW' }] };
  }

  function sources(): ScoutSources {
    return {
      openIssues: (project) => Promise.resolve(project === 'YashSoni998265_cron-parser' ? [issue('C1', 'src/CronDate.ts')] : [issue('O1', 'src/o.ts')]),
      fileMeasures: () => Promise.resolve(new Map([['src/CronDate.ts', { path: 'src/CronDate.ts', coverage: 50, cognitiveComplexity: 40 }]])),
      openPullRequests: () => Promise.resolve([]),
      writeReasons: () => Promise.resolve('{"reasons": {"cron-parser-src-crondate": "Date maths with half the branches untested."}}'),
    };
  }

  it('clones every target, plans them as one list and runs no file job', async () => {
    const s = setup();
    const source = upstream(s.dir);
    const dir = repoTempDir('dry-run-');
    try {
      const otherConfig = join(dir, 'other.yml');
      writeFileSync(otherConfig, readFileSync('targets/cron-parser.yml', 'utf8').replace('YashSoni998265/cron-parser', 'o/other').replace('YashSoni998265_cron-parser', 'o_other'));
      const cloned: string[] = [];
      const deps = {
        ...s.options.deps,
        cloneRepo: (options: CloneOptions) => {
          cloned.push(`${options.url} ${options.branch}`);
          return cloneWorkFolder({ ...options, url: source });
        },
        scoutSources: sources(),
      };
      const outcome = await runNight({ ...s.options, practice: false, dryRun: true, configPaths: ['targets/cron-parser.yml', otherConfig], secrets: SECRETS, deps });

      expect(outcome.exitCode).toBe(EXIT.ok);
      expect(cloned).toEqual(['https://github.com/YashSoni998265/cron-parser.git master', 'https://github.com/o/other.git master']);
      expect(gitLog(join(s.dir, 'work', 'cron-parser'), 'graveyard-base')).toEqual(['upstream']);
      const runs = join(s.dir, 'runs');
      const [runName] = readdirSync(runs);
      expect(runName).toMatch(/^\d{4}-\d{2}-\d{2}-dry-run$/);
      const log = readFileSync(join(runs, runName ?? '', 'night.log'), 'utf8');
      expect(log).toMatch(/night started \(dry run: plans only, no pull requests; github\.com\/YashSoni998265\/cron-parser, github\.com\/o\/other\); thread night-\d{4}-\d{2}-\d{2}-dry-run-/);
      expect(log).toMatch(/work folder \S+cron-parser: a fresh clone of github\.com\/YashSoni998265\/cron-parser master, base [0-9a-f]{7}/);
      expect(log).toContain("dry run: no Writer runs tonight, so Tirion's preflight checks are skipped");
      expect(log).toContain('plan: 2 files from 2 repos, 0 issues left out (plan.md)');
      expect(log).toContain('#1 src/CronDate.ts (YashSoni998265/cron-parser): 1 issue, 50% covered, cognitive complexity 40, risk 20 — Date maths with half the branches untested.');
      expect(log).toContain('dry run: no file jobs tonight; the plan is in');
      expect(log).toContain('dry run: no pull requests to watch');
      expect(log).toContain('dry run: 2 files planned (plan.md); no file jobs ran and no pull requests were opened');
      expect(log).toMatch(/night finished: run \S+ succeeded/);
      expect(existsSync(join(runs, runName ?? '', 'plan.md'))).toBe(true);
      expect(effectCounts(s.effects)).toEqual({});
      expect(existsSync(join(s.dir, 'state', 'dry-run', CURRENT_NIGHT_FILE))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stops before cloning or any model call when a secret is missing, naming it but no value', async () => {
    const s = setup();
    let clones = 0;
    const deps = { ...s.options.deps, cloneRepo: () => Promise.resolve(String(++clones)), scoutSources: sources() };
    const outcome = await runNight({
      ...s.options,
      practice: false,
      configPaths: ['targets/cron-parser.yml'],
      dryRun: true,
      secrets: new Secrets({ ANTHROPIC_API_KEY: 'sk-ant-fake' }, '/x/.env'),
      deps,
    });
    expect(outcome.exitCode).toBe(EXIT.preflight);
    expect(outcome.message).toBe('preflight failed: SONARQUBE_TOKEN in /x/.env: missing');
    expect(outcome.message).not.toContain('sk-ant-fake');
    expect(clones).toBe(0);
  });

  it('needs ANTHROPIC_API_KEY only when an agent reaches its model through Anthropic\'s API', () => {
    expect(neededSecrets([{ models: { ...loadConfig('targets/cron-parser.yml').models, provider: 'claude_code' } }])).toEqual(['SONARQUBE_TOKEN']);
    expect(neededSecrets([{ models: { ...loadConfig('targets/cron-parser.yml').models, provider: 'anthropic' } }])).toEqual(['SONARQUBE_TOKEN', 'ANTHROPIC_API_KEY']);
  });

  it('stops before cloning or any model call when Claude Code is not signed in', async () => {
    const s = setup({ claudeSignedIn: false });
    let clones = 0;
    const deps = { ...s.options.deps, cloneRepo: () => Promise.resolve(String(++clones)), scoutSources: sources() };
    const outcome = await runNight({ ...s.options, practice: false, configPaths: ['targets/cron-parser.yml'], dryRun: true, secrets: SECRETS, deps });
    expect(outcome.exitCode).toBe(EXIT.preflight);
    expect(outcome.message).toBe('preflight failed: claude auth status: not signed in: sign in with `claude auth login`');
    expect(clones).toBe(0);
  });

  it('runs as a dry run when every settings file says dry_run: true', () => {
    const dir = repoTempDir('dry-flag-');
    try {
      const path = join(dir, 'dry.yml');
      writeFileSync(path, readFileSync('targets/cron-parser.yml', 'utf8').replace('dry_run: false', 'dry_run: true'));
      expect(nightRequest({ practice: false, configPaths: [path] })).toMatchObject({ mode: 'dry-run' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
