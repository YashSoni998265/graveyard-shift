// The Discord post (multipart, with the voice note attached) and the voice note (macOS say + afconvert).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DISCORD_MAX_CHARS, postToDiscord } from '../../src/tools/discord.ts';
import { VOICE_FILE, makeVoiceNote } from '../../src/tools/voice.ts';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-discord-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('postToDiscord', () => {
  it('posts the message with no pings and the voice note attached', async () => {
    const note = join(dir, 'note.m4a');
    writeFileSync(note, 'audio');
    const sent: { url: string; body: FormData }[] = [];
    const fakeFetch = ((url: string, init: { body: FormData }) => {
      sent.push({ url, body: init.body });
      return Promise.resolve(new Response(null, { status: 200 }));
    }) as unknown as typeof fetch;
    expect(await postToDiscord({ webhookUrl: 'https://discord.example/hook', content: 'x'.repeat(3000), attachmentPath: note, fetch: fakeFetch })).toEqual({ ok: true, status: 200 });
    const json = sent[0]?.body.get('payload_json');
    const payload = JSON.parse(typeof json === 'string' ? json : '{}') as { content: string; allowed_mentions: unknown };
    expect(payload.content).toHaveLength(DISCORD_MAX_CHARS);
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    const file = sent[0]?.body.get('files[0]');
    if (file === null || file === undefined || typeof file === 'string') throw new Error('expected the voice note attached');
    expect(file.name).toBe('note.m4a');
    expect(await file.text()).toBe('audio');
  });

  it('says why it failed, never showing the webhook', async () => {
    const refused = (() => Promise.resolve(new Response(null, { status: 404 }))) as unknown as typeof fetch;
    expect(await postToDiscord({ webhookUrl: 'https://discord.example/secret', content: 'x', fetch: refused })).toEqual({ ok: false, status: 404, error: 'Discord answered 404' });
    const broken = (() => Promise.reject(new Error('fetch to https://discord.example/secret failed'))) as unknown as typeof fetch;
    expect(await postToDiscord({ webhookUrl: 'https://discord.example/secret', content: 'x', fetch: broken })).toEqual({ ok: false, error: 'fetch to <webhook> failed' });
  });
});

describe('makeVoiceNote', () => {
  it('is skipped with a reason off macOS', async () => {
    expect(await makeVoiceNote({ script: 'hi', dir, platform: 'linux' })).toEqual({ made: false, why: 'the voice note needs macOS say and afconvert' });
  });

  it('reads the script with say, converts it with afconvert, and keeps only the .m4a', async () => {
    const commands: string[][] = [];
    const run = (command: readonly string[]): Promise<{ exitCode: number; output: string }> => {
      commands.push([...command]);
      if (command[0] === 'say') expect(readFileSync(command[2] ?? '', 'utf8')).toBe('Good morning.\n');
      writeFileSync(command.at(-1) ?? '', 'sound');
      return Promise.resolve({ exitCode: 0, output: '' });
    };
    const result = await makeVoiceNote({ script: 'Good morning.', dir, platform: 'darwin', run });
    expect(result).toEqual({ made: true, path: join(dir, VOICE_FILE) });
    expect(commands.map((command) => command[0])).toEqual(['say', 'afconvert']);
    expect(existsSync(join(dir, 'morning-report.aiff'))).toBe(false);
    expect(existsSync(join(dir, 'morning-report.voice.txt'))).toBe(false);

    const failing = await makeVoiceNote({ script: 'x', dir, platform: 'darwin', run: () => Promise.resolve({ exitCode: 1, output: 'no voice' }) });
    expect(failing).toEqual({ made: false, why: 'say failed: no voice' });
  });

  it('gives say and afconvert absolute paths when the folder is named relatively, since they run inside it', async () => {
    const seen: { command: string[]; cwd: string }[] = [];
    const run = (command: readonly string[], cwd: string): Promise<{ exitCode: number; output: string }> => {
      seen.push({ command: [...command], cwd });
      writeFileSync(command.at(-1) ?? '', 'sound');
      return Promise.resolve({ exitCode: 0, output: '' });
    };
    const relativeDir = relative(process.cwd(), dir);
    const result = await makeVoiceNote({ script: 'hi', dir: relativeDir, platform: 'darwin', run });
    expect(result).toEqual({ made: true, path: join(dir, VOICE_FILE) });
    for (const { command, cwd } of seen) {
      expect(cwd).toBe(dir);
      expect(command.filter((word) => word.includes('morning-report')).every((path) => isAbsolute(path))).toBe(true);
    }
  });
});
