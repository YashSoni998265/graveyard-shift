// The Discord post (multipart, with the voice note attached, within Discord's limits) and the voice note the Reporter
// reads in one voice (macOS say at 170 words a minute, at most 45 s, + afconvert at 64 kbps).
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DISCORD_MAX_CHARS, DISCORD_MAX_EMBED_CHARS, DISCORD_MAX_FILE_BYTES, discordPayload, postToDiscord } from '../../src/tools/discord.ts';
import { DEFAULT_VOICE, MAC_DEFAULT_VOICE, VOICE_FILE, VOICE_MAX_SECONDS, VOICE_RATE, makeVoiceNote, nextToDrop, readWave, waveSeconds } from '../../src/tools/voice.ts';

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

  it("posts without a voice note over Discord's 10 MiB, and says so", async () => {
    const big = join(dir, 'big.m4a');
    writeFileSync(big, Buffer.alloc(DISCORD_MAX_FILE_BYTES + 1));
    const bodies: FormData[] = [];
    const fakeFetch = ((_url: string, init: { body: FormData }) => (bodies.push(init.body), Promise.resolve(new Response(null, { status: 204 })))) as unknown as typeof fetch;
    expect(await postToDiscord({ webhookUrl: 'https://discord.example/hook', content: 'x', attachmentPath: big, fetch: fakeFetch })).toEqual({
      ok: true,
      status: 204,
      attachmentSkipped: "big.m4a is 10.0 MiB, over Discord's 10 MiB",
    });
    expect(bodies[0]?.get('files[0]')).toBeNull();
  });
});

describe('discordPayload', () => {
  it("keeps a message within Discord's 2000 characters as it is", () => {
    expect(discordPayload('short')).toEqual({ content: 'short' });
  });

  it('keeps whole lines in the content and the rest in one embed of the same message, its links without <>', () => {
    const lines = [...Array.from({ length: 30 }, (_, index) => `line ${String(index)} ${'x'.repeat(90)}`), '\u2705 [#4](<https://github.com/o/a/pull/4>)'];
    const payload = discordPayload(lines.join('\n'));
    expect(payload.content.length).toBeLessThanOrEqual(DISCORD_MAX_CHARS);
    expect(payload.content.endsWith('x')).toBe(true);
    const embed = payload.embeds?.[0]?.description ?? '';
    expect(`${payload.content}\n${embed}`).toBe(lines.join('\n').replace('(<https://github.com/o/a/pull/4>)', '(https://github.com/o/a/pull/4)'));
    expect(payload.embeds).toHaveLength(1);
    expect(discordPayload('y'.repeat(9000)).embeds).toBeUndefined();
    const long = discordPayload(`a\n${'z'.repeat(2000)}\n${'w'.repeat(5000)}`);
    expect(long.embeds?.[0]?.description?.length).toBe(DISCORD_MAX_EMBED_CHARS);
  });

  it('sends the link card under the text, after any overflow of the text', () => {
    const card = { title: 'links', color: 1, fields: [{ name: '\u2705 Ready to merge', value: '**actual** [#9](https://github.com/o/actual/pull/9)' }] };
    expect(discordPayload('short', [card])).toEqual({ content: 'short', embeds: [card] });
    const over = discordPayload(`${'a'.repeat(1999)}\nrest`, [card]);
    expect(over.embeds).toEqual([{ description: 'rest' }, card]);
  });
});

