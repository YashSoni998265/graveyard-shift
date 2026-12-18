// The night as an Omega workflow, in practice mode, with Tirion, Stryker and the Prover faked
// (test/helpers/night-fakes.ts). Each test gets its own state, runs and work folders.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readEvents } from '../src/log.ts';
import { EXIT, FINAL_EXIT_CODES, type NightOptions, practiceSettings, runNight, spentSince } from '../src/night.ts';
import { loadConfig } from '../src/config.ts';
import { LOCK_FILE } from '../src/state/lock.ts';
import { CURRENT_NIGHT_FILE } from '../src/state/thread.ts';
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
    expect(log).toMatch(/src\/text\.ts: refused: refused src\/text\.ts: nothing to prove on line 3/);
    expect(log).toContain('practice mode: no pull requests to watch');
    expect(log).toContain('2 files: 1 fixed, 1 refused, 0 gave up, 0 stopped');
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
    });
    const runDir = join(s.dir, 'runs', 'practice');
    expect(existsSync(join(runDir, 'plan.json'))).toBe(true);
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
    expect(counts['writer:b-3:src/pricing.ts']).toBe(1);
    expect(counts['writer:b-4:src/pricing.ts']).toBeUndefined();
    const log = readFileSync(s.logPath, 'utf8');
    expect(log).toContain('hand-back, resuming sess_fake');
    expect(log).toMatch(/src\/pricing\.ts: gave_up: task B not proven: fake prover: task B not proven/);
    expect(log).toContain('2 files: 0 fixed, 1 refused, 1 gave up, 0 stopped');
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
    expect(log).toContain('2 files: 0 fixed, 1 refused, 1 gave up, 0 stopped');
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
      'watch',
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

  it('runs only in practice mode until the real Scout exists', async () => {
    const s = setup();
    const outcome = await runNight({ ...s.options, practice: false });
    expect(outcome.exitCode).toBe(EXIT.usage);
    expect(outcome.message).toContain('only `--practice` runs for now');
  });

  it('refuses settings that do not validate', async () => {
    const s = setup();
    const dir = repoTempDir('night-');
    try {
      const configPath = join(dir, 'bad.yml');
      writeFileSync(configPath, 'repo: nowhere\n');
      const outcome = await runNight({ ...s.options, configPath });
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
    const outcome = await runNight({ ...s.options, configPath });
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
    expect(log).toContain('2 files: 0 fixed, 0 refused, 0 gave up, 2 stopped');
  });

  it('lists every deliberate exit code for the supervisor', () => {
    expect([...FINAL_EXIT_CODES].sort()).toEqual([0, 2, 3, 4, 5]);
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
