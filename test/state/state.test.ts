import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedoCounter, StageJournal, journalDir, openFileJournal, openStepJournal } from '../../src/state/file-journal.ts';
import { LockBusyError, acquireLock, processAlive, readLock } from '../../src/state/lock.ts';
import { type ProcessInfo, isTagged, leftovers, parsePs, reapLeftovers } from '../../src/state/reaper.ts';
import { clearCurrentNight, newThreadId, openNight, readCurrentNight } from '../../src/state/thread.ts';
import { claimRunDir, isFreeFor, pickRunDir, readRunOwner } from '../../src/state/run-folder.ts';
import { BASE_BRANCH, assertOutsideTemp, defaultWorkRoot, fileBranch, prepareWorkFolder, tempRoots } from '../../src/state/workdir.ts';
import { changedFiles, commitAll } from '../../src/tools/git.ts';

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-state-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function fresh(): string {
  counter += 1;
  const dir = join(root, `case-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe('the single-instance lock', () => {
  it('is taken, refused to a second live owner, and released', () => {
    const path = join(fresh(), 'night.lock');
    const lock = acquireLock(path, { pid: 100, isAlive: () => true, now: () => new Date('2026-12-18T00:00:00Z') });
    expect(readLock(path)).toEqual({ pid: 100, since: '2026-12-18T00:00:00.000Z' });
    expect(() => acquireLock(path, { pid: 200, isAlive: () => true })).toThrow(LockBusyError);
    expect(() => acquireLock(path, { pid: 200, isAlive: () => true })).toThrow('another night is running (pid 100');
    lock.release();
    lock.release();
    expect(existsSync(path)).toBe(false);
  });

  it('takes over a lock whose owner is gone, or that cannot be read', () => {
    const path = join(fresh(), 'night.lock');
    writeFileSync(path, JSON.stringify({ pid: 100, since: 'x' }));
    const lock = acquireLock(path, { pid: 200, isAlive: () => false });
    expect(lock.tookOverFrom).toEqual({ pid: 100, since: 'x' });
    lock.release();
    writeFileSync(path, 'not json');
    const again = acquireLock(path, { pid: 300 });
    expect(again.tookOverFrom).toBeUndefined();
    expect(readLock(path)?.pid).toBe(300);
    again.release();
  });

  it('leaves a lock alone that another process took after this one', () => {
    const path = join(fresh(), 'night.lock');
    const lock = acquireLock(path, { pid: 100 });
    writeFileSync(path, JSON.stringify({ pid: 999, since: 'y' }));
    lock.release();
    expect(readLock(path)?.pid).toBe(999);
  });

  it('reads a malformed lock as missing', () => {
    const path = join(fresh(), 'night.lock');
    writeFileSync(path, JSON.stringify({ pid: -1, since: 'x' }));
    expect(readLock(path)).toBeUndefined();
    expect(readLock(join(fresh(), 'none.lock'))).toBeUndefined();
  });

  it('knows a live process from a gone one', () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(999_999_999)).toBe(false);
  });
});

describe('the thread id in current-night.json', () => {
  const start = new Date('2026-12-18T00:30:00');

  it('is created by the first run and read back by every restart', () => {
    const path = join(fresh(), 'current-night.json');
    const first = openNight(path, { mode: 'practice', now: start, random: () => 'abcd1234' });
    expect(first).toEqual({
      existing: false,
      night: { threadId: 'night-2026-12-18-practice-abcd1234', startedAt: start.toISOString(), mode: 'practice' },
    });
    const again = openNight(path, { mode: 'practice', now: new Date('2026-12-18T03:00:00') });
    expect(again).toEqual({ existing: true, night: first.night });
    expect(() => openNight(path, { mode: 'real', now: start })).toThrow(/holds an unfinished practice night/);
    clearCurrentNight(path);
    expect(readCurrentNight(path)).toBeUndefined();
    clearCurrentNight(path);
  });

  it('saves the end the first start worked out, and a restart keeps it whatever it is asked for now', () => {
    const path = join(fresh(), 'current-night.json');
    const plan = { stopAt: '13:05', minHours: 6, endsAt: new Date('2026-12-18T13:05:00').toISOString(), testRun: false };
    const first = openNight(path, { mode: 'real', now: start, random: () => 'abcd1234', plan: () => plan });
    expect(first.night).toMatchObject(plan);
    const again = openNight(path, { mode: 'real', now: new Date('2026-12-18T09:00:00'), plan: () => ({ ...plan, stopAt: '05:00', endsAt: start.toISOString() }) });
    expect(again.night).toEqual(first.night);
    writeFileSync(path, JSON.stringify({ ...first.night, endsAt: 'soon' }));
    expect(() => readCurrentNight(path)).toThrow(/does not describe a night/);
  });

  it('names a broken file instead of starting over silently', () => {
    const path = join(fresh(), 'current-night.json');
    writeFileSync(path, '{');
    expect(() => readCurrentNight(path)).toThrow(/is not valid JSON/);
    writeFileSync(path, JSON.stringify({ threadId: 'x', startedAt: 'y', mode: 'practice' }));
    expect(() => readCurrentNight(path)).toThrow(/does not describe a night/);
    expect(() => readCurrentNight(fresh())).toThrow();
  });

  it('makes a fresh random id each night', () => {
    expect(newThreadId(start, 'real')).toMatch(/^night-2026-12-18-real-[0-9a-f]{8}$/);
    expect(newThreadId(start, 'real')).not.toBe(newThreadId(start, 'real'));
  });
});

describe('the file journal', () => {
  it('records stages, replays finished ones and finds the last commit', () => {
    const dir = fresh();
    const redo = new RedoCounter();
    const journal = openFileJournal(dir, 'practice-src-a', { redo, now: () => new Date('2026-12-18T01:00:00Z') });
    expect(journal.path).toBe(join(dir, 'files', 'practice-src-a.jsonl'));
    expect(journal.begin('break-1')).toEqual({ interrupted: false, redone: false });
    journal.finish('break-1', { decisionPath: 'd.json' });
    journal.begin('task-a');
    journal.finish('task-a', { passed: true, commit: 'aaa' });
    journal.begin('task-b');

    const reopened = new StageJournal(journal.path, { redo, scope: 'practice-src-a' });
    expect(reopened.finished('break-1')).toEqual({ decisionPath: 'd.json' });
    expect(reopened.isFinished('task-b')).toBe(false);
    expect(reopened.finishedStages()).toEqual(['break-1', 'task-a']);
    expect(reopened.lastCommit()).toBe('aaa');
    expect(reopened.begin('task-b')).toEqual({ interrupted: true, redone: false });
    expect(redo.count).toBe(0);
    expect(reopened.begin('task-a')).toEqual({ interrupted: false, redone: true });
    expect(redo.count).toBe(1);
    expect(redo.stages).toEqual(['practice-src-a:task-a']);
  });

  it('skips a line cut off by a crash, and has no commit before any', () => {
    const dir = fresh();
    const journal = openStepJournal(dir);
    journal.begin('preflight');
    journal.finish('preflight');
    writeFileSync(journal.path, `${readFileSync(journal.path, 'utf8')}{"stage":"sco`);
    const reopened = openStepJournal(dir);
    expect(reopened.scope).toBe('night');
    expect(reopened.finishedStages()).toEqual(['preflight']);
    expect(reopened.finished('preflight')).toEqual({});
    expect(reopened.lastCommit()).toBeUndefined();
    expect(journalDir('state', 't1')).toBe(join('state', 'nights', 't1'));
  });
});

