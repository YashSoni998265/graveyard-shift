import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  budgetLeftUsd,
  checkBudget,
  checkStage,
  checkTime,
  describeNightEnd,
  hhmm,
  isNightOver,
  nextStopAt,
  nightWindow,
  parseStopAt,
  timeLeftMs,
} from '../../src/workflow/clock.ts';

// Dates are built from local fields, so the tests hold in any time zone (except the one that sets TZ itself).
const local = (day: number, hours: number, minutes = 0): Date => new Date(2026, 11, day, hours, minutes);
const MINUTE = 60_000;
const settings = { stop_at: '06:55', min_hours: 6 };

describe('hhmm', () => {
  it('prints the local time with two digits each', () => {
    expect(hhmm(local(18, 0, 5))).toBe('00:05');
    expect(hhmm(local(17, 23, 59))).toBe('23:59');
  });

  it('rejects an invalid date', () => {
    expect(() => hhmm(new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe('parseStopAt', () => {
  it('splits a 24-hour time', () => {
    expect(parseStopAt('06:55')).toEqual({ hours: 6, minutes: 55 });
    expect(parseStopAt('00:00')).toEqual({ hours: 0, minutes: 0 });
    expect(parseStopAt('23:59')).toEqual({ hours: 23, minutes: 59 });
  });

  it('rejects anything else', () => {
    for (const stopAt of ['24:00', '6:55', '06:60', '0655', '']) {
      expect(() => parseStopAt(stopAt)).toThrow(`stop_at must be a 24-hour time like "06:55", got "${stopAt}"`);
    }
  });
});

describe('nextStopAt', () => {
  it('is the next morning for a start in the evening', () => {
    expect(nextStopAt(local(17, 23, 30), '06:55')).toEqual(local(18, 6, 55));
  });

  it('is the same day for a start after midnight', () => {
    expect(nextStopAt(local(18, 0, 20), '06:55')).toEqual(local(18, 6, 55));
  });

  it('is a day later for a start at or after stop_at', () => {
    expect(nextStopAt(local(18, 6, 55), '06:55')).toEqual(local(19, 6, 55));
    expect(nextStopAt(local(18, 7, 30), '06:55')).toEqual(local(19, 6, 55));
  });

  it('ignores the seconds of the start', () => {
    expect(nextStopAt(new Date(2026, 11, 18, 6, 54, 59, 999), '06:55')).toEqual(local(18, 6, 55));
  });

  it('rejects an invalid start', () => {
    expect(() => nextStopAt(new Date('not a date'), '06:55')).toThrow('start must be a valid date');
  });
});

describe('nightWindow', () => {
  it('ends at stop_at when that is later than start + min_hours', () => {
    const window = nightWindow(local(17, 23, 30), settings);
    expect(window).toEqual({
      start: local(17, 23, 30),
      stopAt: local(18, 6, 55),
      minEnd: local(18, 5, 30),
      end: local(18, 6, 55),
    });
  });

  it('ends at start + min_hours when that is later than stop_at', () => {
    const window = nightWindow(local(18, 1, 30), settings);
    expect(window.stopAt).toEqual(local(18, 6, 55));
    expect(window.end).toEqual(local(18, 7, 30));
  });

  it('ends at stop_at when both are the same', () => {
    expect(nightWindow(local(18, 0, 55), settings).end).toEqual(local(18, 6, 55));
  });

  it('counts min_hours in elapsed time, fractions included', () => {
    const window = nightWindow(local(18, 2, 0), { stop_at: '06:55', min_hours: 6.5 });
    expect(window.end).toEqual(local(18, 8, 30));
  });

  it('runs to the next stop_at for a daytime start', () => {
    expect(nightWindow(local(18, 14, 0), settings).end).toEqual(local(19, 6, 55));
  });

  it('rejects a min_hours that is not a positive number', () => {
    for (const min_hours of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => nightWindow(local(18, 0, 0), { stop_at: '06:55', min_hours })).toThrow(
        `min_hours must be a positive finite number, got ${String(min_hours)}`,
      );
    }
  });

  it('rejects an invalid start', () => {
    expect(() => nightWindow(new Date(Number.NaN), settings)).toThrow(RangeError);
  });
});

describe('describeNightEnd', () => {
  it('names stop_at when it decides the end', () => {
    expect(describeNightEnd(nightWindow(local(18, 0, 20), settings))).toBe(
      'the night ends at 06:55 (stop_at 06:55; start 00:20 + 6 h = 06:20)',
    );
  });

  it('names min_hours when it decides the end', () => {
    expect(describeNightEnd(nightWindow(local(18, 1, 30), { stop_at: '06:55', min_hours: 6.5 }))).toBe(
      'the night ends at 08:00 (start 01:30 + 6.5 h = 08:00, later than stop_at 06:55)',
    );
  });
});

describe('timeLeftMs and isNightOver', () => {
  const window = nightWindow(local(18, 0, 20), settings);

  it('counts down to the end', () => {
    expect(timeLeftMs(window, local(18, 6, 0))).toBe(55 * MINUTE);
    expect(isNightOver(window, local(18, 6, 0))).toBe(false);
  });

  it('is over from the end on', () => {
    expect(timeLeftMs(window, local(18, 6, 55))).toBe(0);
    expect(isNightOver(window, local(18, 6, 55))).toBe(true);
    expect(timeLeftMs(window, local(18, 9, 0))).toBe(0);
  });

  it('rejects an invalid now', () => {
    expect(() => timeLeftMs(window, new Date(Number.NaN))).toThrow('now must be a valid date');
  });
});

describe('checkTime', () => {
  const window = nightWindow(local(18, 0, 20), settings);

  it('lets a stage start while there is time', () => {
    expect(checkTime(window, local(18, 3, 0))).toEqual({ ok: true });
    expect(checkTime(window, local(18, 6, 0), 55 * MINUTE)).toEqual({ ok: true });
  });

  it('stops everything once the night is over', () => {
    expect(checkTime(window, local(18, 6, 55))).toEqual({
      ok: false,
      reason: 'time_up',
      message: 'time is up: the night ended at 06:55',
    });
  });

  it('refuses a stage that would run past the end', () => {
    expect(checkTime(window, local(18, 6, 45), 16 * MINUTE)).toEqual({
      ok: false,
      reason: 'not_enough_time',
      message: 'not enough time: this needs 16 min and the night ends at 06:55 (10 min left)',
    });
  });

  it('rounds the time needed up and the time left down', () => {
    const now = new Date(local(18, 6, 50).getTime() + 30_000);
    const check = checkTime(window, now, 5 * MINUTE + 1);
    expect(check).toMatchObject({ message: 'not enough time: this needs 6 min and the night ends at 06:55 (4 min left)' });
  });

  it('rejects a negative time needed', () => {
    expect(() => checkTime(window, local(18, 3, 0), -1)).toThrow(RangeError);
  });
});

describe('budgetLeftUsd and checkBudget', () => {
  it('counts what is left, never below zero', () => {
    expect(budgetLeftUsd(15, 4.5)).toBe(10.5);
    expect(budgetLeftUsd(15, 16)).toBe(0);
  });

  it('lets a stage start while it fits the budget', () => {
    expect(checkBudget(15, 0)).toEqual({ ok: true });
    expect(checkBudget(15, 14, 1)).toEqual({ ok: true });
  });

  it('stops everything once the budget is spent', () => {
    expect(checkBudget(15, 15.02)).toEqual({
      ok: false,
      reason: 'budget_spent',
      message: 'budget spent: $15.02 of $15.00',
    });
    expect(checkBudget(15, 15)).toMatchObject({ reason: 'budget_spent' });
  });

  it('refuses a stage that would go over', () => {
    expect(checkBudget(15, 14.5, 0.8)).toEqual({
      ok: false,
      reason: 'not_enough_budget',
      message: 'not enough budget: this needs about $0.80 and $0.50 of $15.00 is left',
    });
  });

  it('rejects amounts that make no sense', () => {
    expect(() => budgetLeftUsd(0, 0)).toThrow('budget_usd must be a positive finite number, got 0');
    expect(() => budgetLeftUsd(15, -1)).toThrow('the amount spent must be a non-negative finite number, got -1');
    expect(() => budgetLeftUsd(15, Number.NaN)).toThrow(RangeError);
    expect(() => checkBudget(15, 0, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('checkStage', () => {
  const window = nightWindow(local(18, 0, 20), settings);

  it('passes when there is time and money', () => {
    expect(checkStage({ window, budgetUsd: 15, now: local(18, 2, 0), spentUsd: 3, need: { ms: MINUTE, usd: 1 } })).toEqual({
      ok: true,
    });
    expect(checkStage({ window, budgetUsd: 15, now: local(18, 2, 0), spentUsd: 3 })).toEqual({ ok: true });
  });

  it('reports the clock before the budget', () => {
    expect(checkStage({ window, budgetUsd: 15, now: local(18, 7, 0), spentUsd: 20 })).toMatchObject({ reason: 'time_up' });
  });

  it('reports the budget when the time is fine', () => {
    expect(checkStage({ window, budgetUsd: 15, now: local(18, 2, 0), spentUsd: 14, need: { usd: 2 } })).toMatchObject({
      reason: 'not_enough_budget',
    });
  });
});

describe('across a daylight-saving change', () => {
  let savedTz: string | undefined;

  beforeAll(() => {
    savedTz = process.env.TZ;
    process.env.TZ = 'Europe/London';
  });

  afterAll(() => {
    if (savedTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = savedTz;
    }
  });

  it('keeps stop_at on the wall clock and min_hours in elapsed hours', () => {
    // Clocks in London go forward from 01:00 GMT to 02:00 BST on 29 March 2026.
    const start = new Date('2026-03-28T23:00:00Z'); // 23:00 GMT
    const window = nightWindow(start, settings);
    expect(hhmm(window.stopAt)).toBe('06:55');
    expect(window.stopAt.toISOString()).toBe('2026-03-29T05:55:00.000Z');
    expect(window.minEnd.toISOString()).toBe('2026-03-29T05:00:00.000Z'); // 06:00 BST
    expect(window.end).toBe(window.stopAt);
  });
});
