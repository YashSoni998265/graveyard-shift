// The night itself, as the Night Board shows it: worked out from events.jsonl alone, as it stood at one moment, so the
// same code follows a live night (the moment is now) and replays a finished one (any moment of it). The six roles with
// the one at work highlighted, the file being worked on, counters, the log tail, "OFFLINE since …" once the night has
// gone quiet longer than its heartbeat allows, and SonarQube's open issues as watch mode (and the Gatekeeper) read them.
import { homedir } from 'node:os';
import type { NightEvent, Role } from '../log.ts';
import { type GateFact, isReady, readingOf } from '../report/facts.ts';
import { withoutHome } from '../report/morning-report.ts';
import { shortRepo } from '../report/short.ts';
import { WATCH_EVERY_MS } from '../workflow/watch.ts';

/** The crew's six roles, in the order the night meets them. */
export const CREW: readonly { readonly role: Role; readonly name: string; readonly emoji: string; readonly job: string }[] = [
  { role: 'scout', name: 'Scout', emoji: '\ud83d\udd2d', job: 'picks the files' },
  { role: 'breaker', name: 'Breaker', emoji: '\ud83d\udd28', job: 'plants bugs' },
  { role: 'writer', name: 'Writer', emoji: '\u270d\ufe0f', job: 'writes tests and fixes' },
  { role: 'prover', name: 'Prover', emoji: '\ud83e\uddea', job: 'checks the proof' },
  { role: 'gatekeeper', name: 'Gatekeeper', emoji: '\ud83d\udea6', job: 'opens pull requests' },
  { role: 'reporter', name: 'Reporter', emoji: '\ud83d\udce3', job: 'writes the report' },
];

/**
 * Quiet longer than this, and the night is offline. A running step writes a line at least every 5 minutes (the
 * heartbeat) and an idle night checks every 15 (watch mode): 20 minutes without a line means nothing is running.
 */
export const OFFLINE_AFTER_MS = WATCH_EVERY_MS + 5 * 60_000;

/** How many of the night's last lines the board shows. */
export const TAIL_LINES = 14;

/** The events that end a night: its report is written (or failed) and the workflow finished. */
const ENDS = new Set(['night.finished', 'report.written', 'report.failed']);
/** The events that start a night again after an end. */
const STARTS = new Set(['shift.started', 'night.started', 'night.picked_up']);
/** The survey events that end a survey part of a file. */
const SURVEY_ENDS = new Set(['survey.part', 'survey.no_tests', 'survey.failed', 'survey.cut_off', 'survey.error']);
/** `survey #5 of 441: packages/x/fs.ts (owner/actual) lines 1-332 of 569, …` */
const SURVEY_LINE = /^survey #\d+ of \d+: (\S+) \(([\w.-]+\/[\w.-]+)\) lines (\d+-\d+)/;
const OPEN_ISSUES = /\b(\d+) open issues?\b/;
const MAX_MESSAGE = 280;

export type NightStatus = 'live' | 'offline' | 'finished' | 'replay';

export interface RoleState {
  readonly role: Role;
  readonly name: string;
  readonly emoji: string;
  readonly job: string;
  /** How many lines it wrote so far. */
  readonly lines: number;
  /** Its last line so far. */
  readonly last?: { readonly at: string; readonly message: string };
}

export interface CurrentWork {
  readonly kind: 'fix' | 'survey';
  readonly file: string;
  readonly repo?: string;
  /** The survey's line range: `1-332`. */
  readonly lines?: string;
  readonly since: string;
}

export interface Counter {
  readonly label: string;
  readonly value: string;
  readonly note?: string;
}

export interface TailLine {
  readonly at: string;
  readonly role: Role;
  readonly message: string;
}

/** One line of the SonarQube chart: its open issues at each reading. */
export interface IssueSeries {
  readonly name: string;
  readonly points: readonly { readonly at: number; readonly value: number }[];
}

export interface NightState {
  readonly status: NightStatus;
  /** The moment shown (ms). */
  readonly moment: number;
  readonly startedAt: number;
  /** The last line at or before the moment (ms). */
  readonly lastAt: number;
  /** The last line before it went quiet, when offline. */
  readonly offlineSince?: number;
  /** The role at work (or the last one to work, once the night is over or offline). */
  readonly active?: Role;
  readonly roles: readonly RoleState[];
  readonly current?: CurrentWork;
  readonly counters: readonly Counter[];
  readonly tail: readonly TailLine[];
  /** Every quiet stretch longer than OFFLINE_AFTER_MS so far: when the night was offline. */
  readonly quiet: readonly { readonly from: number; readonly to: number }[];
  readonly issues: readonly IssueSeries[];
}

