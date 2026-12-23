// How long a night ran, worked out from its own records (events.jsonl), for night.log's last lines and the report:
//   "ran 7 h 10 min unattended (23:00 to 06:10); active 6 h 52 min; longest quiet gap 14 min".
// - ran: from the night's first start to now;
// - active: the time between one record and the next, except the waits the crew marked as idle (`night.idle`: no work
//   left, or paused) and the time before a restart picked the night up again (the process was down);
// - longest quiet gap: the longest time between two night.log lines.
import type { NightEvent } from '../log.ts';
import { durationText, durationUpText, hhmm } from '../workflow/clock.ts';

/**
 * Records written when a new process picks the night up: the gap before them is downtime. Taking over a dead process's
 * lock comes first, so the gap is before that line.
 */
const RESTART_TYPES = new Set(['lock.taken_over', 'night.picked_up', 'night.restarted']);

export interface NightTimes {
  readonly start: Date;
  readonly end: Date;
  readonly ranMs: number;
  readonly activeMs: number;
  readonly idleMs: number;
  readonly downMs: number;
  readonly longestGapMs: number;
  /** When the longest quiet gap began. */
  readonly longestGapFrom?: Date;
}

/** The times of the night that started at `start`, up to `end`. */
export function nightTimes(events: readonly NightEvent[], start: Date, end: Date): NightTimes {
  const inNight = events
    .map((event) => ({ event, at: Date.parse(event.at) }))
    .filter(({ at }) => at >= start.getTime() && at <= end.getTime())
    .sort((a, b) => a.at - b.at);
  let idleMs = 0;
  let downMs = 0;
  let previous = start.getTime();
  let previousIdle = false;
  for (const { event, at } of [...inNight, { event: undefined, at: end.getTime() }]) {
    const gap = at - previous;
    if (event !== undefined && RESTART_TYPES.has(event.type)) downMs += gap;
    else if (previousIdle) idleMs += gap;
    previous = at;
    previousIdle = event?.type === 'night.idle';
  }
  let longestGapMs = 0;
  let longestGapFrom: Date | undefined;
  let lastLine = start.getTime();
  for (const { event, at } of [...inNight.filter(({ event }) => event.message !== undefined), { event: undefined, at: end.getTime() }]) {
    if (at - lastLine > longestGapMs) {
      longestGapMs = at - lastLine;
      longestGapFrom = new Date(lastLine);
    }
    if (event !== undefined) lastLine = at;
  }
  const ranMs = Math.max(0, end.getTime() - start.getTime());
  return {
    start,
    end,
    ranMs,
    activeMs: Math.max(0, ranMs - idleMs - downMs),
    idleMs,
    downMs,
    longestGapMs,
    ...(longestGapFrom === undefined ? {} : { longestGapFrom }),
  };
}

/** `ran 7 h 10 min unattended (23:00 to 06:10); active 6 h 52 min; longest quiet gap 14 min (from 02:13)`. */
export function describeNightTimes(times: NightTimes): string {
  const down = times.downMs >= 60_000 ? `; down ${durationText(times.downMs)} between a crash and the restart` : '';
  const from = times.longestGapFrom === undefined || times.longestGapMs < 60_000 ? '' : ` (from ${hhmm(times.longestGapFrom)})`;
  return (
    `ran ${durationText(times.ranMs)} unattended (${hhmm(times.start)} to ${hhmm(times.end)}); active ${durationText(times.activeMs)}; ` +
    `longest quiet gap ${durationUpText(times.longestGapMs)}${from}${down}`
  );
}
