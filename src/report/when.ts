// The morning report's dates and time zone in plain words: "Sat 19 Dec 2026, 07:03–13:05 IST". Every time is said in
// the run's own zone, never the machine's: a report rebuilt on a server in UTC reads the same as one written on the
// laptop that ran the night. The run's zone is an IANA name (`Asia/Kolkata`, recorded by the night since P16) or a
// fixed offset (`+05:30`) worked out from the records of a run that did not record it (`runZoneOf` in facts.ts).

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/** Locales tried in turn for a zone's short name: en-US knows EST or PST, en-IN knows IST, en-GB knows BST. */
const ZONE_LOCALES = ['en-US', 'en-IN', 'en-GB'] as const;
const OFFSET_NAME = /^(GMT|UTC)[+-]/;
const FIXED_OFFSET = /^([+-])(\d{2}):(\d{2})$/;
const MINUTE_MS = 60_000;

/**
 * Zones a fixed offset is named by when the records give only the offset, tried in turn: the first with that offset at
 * that moment names it (`+05:30` is IST). An offset none of them has stays a fixed offset.
 */
const KNOWN_ZONES = [
  'UTC',
  'Asia/Kolkata',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
] as const;

/** The zone the machine running this code is in: only for recording it, never for saying a run's times. */
export function machineZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** A zone this code can say times in: an IANA name Intl knows, or a fixed offset like `+05:30`. */
export function isZone(zone: string): boolean {
  if (FIXED_OFFSET.test(zone)) return true;
  try {
    formatterFor(zone);
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** Minutes the zone is ahead of UTC at `at` (330 for IST). */
export function offsetMinutes(at: number, zone: string): number {
  const fixed = FIXED_OFFSET.exec(zone);
  if (fixed !== null) return (fixed[1] === '-' ? -1 : 1) * (Number(fixed[2]) * 60 + Number(fixed[3]));
  const parts = new Map(
    formatterFor(zone)
      .formatToParts(new Date(at))
      .map((part) => [part.type, Number(part.value)]),
  );
  const field = (name: string, fallback: number): number => parts.get(name as Intl.DateTimeFormatPartTypes) ?? fallback;
  const clock = Date.UTC(field('year', 1970), field('month', 1) - 1, field('day', 1), field('hour', 0), field('minute', 0), field('second', 0));
  return Math.round((clock - (at - (((at % 1000) + 1000) % 1000))) / MINUTE_MS);
}

/** `+05:30` for 330 minutes. */
export function offsetText(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const size = Math.abs(minutes);
  return `${sign}${String(Math.floor(size / 60)).padStart(2, '0')}:${String(size % 60).padStart(2, '0')}`;
}

/** The zone for an offset the records give: a known zone with that offset at `at`, else the fixed offset itself. */
export function zoneForOffset(minutes: number, at: number): string {
  return KNOWN_ZONES.find((zone) => offsetMinutes(at, zone) === minutes) ?? offsetText(minutes);
}

/** The wall clock in `zone` at `date`: a Date whose UTC fields are that clock's fields. */
function wall(date: Date, zone: string): Date {
  if (Number.isNaN(date.getTime())) throw new RangeError('the time must be a valid date');
  return new Date(date.getTime() + offsetMinutes(date.getTime(), zone) * MINUTE_MS);
}

/** `HH:MM` in `zone`. */
export function hhmmIn(date: Date, zone: string): string {
  const clock = wall(date, zone);
  return `${String(clock.getUTCHours()).padStart(2, '0')}:${String(clock.getUTCMinutes()).padStart(2, '0')}`;
}

/** The hour of the day in `zone` (0 to 23). */
export function hourIn(date: Date, zone: string): number {
  return wall(date, zone).getUTCHours();
}

/** `2026-12-22` in `zone`. */
export function dateIn(date: Date, zone: string): string {
  return wall(date, zone).toISOString().slice(0, 10);
}

/** The start of the clock hour `at` is in, in `zone` (a zone half an hour off UTC starts its hours on the half hour). */
export function hourStartIn(at: number, zone: string): number {
  const clock = wall(new Date(at), zone);
  return at - clock.getUTCMinutes() * MINUTE_MS - (((at % MINUTE_MS) + MINUTE_MS) % MINUTE_MS);
}

/** `Sat 19 Dec 2026`, in `zone`. */
export function dayText(date: Date, zone: string): string {
  const clock = wall(date, zone);
  return `${DAYS[clock.getUTCDay()] ?? ''} ${String(clock.getUTCDate())} ${MONTHS[clock.getUTCMonth()] ?? ''} ${String(clock.getUTCFullYear())}`;
}

function shortName(date: Date, locale: string, timeZone: string): string | undefined {
  const parts = new Intl.DateTimeFormat(locale, { timeZoneName: 'short', timeZone }).formatToParts(date);
  return parts.find((part) => part.type === 'timeZoneName')?.value;
}

/** The zone's short name at `date` (`IST`, `UTC`, `CET`), or its offset (`GMT+5:30`) when no locale names it. */
export function zoneName(date: Date, timeZone: string): string {
  if (FIXED_OFFSET.test(timeZone)) return `UTC${timeZone}`;
  let fallback: string | undefined;
  for (const locale of ZONE_LOCALES) {
    const name = shortName(date, locale, timeZone);
    if (name === undefined) continue;
    if (!OFFSET_NAME.test(name)) return name;
    fallback ??= name;
  }
  return fallback ?? timeZone;
}

/** `Sat 19 Dec 2026, 07:03–13:05 IST`, or `Sat 19 Dec 2026, 23:00 – Sun 20 Dec 2026, 06:10 IST` across midnight. */
export function spanText(start: Date, end: Date, zone: string, name: string = zoneName(start, zone)): string {
  const from = dayText(start, zone);
  const to = dayText(end, zone);
  return from === to
    ? `${from}, ${hhmmIn(start, zone)}\u2013${hhmmIn(end, zone)} ${name}`
    : `${from}, ${hhmmIn(start, zone)} \u2013 ${to}, ${hhmmIn(end, zone)} ${name}`;
}
