// The watch check all night (Run 2: SonarQube did no work in the 04:00 and 05:00 hours): every 15 minutes beside the
// file jobs, each target's quality gate on main and its new issues; and what the log says after the fixes.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PauseSwitch } from '../../src/guards/pause.ts';
import { NightLog, readEvents } from '../../src/log.ts';
import type { SonarPort } from '../../src/roles/gatekeeper.ts';
import type { SonarIssue } from '../../src/tools/issues.ts';
import { untilEnd } from '../../src/workflow/until-end.ts';
import { NightWatch, type WatchFinding, type WatchTarget, watchCheck } from '../../src/workflow/watch.ts';
import { FakeGitHub } from '../helpers/fake-github.ts';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-watch-night-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function issue(key: string): SonarIssue {
  return { key, rule: 'typescript:S7773', component: 'o_n:src/a.ts', message: 'Prefer Number.parseInt', line: 3, impacts: [{ softwareQuality: 'MAINTAINABILITY', severity: 'LOW' }] };
}

describe("watch mode's look at each target's main branch", () => {
  it('reads the quality gate on main and says which issues are new since the last check', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'main-')) });
    let issues = [issue('K1'), issue('K2')];
    const scopes: unknown[] = [];
    const sonar: SonarPort = {
      qualityGate: (_project, scope) => {
        scopes.push(scope);
        return Promise.resolve({ status: 'ERROR', conditions: [{ status: 'ERROR', metricKey: 'new_violations', comparator: 'GT', errorThreshold: '0', actualValue: '1' }] });
      },
      openIssues: (_project, scope) => {
        scopes.push(scope);
        return Promise.resolve(issues);
      },
    };
    const target: WatchTarget = { repo: 'github.com/o/n', baseBranch: 'main', baseSha: 'b', sonarProject: 'o_n', github: new FakeGitHub(), sonar };
    const seen = new Map<string, ReadonlySet<string>>();
    await watchCheck({ prs: [], targets: [target], log, number: 1, seen });
    issues = [...issues, issue('K3')];
    await watchCheck({ prs: [], targets: [target], log, number: 2, seen });
    const lines = readEvents(log.eventsPath).filter((event) => event.type === 'watch.main').map((event) => event.message);
    expect(lines).toEqual([
      'github.com/o/n main branch in SonarQube: quality gate ERROR (new_violations is 1 (fails when above 0)); 2 open issues (the first look tonight)',
      'github.com/o/n main branch in SonarQube: quality gate ERROR (new_violations is 1 (fails when above 0)); 3 open issues, 1 new since the last check (K3 typescript:S7773 in src/a.ts)',
    ]);
    // The main branch: neither a branch nor a pull request is named.
    expect(scopes.every((scope) => scope === undefined)).toBe(true);
  });

  it('says when SonarQube cannot be read, and hands the error on so the night can wait for the network', async () => {
    const log = new NightLog({ dir: mkdtempSync(join(dir, 'main-down-')) });
    const sonar: SonarPort = { qualityGate: () => Promise.reject(new Error('SonarQube api/qualitygates/project_status: no answer (fetch failed)')), openIssues: () => Promise.resolve([]) };
    const errors: string[] = [];
    await watchCheck({ prs: [], targets: [{ repo: 'github.com/o/n', baseBranch: 'main', baseSha: 'b', sonarProject: 'o_n', github: new FakeGitHub(), sonar }], log, number: 1, errors });
    expect(errors).toEqual(['SonarQube api/qualitygates/project_status: no answer (fetch failed)']);
    expect(readEvents(log.eventsPath).at(-1)?.message).toBe('github.com/o/n main branch in SonarQube: could not be read (SonarQube api/qualitygates/project_status: no answer (fetch failed)); next check in 15 min');
  });
});

describe('the watch checks beside the file jobs', () => {
  it('checks at once, then every 15 minutes, one at a time, and notes what needs acting on after the files', async () => {
    let at = new Date('2026-12-21T04:00:00').getTime();
    const numbers: number[] = [];
    let state: WatchFinding['state'] = 'pending';
    const watch = new NightWatch({
      now: () => new Date(at),
      check: (number) => {
        numbers.push(number);
        return Promise.resolve([{ pr: { fileId: 'f', file: 'src/a.ts', repo: 'r', prNumber: 3, status: 'gate_pending' }, state, labelled: false, reviewComments: 0 }]);
      },
    });
    await watch.tick();
    at += 14 * 60_000;
    await watch.tick();
    expect(numbers).toEqual([1]);
    at += 60_000;
    state = 'failed';
    await watch.tick();
    expect(numbers).toEqual([1, 2]);
    expect(watch.checks).toBe(2);
    expect(watch.needsAction).toBe(true);
    expect(watch.nextDue).toBe(at + 15 * 60_000);
  });

  it('runs on a timer from start to stop, and a check that throws stops nothing', async () => {
    let calls = 0;
    const watch = new NightWatch({
      now: () => new Date(),
      everyMs: 1,
      tickMs: 5,
      check: () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve([]);
      },
    });
    watch.start();
    expect(watch.started).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await watch.stop();
    const after = calls;
    expect(after).toBeGreaterThanOrEqual(2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(after);
  });
});

describe('after the fixes', () => {
  function night(start: string): { log: NightLog; now: () => Date; sleep: (ms: number) => Promise<void> } {
    let at = new Date(start).getTime();
    const now = (): Date => new Date(at);
    return {
      log: new NightLog({ dir: mkdtempSync(join(dir, 'after-')), now }),
      now,
      sleep: (ms) => {
        at += Math.max(ms, 1);
        return Promise.resolve();
      },
    };
  }

  it("says what really happens when the fixes end after the night's end (Run 2: 07:05, end 06:55)", async () => {
    const { log, now, sleep } = night('2026-12-21T07:05:00');
    const checks: number[] = [];
    const done = await untilEnd({
      log,
      now,
      sleep,
      endAt: new Date('2026-12-21T06:55:00'),
      pause: new PauseSwitch({ repoRoot: dir }),
      watch: (number) => {
        checks.push(number);
        return Promise.resolve([]);
      },
      handle: () => Promise.resolve(),
      checksSoFar: 12,
    });
    expect(done).toEqual({ checks: 12, surveyed: 0 });
    expect(checks).toEqual([]);
    const line = readEvents(log.eventsPath).find((event) => event.type === 'night.until_end')?.message;
    expect(line).toBe("the fixes are done at 07:05, 10 min after the night's end (06:55): no survey and no more watch checks tonight; the morning report comes now");
    expect(line).not.toContain('until 06:55');
  });

  it('keeps the 15-minute rhythm of the checks beside the file jobs, and numbers on from them', async () => {
    const { log, now, sleep } = night('2026-12-21T05:00:00');
    const checks: [number, string][] = [];
    await untilEnd({
      log,
      now,
      sleep,
      endAt: new Date('2026-12-21T05:40:00'),
      pause: new PauseSwitch({ repoRoot: dir }),
      watch: (number) => {
        checks.push([number, now().toTimeString().slice(0, 5)]);
        return Promise.resolve([]);
      },
      handle: () => Promise.resolve(),
      firstWatchAt: new Date('2026-12-21T05:10:00').getTime(),
      checksSoFar: 20,
    });
    expect(checks).toEqual([
      [21, '05:10'],
      [22, '05:25'],
    ]);
    expect(readEvents(log.eventsPath).find((event) => event.type === 'night.until_end')?.message).toBe(
      'the fixes are done at 05:00: until the night ends at 05:40 (40 min left) the crew runs a watch check every 15 min (the next at 05:10); there are no files to survey',
    );
  });
});