export interface NightStateOptions {
  /** The moment to show (ms); the board's live page passes now. */
  readonly moment: number;
  /** Following a live night (the moment is now), not replaying one. */
  readonly live: boolean;
}

function text(data: NightEvent['data'], key: string): string | undefined {
  const value = data?.[key];
  return typeof value === 'string' ? value : undefined;
}

function amount(data: NightEvent['data'], key: string): number {
  const value = data?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function list(data: NightEvent['data'], key: string): readonly unknown[] {
  const value = data?.[key];
  return Array.isArray(value) ? value : [];
}

/** No local home folder in anything the board shows ("Nothing private"), whoever's machine wrote the line. */
export function withoutPrivate(line: string, home = homedir()): string {
  return withoutHome(line, home).replaceAll(/\/(?:Users|home)\/[\w.-]+/g, '~');
}

function shorten(line: string): string {
  const plain = withoutPrivate(line);
  return plain.length <= MAX_MESSAGE ? plain : `${plain.slice(0, MAX_MESSAGE - 1)}\u2026`;
}

const ms = (event: NightEvent): number => Date.parse(event.at);

/** The night ended at or before the moment: its last end comes after its last start. */
export function hasEnded(events: readonly NightEvent[]): boolean {
  const end = events.findLastIndex((event) => ENDS.has(event.type));
  return end >= 0 && end > events.findLastIndex((event) => STARTS.has(event.type));
}

function statusOf(seen: readonly NightEvent[], options: NightStateOptions, lastAt: number): { status: NightStatus; offlineSince?: number } {
  if (hasEnded(seen)) return { status: 'finished' };
  if (options.moment - lastAt > OFFLINE_AFTER_MS) return { status: 'offline', offlineSince: lastAt };
  return { status: options.live ? 'live' : 'replay' };
}

function rolesOf(seen: readonly NightEvent[]): RoleState[] {
  return CREW.map((member) => {
    const own = seen.filter((event) => event.role === member.role);
    const last = own.findLast((event) => event.message !== undefined);
    return { ...member, lines: own.length, ...(last?.message === undefined ? {} : { last: { at: last.at, message: shorten(last.message) } }) };
  });
}

/** The file a file job works on, or else the survey part that runs, at the moment; none once the report began. */
function currentOf(seen: readonly NightEvent[]): CurrentWork | undefined {
  const repos = new Map<string, string>();
  let fix: { id: string; work: CurrentWork } | undefined;
  let survey: { id: string; work: CurrentWork } | undefined;
  for (const event of seen) {
    const id = text(event.data, 'fileId') ?? '';
    if (event.type === 'scout.file') repos.set(id, shortRepo(text(event.data, 'repo') ?? ''));
    if (event.type === 'file.started') {
      const repo = repos.get(id);
      fix = { id, work: { kind: 'fix', file: text(event.data, 'file') ?? id, since: event.at, ...(repo === undefined || repo === '' ? {} : { repo }) } };
    } else if (event.type === 'file.finished' && fix?.id === id) fix = undefined;
    else if (event.type === 'survey.started') survey = { id, work: surveyWork(event, id) };
    else if (SURVEY_ENDS.has(event.type) && survey?.id === id) survey = undefined;
    else if (event.type.startsWith('report.') || event.type === 'night.until_end' || ENDS.has(event.type)) {
      fix = undefined;
      survey = undefined;
    }
  }
  return (fix ?? survey)?.work;
}

function surveyWork(event: NightEvent, id: string): CurrentWork {
  const match = SURVEY_LINE.exec(event.message ?? '');
  if (match === null) return { kind: 'survey', file: id, since: event.at };
  return { kind: 'survey', file: match[1] ?? id, repo: shortRepo(match[2] ?? ''), lines: match[3] ?? '', since: event.at };
}

function money(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

/** The newest reading of each of tonight's pull requests, by file. */
function readingsOf(seen: readonly NightEvent[], tonight: ReadonlySet<string>): Map<string, GateFact> {
  const readings = new Map<string, GateFact>();
  for (const event of seen) {
    const fileId = text(event.data, 'fileId') ?? '';
    if (!tonight.has(fileId) || (event.type !== 'gatekeeper.gate' && event.type !== 'watch.pr')) continue;
    readings.set(fileId, readingOf(event, event.type === 'watch.pr' ? 'watch' : 'gatekeeper', readings.get(fileId)));
  }
  return readings;
}

function countersOf(seen: readonly NightEvent[]): Counter[] {
  const count = (type: string): number => seen.filter((event) => event.type === type).length;
  const sum = (type: string, key: string): number => seen.filter((event) => event.type === type).reduce((total, event) => total + amount(event.data, key), 0);
  const plan = seen.findLast((event) => event.type === 'scout.plan');
  const planned = plan === undefined ? count('scout.file') : list(plan.data, 'files').length;
  const prs = new Map<string, number>();
  for (const event of seen.filter((item) => item.type === 'gatekeeper.pr')) prs.set(text(event.data, 'fileId') ?? '', amount(event.data, 'prNumber'));
  const readings = readingsOf(seen, new Set(prs.keys()));
  const green = [...prs].filter(([fileId, prNumber]) => {
    const gate = readings.get(fileId);
    return gate !== undefined && isReady({ prNumber, gate });
  }).length;
  const tirion = sum('writer.finished', 'costUsdMicros');
  const agents = sum('budget.charge', 'usdMicros');
  return [
    { label: 'Files done', value: `${String(count('file.finished'))} of ${String(planned)}`, note: 'from the Scout\u2019s list' },
    { label: 'Pull requests', value: String(prs.size), note: `${String(green)} green at their newest reading` },
    { label: 'Tirion runs', value: String(count('writer.started')), note: `${money(tirion)} so far` },
    { label: 'Breaker runs', value: String(count('breaker.result')), note: `${String(sum('breaker.result', 'total'))} planted bugs, ${String(sum('breaker.result', 'caught'))} caught` },
    { label: 'Survey parts', value: String(count('survey.part')), note: `${String(sum('survey.part', 'total'))} planted bugs measured` },
    { label: 'Watch checks', value: String(count('watch.check')), note: 'every 15 min, no model calls' },
    { label: 'Cost so far', value: money(tirion + agents), note: 'Tirion and the Omega agents' },
  ];
}

/**
 * SonarQube's open issues over the night: each repo's main branch as watch mode read it, and the open issues on the
 * night's own pull requests at each reading (watch mode's and the Gatekeeper's), the newest reading of each summed.
 */
function issuesOf(seen: readonly NightEvent[]): IssueSeries[] {
  const series = new Map<string, { at: number; value: number }[]>();
  const add = (name: string, at: number, value: number): void => {
    const points = series.get(name) ?? [];
    points.push({ at, value });
    series.set(name, points);
  };
  const tonight = new Set(seen.filter((event) => event.type === 'gatekeeper.pr').map((event) => text(event.data, 'fileId') ?? ''));
  const readings = new Map<string, GateFact>();
  for (const event of seen) {
    const issues = OPEN_ISSUES.exec(event.message ?? '')?.[1];
    if (event.type === 'watch.main' && issues !== undefined) add(`${shortRepo(text(event.data, 'repo') ?? 'main')} main branch`, ms(event), Number(issues));
    const fileId = text(event.data, 'fileId') ?? '';
    if ((event.type === 'gatekeeper.gate' || event.type === 'watch.pr') && tonight.has(fileId)) {
      readings.set(fileId, readingOf(event, event.type === 'watch.pr' ? 'watch' : 'gatekeeper', readings.get(fileId)));
      add('tonight\u2019s pull requests', ms(event), [...readings.values()].reduce((total, gate) => total + gate.issues, 0));
    }
  }
  return [...series].map(([name, points]) => ({ name, points }));
}

function quietOf(seen: readonly NightEvent[]): { from: number; to: number }[] {
  const quiet: { from: number; to: number }[] = [];
  for (let index = 1; index < seen.length; index += 1) {
    const from = ms(seen[index - 1] as NightEvent);
    const to = ms(seen[index] as NightEvent);
    if (to - from > OFFLINE_AFTER_MS) quiet.push({ from, to });
  }
  return quiet;
}

/** The night as it stood at `options.moment`, from its events (in time order). */
export function nightState(events: readonly NightEvent[], options: NightStateOptions): NightState {
  const seen = events.filter((event) => ms(event) <= options.moment);
  const first = events.find((event) => event.type === 'night.started') ?? events[0];
  const startedAt = first === undefined ? options.moment : ms(first);
  const lastAt = seen.length === 0 ? startedAt : ms(seen.at(-1) as NightEvent);
  const status = statusOf(seen, options, lastAt);
  const crew = new Set(CREW.map((member) => member.role));
  const active = seen.findLast((event) => crew.has(event.role))?.role;
  const current = status.status === 'finished' ? undefined : currentOf(seen);
  return {
    ...status,
    moment: options.moment,
    startedAt,
    lastAt,
    ...(active === undefined ? {} : { active }),
    roles: rolesOf(seen),
    ...(current === undefined ? {} : { current }),
    counters: countersOf(seen),
    tail: seen
      .filter((event) => event.message !== undefined)
      .slice(-TAIL_LINES)
      .map((event) => ({ at: event.at, role: event.role, message: shorten(event.message ?? '') })),
    quiet: quietOf(seen),
    issues: issuesOf(seen),
  };
}
