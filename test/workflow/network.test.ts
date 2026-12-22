// The network wait (Run 2, 05:31 to 06:06: "host not found" and "fetch failed" used up each file's 3 Writer runs in
// seconds): it waits, looking every minute for up to an hour, then carries on where it stopped.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NightLog, readEvents } from '../../src/log.ts';
import { networkError as reportNetworkError } from '../../src/report/facts.ts';
import { NETWORK_PROBE_URLS, NetworkGuard, httpProbe, networkError } from '../../src/workflow/network.ts';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-network-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A clock that moves only when the guard sleeps. */
function clock(start = '2026-12-21T05:31:00'): { now: () => Date; sleep: (ms: number) => Promise<void>; slept: number[] } {
  let at = new Date(start).getTime();
  const slept: number[] = [];
  return {
    now: () => new Date(at),
    sleep: (ms) => {
      slept.push(ms);
      at += ms;
      return Promise.resolve();
    },
    slept,
  };
}

function guard(probe: () => Promise<string | undefined>, extra: { endAt?: Date } = {}): { network: NetworkGuard; log: NightLog; time: ReturnType<typeof clock> } {
  const time = clock();
  const log = new NightLog({ dir: mkdtempSync(join(dir, 'log-')), now: time.now });
  return { network: new NetworkGuard({ log, now: time.now, sleep: time.sleep, probe, ...extra }), log, time };
}

/** Down for `looks` looks, then up. */
function downFor(looks: number, error = 'https://api.sonarcloud.io: fetch failed'): () => Promise<string | undefined> {
  let count = 0;
  return () => Promise.resolve((count += 1) <= looks ? error : undefined);
}

