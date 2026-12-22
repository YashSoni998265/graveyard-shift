// The report's dates and time zone in plain words: "Sat 19 Dec 2026, 07:03–13:05 IST", always in the run's own zone,
// never the machine's: every instant here is written in UTC, so the tests read the same under any TZ.
import { describe, expect, it } from 'vitest';
import { dateIn, dayText, hhmmIn, hourIn, hourStartIn, offsetMinutes, spanText, zoneForOffset, zoneName } from '../../src/report/when.ts';

/** An instant, from its UTC clock. */
function utc(day: number, hours: number, minutes: number, month = 11): Date {
  return new Date(Date.UTC(2026, month, day, hours, minutes));
}

describe('the report says when', () => {
  it('writes the day as Sat 19 Dec 2026, in the run\u2019s zone', () => {
    // 19:00 UTC on Fri 18 Dec is already Sat 19 Dec in India.
    expect(dayText(utc(18, 19, 0), 'Asia/Kolkata')).toBe('Sat 19 Dec 2026');
    expect(dayText(utc(18, 19, 0), 'UTC')).toBe('Fri 18 Dec 2026');
    expect(dayText(utc(1, 0, 0, 0), '+05:30')).toBe('Thu 1 Jan 2026');
    expect(dateIn(utc(21, 18, 42), 'Asia/Kolkata')).toBe('2026-12-22');
  });

  it("names the time zone the way people say it: IST in India, UTC on a server, else the zone's offset", () => {
    const winter = utc(19, 1, 33);
    expect(zoneName(winter, 'Asia/Kolkata')).toBe('IST');
    expect(zoneName(winter, 'UTC')).toBe('UTC');
    expect(zoneName(winter, 'America/New_York')).toBe('EST');
    expect(zoneName(winter, 'Asia/Kathmandu')).toMatch(/^GMT\+5:45$/);
    expect(zoneName(winter, '+05:45')).toBe('UTC+05:45');
  });

  it('says a time in the zone it is given, whatever zone the machine is in', () => {
    // Run 3's first record: 18:42 UTC was 00:12 in India.
    expect(hhmmIn(utc(21, 18, 42), 'Asia/Kolkata')).toBe('00:12');
    expect(hhmmIn(utc(21, 18, 42), 'UTC')).toBe('18:42');
    expect(hhmmIn(utc(21, 18, 42), '+05:30')).toBe('00:12');
    expect(hhmmIn(utc(21, 18, 42), '-08:00')).toBe('10:42');
    expect(hourIn(utc(22, 1, 21), 'Asia/Kolkata')).toBe(6);
    expect(offsetMinutes(utc(22, 0, 0).getTime(), 'Asia/Kolkata')).toBe(330);
    expect(offsetMinutes(utc(22, 0, 0).getTime(), 'America/New_York')).toBe(-300);
    expect(offsetMinutes(Date.UTC(2026, 6, 1), 'America/New_York')).toBe(-240);
  });

  it("starts each hour on the zone's own clock: on the half hour in India", () => {
    const at = utc(21, 18, 42).getTime() + 45_123;
    expect(new Date(hourStartIn(at, 'Asia/Kolkata')).toISOString()).toBe('2026-12-21T18:30:00.000Z');
    expect(new Date(hourStartIn(at, 'UTC')).toISOString()).toBe('2026-12-21T18:00:00.000Z');
  });

  it('names an offset from the records by the zone that has it, else keeps the offset', () => {
    const at = utc(22, 0, 0).getTime();
    expect(zoneForOffset(330, at)).toBe('Asia/Kolkata');
    expect(zoneForOffset(0, at)).toBe('UTC');
    expect(zoneForOffset(-300, at)).toBe('America/New_York');
    expect(zoneForOffset(345, at)).toBe('+05:45');
  });

  it('gives a span on one day once, and both days across midnight', () => {
    expect(spanText(utc(19, 1, 33), utc(19, 7, 35), 'Asia/Kolkata')).toBe('Sat 19 Dec 2026, 07:03\u201313:05 IST');
    expect(spanText(utc(19, 17, 30), utc(20, 0, 40), 'Asia/Kolkata')).toBe('Sat 19 Dec 2026, 23:00 \u2013 Sun 20 Dec 2026, 06:10 IST');
    expect(spanText(utc(19, 17, 30), utc(20, 0, 40), 'UTC', 'UTC')).toBe('Sat 19 Dec 2026, 17:30 \u2013 Sun 20 Dec 2026, 00:40 UTC');
  });
});
