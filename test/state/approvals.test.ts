// The morning approval inbox (recipe 13) and `npm run approve`, on a real encrypted FilePermissionStore (the key in
// the temp Omega home test/setup.ts sets).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPROVE_USAGE, approveMain } from '../../src/approve.ts';
import { ApprovalInbox, reasonFile } from '../../src/state/approvals.ts';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-approvals-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const M1 = { key: 'aaaa000000000001', description: 'src/a.ts:3:9 f EqualityOperator: a >= 1 → a > 1', repo: 'github.com/o/n' };
const M2 = { key: 'aaaa000000000002', description: 'src/a.ts:7:2 g BlockStatement: { … } → {}', repo: 'github.com/o/n' };

function io(path: string): { out: string[]; err: string[]; io: Parameters<typeof approveMain>[1] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line) => out.push(line), err: (line) => err.push(line), inboxPath: path, reviewer: 'yash' } };
}

describe('the approval inbox', () => {
  it('queues one request per possibly harmless mutant, however often the night asks', async () => {
    const path = join(dir, 'queue.json');
    const inbox = new ApprovalInbox(path);
    const first = await inbox.ask([M1, M2]);
    expect(first.map((answer) => answer.status)).toEqual(['queued', 'queued']);
    const again = await inbox.ask([M1]);
    expect(again[0]?.requestId).toBe(first[0]?.requestId);
    const pending = await inbox.pending();
    expect(pending.map((item) => item.mutantKey)).toEqual([M1.key, M2.key]);
    expect(pending[0]?.reason).toBe(`mutant no test catches in github.com/o/n: ${M1.description}`);
    expect(await inbox.approvedKeys([M1.key, M2.key])).toEqual(new Set());
    expect(readFileSync(path, 'utf8')).toMatch(/^omega-encrypted-store /);
  });

  it('counts a mutant a person approved on every later night, and only that one', async () => {
    const path = join(dir, 'grant.json');
    const night1 = new ApprovalInbox(path);
    const [asked] = await night1.ask([M1, M2]);
    await night1.approve(asked?.requestId ?? '', 'yash', 'equivalent: the boundary is never reached');
    const night2 = new ApprovalInbox(path);
    expect(await night2.approvedKeys([M1.key, M2.key])).toEqual(new Set([M1.key]));
    expect((await night2.ask([M1]))[0]?.status).toBe('approved');
    expect((await night2.pending()).map((item) => item.mutantKey)).toEqual([M2.key]);
  });

  it("files the Prover's reason with each mutant, finds the files that wait, and says who decided and why", async () => {
    const path = join(dir, 'decisions.json');
    const inbox = new ApprovalInbox(path);
    const months = { key: 'bbbb000000000001', description: 'src/shared/months.ts:147:7 currentWeek ConditionalExpression: global.IS_TESTING || Platform.isPlaywright → true', repo: 'github.com/o/actual', why: 'reachable only by switching IS_TESTING; the real app would always show the week of 2017-01-01' };
    const [asked] = await inbox.ask([months, M2]);
    const [pending] = await inbox.pending();
    expect(pending?.reason).toBe(`mutant no test catches in github.com/o/actual: ${months.description} — the Prover: ${months.why}`);
    expect(reasonFile(pending?.reason ?? '')).toEqual({ repo: 'github.com/o/actual', file: 'src/shared/months.ts' });
    expect(reasonFile('possibly harmless mutant in github.com/o/n: src/a.ts:3:9 f X: a → b')).toEqual({ repo: 'github.com/o/n', file: 'src/a.ts' });
    expect([...(await inbox.pendingByFile('github.com/o/actual')).keys()]).toEqual(['src/shared/months.ts']);
    expect([...(await inbox.pendingByFile('github.com/o/n')).keys()]).toEqual(['src/a.ts']);

    await inbox.approve(asked?.requestId ?? '', 'yash', 'out of the tests\u2019 reach, not equivalent');
    const decisions = await inbox.decisions([months.key, M2.key, 'never-asked']);
    expect(decisions.get(months.key)).toMatchObject({ status: 'approved', reviewer: 'yash', reason: 'out of the tests\u2019 reach, not equivalent' });
    expect(decisions.get(M2.key)?.status).toBe('pending');
    expect(decisions.has('never-asked')).toBe(false);
    expect((await inbox.pendingByFile('github.com/o/actual')).size).toBe(0);
  });
});

describe('npm run approve', () => {
  it('lists what waits, approves by request id or mutant key, and --dry-run changes nothing', async () => {
    const path = join(dir, 'command.json');
    const inbox = new ApprovalInbox(path);
    const [a1, a2] = await inbox.ask([M1, M2]);

    const list = io(path);
    expect(await approveMain([], list.io)).toBe(0);
    expect(list.out[0]).toBe('2 mutant(s) no test catches wait for a person:');
    expect(list.out[1]).toContain(`${a1?.requestId ?? ''}  ${M1.key}`);

    const dry = io(path);
    expect(await approveMain([M2.key, '--dry-run'], dry.io)).toBe(0);
    expect(dry.out).toEqual([expect.stringMatching(new RegExp(`^dry run: would approve ${a2?.requestId ?? ''}  ${M2.key}`))]);
    expect(await inbox.approvedKeys([M2.key])).toEqual(new Set());

    const one = io(path);
    expect(await approveMain([M2.key, '--reason', 'unreachable branch'], one.io)).toBe(0);
    expect(one.out).toEqual([`approved ${a2?.requestId ?? ''} (mutant ${M2.key}) by yash: unreachable branch`]);
    expect(await new ApprovalInbox(path).approvedKeys([M1.key, M2.key])).toEqual(new Set([M2.key]));

    // An approval always carries the person's own reason: the morning report shows it, never a blanket "harmless".
    const noReason = io(path);
    expect(await approveMain(['--all'], noReason.io)).toBe(2);
    expect(noReason.err[0]).toMatch(/^say why with --reason/);
    expect(await new ApprovalInbox(path).approvedKeys([M1.key])).toEqual(new Set());

    const all = io(path);
    expect(await approveMain(['--all', '--reason', 'only reachable by switching test mode'], all.io)).toBe(0);
    expect(all.out).toEqual([`approved ${a1?.requestId ?? ''} (mutant ${M1.key}) by yash: only reachable by switching test mode`]);
    const empty = io(path);
    expect(await approveMain([], empty.io)).toBe(0);
    expect(empty.out).toEqual(['nothing waits for approval']);
  });

  it('refuses unknown names and bad flags', async () => {
    const path = join(dir, 'refuse.json');
    const unknown = io(path);
    expect(await approveMain(['nope'], unknown.io)).toBe(1);
    expect(unknown.err).toEqual(['nope: no pending request has this id or mutant key']);
    const both = io(path);
    expect(await approveMain(['--all', 'x'], both.io)).toBe(2);
    expect(both.err[0]).toBe(`--all approves everything; name no requests with it\n${APPROVE_USAGE}`);
    const bad = io(path);
    expect(await approveMain(['--nope'], bad.io)).toBe(2);
  });
});