describe('the reaper', () => {
  const tagged = (pid: number, ppid: number): ProcessInfo => ({
    pid,
    ppid,
    command: 'tirion',
    text: `tirion --prompt @task.md PATH=/bin _OMEGA_SBX_REAP_ID=abc123 HOME=/h`,
  });

  it('parses ps output with the environment after the command', () => {
    const output = '  101     1 tirion --cd /w PATH=/bin _OMEGA_SBX_REAP_ID=t1\n  102   50 node x.js\nnot a line\n';
    expect(parsePs(output)).toEqual([
      { pid: 101, ppid: 1, command: 'tirion', text: 'tirion --cd /w PATH=/bin _OMEGA_SBX_REAP_ID=t1' },
      { pid: 102, ppid: 50, command: 'node', text: 'node x.js' },
    ]);
  });

  it('picks only tagged orphans, never itself', () => {
    const untagged: ProcessInfo = { pid: 5, ppid: 1, command: 'sleep', text: 'sleep 9 X_OMEGA_SBX_REAP_ID=1' };
    expect(isTagged(tagged(1, 1))).toBe(true);
    expect(isTagged(untagged)).toBe(false);
    expect(leftovers([tagged(10, 1), tagged(11, 77), untagged, tagged(12, 1)], 12).map((info) => info.pid)).toEqual([10]);
  });

  it('sends SIGTERM, waits, and SIGKILLs what is still there', async () => {
    const signals: string[] = [];
    let listed = 0;
    const reaped = await reapLeftovers({
      list: () => {
        listed += 1;
        return Promise.resolve(listed === 1 ? [tagged(10, 1), tagged(11, 1), tagged(12, 1)] : [tagged(11, 1)]);
      },
      kill: (pid, signal) => {
        if (pid === 12) throw new Error('gone');
        signals.push(`${String(pid)}:${signal}`);
      },
      sleep: () => Promise.resolve(),
      selfPid: 1,
    });
    expect(reaped).toEqual([
      { pid: 10, command: 'tirion' },
      { pid: 11, command: 'tirion' },
    ]);
    expect(signals).toEqual(['10:SIGTERM', '11:SIGTERM', '11:SIGKILL']);
  });

  it('does nothing when there are no leftovers', async () => {
    let slept = false;
    const reaped = await reapLeftovers({
      list: () => Promise.resolve([]),
      sleep: () => {
        slept = true;
        return Promise.resolve();
      },
    });
    expect(reaped).toEqual([]);
    expect(slept).toBe(false);
  });

  it('lists the real processes, this one included', async () => {
    const { listProcesses } = await import('../../src/state/reaper.ts');
    let processes: ProcessInfo[];
    try {
      processes = await listProcesses();
    } catch {
      // A sandbox may refuse `ps`; the parsing is tested above.
      return;
    }
    if (processes.length > 0) expect(processes.some((info) => info.pid === process.pid)).toBe(true);
  });
});

