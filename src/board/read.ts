// Everything the Night Board shows, read from the run folder alone (no keys, no network, nothing written): the short
// version on top (src/board/top.ts), the voice note, every pull request with its state, the hours counted the way the
// morning report counts them, and the night itself at one moment (src/board/night.ts). A reader caches what it read
// until events.jsonl or the report changes, so a live page can ask every few seconds.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { EVENTS_FILE, type NightEvent, readEvents } from '../log.ts';
import { type RunFacts, computeFacts, runZoneOf, whyOf } from '../report/facts.ts';
import { REPORT_FILE, VOICE_SCRIPT_FILE } from '../report/morning-report.ts';
import { type RunCounter, runCounters } from '../report/counters.ts';
import { type HourRow, type PullRequestLink, shortReport } from '../report/short.ts';
import { VOICE_FILE } from '../tools/voice.ts';
import { type NightState, nightState, withoutPrivate } from './night.ts';
import { type TopSource, topOf } from './top.ts';

export interface BoardHours {
  /** `00`, `01`, … */
  readonly labels: readonly string[];
  readonly rows: readonly HourRow[];
  /** `00:00–06:59` */
  readonly span: string;
}

export interface Board {
  /** The run folder's name: `2026-12-22`. */
  readonly run: string;
  /** The run's own time zone, which every time on the board is said in. */
  readonly zone: string;
  /** Its short name: `IST`; empty when the facts could not be worked out. */
  readonly zoneName: string;
  readonly top?: TopSource;
  /** Why the top could not be read, when it could not. */
  readonly topWhy?: string;
  /** The voice note's size, when the run folder has one. */
  readonly voiceBytes?: number;
  /** The voice note's script, as it was read. */
  readonly transcript: readonly string[];
  readonly ready: readonly PullRequestLink[];
  readonly look: readonly PullRequestLink[];
  readonly pending: readonly PullRequestLink[];
  /** Merged since the night, with what SonarQube confirmed (confirmed.json). */
  readonly merged: readonly PullRequestLink[];
  /** Closed without merging since the night. */
  readonly closed: readonly PullRequestLink[];
  readonly hours?: BoardHours;
  /** The run's counters at the moment shown, from its facts (src/report/counters.ts); empty when they could not be worked out. */
  readonly counters: readonly RunCounter[];
  /** Why the facts could not be worked out, when they could not. */
  readonly factsWhy?: string;
  /** `night` or `run`, as the report calls it. */
  readonly runWord: 'night' | 'run';
  /** `00:12–06:59 IST`: the time it ran, as the report's footer says it. */
  readonly span?: string;
  readonly night: NightState;
  /** From the night's start to its last line (or now, while it runs): the replay's range. */
  readonly from: number;
  readonly to: number;
  /** Following the night as it runs (the moment is now), not a moment picked for a replay. */
  readonly live: boolean;
}

export interface BoardMoment {
  /** The moment to show (ms); absent: now, following the night live. */
  readonly at?: number;
  /** The clock; tests pass a fixed one. */
  readonly now?: () => number;
}

interface Read {
  readonly stamp: string;
  readonly events: readonly NightEvent[];
  readonly facts?: RunFacts;
  readonly factsWhy?: string;
  readonly top?: TopSource;
  readonly topWhy?: string;
}

function stampOf(path: string): string {
  if (!existsSync(path)) return '-';
  const stat = statSync(path);
  return `${String(stat.size)}:${String(stat.mtimeMs)}`;
}

function attempt<T>(work: () => T): { value?: T; why?: string } {
  try {
    return { value: work() };
  } catch (error) {
    return { why: whyOf(error) };
  }
}

