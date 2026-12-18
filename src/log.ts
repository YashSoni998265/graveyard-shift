// The only writer of a night's records: runs/<date>/night.log, plain "HH:MM  role  message" lines for people,
// and runs/<date>/events.jsonl, one JSON event per line for machines (the report's facts, the Night Board).
// Every module reports through it. Each write is one synchronous append, so a crash loses at most the line
// being written, and the supervisor and the night can append to the same files.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hhmm } from './workflow/clock.ts';

/** Who a line or event is from: the crew's roles, plus the supervisor, the workflow and watch mode. */
export const ROLES = ['shift', 'night', 'scout', 'breaker', 'writer', 'prover', 'gatekeeper', 'reporter', 'watch'] as const;
export type Role = (typeof ROLES)[number];

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type JsonObject = Readonly<Record<string, JsonValue>>;

/** One line of events.jsonl. */
export interface NightEvent {
  /** When it happened, ISO-8601 in UTC. */
  readonly at: string;
  readonly role: Role;
  /** What happened, as a lower-case dotted name such as `file.started`. Lines written with `say` default to `log.line`. */
  readonly type: string;
  /** The night.log text, for events that have a line there. */
  readonly message?: string;
  readonly data?: JsonObject;
}

export const NIGHT_LOG_FILE = 'night.log';
export const EVENTS_FILE = 'events.jsonl';
export const LINE_EVENT_TYPE = 'log.line';

const ROLE_WIDTH = Math.max(...ROLES.map((role) => role.length));
const EVENT_TYPE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
const LINE_BREAK = /\r\n?|\n/;

/** The local date a night started, `YYYY-MM-DD`: the `<date>` of `runs/<date>`. */
export function nightDate(start: Date): string {
  if (Number.isNaN(start.getTime())) {
    throw new RangeError('the start of the night must be a valid date');
  }
  const month = String(start.getMonth() + 1).padStart(2, '0');
  const day = String(start.getDate()).padStart(2, '0');
  return `${String(start.getFullYear())}-${month}-${day}`;
}

/** `<runsRoot>/<date>` for a night that started at `start`. Practice nights use `runs/practice` instead. */
export function nightRunDir(runsRoot: string, start: Date): string {
  return join(runsRoot, nightDate(start));
}

/** A message as one night.log line: its non-blank lines, each trimmed, joined with " / ". */
function oneLine(message: string): string {
  return message
    .split(LINE_BREAK)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' / ');
}

/** The night.log line for a message: `HH:MM  role  message`, with the role padded so messages line up. */
export function formatLine(at: Date, role: Role, message: string): string {
  return `${hhmm(at)}  ${role.padEnd(ROLE_WIDTH)}  ${oneLine(message)}`;
}

export interface NightLogOptions {
  /** This night's folder: `nightRunDir('runs', start)` or `runs/practice`. Created when missing. */
  readonly dir: string;
  /** The clock. Tests pass a fixed one. */
  readonly now?: () => Date;
  /** Also gets each night.log line, for a person watching (the CLI prints them). */
  readonly echo?: (line: string) => void;
}

export interface SayDetails {
  /** The event type; `log.line` when absent. */
  readonly type?: string;
  readonly data?: JsonObject;
}

/** Appends to one night's night.log and events.jsonl. Opening it again (after a restart) appends to the same files. */
export class NightLog {
  readonly dir: string;
  readonly logPath: string;
  readonly eventsPath: string;
  private readonly now: () => Date;
  private readonly echo: ((line: string) => void) | undefined;
  /** When this process last wrote a night.log line; the heartbeat reads it. */
  lastLineAt: Date | undefined;

  constructor(options: NightLogOptions) {
    this.dir = options.dir;
    this.logPath = join(options.dir, NIGHT_LOG_FILE);
    this.eventsPath = join(options.dir, EVENTS_FILE);
    this.now = options.now ?? (() => new Date());
    this.echo = options.echo;
    mkdirSync(options.dir, { recursive: true });
  }

  /** Writes a line to night.log and the same line, with any data, as an event in events.jsonl. */
  say(role: Role, message: string, details: SayDetails = {}): NightEvent {
    const text = oneLine(message);
    if (text === '') {
      throw new TypeError('a night.log line needs a message');
    }
    const at = this.now();
    const event = this.append(at, role, details.type ?? LINE_EVENT_TYPE, text, details.data);
    const line = formatLine(at, role, text);
    appendFileSync(this.logPath, `${line}\n`);
    this.lastLineAt = at;
    this.echo?.(line);
    return event;
  }

  /** Writes an event to events.jsonl only, for machines (heartbeats, counters, step results). */
  record(role: Role, type: string, data?: JsonObject): NightEvent {
    return this.append(this.now(), role, type, undefined, data);
  }

  private append(at: Date, role: Role, type: string, message: string | undefined, data: JsonObject | undefined): NightEvent {
    if (!EVENT_TYPE.test(type)) {
      throw new TypeError(`event type must be a lower-case dotted name like "file.started", got "${type}"`);
    }
    const event: NightEvent = {
      at: at.toISOString(),
      role,
      type,
      ...(message === undefined ? {} : { message }),
      ...(data === undefined ? {} : { data }),
    };
    appendFileSync(this.eventsPath, `${JSON.stringify(event)}\n`);
    return event;
  }
}

function isNightEvent(value: unknown): value is NightEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  return (
    typeof event.at === 'string' &&
    typeof event.type === 'string' &&
    typeof event.role === 'string' &&
    (ROLES as readonly string[]).includes(event.role)
  );
}

/**
 * Reads an events.jsonl file; a missing file has no events. A last line cut off by a crash is skipped;
 * any other line that is not an event throws, naming its line number.
 */
export function readEvents(eventsPath: string): NightEvent[] {
  if (!existsSync(eventsPath)) return [];
  const lines = readFileSync(eventsPath, 'utf8').split('\n');
  const lastIndex = lines.findLastIndex((line) => line.trim() !== '');
  const events: NightEvent[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      if (index === lastIndex) break;
      throw new SyntaxError(`${eventsPath}:${String(index + 1)}: not valid JSON`);
    }
    if (!isNightEvent(parsed)) {
      throw new TypeError(`${eventsPath}:${String(index + 1)}: not a night event`);
    }
    events.push(parsed);
  }
  return events;
}
