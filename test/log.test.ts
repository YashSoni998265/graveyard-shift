import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EVENTS_FILE,
  NIGHT_LOG_FILE,
  NightLog,
  ROLES,
  formatLine,
  nightDate,
  nightRunDir,
  readEvents,
} from '../src/log.ts';

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-log-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A fresh folder per test, as runs/<date> would be. */
function freshDir(): string {
  counter += 1;
  return join(root, `night-${String(counter)}`, 'runs', '2026-12-18');
}

/** A clock that returns each of `times` in turn and then stays on the last one. */
function clock(...times: Date[]): () => Date {
  let index = 0;
  return () => {
    const time = times[Math.min(index, times.length - 1)] ?? new Date(0);
    index += 1;
    return time;
  };
}

const at = (hours: number, minutes: number): Date => new Date(2026, 11, 18, hours, minutes);

function lines(path: string): string[] {
  return readFileSync(path, 'utf8').split('\n').filter((line) => line !== '');
}

describe('nightDate and nightRunDir', () => {
  it('names the folder after the local date the night started', () => {
    expect(nightDate(new Date(2026, 11, 18, 0, 20))).toBe('2026-12-18');
    expect(nightDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(nightRunDir('runs', new Date(2026, 11, 17, 23, 30))).toBe(join('runs', '2026-12-17'));
  });

  it('rejects an invalid date', () => {
    expect(() => nightDate(new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe('formatLine', () => {
  it('writes "HH:MM  role  message" with the roles lined up', () => {
    expect(formatLine(at(0, 31), 'scout', 'picked 5 files')).toBe('00:31  scout       picked 5 files');
    expect(formatLine(at(6, 5), 'gatekeeper', 'opened PR #12')).toBe('06:05  gatekeeper  opened PR #12');
  });

  it('pads every role to the longest one', () => {
    const width = Math.max(...ROLES.map((role) => role.length));
    for (const role of ROLES) {
      expect(formatLine(at(1, 0), role, 'x')).toHaveLength('01:00  '.length + width + '  x'.length);
    }
  });

  it('keeps a message with line breaks on one line', () => {
    expect(formatLine(at(1, 2), 'prover', 'tests failed:\n  - a\r\n  - b\n')).toBe(
      '01:02  prover      tests failed: / - a / - b',
    );
  });

  it('drops blank lines and accepts old Mac line breaks', () => {
    expect(formatLine(at(1, 2), 'writer', 'first\n\n   \t \nsecond\rthird')).toBe('01:02  writer      first / second / third');
  });

  it('handles a long run of spaces in linear time', () => {
    const message = `${' '.repeat(200_000)}x${' '.repeat(200_000)}y`;
    const started = performance.now();
    expect(formatLine(at(1, 2), 'writer', message)).toBe(`01:02  writer      x${' '.repeat(200_000)}y`);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('NightLog', () => {
  it('creates the folder and writes nothing until asked', () => {
    const dir = freshDir();
    const log = new NightLog({ dir });
    expect(existsSync(dir)).toBe(true);
    expect(log.logPath).toBe(join(dir, NIGHT_LOG_FILE));
    expect(log.eventsPath).toBe(join(dir, EVENTS_FILE));
    expect(existsSync(log.logPath)).toBe(false);
    expect(existsSync(log.eventsPath)).toBe(false);
  });

  it('say writes a night.log line and the same line as an event', () => {
    const log = new NightLog({ dir: freshDir(), now: clock(at(0, 31)) });
    const event = log.say('scout', 'picked 5 files', { type: 'scout.ranked', data: { files: 5, ids: ['a', 'b'] } });
    expect(event).toEqual({
      at: at(0, 31).toISOString(),
      role: 'scout',
      type: 'scout.ranked',
      message: 'picked 5 files',
      data: { files: 5, ids: ['a', 'b'] },
    });
    expect(lines(log.logPath)).toEqual(['00:31  scout       picked 5 files']);
    expect(lines(log.eventsPath).map((line) => JSON.parse(line) as unknown)).toEqual([event]);
  });

  it('say uses the log.line type and leaves out absent data', () => {
    const log = new NightLog({ dir: freshDir(), now: clock(at(2, 0)) });
    expect(log.say('night', 'picked up again: file 3 of 5')).toEqual({
      at: at(2, 0).toISOString(),
      role: 'night',
      type: 'log.line',
      message: 'picked up again: file 3 of 5',
    });
  });

  it('say stores the message as it appears in night.log', () => {
    const log = new NightLog({ dir: freshDir(), now: clock(at(2, 0)) });
    expect(log.say('writer', '  two\nlines  ').message).toBe('two / lines');
    expect(lines(log.logPath)).toEqual(['02:00  writer      two / lines']);
  });

  it('record writes an event only', () => {
    const log = new NightLog({ dir: freshDir(), now: clock(at(3, 15)) });
    const event = log.record('watch', 'watch.checked', { prs: 3 });
    expect(event).toEqual({ at: at(3, 15).toISOString(), role: 'watch', type: 'watch.checked', data: { prs: 3 } });
    expect(existsSync(log.logPath)).toBe(false);
    expect(readEvents(log.eventsPath)).toEqual([event]);
    expect(log.record('shift', 'shift.heartbeat')).not.toHaveProperty('data');
  });

  it('appends in order, with each entry at its own time', () => {
    const log = new NightLog({ dir: freshDir(), now: clock(at(0, 20), at(0, 21), at(0, 40)) });
    log.say('shift', 'the night ends at 06:55');
    log.record('night', 'night.started', { threadId: 'night-1' });
    log.say('breaker', '3 of 4 mutants caught');
    expect(lines(log.logPath)).toEqual(['00:20  shift       the night ends at 06:55', '00:40  breaker     3 of 4 mutants caught']);
    expect(readEvents(log.eventsPath).map((event) => `${event.at} ${event.type}`)).toEqual([
      `${at(0, 20).toISOString()} log.line`,
      `${at(0, 21).toISOString()} night.started`,
      `${at(0, 40).toISOString()} log.line`,
    ]);
  });

  it('opened again after a restart, it appends to the same files', () => {
    const dir = freshDir();
    new NightLog({ dir, now: clock(at(1, 0)) }).say('night', 'started');
    const again = new NightLog({ dir, now: clock(at(1, 5)) });
    again.say('night', 'finished steps redone: 0');
    expect(lines(again.logPath)).toEqual(['01:00  night       started', '01:05  night       finished steps redone: 0']);
    expect(readEvents(again.eventsPath)).toHaveLength(2);
  });

  it('uses the system clock by default', () => {
    const log = new NightLog({ dir: freshDir() });
    const before = Date.now();
    const event = log.record('night', 'night.started');
    expect(Date.parse(event.at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(event.at)).toBeLessThanOrEqual(Date.now());
  });

  it('refuses a blank line', () => {
    const log = new NightLog({ dir: freshDir() });
    expect(() => log.say('night', ' \n ')).toThrow('a night.log line needs a message');
    expect(existsSync(log.eventsPath)).toBe(false);
  });

  it('refuses an event type that is not a lower-case dotted name', () => {
    const log = new NightLog({ dir: freshDir() });
    for (const type of ['', 'File.Started', 'file started', 'file.', '.file', '1file']) {
      expect(() => log.record('night', type)).toThrow(`event type must be a lower-case dotted name like "file.started", got "${type}"`);
    }
    expect(() => log.say('night', 'hello', { type: 'Bad' })).toThrow(TypeError);
    expect(existsSync(log.eventsPath)).toBe(false);
    expect(existsSync(log.logPath)).toBe(false);
  });
});

describe('readEvents', () => {
  it('has no events for a missing file', () => {
    expect(readEvents(join(root, 'missing', EVENTS_FILE))).toEqual([]);
  });

  it('skips blank lines', () => {
    const path = join(root, 'blank.jsonl');
    writeFileSync(path, '\n{"at":"2026-12-18T00:00:00.000Z","role":"night","type":"night.started"}\n\n');
    expect(readEvents(path)).toEqual([{ at: '2026-12-18T00:00:00.000Z', role: 'night', type: 'night.started' }]);
  });

  it('skips a last line cut off by a crash', () => {
    const path = join(root, 'torn.jsonl');
    writeFileSync(path, '{"at":"2026-12-18T00:00:00.000Z","role":"night","type":"night.started"}\n{"at":"2026-12-18T00:0');
    expect(readEvents(path)).toHaveLength(1);
  });

  it('throws on a broken line before the last one', () => {
    const path = join(root, 'broken.jsonl');
    writeFileSync(path, '{"at":\n{"at":"2026-12-18T00:00:00.000Z","role":"night","type":"night.started"}\n');
    expect(() => readEvents(path)).toThrow(`${path}:1: not valid JSON`);
  });

  it('throws on JSON that is not an event', () => {
    const path = join(root, 'other.jsonl');
    for (const line of ['[1,2]', 'null', '{"at":"x","type":"night.started"}', '{"at":"x","role":"intruder","type":"t"}']) {
      writeFileSync(path, `{"at":"x","role":"night","type":"t"}\n${line}\n`);
      expect(() => readEvents(path)).toThrow(`${path}:2: not a night event`);
    }
  });
});