describe('the work folder', () => {
  it('lives in ~/.graveyard/work, and never inside a temp folder', () => {
    expect(defaultWorkRoot('/home/me')).toBe(join('/home/me', '.graveyard', 'work'));
    expect(fileBranch('practice-src-a')).toBe('graveyard/practice-src-a');
    const temp = fresh();
    expect(() => assertOutsideTemp(join(temp, 'work', 'x'), [temp])).toThrow(/is inside the temp folder .*; work folders live outside \$TMPDIR/);
    expect(assertOutsideTemp(join(temp, 'work'), [join(temp, 'other')])).toBe(join(temp, 'work'));
    expect(tempRoots({ TMPDIR: temp }).length).toBeGreaterThan(0);
    expect(() => assertOutsideTemp(join(tempRoots()[0] ?? tmpdir(), 'graveyard-work'))).toThrow(/outside \$TMPDIR/);
  });

  it('starts as a fresh git copy of the code, with node_modules linked', async () => {
    const dir = fresh();
    const source = join(dir, 'source');
    mkdirSync(join(source, 'src'), { recursive: true });
    mkdirSync(join(source, 'node_modules', 'x'), { recursive: true });
    mkdirSync(join(source, 'reports'), { recursive: true });
    writeFileSync(join(source, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(source, 'reports', 'old.json'), '{}');
    const workDir = join(dir, 'work', 'practice');
    mkdirSync(workDir, { recursive: true });
    writeFileSync(join(workDir, 'stale.txt'), 'left from last night');

    const sha = await prepareWorkFolder({ sourceDir: source, workDir, tempRoots: [] });
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(join(workDir, 'stale.txt'))).toBe(false);
    expect(existsSync(join(workDir, 'reports'))).toBe(false);
    expect(readlinkSync(join(workDir, 'node_modules'))).toBe(join(source, 'node_modules'));
    const git = (...args: string[]): string => execFileSync('git', ['-C', workDir, ...args], { encoding: 'utf8' }).trim();
    expect(git('branch', '--show-current')).toBe(BASE_BRANCH);
    expect(git('status', '--porcelain')).toBe('');
    expect(git('ls-files')).toBe('src/a.ts');

    const empty = join(dir, 'empty');
    mkdirSync(empty);
    await expect(prepareWorkFolder({ sourceDir: empty, workDir: join(dir, 'work', 'empty'), tempRoots: [] })).rejects.toThrow(/has no files to copy/);
  });

  it("says which files changed between two commits: what SonarQube's older analysis of main has not seen", async () => {
    const dir = fresh();
    const source = join(dir, 'source');
    mkdirSync(join(source, 'src'), { recursive: true });
    writeFileSync(join(source, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(source, 'src', 'b.ts'), 'export const b = 1;\n');
    const workDir = join(dir, 'work', 'changed');
    const analysed = await prepareWorkFolder({ sourceDir: source, workDir, tempRoots: [] });
    writeFileSync(join(workDir, 'src', 'b.ts'), 'export const b = 2;\n');
    writeFileSync(join(workDir, 'src', 'c.ts'), 'export const c = 1;\n');
    const head = await commitAll(workDir, 'merge two fixes');
    expect(await changedFiles(workDir, analysed, head ?? '')).toEqual(['src/b.ts', 'src/c.ts']);
    expect(await changedFiles(workDir, analysed, analysed)).toEqual([]);
  });
});

describe('run folders', () => {
  it("gives each run a folder no other run owns, named after its start time when the date's folder is taken", () => {
    const runs = fresh();
    const start = new Date(2026, 11, 19, 23, 0);
    expect(pickRunDir(runs, 'real', start)).toBe(join(runs, '2026-12-19'));
    // Run 1's folder: files and no run.json.
    mkdirSync(join(runs, '2026-12-19'));
    writeFileSync(join(runs, '2026-12-19', 'night.log'), 'x\n');
    expect(pickRunDir(runs, 'real', start)).toBe(join(runs, '2026-12-19-2300'));
    claimRunDir(join(runs, '2026-12-19-2300'), { threadId: 'night-2026-12-19-real-aaaa' });
    expect(pickRunDir(runs, 'real', start)).toBe(join(runs, '2026-12-19-2300-2'));
    expect(pickRunDir(runs, 'dry-run', start)).toBe(join(runs, '2026-12-19-dry-run'));
    expect(pickRunDir(runs, 'practice', start)).toBe(join(runs, 'practice'));
  });

  it('lets only its own night, or the night the shift handed it, write into a claimed folder', () => {
    const dir = join(fresh(), '2026-12-19-2300');
    expect(isFreeFor(dir)).toBe(true);
    claimRunDir(dir, { claimedBy: 'shift', pid: 42 }, new Date('2026-12-19T23:00:00Z'));
    expect(readRunOwner(dir)).toEqual({ claimedBy: 'shift', pid: 42, at: '2026-12-19T23:00:00.000Z' });
    expect(isFreeFor(dir)).toBe(false);
    expect(isFreeFor(dir, undefined, true)).toBe(true);
    claimRunDir(dir, { threadId: 'night-2026-12-19-real-bbbb' });
    expect(isFreeFor(dir, 'night-2026-12-19-real-bbbb')).toBe(true);
    expect(isFreeFor(dir, 'night-2026-12-19-real-cccc', true)).toBe(false);
  });

  it('saves the run folder in current-night.json at the first start, so a restart finds it', () => {
    const path = join(fresh(), 'current-night.json');
    const first = openNight(path, { mode: 'real', now: new Date('2026-12-19T23:00:00Z'), plan: () => ({ stopAt: '06:55', minHours: 6, endsAt: '2026-12-20T05:55:00.000Z', testRun: false, runDir: '/r/2026-12-19-2300' }) });
    const again = openNight(path, { mode: 'real', now: new Date('2026-12-20T01:00:00Z'), plan: () => ({ stopAt: '06:55', minHours: 6, endsAt: 'x', testRun: false, runDir: '/r/other' }) });
    expect(again).toEqual({ night: first.night, existing: true });
    expect(again.night.runDir).toBe('/r/2026-12-19-2300');
  });
});
