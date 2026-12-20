// Writing a run's morning report: the file, the Discord post with the voice note when the webhook is set (and quietly
// nothing when it is not), and `npm run report` for any finished run.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secrets } from '../../src/env.ts';
import { REPORT_USAGE, reportMain } from '../../src/report.ts';
import { type MorningReportOptions, describeReport, withoutHome, writeMorningReport } from '../../src/report/morning-report.ts';
import { ApprovalInbox } from '../../src/state/approvals.ts';
import type { DiscordPost } from '../../src/tools/discord.ts';
import type { VoiceOptions } from '../../src/tools/voice.ts';
import { WAITING, writeRun } from '../helpers/run-fixture.ts';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-morning-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function options(runDir: string, extra: Partial<MorningReportOptions> = {}): MorningReportOptions {
  return { runDir, secrets: new Secrets({}), model: 'claude-opus-5-5', webhookEnv: 'DISCORD_WEBHOOK_URL', useModel: false, ...extra };
}

describe('writeMorningReport', () => {
  it('saves the report and, with no webhook set, posts nothing and makes no voice note', async () => {
    const runDir = writeRun(join(root, 'quiet'));
    const posts: DiscordPost[] = [];
    const result = await writeMorningReport(options(runDir, { postToDiscord: (post) => (posts.push(post), Promise.resolve({ ok: true })), makeVoiceNote: () => Promise.reject(new Error('no voice')) }));
    expect(readFileSync(join(runDir, 'morning-report.md'), 'utf8')).toBe(result.markdown);
    expect(result.notPosted).toBe('DISCORD_WEBHOOK_URL is not set');
    expect(posts).toEqual([]);
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).toMatch(/^morning report written: \S+morning-report\.md \(facts-only wording \(the Reporter agent was not asked \(--no-model\)\)\); not posted: DISCORD_WEBHOOK_URL is not set$/);
  });

  it("posts the short version with the voice note, the Reporter's words, and where each mutant stands in the inbox", async () => {
    const runDir = writeRun(join(root, 'posted'));
    const inbox = new ApprovalInbox(join(root, 'inbox.json'));
    const [asked] = await inbox.ask([{ key: WAITING.key, description: 'src/fields/CronField.ts:95:3 x', repo: 'github.com/o/cron' }]);
    await inbox.approve(asked?.requestId ?? '', 'yash', 'equivalent: line 106 sets it anyway');
    const posts: DiscordPost[] = [];
    const voices: VoiceOptions[] = [];
    const result = await writeMorningReport(
      options(runDir, {
        secrets: new Secrets({ DISCORD_WEBHOOK_URL: 'https://discord.example/hook' }),
        inbox,
        useModel: true,
        words: () => Promise.resolve({ by: 'agent', words: { headline: 'Morning! 12 bugs planted.' } }),
        postToDiscord: (post) => (posts.push(post), Promise.resolve({ ok: true, status: 200 })),
        makeVoiceNote: (voice) => (voices.push(voice), Promise.resolve({ made: true, path: join(runDir, 'morning-report.m4a') })),
      }),
    );
    expect(result.markdown).toContain('> Morning! 12 bugs planted.');
    expect(result.markdown).toContain('approved by a person (yash, ');
    expect(posts).toEqual([{ webhookUrl: 'https://discord.example/hook', content: result.discord, attachmentPath: join(runDir, 'morning-report.m4a') }]);
    expect(voices[0]?.script).toMatch(/^Morning! 12 bugs planted\. Needs you: 1 pull request to review\.$/);
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).toMatch(/\(words by the Reporter agent, every number checked against the facts\); posted to Discord with the voice note$/);
  });

  it('never shows a local home-folder path', () => {
    expect(withoutHome(`${homedir()}/x/runs/a`)).toBe('~/x/runs/a');
    expect(withoutHome('/x', '/')).toBe('/x');
  });
});

describe('npm run report', () => {
  function io(): { out: string[]; err: string[] } {
    return { out: [], err: [] };
  }

  it('needs one run folder with events.jsonl', async () => {
    const none = io();
    expect(await reportMain([], { out: (line) => none.out.push(line), err: (line) => none.err.push(line) })).toBe(2);
    expect(none.err).toEqual([REPORT_USAGE]);
    const wrong = io();
    expect(await reportMain([root], { out: (line) => wrong.out.push(line), err: (line) => wrong.err.push(line) })).toBe(2);
    expect(wrong.err[0]).toMatch(/has no events\.jsonl: name a run folder/);
    const bad = io();
    expect(await reportMain(['--nope'], { out: (line) => bad.out.push(line), err: (line) => bad.err.push(line) })).toBe(2);
  });

  it("writes the report with graveyard.yml's reporter model and webhook name", async () => {
    const runDir = writeRun(join(root, 'cli'));
    const seen: MorningReportOptions[] = [];
    const out: string[] = [];
    const code = await reportMain([runDir, '--no-model', '--no-post'], {
      out: (line) => out.push(line),
      err: () => undefined,
      secrets: new Secrets({}),
      inboxPath: join(root, 'cli-inbox.json'),
      write: (given) => {
        seen.push(given);
        return writeMorningReport(given);
      },
    });
    expect(code).toBe(0);
    expect(seen[0]).toMatchObject({ runDir, model: 'claude-opus-5-5', webhookEnv: 'DISCORD_WEBHOOK_URL', useModel: false, post: false });
    expect(out[0]).toMatch(/^morning report written: .*; not posted: posting is off \(--no-post\)$/);
  });
});
