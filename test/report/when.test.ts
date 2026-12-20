// The report's dates and time zone in plain words: "Sat 19 Dec 2026, 07:03–13:05 IST".
import { describe, expect, it } from 'vitest';
import { dayText, spanText, zoneName } from '../../src/report/when.ts';

describe('the report says when', () => {
  it('writes the day as Sat 19 Dec 2026, in local time', () => {
    expect(dayText(new Date(2026, 11, 19, 7, 3))).toBe('Sat 19 Dec 2026');
    expect(dayText(new Date(2026, 0, 1, 0, 0))).toBe('Thu 1 Jan 2026');
  });

  it("names the time zone the way people say it: IST in India, UTC on a server, else the zone's offset", () => {
    const winter = new Date(Date.UTC(2026, 11, 19, 1, 33));
    expect(zoneName(winter, 'Asia/Kolkata')).toBe('IST');
    expect(zoneName(winter, 'UTC')).toBe('UTC');
    expect(zoneName(winter, 'America/New_York')).toBe('EST');
    expect(zoneName(winter, 'Asia/Kathmandu')).toMatch(/^GMT\+5:45$/);
  });

  it('gives a span on one day once, and both days across midnight', () => {
    expect(spanText(new Date(2026, 11, 19, 7, 3), new Date(2026, 11, 19, 13, 5), 'IST')).toBe('Sat 19 Dec 2026, 07:03\u201313:05 IST');
    expect(spanText(new Date(2026, 11, 19, 23, 0), new Date(2026, 11, 20, 6, 10), 'IST')).toBe('Sat 19 Dec 2026, 23:00 \u2013 Sun 20 Dec 2026, 06:10 IST');
  });
});
