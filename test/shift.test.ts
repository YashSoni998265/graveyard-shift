import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { USAGE, main, parseNightArgs } from '../src/cli.ts';
import { EXIT, type NightOptions } from '../src/night.ts';
import { type NightExit, type NightProcess, describeExit, isDeliberate, nightCommand, shiftMode, shiftStart, supervise } from '../src/shift.ts';

/** Night processes that exit as scripted, one per start. */
function scripted(exits: readonly NightExit[], startedAt: number[] = []): { start: () => NightProcess; kills: NodeJS.Signals[] } {
  const kills: NodeJS.Signals[] = [];
  let index = 0;
  return {
    kills,
    start: () => {
      const exit = exits[Math.min(index, exits.length - 1)] ?? { code: 0, signal: null };
      startedAt.push(index);
      index += 1;
      return { exited: Promise.resolve(exit), kill: (signal) => kills.push(signal) };
    },
  };
}

describe('the shift supervisor', () => {
  it('restarts a crashed night after a short wait, with a log line, until it ends on purpose', async () => {
    const lines: string[] = [];
    const sleeps: number[] = [];
    const starts: number[] = [];
    const { start } = scripted([{ code: null, signal: 'SIGKILL' }, { code: 1, signal: null }, { code: 0, signal: null }], starts);
    const code = await supervise({ start, say: (line) => lines.push(line), sleep: (ms) => Promise.resolve(void sleeps.push(ms)), now: () => 0 });
    expect(code).toBe(0);
    expect(starts).toHaveLength(3);
    expect(sleeps).toEqual([10_000, 10_000]);
    expect(lines).toEqual([
      'night crashed (killed by SIGKILL); restarting in 10 s (restart 1 of at most 5 in a row)',
      'night crashed (exit 1); restarting in 10 s (restart 2 of at most 5 in a row)',
      'night ended with exit 0; the shift is over',
    ]);
  });

  it('does not restart a night that stopped on purpose', async () => {
    const lines: string[] = [];
    const { start } = scripted([{ code: EXIT.preflight, signal: null }]);
    expect(await supervise({ start, say: (line) => lines.push(line) })).toBe(EXIT.preflight);
    expect(lines).toEqual(['night ended with exit 3; the shift is over']);
  });

  it('gives up after too many crashes in a row, but not after a long steady run', async () => {
    const lines: string[] = [];
    const { start } = scripted([{ code: 1, signal: null }]);
    expect(await supervise({ start, say: (line) => lines.push(line), sleep: () => Promise.resolve(), now: () => 0, maxCrashes: 2 })).toBe(1);
    expect(lines.at(-1)).toBe('night crashed (exit 1) 3 times in a row; the shift gives up');

    // Each night runs 20 minutes before it crashes: the count starts over every time.
    let clock = 0;
    const steady = scripted([{ code: 1, signal: null }, { code: 1, signal: null }, { code: 1, signal: null }, { code: 0, signal: null }]);
    const said: string[] = [];
    const code = await supervise({
      start: () => {
        clock += 20 * 60_000;
        return steady.start();
      },
      say: (line) => said.push(line),
      sleep: () => Promise.resolve(),
      now: () => clock,
      maxCrashes: 1,
    });
    expect(code).toBe(0);
    expect(said.filter((line) => line.includes('restart 1 of at most 1'))).toHaveLength(3);
  });

  it('passes a stop signal to the night and does not restart it', async () => {
    let stop: (signal: NodeJS.Signals) => void = () => undefined;
    let finish: (exit: NightExit) => void = () => undefined;
    const kills: NodeJS.Signals[] = [];
    const lines: string[] = [];
    const running = supervise({
      start: () => ({
        exited: new Promise<NightExit>((resolve) => {
          finish = resolve;
        }),
        kill: (signal) => kills.push(signal),
      }),
      say: (line) => lines.push(line),
      onStop: (handler) => {
        stop = handler;
      },
    });
    await Promise.resolve();
    stop('SIGINT');
    finish({ code: null, signal: 'SIGINT' });
    expect(await running).toBe(1);
    expect(kills).toEqual(['SIGINT']);
    expect(lines).toEqual(['shift stopped by SIGINT; the night ended with killed by SIGINT']);
  });

  it('stops during the wait before a restart', async () => {
    let stop: (signal: NodeJS.Signals) => void = () => undefined;
    const lines: string[] = [];
    const { start } = scripted([{ code: 1, signal: null }]);
    const code = await supervise({
      start,
      say: (line) => lines.push(line),
      onStop: (handler) => {
        stop = handler;
      },
      sleep: () => {
        stop('SIGTERM');
        return Promise.resolve();
      },
    });
    expect(code).toBe(1);
    expect(lines.at(-1)).toBe('shift stopped by SIGTERM before the restart');
  });

  it('tells crashes from deliberate stops', () => {
    expect(isDeliberate({ code: 0, signal: null })).toBe(true);
    expect(isDeliberate({ code: EXIT.failed, signal: null })).toBe(true);
    expect(isDeliberate({ code: 1, signal: null })).toBe(false);
    expect(isDeliberate({ code: null, signal: 'SIGKILL' })).toBe(false);
    expect(describeExit({ code: 7, signal: null })).toBe('exit 7');
  });

  it('runs the night under caffeinate -dimu on macOS only', () => {
    const mac = nightCommand(['--practice'], 'darwin');
    expect(mac.slice(0, 3)).toEqual(['caffeinate', '-dimu', process.execPath]);
    expect(mac.slice(-3)).toEqual([expect.stringMatching(/src[/\\]cli\.ts$/), 'night', '--practice']);
    expect(nightCommand([], 'linux')[0]).toBe(process.execPath);
  });

  it('says when the night ends, and where it logs', () => {
    const start = new Date('2026-12-18T00:30:00');
    // Its own state folder: a night running on this machine must not change the answer.
    const stateRoot = mkdtempSync(join(tmpdir(), 'graveyard-shift-ends-'));
    const runsRoot = join(stateRoot, 'runs');
    const shiftStartAt = (args: string[], at: Date): ReturnType<typeof shiftStart> => shiftStart(args, at, stateRoot, runsRoot);
    const practice = shiftStartAt(['--practice'], start);
    expect(practice.runDir).toMatch(/runs[/\\]practice$/);
    expect(practice.endLine).toBe('practice mode is not a night: it ends when it is done');
    const real = shiftStartAt(['--config', 'no-such.yml'], start);
    expect(real.runDir).toMatch(/runs[/\\]2026-12-18$/);
    expect(shiftStartAt(['--dry-run'], start).runDir).toMatch(/runs[/\\]2026-12-18-dry-run$/);
    expect([shiftMode(['--practice']), shiftMode(['--dry-run']), shiftMode([])]).toEqual(['practice', 'dry-run', 'real']);
    expect(real.endLine).toMatch(/^the settings could not be read/);
    expect(real.endLine).toContain('no-such.yml: file not found');
    const outside = shiftStartAt(['--config', '/etc/passwd'], start);
    expect(outside.endLine).toContain('/etc/passwd: must be a .yml or .yaml file');
    const traversal = shiftStartAt(['--config', '../graveyard.yml'], start);
    expect(traversal.endLine).toContain('../graveyard.yml: is outside the repository');
    rmSync(stateRoot, { recursive: true, force: true });
  });

  it('gives a second run on the same date its own folder, and a restart the folder its first start saved', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'graveyard-shift-folder-'));
    const runsRoot = join(stateRoot, 'runs');
    try {
      const config = ['--config', 'targets/cron-parser.yml'];
      const first = shiftStart(config, new Date('2026-12-19T07:03:00'), stateRoot, runsRoot);
      expect(first).toMatchObject({ runDir: join(runsRoot, '2026-12-19'), claimed: true });
      // Run 1 wrote into runs/2026-12-19 (no run.json): tonight's run on the same date gets runs/2026-12-19-2300.
      mkdirSync(first.runDir, { recursive: true });
      writeFileSync(join(first.runDir, 'night.log'), '07:03  night  night started\n');
      expect(shiftStart(config, new Date('2026-12-19T23:00:00'), stateRoot, runsRoot).runDir).toBe(join(runsRoot, '2026-12-19-2300'));
      writeFileSync(
        join(stateRoot, 'current-night.json'),
        JSON.stringify({ threadId: 'night-2026-12-19-real-abcd', startedAt: new Date('2026-12-19T23:00:00').toISOString(), mode: 'real', runDir: join(runsRoot, '2026-12-19-2300') }),
      );
      expect(shiftStart(config, new Date('2026-12-20T01:00:00'), stateRoot, runsRoot)).toMatchObject({ runDir: join(runsRoot, '2026-12-19-2300'), claimed: false });
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });

  it('uses --stop-at for a run by day, keeps the 6-hour minimum, and says a --only run is no night', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'graveyard-shift-state-'));
    try {
      const config = ['--config', 'targets/cron-parser.yml'];
      // Without --stop-at a 07:00 start runs to the next morning's stop_at.
      expect(shiftStart(config, new Date('2026-12-19T07:00:00'), stateRoot).endLine).toBe('the night ends at 06:55 (stop_at 06:55; start 07:00 + 6 h = 13:00)');
      expect(shiftStart([...config, '--stop-at', '13:05'], new Date('2026-12-19T07:00:00'), stateRoot).endLine).toBe(
        'the night ends at 13:05 (stop_at 13:05; start 07:00 + 6 h = 13:00)',
      );
      expect(shiftStart([...config, '--stop-at', '09:00'], new Date('2026-12-19T07:00:00'), stateRoot).endLine).toBe(
        'the night ends at 13:00 (start 07:00 + 6 h = 13:00, later than stop_at 09:00)',
      );
      expect(shiftStart([...config, '--only', 'src/a.ts'], new Date('2026-12-19T07:00:00'), stateRoot).endLine).toMatch(/^a short test run \(--only\), not a night/);
      // A restart reads the first start's saved end, whatever the flags say now.
      writeFileSync(
        join(stateRoot, 'current-night.json'),
        JSON.stringify({ threadId: 'night-2026-12-19-real-abcd', startedAt: new Date('2026-12-19T07:00:00').toISOString(), mode: 'real', stopAt: '13:05', minHours: 6, endsAt: new Date('2026-12-19T13:05:00').toISOString() }),
      );
      expect(shiftStart([...config, '--stop-at', '08:00'], new Date('2026-12-19T09:30:00'), stateRoot).endLine).toBe(
        'the night ends at 13:05 (stop_at 13:05; start 07:00 + 6 h = 13:00)',
      );
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});