/** A WAVE file of silence: 16-bit mono at 22050 Hz, as `say` writes it. */
function wave(seconds: number): Buffer {
  const data = Buffer.alloc(Math.round(seconds * 22050) * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(22050, 24);
  header.writeUInt32LE(44100, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** A fake `say` whose every line of the script runs `secondsPerLine` s, a voice in `missing` not installed; and a fake afconvert. */
function fakeSay(seen: string[][], secondsPerLine: number, missing: readonly string[] = [], scripts: string[] = []) {
  return (command: readonly string[]): Promise<{ exitCode: number; output: string }> => {
    seen.push([...command]);
    if (command[0] === 'say') {
      const voice = command[1] === '-v' ? command[2] : undefined;
      if (voice !== undefined && missing.includes(voice)) return Promise.resolve({ exitCode: 1, output: `Voice \`${voice}' not found.` });
      const script = readFileSync(command[command.indexOf('-f') + 1] ?? '', 'utf8');
      scripts.push(script);
      writeFileSync(command[command.indexOf('-o') + 1] ?? '', wave(script.trim().split('\n').length * secondsPerLine));
    } else {
      writeFileSync(command.at(-1) ?? '', 'sound');
    }
    return Promise.resolve({ exitCode: 0, output: '' });
  };
}

const LINES = [
  { text: 'Good morning.', keep: true },
  { text: 'We clocked in.', drop: 2 },
  { text: 'We fixed 2 issues.', keep: true },
  { text: 'The hard part.', drop: 1 },
  { text: 'Have a good morning.', drop: 3 },
];

describe('makeVoiceNote', () => {
  it('is skipped with a reason off macOS', async () => {
    expect(await makeVoiceNote({ lines: LINES, dir, platform: 'linux' })).toEqual({ made: false, why: 'the voice note needs macOS say and afconvert' });
  });

  it('reads the whole script in one voice at 170 words a minute, encodes it at 64 kbps, and keeps only the .m4a', async () => {
    const commands: string[][] = [];
    const scripts: string[] = [];
    const result = await makeVoiceNote({ lines: LINES, voice: 'Samantha', dir, platform: 'darwin', run: fakeSay(commands, 2, [], scripts) });
    expect(result).toEqual({ made: true, path: join(dir, VOICE_FILE), seconds: 10, voice: 'Samantha', spoken: LINES.map((line) => line.text) });
    expect(commands.map((command) => command.slice(0, 5))).toEqual([
      ['say', '-v', 'Samantha', '-r', '170'],
      ['afconvert', '-f', 'm4af', '-d', 'aac'],
    ]);
    expect(commands[1]?.slice(5, 7)).toEqual(['-b', '64000']);
    expect(scripts).toEqual([`${LINES.map((line) => line.text).join('\n')}\n`]);
    expect(readdirSync(dir).filter((name) => name.startsWith('morning-report') && name !== VOICE_FILE)).toEqual([]);
    expect(VOICE_RATE).toBe(170);

    const failing = await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run: () => Promise.resolve({ exitCode: 1, output: 'no voice' }) });
    expect(failing).toEqual({ made: false, why: 'say failed: no voice' });
  });

  it("reads it in Samantha's voice by default, and in the Mac's default voice when the voice is not installed, so the note is never lost", async () => {
    const commands: string[][] = [];
    expect(await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run: fakeSay(commands, 1) })).toMatchObject({ made: true, voice: DEFAULT_VOICE });
    expect(commands[0]?.slice(1, 3)).toEqual(['-v', 'Samantha']);
    const missing: string[][] = [];
    const result = await makeVoiceNote({ lines: LINES, voice: 'Nobody', dir, platform: 'darwin', run: fakeSay(missing, 1, ['Nobody']) });
    expect(result).toMatchObject({ made: true, voice: MAC_DEFAULT_VOICE, missingVoice: 'Nobody' });
    expect(missing.filter((command) => command[0] === 'say').map((command) => command.slice(1, 3))).toEqual([
      ['-v', 'Nobody'],
      ['-r', '170'],
    ]);
  });

  it('leaves out the least important line, never reading faster, until it fits in 45 seconds; never the lines to keep', async () => {
    const commands: string[][] = [];
    // 10 s a line: 50 s, then 40 s without the sign-off (the highest rank).
    const result = await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run: fakeSay(commands, 10) });
    expect(result).toMatchObject({ made: true, seconds: 40, dropped: ['Have a good morning.'], spoken: ['Good morning.', 'We clocked in.', 'We fixed 2 issues.', 'The hard part.'] });
    expect(commands.filter((command) => command[0] === 'say').map((command) => command[command.indexOf('-r') + 1])).toEqual(['170', '170']);
    // 25 s a line: only the two lines to keep are left, and they are still read, at 50 s, rather than lost or sped up.
    const long = await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run: fakeSay([], 25) });
    expect(long).toMatchObject({ made: true, seconds: 50, spoken: ['Good morning.', 'We fixed 2 issues.'], dropped: ['Have a good morning.', 'We clocked in.', 'The hard part.'] });
    expect(VOICE_MAX_SECONDS).toBe(45);
  });

  it('picks the next line to leave out by its rank, the later one on a tie, and none when only lines to keep are left', () => {
    expect(nextToDrop(LINES)).toBe(4);
    expect(nextToDrop([{ text: 'a', drop: 1 }, { text: 'b', drop: 1 }])).toBe(1);
    expect(nextToDrop([{ text: 'a', keep: true }])).toBe(-1);
  });

  it('measures a WAVE file, and knows one that is not', () => {
    expect(waveSeconds(wave(1.5))).toBe(1.5);
    expect(() => readWave(Buffer.from('not a wave at all'))).toThrow('not a WAVE file');
  });

  it('gives say and afconvert absolute paths when the folder is named relatively, since they run inside it', async () => {
    const seen: { command: string[]; cwd: string }[] = [];
    const say = fakeSay([], 1);
    const run = (command: readonly string[], cwd: string): Promise<{ exitCode: number; output: string }> => {
      seen.push({ command: [...command], cwd });
      return say(command);
    };
    const relativeDir = relative(process.cwd(), dir);
    const result = await makeVoiceNote({ lines: LINES, dir: relativeDir, platform: 'darwin', run });
    expect(result).toMatchObject({ made: true, path: join(dir, VOICE_FILE) });
    for (const { command, cwd } of seen) {
      expect(cwd).toBe(dir);
      expect(command.filter((word) => word.includes('morning-report')).every((path) => isAbsolute(path))).toBe(true);
    }
  });
});