function readAll(runDir: string, stamp: string): Read {
  const events = readEvents(join(runDir, EVENTS_FILE));
  const facts = attempt(() => computeFacts(runDir));
  const top = attempt(() => topOf(runDir, facts.value));
  const topWhy = top.why ?? (top.value === undefined ? facts.why : undefined);
  return {
    stamp,
    events,
    ...(facts.value === undefined ? {} : { facts: facts.value }),
    ...(facts.why === undefined ? {} : { factsWhy: facts.why }),
    ...(top.value === undefined ? {} : { top: top.value }),
    ...(topWhy === undefined ? {} : { topWhy }),
  };
}

function transcriptOf(runDir: string): string[] {
  const path = join(runDir, VOICE_SCRIPT_FILE);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => withoutPrivate(line.trim()))
    .filter((line) => line !== '');
}

/** Reads the board of one run folder, again only when its records changed. */
export class BoardReader {
  readonly runDir: string;
  private cached: Read | undefined;
  private replay: { stamp: string; facts?: RunFacts; why?: string } | undefined;

  constructor(runDir: string) {
    this.runDir = runDir;
  }

  private read(): Read {
    const stamp = [EVENTS_FILE, REPORT_FILE, VOICE_FILE].map((file) => stampOf(join(this.runDir, file))).join('|');
    if (this.cached?.stamp !== stamp) this.cached = readAll(this.runDir, stamp);
    return this.cached;
  }

  /** The board at a moment (or now). */
  board(moment: BoardMoment = {}): Board {
    const read = this.read();
    const now = (moment.now ?? Date.now)();
    const live = moment.at === undefined;
    const night = nightState(read.events, { moment: moment.at ?? now, live });
    const last = read.events.at(-1);
    const end = last === undefined ? night.startedAt : Date.parse(last.at);
    // A moment of a replay: the facts as they stood then (the same records, cut at the moment).
    const then = live ? { facts: read.facts, why: read.factsWhy } : this.factsAt(moment.at ?? now);
    const facts = then.facts;
    const short = facts === undefined ? undefined : attempt(() => shortReport(facts)).value;
    const voice = join(this.runDir, VOICE_FILE);
    return {
      run: basename(this.runDir),
      zone: facts?.timeZone ?? runZoneOf(read.events, this.runDir),
      zoneName: facts?.zone ?? '',
      ...(read.top === undefined ? {} : { top: read.top }),
      ...(read.topWhy === undefined ? {} : { topWhy: read.topWhy }),
      ...(existsSync(voice) ? { voiceBytes: statSync(voice).size } : {}),
      transcript: transcriptOf(this.runDir),
      ready: short?.ready ?? [],
      look: short?.look ?? [],
      pending: short?.pending ?? [],
      merged: short?.merged ?? [],
      closed: short?.closed ?? [],
      ...(short === undefined || short.hours.length === 0 ? {} : { hours: { labels: short.hourLabels, rows: short.hours, span: short.hoursSpan } }),
      counters: facts === undefined ? [] : runCounters(facts),
      ...(then.why === undefined ? {} : { factsWhy: then.why }),
      runWord: facts?.runWord ?? 'night',
      ...(short === undefined ? {} : { span: short.footer.span }),
      night,
      from: night.startedAt,
      to: live && night.status !== 'finished' ? Math.max(end, now) : end,
      live,
    };
  }

  /** The facts as they stood at `at` (ms); the last moment asked for is kept, so a replay that stays put reads once. */
  private factsAt(at: number): { facts?: RunFacts; why?: string } {
    const stamp = `${this.read().stamp}@${String(at)}`;
    if (this.replay?.stamp !== stamp) {
      const read = attempt(() => computeFacts(this.runDir, { until: new Date(at).toISOString() }));
      this.replay = { stamp, ...(read.value === undefined ? {} : { facts: read.value }), ...(read.why === undefined ? {} : { why: read.why }) };
    }
    return this.replay;
  }

  /** The moment a finished night ended: its last line. */
  end(): number {
    const last = this.read().events.at(-1);
    return last === undefined ? Date.now() : Date.parse(last.at);
  }
}
