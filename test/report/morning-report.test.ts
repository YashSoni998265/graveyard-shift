// Writing a run's morning report: the file, the Discord post with the voice note when the webhook is set (and quietly
// nothing when it is not), and `npm run report` for any finished run.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secrets } from '../../src/env.ts';
import { REPORT_USAGE, reportMain } from '../../src/report.ts';
import { type MorningReportOptions, describeReport, spokenLines, withoutHome, writeMorningReport } from '../../src/report/morning-report.ts';
import { ApprovalInbox } from '../../src/state/approvals.ts';
import type { DiscordPost } from '../../src/tools/discord.ts';
import type { EmailPost } from '../../src/tools/email.ts';
import type { VoiceOptions } from '../../src/tools/voice.ts';
import { shortReport } from '../../src/report/short.ts';
import { WAITING, writeRun } from '../helpers/run-fixture.ts';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-morning-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A voice note made without macOS `say`: it writes a stand-in file where the real one goes. */
function fakeVoice(voices: VoiceOptions[] = []): NonNullable<MorningReportOptions['makeVoiceNote']> {
  return (voice) => {
    voices.push(voice);
    const path = join(voice.dir, 'morning-report.m4a');
    writeFileSync(path, 'audio');
    return Promise.resolve({ made: true, path });
  };
}

function options(runDir: string, extra: Partial<MorningReportOptions> = {}): MorningReportOptions {
  return { runDir, secrets: new Secrets({}), model: 'claude-opus-5-5', webhookEnv: 'DISCORD_WEBHOOK_URL', useModel: false, makeVoiceNote: fakeVoice(), ...extra };
}

