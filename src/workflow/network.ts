// The network wait: when Tirion, SonarQube, GitHub or an agent fails because the network is down, the crew waits for it
// instead of using up a file's tries. It looks again every minute, for up to an hour, then carries on where it stopped:
// the same Writer run, the same Prover agent call, the same stage. One line when the wait starts, one when the network
// is back (or still down after the hour). Every caller shares one wait, so a drop is logged once, however many parts of
// the night run into it.
//
// What counts as a network error is the morning report's own rule (src/report/facts.ts, `networkError`): the same words
// ("host not found", "fetch failed", ENOTFOUND, ...) make the night wait and the report say the network was down.
import type { Role, SayDetails } from '../log.ts';
import { networkError } from '../report/facts.ts';
import { durationText, hhmm } from './clock.ts';

/** How often the wait looks whether the network is back. */
export const NETWORK_CHECK_EVERY_MS = 60_000;
/** The longest one wait lasts. */
export const NETWORK_WAIT_MAX_MS = 60 * 60_000;
/** The longest the morning report waits for the network, before each of the Reporter, Discord and the email. */
export const REPORT_NETWORK_WAIT_MAX_MS = 15 * 60_000;

/** What a part of the night needs to wait for the network: true when it is back, false when it is still down. */
export interface NetworkWait {
  waitForNetwork(what: string, error: string): Promise<boolean>;
}
/** The hosts the night needs: SonarQube (its API and Tirion's MCP server), GitHub and the agents' model. */
export const NETWORK_PROBE_URLS: readonly string[] = ['https://sonarcloud.io', 'https://api.sonarcloud.io', 'https://api.github.com', 'https://api.anthropic.com'];
const PROBE_TIMEOUT_MS = 10_000;

export { networkError };

/**
 * Whether the network is up: undefined when every host answered (any HTTP status will do), else the first error in its
 * own words.
 */
export type NetworkProbe = () => Promise<string | undefined>;

/** The default probe: a HEAD request to each host the night needs. */
export function httpProbe(urls: readonly string[] = NETWORK_PROBE_URLS, fetcher: typeof fetch = fetch): NetworkProbe {
  return async () => {
    for (const url of urls) {
      try {
        await fetcher(url, { method: 'HEAD', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      } catch (error) {
        const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : '';
        return `${url}: ${error instanceof Error ? error.message : String(error)}${cause}`;
      }
    }
    return undefined;
  };
}

export interface NetworkGuardOptions {
  /** Where the wait's lines go: the night's log, or `npm run report`'s own output. */
  readonly log: { say(role: Role, message: string, details?: SayDetails): unknown };
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  readonly probe?: NetworkProbe;
  readonly everyMs?: number;
  readonly maxMs?: number;
  /** The night's end: a wait never lasts past it. */
  readonly endAt?: Date;
}

/** The night's one network wait. */
export class NetworkGuard implements NetworkWait {
  private readonly options: NetworkGuardOptions;
  private readonly probe: NetworkProbe;
  private current: Promise<boolean> | undefined;
  /** Set when a wait ended with the network still down; cleared once a look finds it up. */
  private stillDown = false;
  /** How many waits ran tonight, and how long they lasted in all. */
  waits = 0;
  waitedMs = 0;

  constructor(options: NetworkGuardOptions) {
    this.options = options;
    this.probe = options.probe ?? httpProbe();
  }

  /** The words naming a network error in `text` (`host not found`), or undefined for any other error. */
  static errorIn(text: string): string | undefined {
    return networkError(text);
  }

  /**
   * `what` failed with `error`, a network error: waits until the network is back, looking every minute for up to an
   * hour. True when it is back (do the work again), false when it is still down (carry on with the failure). A caller
   * that comes while a wait runs shares it; one that comes after a wait that ended with the network still down looks
   * once and does not wait again until the network has been seen up.
   */
  waitForNetwork(what: string, error: string): Promise<boolean> {
    this.current ??= this.wait(what, error).finally(() => {
      this.current = undefined;
    });
    return this.current;
  }

  private async wait(what: string, error: string): Promise<boolean> {
    const { log, now, sleep } = this.options;
    const every = this.options.everyMs ?? NETWORK_CHECK_EVERY_MS;
    const max = this.options.maxMs ?? NETWORK_WAIT_MAX_MS;
    if (this.stillDown) {
      const down = await this.probe();
      if (down !== undefined) return false;
      this.stillDown = false;
      return true;
    }
    const start = now();
    const until = Math.min(start.getTime() + max, this.options.endAt?.getTime() ?? Number.POSITIVE_INFINITY);
    this.waits += 1;
    log.say('night', `network: ${what} failed (\u201c${error}\u201d): the network is down; waiting for it, looking every ${durationText(every)} for up to ${durationText(max)}, without using up any tries`, {
      type: 'network.wait',
      data: { what, error, since: start.toISOString() },
    });
    let last = error;
    while (now().getTime() < until) {
      await sleep(Math.max(0, Math.min(every, until - now().getTime())));
      const down = await this.probe();
      if (down === undefined) {
        const ms = now().getTime() - start.getTime();
        this.waitedMs += ms;
        log.say('night', `network: back after ${durationText(ms)} (down since ${hhmm(start)}, \u201c${error}\u201d); carrying on with ${what} where it stopped`, {
          type: 'network.back',
          data: { what, error, since: start.toISOString(), ms },
        });
        return true;
      }
      last = down;
    }
    const ms = now().getTime() - start.getTime();
    this.waitedMs += ms;
    this.stillDown = true;
    log.say('night', `network: still down after ${durationText(ms)} (since ${hhmm(start)}; last: ${last}); ${what} carries on as it is`, {
      type: 'network.still_down',
      data: { what, since: start.toISOString(), ms, error: last },
    });
    return false;
  }

  /**
   * Runs `work`; while it throws a network error, waits for the network and runs it again (`before` first, to put
   * things back as they were). Any other error, or a network that stays down, is thrown as it was.
   */
  async retry<T>(what: string, work: () => Promise<T>, before?: () => Promise<void>): Promise<T> {
    for (;;) {
      try {
        return await work();
      } catch (error) {
        const network = networkError(error instanceof Error ? error.message : String(error));
        if (network === undefined || !(await this.waitForNetwork(what, network))) throw error;
        await before?.();
      }
    }
  }
}
