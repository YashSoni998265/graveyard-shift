// The morning report's dates and time zone in plain words: "Sat 19 Dec 2026, 07:03–13:05 IST". Local time, as night.log
// writes it; the zone's short name comes from Intl, so the same report reads the same on any machine in that zone.
import { hhmm } from '../workflow/clock.ts';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/** Locales tried in turn for a zone's short name: en-US knows EST or PST, en-IN knows IST, en-GB knows BST. */
const ZONE_LOCALES = ['en-US', 'en-IN', 'en-GB'] as const;
const OFFSET_NAME = /^(GMT|UTC)[+-]/;

/** `Sat 19 Dec 2026`, in local time. */
export function dayText(date: Date): string {
  return `${DAYS[date.getDay()] ?? ''} ${String(date.getDate())} ${MONTHS[date.getMonth()] ?? ''} ${String(date.getFullYear())}`;
}

function shortName(date: Date, locale: string, timeZone: string | undefined): string | undefined {
  const parts = new Intl.DateTimeFormat(locale, { timeZoneName: 'short', ...(timeZone === undefined ? {} : { timeZone }) }).formatToParts(date);
  return parts.find((part) => part.type === 'timeZoneName')?.value;
}

/** The zone's short name at `date` (`IST`, `UTC`, `CET`), or its offset (`GMT+5:30`) when no locale names it. */
export function zoneName(date: Date, timeZone?: string): string {
  let fallback: string | undefined;
  for (const locale of ZONE_LOCALES) {
    const name = shortName(date, locale, timeZone);
    if (name === undefined) continue;
    if (!OFFSET_NAME.test(name)) return name;
    fallback ??= name;
  }
  return fallback ?? 'local time';
}

/** `Sat 19 Dec 2026, 07:03–13:05 IST`, or `Sat 19 Dec 2026, 23:00 – Sun 20 Dec 2026, 06:10 IST` across midnight. */
export function spanText(start: Date, end: Date, zone: string): string {
  const sameDay = dayText(start) === dayText(end);
  return sameDay ? `${dayText(start)}, ${hhmm(start)}\u2013${hhmm(end)} ${zone}` : `${dayText(start)}, ${hhmm(start)} \u2013 ${dayText(end)}, ${hhmm(end)} ${zone}`;
}
