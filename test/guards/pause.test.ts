import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAUSE_LABEL, PauseSwitch, STOP_FILE, type SwitchIssue, readNightSwitch, slugFromRemote, waitWhilePaused } from '../../src/guards/pause.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import type { ProcessResult } from '../../src/tools/process.ts';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-pause-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const MINUTE = 60_000;

function clock(start = new Date('2026-12-19T01:00:00')): { now: () => Date; sleep: (ms: number) => Promise<void>; t: { value: number } } {
  const t = { value: start.getTime() };
  return {
    t,
    now: () => new Date(t.value),
    sleep: (ms) => {
      t.value += ms;
      return Promise.resolve();
    },
  };
}

function issue(labels: string[]): SwitchIssue {
  return { number: 4, title: 'Night switch', labels };
}

describe('the pause switch', () => {
  it('is on with a STOP file in the repo root, or the label on the pinned Night switch issue', async () => {
    const root = mkdtempSync(join(dir, 'root-'));
    let labels: string[] = [];
    const pause = new PauseSwitch({ repoRoot: root, readSwitch: () => Promise.resolve(issue(labels)), now: () => new Date(0) });
    expect(await pause.check()).toEqual({ paused: false });
    writeFileSync(join(root, STOP_FILE), '');
    expect(await pause.check()).toEqual({ paused: true, why: `the STOP file in ${root}` });
    rmSync(join(root, STOP_FILE));
    labels = [PAUSE_LABEL];
    // GitHub is read at most once a minute: the earlier reading still stands.
    expect(await pause.check()).toEqual({ paused: false });
    const fresh = new PauseSwitch({ repoRoot: root, readSwitch: () => Promise.resolve(issue([PAUSE_LABEL])) });
    expect(await fresh.check()).toEqual({ paused: true, why: 'the label graveyard:pause on the pinned "Night switch" issue #4' });
  });

  it('counts only the STOP file while GitHub cannot be read, and says so once', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'log-')) });
    const t = { value: 0 };
    const pause = new PauseSwitch({ repoRoot: dir, readSwitch: () => Promise.reject(new Error('gh is offline')), log, now: () => new Date(t.value) });
    expect(await pause.check()).toEqual({ paused: false });
    t.value += 2 * MINUTE;
    expect(await pause.check()).toEqual({ paused: false });
    const lines = readEvents(log.eventsPath).filter((event) => event.type === 'pause.unreadable');
    expect(lines.map((event) => event.message)).toEqual(['pause switch: GitHub could not be read (gh is offline); only the STOP file counts until it can']);
  });

  it('reads the open pinned issue titled "Night switch" with gh', async () => {
    const calls: string[][] = [];
    const answer = {
      data: {
        repository: {
          pinnedIssues: {
            nodes: [
              { issue: { number: 2, title: 'Roadmap', state: 'OPEN', labels: { nodes: [{ name: PAUSE_LABEL }] } } },
              { issue: { number: 9, title: 'Night switch', state: 'OPEN', labels: { nodes: [{ name: PAUSE_LABEL }] } } },
            ],
          },
        },
      },
    };
    const run = (command: readonly string[]): Promise<ProcessResult> => {
      calls.push([...command]);
      return Promise.resolve({ command, exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: '', stdout: JSON.stringify(answer) });
    };
    expect(await readNightSwitch('YashSoni998265/graveyard-shift', run)).toEqual({ number: 9, title: 'Night switch', labels: [PAUSE_LABEL] });
    expect(calls[0]?.slice(0, 3)).toEqual(['gh', 'api', 'graphql']);
    expect(calls[0]).toContain('owner=YashSoni998265');
    const none = (command: readonly string[]): Promise<ProcessResult> =>
      Promise.resolve({ command, exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: '', stdout: JSON.stringify({ data: { repository: { pinnedIssues: { nodes: [] } } } }) });
    expect(await readNightSwitch('o/n', none)).toBeUndefined();
    const failing = (command: readonly string[]): Promise<ProcessResult> =>
      Promise.resolve({ command, exitCode: 1, signal: null, timedOut: false, durationMs: 1, output: 'HTTP 401', stdout: '' });
    await expect(readNightSwitch('o/n', failing)).rejects.toThrow(/HTTP 401/);
  });

  it('finds this repo on GitHub from its remote', () => {
    expect(slugFromRemote('https://github.com/YashSoni998265/graveyard-shift.git\n')).toBe('YashSoni998265/graveyard-shift');
    expect(slugFromRemote('git@github.com:YashSoni998265/graveyard-shift.git')).toBe('YashSoni998265/graveyard-shift');
    expect(slugFromRemote('https://gitlab.com/a/b.git')).toBeUndefined();
  });
});

describe('waitWhilePaused', () => {
  it('goes on at once when the switch is off', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'go-')) });
    const c = clock();
    const pause = new PauseSwitch({ repoRoot: dir });
    expect(await waitWhilePaused(pause, { log, now: c.now, sleep: c.sleep, endAt: new Date(c.t.value + 60 * MINUTE), next: 'the survey' })).toBe('go');
    expect(readEvents(log.eventsPath)).toEqual([]);
  });

  it('waits, logging every 15 minutes as idle time, until the switch is lifted', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'wait-')) });
    const c = clock();
    const started = c.t.value;
    const pause = new PauseSwitch({ repoRoot: dir, readSwitch: () => Promise.resolve(issue(c.t.value - started < 40 * MINUTE ? [PAUSE_LABEL] : [])), now: c.now });
    const answer = await waitWhilePaused(pause, { log, now: c.now, sleep: c.sleep, endAt: new Date(started + 6 * 60 * MINUTE), next: 'src/a.ts task-b' });
    expect(answer).toBe('resumed');
    const events = readEvents(log.eventsPath);
    expect(events.filter((event) => event.type === 'night.idle')).toHaveLength(3);
    expect(events[0]?.message).toBe('paused by the label graveyard:pause on the pinned "Night switch" issue #4: src/a.ts task-b waits until it is lifted; the night still ends at 07:00');
    expect(events.at(-1)?.message).toMatch(/^the pause switch is off again after 4\d min: src\/a\.ts task-b starts$/);
  });

  it('stops waiting at the end of the night, and at once in a run with no end time', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'end-')) });
    const c = clock();
    const pause = new PauseSwitch({ repoRoot: dir, readSwitch: () => Promise.resolve(issue([PAUSE_LABEL])) });
    expect(await waitWhilePaused(pause, { log, now: c.now, sleep: c.sleep, endAt: new Date(c.t.value + 10 * MINUTE), next: 'the survey' })).toBe('ended');
    expect(c.t.value).toBe(new Date('2026-12-19T01:10:00').getTime());
    expect(await waitWhilePaused(pause, { log, now: c.now, sleep: c.sleep, next: 'src/a.ts break-1' })).toBe('ended');
    expect(readEvents(log.eventsPath).at(-1)?.message).toBe(
      'paused by the label graveyard:pause on the pinned "Night switch" issue #4: src/a.ts break-1 does not start; this run has no night to wait in, so it ends',
    );
  });
});