describe('the command line', () => {
  it('refuses a --config outside the repository with the reason', async () => {
    const err: string[] = [];
    const code = await main(['night', '--practice', '--config', '../../etc/x.yml'], { out: () => undefined, err: (line) => err.push(line) });
    expect(code).toBe(EXIT.usage);
    expect(err.join('\n')).toContain('../../etc/x.yml is invalid:\n  - is outside the repository');
  });

  it('reads the night flags', () => {
    expect(parseNightArgs(['--practice', '--drill'])).toEqual({ ok: true, options: { practice: true, dryRun: false, drill: true } });
    expect(parseNightArgs(['--only', 'src/a.ts', '--no-post'])).toEqual({ ok: true, options: { practice: false, dryRun: false, drill: false, only: 'src/a.ts', noPost: true } });
    expect(parseNightArgs(['--config', 'x.yml'])).toEqual({ ok: true, options: { practice: false, dryRun: false, drill: false, configPaths: ['x.yml'] } });
    expect(parseNightArgs(['--dry-run', '--config', 'a.yml', '--config', 'b.yml'])).toEqual({
      ok: true,
      options: { practice: false, dryRun: true, drill: false, configPaths: ['a.yml', 'b.yml'] },
    });
    expect(parseNightArgs(['--dry-run', '--practice'])).toEqual({ ok: false, message: `--practice and --dry-run do not go together\n${USAGE}` });
    expect(parseNightArgs(['--config', 'c.yml', '--only', ' src/CronFieldCollection.ts '])).toEqual({
      ok: true,
      options: { practice: false, dryRun: false, drill: false, configPaths: ['c.yml'], only: 'src/CronFieldCollection.ts' },
    });
    expect(parseNightArgs(['--only', ' '])).toEqual({ ok: false, message: `--only needs a file path\n${USAGE}` });
    expect(parseNightArgs(['--stop-at', '13:05'])).toEqual({ ok: true, options: { practice: false, dryRun: false, drill: false, stopAt: '13:05' } });
    expect(parseNightArgs(['--run-dir', '/r/2026-12-19-2300'])).toEqual({ ok: true, options: { practice: false, dryRun: false, drill: false, runDir: '/r/2026-12-19-2300' } });
    expect(parseNightArgs(['--stop-at', '25:00'])).toEqual({ ok: false, message: `--stop-at needs a 24-hour time like 13:05, got "25:00"\n${USAGE}` });
    const bad = parseNightArgs(['--nope']);
    expect(bad.ok).toBe(false);
    expect(bad.ok ? '' : bad.message).toContain(USAGE);
  });

  it('runs the night and prints its outcome', async () => {
    const out: string[] = [];
    const err: string[] = [];
    let seen: NightOptions | undefined;
    const io = {
      out: (line: string) => out.push(line),
      err: (line: string) => err.push(line),
      run: (options: NightOptions) => {
        seen = options;
        options.echo?.('a log line');
        return Promise.resolve({ exitCode: 0, message: 'night finished: run r1' });
      },
    };
    expect(await main(['night', '--practice'], io)).toBe(0);
    expect(seen).toMatchObject({ practice: true, drill: false });
    expect(out).toEqual(['a log line', 'night finished: run r1']);

    const failing = { ...io, run: () => Promise.resolve({ exitCode: EXIT.preflight, message: 'preflight failed: x' }) };
    expect(await main(['night', '--practice'], failing)).toBe(EXIT.preflight);
    expect(err).toEqual(['preflight failed: x']);
  });

  it('refuses unknown commands and flags', async () => {
    const err: string[] = [];
    const io = { out: () => undefined, err: (line: string) => err.push(line) };
    expect(await main([], io)).toBe(EXIT.usage);
    expect(await main(['board'], io)).toBe(EXIT.usage);
    expect(await main(['night', '--dry-run', '--practice'], io)).toBe(EXIT.usage);
    expect(err[0]).toBe(USAGE);
    expect(err[1]).toBe(`unknown command "board"\n${USAGE}`);
    expect(err[2]).toBe(`--practice and --dry-run do not go together\n${USAGE}`);
  });
});