describe('the network wait', () => {
  it("uses the morning report's own words for a network error, not a second copy", () => {
    expect(networkError).toBe(reportNetworkError);
    expect(NetworkGuard.errorIn("error: Couldn't start the turn · the required MCP server sonarqube isn't ready · couldn't connect to https://api.sonarcloud.io/mcp · host not found")).toBe(
      'host not found',
    );
    expect(NetworkGuard.errorIn('the Prover agent: fetch failed')).toBe('fetch failed');
    expect(NetworkGuard.errorIn('expected 15 to be 16')).toBeUndefined();
  });

  it('waits, looking every minute, and logs one line when it starts and one when the network is back (Run 2: 35 min)', async () => {
    const { network, log, time } = guard(downFor(34));
    expect(await network.waitForNetwork('src/a.ts: Writer A (a-2)', 'host not found')).toBe(true);
    expect(time.slept).toHaveLength(35);
    expect(time.slept.every((ms) => ms === 60_000)).toBe(true);
    expect(readEvents(log.eventsPath).map((event) => [event.type, event.message])).toEqual([
      [
        'network.wait',
        'network: src/a.ts: Writer A (a-2) failed (\u201chost not found\u201d): the network is down; waiting for it, looking every 1 min for up to 1 h, without using up any tries',
      ],
      ['network.back', 'network: back after 35 min (down since 05:31, \u201chost not found\u201d); carrying on with src/a.ts: Writer A (a-2) where it stopped'],
    ]);
    expect(network.waits).toBe(1);
  });

  it('gives up after an hour, says so, and does not wait again until the network has been seen up', async () => {
    const { network, log, time } = guard(() => Promise.resolve('https://api.github.com: getaddrinfo ENOTFOUND api.github.com'));
    expect(await network.waitForNetwork('watch check 3', 'fetch failed')).toBe(false);
    expect(time.slept.reduce((sum, ms) => sum + ms, 0)).toBe(60 * 60_000);
    expect(readEvents(log.eventsPath).at(-1)?.message).toBe(
      'network: still down after 1 h (since 05:31; last: https://api.github.com: getaddrinfo ENOTFOUND api.github.com); watch check 3 carries on as it is',
    );
    // The next failure looks once and carries on: no hour per file while the network stays down.
    const before = time.slept.length;
    expect(await network.waitForNetwork('src/b.ts: Writer B (b-1)', 'host not found')).toBe(false);
    expect(time.slept.length).toBe(before);
    expect(network.waits).toBe(1);
  });

  it("never waits past the night's end", async () => {
    const { network, time } = guard(() => Promise.resolve('fetch failed'), { endAt: new Date('2026-12-21T05:41:00') });
    expect(await network.waitForNetwork('x', 'fetch failed')).toBe(false);
    expect(time.now().toISOString()).toBe(new Date('2026-12-21T05:41:00').toISOString());
  });

  it('shares one wait between every part of the night that runs into the drop', async () => {
    const { network, log } = guard(downFor(2));
    const [a, b] = await Promise.all([network.waitForNetwork('src/a.ts: Writer A (a-1)', 'host not found'), network.waitForNetwork('the Prover agent on src/b.ts (task A)', 'fetch failed')]);
    expect([a, b]).toEqual([true, true]);
    expect(readEvents(log.eventsPath).filter((event) => event.type === 'network.wait')).toHaveLength(1);
  });

  it('runs a step again once the network is back, and lets any other error through', async () => {
    const { network } = guard(downFor(1));
    let calls = 0;
    let resets = 0;
    const value = await network.retry(
      'gh pr create',
      () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('gh: error connecting to api.github.com: host not found')) : Promise.resolve('#7');
      },
      () => {
        resets += 1;
        return Promise.resolve();
      },
    );
    expect([value, calls, resets]).toEqual(['#7', 2, 1]);
    await expect(network.retry('x', () => Promise.reject(new Error('HTTP 401: the token was refused')))).rejects.toThrow('HTTP 401');
    expect(network.waits).toBe(1);
  });

  it("knows the words gh prints when a connection drops, on the full error and on the line the log cut short (Run 3, 01:17 and 06:35)", () => {
    // Run 3, 01:17 (watch mode, in full) and 06:35 (the Gatekeeper's, as the log kept it).
    const full =
      'gh api check-runs of 1475a8d failed (exit 1: Get "https://api.github.com/repos/YashSoni998265/actual/commits/1475a8dd8856f29693192f5b2e852a34eea98db9/check-runs?per_page=100": read tcp [2409:40f2:2058:9d83:d416:806e:5bae:46ea]:61843->[64:ff9b::14cf:4955]:443: read: connection reset by peer)';
    const cut =
      'src/server/spreadsheet/globals.ts: gave_up: unexpected error: gh api check-runs of 32156d1 failed (exit 1: Get "https://api.github.com/repos/YashSoni998265/actual/commits/32156d1453a67a4a4b611dde18d6d4a453577df7/check-runs?per_page=100": read tcp [2409:40f2:2058:9d83:d416:806e:5bae:46ea]:60751->[64:ff9b::14cf:4955]:443: read: connection rese\u2026';
    expect(networkError(full)).toBe('read tcp');
    expect(networkError(cut)).toBe('read tcp');
    for (const words of ['dial tcp 140.82.112.6:443: connect: network is down', 'write tcp 10.0.0.2:51234->140.82.112.6:443: write: broken pipe', 'read: connection reset by peer', 'net/http: TLS handshake timeout', 'Get "https://api.github.com": i/o timeout', 'lookup api.github.com: no such host']) {
      expect(networkError(words)).toBeDefined();
    }
    expect(networkError('gh api check-runs of abc failed (exit 1: HTTP 404: Not Found)')).toBeUndefined();
  });

  it("waits for the network on gh's dropped connection instead of giving the file up (Run 3, 06:35, #15)", async () => {
    const { network, log } = guard(downFor(1));
    let calls = 0;
    const full = 'gh api check-runs of 32156d1 failed (exit 1: Get "https://api.github.com/...": read tcp [::1]:60751->[::2]:443: read: connection reset by peer)';
    const value = await network.retry('src/server/spreadsheet/globals.ts gatekeeper', () => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error(full)) : Promise.resolve('#15 read');
    });
    expect([value, calls]).toEqual(['#15 read', 2]);
    expect(readEvents(log.eventsPath)[0]?.message).toBe(
      'network: src/server/spreadsheet/globals.ts gatekeeper failed (\u201cread tcp\u201d): the network is down; waiting for it, looking every 1 min for up to 1 h, without using up any tries',
    );
  });

  it('looks with a HEAD request to SonarQube, GitHub and Anthropic: any answer means up', async () => {
    const asked: string[] = [];
    const up = httpProbe(NETWORK_PROBE_URLS, ((url: string) => {
      asked.push(url);
      return Promise.resolve(new Response(null, { status: 404 }));
    }) as unknown as typeof fetch);
    expect(await up()).toBeUndefined();
    expect(asked).toEqual(['https://sonarcloud.io', 'https://api.sonarcloud.io', 'https://api.github.com', 'https://api.anthropic.com']);
    const down = httpProbe(['https://api.github.com'], () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: new Error('getaddrinfo ENOTFOUND api.github.com') })));
    expect(await down()).toBe('https://api.github.com: fetch failed: getaddrinfo ENOTFOUND api.github.com');
  });
});
