// The pull-the-plug test, automated: a practice night (Tirion, Stryker and the Prover faked) runs in a child process
// with --drill, and is killed with SIGKILL twice — once inside a file, after its task A was saved, and once between
// two files. Each restart resumes the same Omega run, and nothing that had finished runs again.
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readEvents } from '../src/log.ts';
import { CURRENT_NIGHT_FILE } from '../src/state/thread.ts';
import { effectCounts } from './helpers/night-fakes.ts';

const CHILD = fileURLToPath(new URL('fixtures/night-child.ts', import.meta.url));

/** Each drill pause, in seconds: long enough to kill the child inside the pause we wait for. */
const DRILL_SECONDS = 3;

let dir: string;
const running = new Set<Child>();

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-resume-'));
});

afterAll(() => {
  for (const child of running) child.kill();
  rmSync(dir, { recursive: true, force: true });
});

function logText(): string {
  const path = join(dir, 'runs', 'practice', 'night.log');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

interface Child {
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  kill(): void;
}

function startNight(drillSeconds?: number): Child {
  const settings = JSON.stringify({ dir, ...(drillSeconds === undefined ? {} : { drillSeconds }) });
  const child = spawn(process.execPath, ['--no-warnings', CHILD, settings], { stdio: 'ignore' });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => {
      resolve({ code, signal });
    });
  });
  const handle: Child = { exited, kill: () => child.kill('SIGKILL') };
  running.add(handle);
  void exited.then(() => running.delete(handle));
  return handle;
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}\n${logText()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Runs a drill night and kills it the moment the log shows the pause after `saved`. */
async function killAfter(saved: string): Promise<void> {
  const child = startNight(DRILL_SECONDS);
  const line = `drill: ${saved} saved; pull the plug now`;
  const before = count(logText(), line);
  await waitFor(() => count(logText(), line) > before, `the drill pause after ${saved}`);
  child.kill();
  expect(await child.exited).toEqual({ code: null, signal: 'SIGKILL' });
}

describe('a night killed mid-way', () => {
  it('resumes the same run twice and redoes nothing that had finished', async () => {
    // 1. Killed inside src/pricing.ts, after its task A was proven, committed and journaled.
    await killAfter('src/pricing.ts task-a');
    // 2. Killed between the two files, after src/pricing.ts was saved by Omega.
    await killAfter('file src/pricing.ts');
    // 3. Runs to the end.
    const last = startNight();
    expect(await last.exited).toEqual({ code: 0, signal: null });

    // Every step, file and stage ran exactly once over the three processes.
    expect(effectCounts(join(dir, 'effects.jsonl'))).toEqual({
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

    const log = logText();
    expect(count(log, 'night started')).toBe(1);
    expect(count(log, 'picked up again: thread')).toBe(2);
    expect(log).toMatch(/picked up again: thread \S+; run \S+; steps done: preflight, scout; files done: 0; next: files/);
    expect(log).toMatch(/picked up again: thread \S+; run \S+; steps done: preflight, scout; files done: 1; next: files/);
    expect(log).toMatch(/picked up again: src\/pricing\.ts after break-1, task-a; work folder reset to [0-9a-f]{7}/);
    expect(log).toContain('finished steps redone: 0');
    expect(log).not.toMatch(/finished steps redone: [1-9]/);
    expect(log).not.toContain('redoing');
    expect(log).toContain("2 files: 1 fixed, 1 refused, 0 waiting for a person's approval, 0 gave up, 0 stopped");

    // One Omega run from start to end, under one thread.
    const events = readEvents(join(dir, 'runs', 'practice', 'events.jsonl'));
    const runIds = new Set(
      events.filter((event) => event.type === 'night.picked_up' || event.type === 'night.finished').map((event) => event.data?.runId),
    );
    expect(runIds.size).toBe(1);
    expect(existsSync(join(dir, 'state', 'practice', CURRENT_NIGHT_FILE))).toBe(false);

    // The commits that survived the kills are the ones the journal recorded; none were made twice.
    const subjects = execFileSync('git', ['-C', join(dir, 'work', 'practice'), 'log', '--format=%s', 'graveyard/practice-src-pricing'], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n');
    expect(subjects).toEqual([
      'fix(src/pricing.ts): SonarQube issues PRACTICE-0001, PRACTICE-0002, PRACTICE-0003',
      'test(src/pricing.ts): catch 2 surviving mutants',
      'Graveyard Shift: base',
    ]);
  }, 120_000);
});
