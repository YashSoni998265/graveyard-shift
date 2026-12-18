// The pause switch (decision 19), checked before every step: a `STOP` file in this repo's root, or the label
// `graveyard:pause` on the pinned "Night switch" issue of this repo on GitHub. Paused means the crew starts no new
// step until the switch is off again or the night ends; nothing already written is undone. GitHub is asked at most
// once a minute; when it cannot be read, only the STOP file counts, and the log says so once.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { NightLog, Role } from '../log.ts';
import { type GhRunner } from '../tools/github.ts';
import { minimalEnv, runProcess } from '../tools/process.ts';
import { durationText, hhmm } from '../workflow/clock.ts';

export const STOP_FILE = 'STOP';
export const PAUSE_LABEL = 'graveyard:pause';
export const NIGHT_SWITCH_TITLE = 'Night switch';
/** How long a reading of the GitHub switch is trusted. */
export const SWITCH_CACHE_MS = 60_000;
/** How often a paused crew looks at the switch again. */
export const PAUSED_POLL_MS = 60_000;
/** How often a paused crew says so in night.log. */
export const PAUSED_LOG_EVERY_MS = 15 * 60_000;

export interface SwitchIssue {
  readonly number: number;
  readonly title: string;
  readonly labels: readonly string[];
}

export interface PauseState {
  readonly paused: boolean;
  /** Where the pause comes from, when paused. */
  readonly why?: string;
}

const pinnedSchema = z.object({
  data: z.object({
    repository: z
      .object({
        pinnedIssues: z.object({
          nodes: z.array(
            z.object({
              issue: z.object({
                number: z.number().int(),
                title: z.string(),
                state: z.string(),
                labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
              }),
            }),
          ),
        }),
      })
      .nullable(),
  }),
});

const PINNED_QUERY =
  'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){pinnedIssues(first:3){nodes{issue{number title state labels(first:50){nodes{name}}}}}}}';

/** The open pinned issue titled "Night switch" in `slug` (OWNER/NAME), or undefined when there is none. */
export async function readNightSwitch(slug: string, run: GhRunner = runProcess, env: Readonly<Record<string, string>> = {}): Promise<SwitchIssue | undefined> {
  const [owner = '', name = ''] = slug.split('/');
  const result = await run(['gh', 'api', 'graphql', '-f', `query=${PINNED_QUERY}`, '-F', `owner=${owner}`, '-F', `name=${name}`], {
    cwd: process.cwd(),
    timeoutMs: 60_000,
    env: minimalEnv(process.env, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', ...env }),
  });
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`gh api graphql (pinned issues of ${slug}) failed: ${result.timedOut ? 'timed out' : result.output.trim().split('\n').at(-1) ?? ''}`);
  }
  const parsed = pinnedSchema.safeParse(JSON.parse(result.stdout) as unknown);
  if (!parsed.success) throw new Error(`gh api graphql (pinned issues of ${slug}) printed an unexpected answer`);
  const found = parsed.data.data.repository?.pinnedIssues.nodes
    .map((node) => node.issue)
    .find((issue) => issue.state === 'OPEN' && issue.title.trim().toLowerCase() === NIGHT_SWITCH_TITLE.toLowerCase());
  return found === undefined ? undefined : { number: found.number, title: found.title, labels: found.labels.nodes.map((label) => label.name) };
}

/** `OWNER/NAME` from a GitHub remote URL (https or ssh), or undefined. */
export function slugFromRemote(url: string): string | undefined {
  const match = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return match === null ? undefined : `${match[1] ?? ''}/${match[2] ?? ''}`;
}

export interface PauseSwitchOptions {
  /** This repo's root: where the STOP file goes. */
  readonly repoRoot: string;
  /** Reads the Night switch issue; absent when this repo's GitHub slug is unknown (then only STOP counts). */
  readonly readSwitch?: () => Promise<SwitchIssue | undefined>;
  readonly log?: NightLog;
  readonly now?: () => Date;
}

/** The switch, read before every step. */
export class PauseSwitch {
  private readonly options: PauseSwitchOptions;
  private readonly now: () => Date;
  private cached: { at: number; state: PauseState } | undefined;
  private lastError: string | undefined;

  constructor(options: PauseSwitchOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  get stopFile(): string {
    return join(this.options.repoRoot, STOP_FILE);
  }

  /** Is the crew paused right now? Never throws. */
  async check(): Promise<PauseState> {
    if (existsSync(this.stopFile)) return { paused: true, why: `the ${STOP_FILE} file in ${this.options.repoRoot}` };
    const read = this.options.readSwitch;
    if (read === undefined) return { paused: false };
    const now = this.now().getTime();
    if (this.cached !== undefined && now - this.cached.at < SWITCH_CACHE_MS) return this.cached.state;
    let state: PauseState;
    try {
      const issue = await read();
      state =
        issue !== undefined && issue.labels.includes(PAUSE_LABEL)
          ? { paused: true, why: `the label ${PAUSE_LABEL} on the pinned "${NIGHT_SWITCH_TITLE}" issue #${String(issue.number)}` }
          : { paused: false };
      this.lastError = undefined;
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (why !== this.lastError) {
        this.options.log?.say('night', `pause switch: GitHub could not be read (${why}); only the ${STOP_FILE} file counts until it can`, { type: 'pause.unreadable' });
      }
      this.lastError = why;
      state = { paused: false };
    }
    this.cached = { at: now, state };
    return state;
  }
}

export interface WaitWhilePausedOptions {
  readonly log: NightLog;
  readonly role?: Role;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  /** The night's end: the wait stops there. Absent for runs that end when their work is done. */
  readonly endAt?: Date;
  /** What would run next, for the log line. */
  readonly next: string;
}

/**
 * Returns at once when the switch is off. Otherwise logs the pause, looks again every minute (logging every 15
 * minutes) and returns `resumed` when the switch is off again, or `ended` when the night's end came first. A run with
 * no end time (a test run) ends at once when paused: it has no night to wait in.
 */
export async function waitWhilePaused(pause: PauseSwitch, options: WaitWhilePausedOptions): Promise<'go' | 'resumed' | 'ended'> {
  let state = await pause.check();
  if (!state.paused) return 'go';
  const { log, now } = options;
  const role = options.role ?? 'night';
  const since = now();
  let lastLog = 0;
  for (;;) {
    const at = now();
    const end = options.endAt;
    if (end === undefined || at.getTime() >= end.getTime()) {
      log.say(role, `paused by ${state.why ?? 'the switch'}: ${options.next} does not start${end === undefined ? '; this run has no night to wait in, so it ends' : `; the night ended at ${hhmm(end)}`}`, {
        type: 'pause.ended',
        data: { why: state.why ?? null },
      });
      return 'ended';
    }
    if (lastLog === 0 || at.getTime() - lastLog >= PAUSED_LOG_EVERY_MS) {
      lastLog = at.getTime();
      const forHow = at.getTime() === since.getTime() ? '' : ` (paused for ${durationText(at.getTime() - since.getTime())})`;
      log.say(role, `paused by ${state.why ?? 'the switch'}: ${options.next} waits until it is lifted; the night still ends at ${hhmm(end)}${forHow}`, {
        type: 'night.idle',
        data: { why: state.why ?? null, reason: 'paused' },
      });
    }
    await options.sleep(Math.min(PAUSED_POLL_MS, end.getTime() - at.getTime()));
    state = await pause.check();
    if (!state.paused) {
      log.say(role, `the pause switch is off again after ${durationText(now().getTime() - since.getTime())}: ${options.next} starts`, { type: 'pause.lifted' });
      return 'resumed';
    }
  }
}