describe('writeMorningReport', () => {
  it('saves the report, its short version and the voice note even with no webhook set, and posts nothing', async () => {
    const runDir = writeRun(join(root, 'quiet'));
    const posts: DiscordPost[] = [];
    const voices: VoiceOptions[] = [];
    const result = await writeMorningReport(options(runDir, { postToDiscord: (post) => (posts.push(post), Promise.resolve({ ok: true })), makeVoiceNote: fakeVoice(voices) }));
    expect(readFileSync(join(runDir, 'morning-report.md'), 'utf8')).toBe(result.markdown);
    expect(readFileSync(join(runDir, 'morning-report-short.md'), 'utf8')).toBe(`${result.discord}\n`);
    expect(result.shortPath).toBe(join(runDir, 'morning-report-short.md'));
    expect(existsSync(join(runDir, 'morning-report.m4a'))).toBe(true);
    expect(voices.map((voice) => voice.lines)).toEqual([spokenLines(shortReport(result.facts), result.discord)]);
    expect(readFileSync(join(runDir, 'morning-report-voice.txt'), 'utf8')).toBe(`${result.voiceLines.join('\n')}\n`);
    expect(result.voiceLines[0]).toBe("Hello, this is the Graveyard Shift's Reporter.");
    expect(readFileSync(join(runDir, 'morning-report-email.html'), 'utf8')).toMatch(/<a href="https:\/\/github.com\/o\/cron\/pull\/4" style="[^"]+">#4<\/a>/);
    // The Discord message as it would be posted: its text and its card of links, within Discord's limits.
    expect(JSON.parse(readFileSync(join(runDir, 'morning-report-discord.json'), 'utf8'))).toEqual({ content: result.discord, embeds: result.embeds });
    expect(result.discordProblems).toEqual([]);
    expect(result.notPosted).toBe('DISCORD_WEBHOOK_URL is not set');
    expect(posts).toEqual([]);
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).toMatch(
      /^morning report written: \S+morning-report\.md \(facts-only wording \(the Reporter agent was not asked \(--no-model\)\)\); not posted: DISCORD_WEBHOOK_URL is not set; not emailed: RESEND_API_KEY and REPORT_EMAIL_TO are not both set; saved morning-report-short\.md \(\d+ characters\), morning-report-discord\.json, morning-report\.m4a, morning-report-voice\.txt and morning-report-email\.html beside it$/,
    );
  });

  it('saves the short version with --no-post too, and says why there is no voice note where it cannot be made', async () => {
    const runDir = writeRun(join(root, 'no-post'));
    const result = await writeMorningReport(options(runDir, { post: false, makeVoiceNote: () => Promise.resolve({ made: false, why: 'the voice note needs macOS say and afconvert' }) }));
    expect(existsSync(join(runDir, 'morning-report-short.md'))).toBe(true);
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).toMatch(
      /; not posted: posting is off \(--no-post\); not emailed: posting is off \(--no-post\); saved morning-report-short\.md \(\d+ characters\), morning-report-discord\.json, morning-report-voice\.txt and morning-report-email\.html beside it; no voice note \(the voice note needs macOS say and afconvert\)$/,
    );
  });

  it('says why nothing was posted in the words it is given: a test run posts nothing, with or without --no-post', async () => {
    const runDir = writeRun(join(root, 'test-run'));
    const result = await writeMorningReport(
      options(runDir, { post: false, notPostedWhy: 'a test run posts nothing', makeVoiceNote: () => Promise.resolve({ made: false, why: 'the voice note needs macOS say and afconvert' }) }),
    );
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).toContain('; not posted: a test run posts nothing; not emailed: a test run posts nothing; ');
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).not.toContain('--no-post');
  });

  it('writes the rest of the report, the short version and the voice note when one part of the facts cannot be worked out', async () => {
    const runDir = writeRun(join(root, 'bad-survey'));
    writeFileSync(join(runDir, 'survey.json'), '{ "files": [');
    const voices: VoiceOptions[] = [];
    const result = await writeMorningReport(options(runDir, { makeVoiceNote: fakeVoice(voices) }));
    const report = readFileSync(join(runDir, 'morning-report.md'), 'utf8');
    expect(report).toMatch(/<summary>\ud83e\uddea The test-strength map<\/summary>\n\nCould not work out the test-strength map \(.*JSON.*\); \[night\.log\]\(night\.log\) has the run's own lines\.\n\n<\/details>/);
    expect(report).toContain('- **1 pull request ready to merge**, for 2 SonarQube issues; SonarQube confirms a fix after the merge');
    expect(readFileSync(join(runDir, 'morning-report-short.md'), 'utf8')).toContain('### \ud83d\ude4b Needs you \u00b7 about 10 min');
    expect(existsSync(join(runDir, 'morning-report.m4a'))).toBe(true);
    expect(voices).toHaveLength(1);
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).toMatch(/; could not work out the test-strength map \(.*\), and the report says so where they go$/);
  });

  it('falls back to the facts-only words when the Reporter throws', async () => {
    const runDir = writeRun(join(root, 'reporter-throws'));
    const result = await writeMorningReport(options(runDir, { useModel: true, words: () => Promise.reject(new Error('model gone')) }));
    expect(result.wordsBy).toBe('facts');
    expect(result.wordsWhy).toBe('the Reporter agent could not run: model gone');
    expect(existsSync(join(runDir, 'morning-report-short.md'))).toBe(true);
  });

  it('writes a bare report that says it failed, why, and links night.log when even the facts fail', async () => {
    const runDir = join(root, 'no-events');
    mkdirSync(runDir);
    writeFileSync(join(runDir, 'events.jsonl'), '');
    await expect(writeMorningReport(options(runDir))).rejects.toThrow(/has no events: is this a run folder\? \(a bare morning-report\.md says so\)$/);
    const bare = readFileSync(join(runDir, 'morning-report.md'), 'utf8');
    expect(bare).toMatch(/^# Morning report: no-events\n\n> The morning report failed: \S+ has no events: is this a run folder\?\n/);
    expect(bare).toContain('[night.log](night.log)');
    expect(bare).not.toContain(homedir());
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
        voice: 'Moira',
        useModel: true,
        words: () => Promise.resolve({ by: 'agent', words: { headline: 'Morning! 2 issues fixed, 1 pull request for you.' } }),
        postToDiscord: (post) => (posts.push(post), Promise.resolve({ ok: true, status: 200 })),
        makeVoiceNote: fakeVoice(voices),
      }),
    );
    expect(result.markdown).toContain('> Morning! 2 issues fixed, 1 pull request for you.');
    expect(result.markdown).toContain('approved by a person (yash, ');
    expect(posts).toEqual([{ webhookUrl: 'https://discord.example/hook', content: result.discord, embeds: result.embeds, attachmentPath: join(runDir, 'morning-report.m4a') }]);
    expect(result.embeds[0]?.fields?.[0]).toEqual({ name: '\u2705 Ready to merge', value: '**cron** [#4](https://github.com/o/cron/pull/4)' });
    // The voice from graveyard.yml's report.voice; a person approved the planted bug since: 1 thing needs you now.
    expect(voices[0]?.voice).toBe('Moira');
    expect(voices[0]?.lines.map((line) => line.text)).toContain('Needs you, about 10 minutes: review and merge 1 pull request.');
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).toMatch(
      /\(words by the Reporter agent, every number checked against the facts\); posted to Discord with the voice note; not emailed: RESEND_API_KEY and REPORT_EMAIL_TO are not both set; saved morning-report-short\.md \(\d+ characters\), morning-report-discord\.json, morning-report\.m4a, /,
    );
  });

  it('emails the short version as an HTML email through Resend, with the voice note attached, never showing the key or the address', async () => {
    const runDir = writeRun(join(root, 'emailed'));
    const emails: EmailPost[] = [];
    const secrets = new Secrets({ RESEND_API_KEY: 're_secret_key', REPORT_EMAIL_TO: 'me@example.com' });
    const result = await writeMorningReport(options(runDir, { secrets, sendEmail: (post) => (emails.push(post), Promise.resolve({ ok: true, status: 200 })) }));
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ apiKey: 're_secret_key', to: 'me@example.com', subject: '\u2600\ufe0f Morning report, Sat 19 Dec: 1 pull request ready to merge, 1 planted bug to decide on' });
    expect(emails[0]?.text).toBe(`${result.discord}\n`);
    expect(emails[0]?.html).toBe(readFileSync(join(runDir, 'morning-report-email.html'), 'utf8'));
    expect(emails[0]?.attachments).toEqual([{ filename: 'morning-report.m4a', path: join(runDir, 'morning-report.m4a') }]);
    expect(emails[0]?.from).toBeUndefined();
    const line = describeReport(result, 'DISCORD_WEBHOOK_URL');
    expect(line).toContain('; emailed the digest; ');
    expect(line).not.toMatch(/re_secret_key|me@example\.com/);
  });

  it('never fails the report when the email fails, and says why without the key or the address', async () => {
    const runDir = writeRun(join(root, 'email-fails'));
    const secrets = new Secrets({ RESEND_API_KEY: 're_secret_key', REPORT_EMAIL_TO: 'me@example.com', REPORT_EMAIL_FROM: 'Crew <crew@example.org>' });
    const refused = await writeMorningReport(options(runDir, { secrets, sendEmail: () => Promise.resolve({ ok: false, status: 403, error: 'Resend answered 403: domain not verified' }) }));
    expect(existsSync(join(runDir, 'morning-report.md'))).toBe(true);
    expect(describeReport(refused, 'DISCORD_WEBHOOK_URL')).toContain('; email failed (the report stands): Resend answered 403: domain not verified; ');
    const thrown = await writeMorningReport(options(runDir, { secrets, sendEmail: () => Promise.reject(new Error('boom for me@example.com with re_secret_key')) }));
    expect(thrown.emailed).toEqual({ ok: false, error: 'boom for <hidden> with <hidden>' });
    expect(thrown.markdown).toBe(refused.markdown);
  });

  it('leaves out of the voice note a line holding a number the short version does not say, but says the fixes and what needs you in plain words', async () => {
    const runDir = writeRun(join(root, 'voice-numbers'));
    const result = await writeMorningReport(options(runDir));
    const short = shortReport(result.facts);
    expect(spokenLines(short, result.discord).map((line) => line.topic)).toEqual(['opening', 'done', 'done', 'done', 'wrong', 'wrong', 'needs', 'signoff']);
    expect(spokenLines(short, 'no numbers at all').map((line) => line.text)).toEqual([
      "Hello, this is the Graveyard Shift's Reporter.",
      'What was done is in the written report.',
      'What went wrong is in the written report.',
      'What needs you is in the written report.',
      'The written report has every detail. Have a good day.',
    ]);
  });

  it('names the failed check in its own words, read from GitHub when the records do not keep it, and says when it is written again', async () => {
    const runDir = writeRun(join(root, 'rewritten'));
    // Like Run 3's #15: watch mode read it last, and the check failed while the gate passed with no open issue.
    const log = (line: object): void => {
      writeFileSync(join(runDir, 'events.jsonl'), `${readFileSync(join(runDir, 'events.jsonl'), 'utf8')}${JSON.stringify(line)}\n`);
    };
    log({
      at: new Date(2026, 11, 19, 10, 6).toISOString(),
      role: 'watch',
      type: 'watch.pr',
      message: '#4 (src/a.ts) at 88a2a4e: FAILED (1 of 2 checks passed; "Tests, mutants and SonarQube Cloud" failure; SonarQube gate OK; 0 open issues); 0 comments by people',
      data: { fileId: 'cron-a', prNumber: 4, state: 'failed', headSha: '88a2a4ebbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', reviewComments: 0 },
    });
    log({ at: new Date(2026, 11, 19, 10, 7).toISOString(), role: 'reporter', type: 'budget.charge', message: 'budget: charged $0.270616', data: { provider: 'reporter-claude-opus-5-5', usdMicros: 270_616 } });
    log({ at: new Date(2026, 11, 19, 10, 8).toISOString(), role: 'reporter', type: 'report.written', message: 'morning report written', data: { posted: true } });
    const asked: unknown[] = [];
    const result = await writeMorningReport(
      options(runDir, {
        now: () => new Date(2026, 11, 19, 10, 40),
        readCheckWhy: (check) => (asked.push(check), Promise.resolve('Stryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step.')),
      }),
    );
    expect(asked).toEqual([{ repo: 'github.com/o/cron', prUrl: 'https://github.com/o/cron/pull/4', sha: '88a2a4ebbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', name: 'Tests, mutants and SonarQube Cloud' }]);
    expect(result.discord).toContain(
      '- [cron #4](<https://github.com/o/cron/pull/4>): the check \u201cTests, mutants and SonarQube Cloud\u201d failed: \u201cStryker did not finish on the changed lines (time limit 10 minutes, or an error); see its step\u201d',
    );
    expect(result.discord).toContain("- SonarQube's quality gate passed on the 1 pull request");
    expect(result.discord).toContain('\n-# Written again at 10:40 from the run\'s records; first sent at 10:08.');
    // The Reporter's own call counts in the cost and in its hour.
    expect(result.facts.cost.totalUsd).toBeCloseTo(0.5 + 0.003 + 0.2706, 4);
    expect(result.facts.hours.find((hour) => hour.hour === '10:00')?.agentCalls.reporter).toBe(1);
  });

  it('saves the script as the voice note read it, without the lines it left out to fit, and says which', async () => {
    const runDir = writeRun(join(root, 'voice-dropped'));
    const result = await writeMorningReport(
      options(runDir, {
        makeVoiceNote: (voice) => {
          const path = join(voice.dir, 'morning-report.m4a');
          writeFileSync(path, 'audio');
          const spoken = voice.lines.slice(0, -1).map((line) => line.text);
          return Promise.resolve({ made: true, path, seconds: 44.8, voice: "the Mac's default voice", missingVoice: 'Samantha', spoken, dropped: [voice.lines.at(-1)?.text ?? ''] });
        },
      }),
    );
    expect(readFileSync(join(runDir, 'morning-report-voice.txt'), 'utf8')).not.toContain('Have a good day.');
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).toContain(
      "morning-report.m4a (44.8 s, read by the Mac's default voice); Samantha is not installed, so the Mac's default voice read it; left out to fit in 45 s: “The written report has every detail. Have a good day.”, ",
    );
  });

  it('waits for the network when the Discord post or the email fails because it is down, then sends again; never fails the report', async () => {
    const runDir = writeRun(join(root, 'network-down'));
    const waits: string[][] = [];
    const network = { waitForNetwork: (what: string, error: string) => (waits.push([what, error]), Promise.resolve(true)) };
    const posts: DiscordPost[] = [];
    const emails: EmailPost[] = [];
    const secrets = new Secrets({ DISCORD_WEBHOOK_URL: 'https://discord.example/hook', RESEND_API_KEY: 're_secret_key', REPORT_EMAIL_TO: 'me@example.com' });
    const result = await writeMorningReport(
      options(runDir, {
        secrets,
        network,
        postToDiscord: (post) => (posts.push(post), Promise.resolve(posts.length === 1 ? { ok: false, error: 'fetch failed' } : { ok: true, status: 204 })),
        sendEmail: (post) => {
          emails.push(post);
          return emails.length === 1 ? Promise.reject(new Error('getaddrinfo ENOTFOUND api.resend.com')) : Promise.resolve({ ok: true, status: 200 });
        },
      }),
    );
    expect(result.posted).toEqual({ ok: true, status: 204 });
    expect(result.emailed).toEqual({ ok: true, status: 200 });
    expect(posts).toHaveLength(2);
    expect(emails).toHaveLength(2);
    expect(waits.map(([what]) => what)).toEqual(['the Discord post', 'the email digest']);

    // Still down after the wait: the failure is said, and the report stands.
    const down = { waitForNetwork: () => Promise.resolve(false) };
    const stillDown = await writeMorningReport(options(runDir, { secrets, network: down, postToDiscord: () => Promise.resolve({ ok: false, error: 'fetch failed' }), sendEmail: () => Promise.resolve({ ok: false, error: 'fetch failed' }) }));
    expect(stillDown.posted).toEqual({ ok: false, error: 'fetch failed' });
    expect(describeReport(stillDown, 'DISCORD_WEBHOOK_URL')).toContain('; Discord post failed: fetch failed; email failed (the report stands): fetch failed; ');
    // A failure that is not the network's is not waited for.
    const refusedWaits: string[] = [];
    const counting = { waitForNetwork: (what: string) => (refusedWaits.push(what), Promise.resolve(true)) };
    await writeMorningReport(options(runDir, { secrets, network: counting, postToDiscord: () => Promise.resolve({ ok: false, status: 404, error: 'Discord answered 404' }), sendEmail: () => Promise.resolve({ ok: true }) }));
    expect(refusedWaits).toEqual([]);
  });

  it("asks the Reporter with the report's network wait, and keeps the stop reason when its answer was cut off", async () => {
    const runDir = writeRun(join(root, 'cut-off'));
    const network = { waitForNetwork: () => Promise.resolve(true) };
    const seen: unknown[] = [];
    const result = await writeMorningReport(
      options(runDir, {
        network,
        useModel: true,
        words: (facts) => {
          seen.push(facts.run);
          return Promise.resolve({ by: 'facts', words: { headline: 'x' }, why: "the Reporter agent's answer could not be read 2 times: it was cut off at its output limit (stop reason: max_tokens)", stopReason: 'max_tokens' });
        },
      }),
    );
    expect(seen).toEqual(['cut-off']);
    expect(result).toMatchObject({ wordsBy: 'facts', wordsStopReason: 'max_tokens' });
    expect(describeReport(result, 'DISCORD_WEBHOOK_URL')).toContain('(stop reason: max_tokens)');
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
        return writeMorningReport({ ...given, makeVoiceNote: fakeVoice() });
      },
    });
    expect(code).toBe(0);
    expect(seen[0]).toMatchObject({ runDir, model: 'claude-opus-5-5', webhookEnv: 'DISCORD_WEBHOOK_URL', voice: 'Samantha', useModel: false, post: false });
    expect(out[0]).toMatch(/^morning report written: .*; not posted: posting is off \(--no-post\); not emailed: posting is off \(--no-post\); saved morning-report-short\.md \(\d+ characters\), morning-report-discord\.json, morning-report\.m4a, /);
  });
});
