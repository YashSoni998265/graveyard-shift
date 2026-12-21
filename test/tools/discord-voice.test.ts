// The Discord post (multipart, with the voice note attached, within Discord's limits) and the voice note read out by
// the crew (macOS say in each role's voice, joined, + afconvert).
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DISCORD_MAX_CHARS, DISCORD_MAX_EMBED_CHARS, DISCORD_MAX_FILE_BYTES, discordPayload, postToDiscord } from '../../src/tools/discord.ts';
import { VOICE_FILE, VOICE_MAX_SECONDS, joinWaves, makeVoiceNote, readWave } from '../../src/tools/voice.ts';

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
    expect(long.embeds?.[0]?.description.length).toBe(DISCORD_MAX_EMBED_CHARS);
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

/** A fake `say` whose every line runs `secondsPerLine(rate)`, a voice in `missing` not installed; and a fake afconvert. */
function fakeSay(seen: string[][], secondsPerLine: (rate: number) => number, missing: readonly string[] = []) {
  return (command: readonly string[]): Promise<{ exitCode: number; output: string }> => {
    seen.push([...command]);
    if (command[0] === 'say') {
      const voice = command[1] === '-v' ? command[2] : undefined;
      if (voice !== undefined && missing.includes(voice)) return Promise.resolve({ exitCode: 1, output: `Voice \`${voice}' not found.` });
      const rate = Number(command[command.indexOf('-r') + 1]);
      writeFileSync(command[command.indexOf('-o') + 1] ?? '', wave(secondsPerLine(rate)));
    } else {
      writeFileSync(command.at(-1) ?? '', 'sound');
    }
    return Promise.resolve({ exitCode: 0, output: '' });
  };
}

const LINES = [
  { voice: 'Samantha', text: 'Scout here.' },
  { voice: 'Fred', text: 'Gatekeeper here. Beep boop.' },
];

describe('makeVoiceNote', () => {
  it('is skipped with a reason off macOS', async () => {
    expect(await makeVoiceNote({ lines: LINES, dir, platform: 'linux' })).toEqual({ made: false, why: 'the voice note needs macOS say and afconvert' });
  });

  it('reads each line in its own voice, joins them with a pause, converts it with afconvert, and keeps only the .m4a', async () => {
    const commands: string[][] = [];
    const run = fakeSay(commands, () => 2);
    const result = await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run });
    expect(result).toEqual({ made: true, path: join(dir, VOICE_FILE), seconds: 4.3 });
    expect(commands.map((command) => command.slice(0, 3))).toEqual([
      ['say', '-v', 'Samantha'],
      ['say', '-v', 'Fred'],
      ['afconvert', '-f', 'm4af'],
    ]);
    expect(readdirSync(dir).filter((name) => name.startsWith('morning-report') && name !== VOICE_FILE)).toEqual([]);

    const failing = await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run: () => Promise.resolve({ exitCode: 1, output: 'no voice' }) });
    expect(failing).toEqual({ made: false, why: 'say failed: no voice' });
  });

  it("reads a line in the system's own voice when its voice is not installed, and says which", async () => {
    const commands: string[][] = [];
    const result = await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run: fakeSay(commands, () => 1, ['Fred']) });
    expect(result).toMatchObject({ made: true, missingVoices: ['Fred'] });
    expect(commands.filter((command) => command[0] === 'say').map((command) => command[1])).toEqual(['-v', '-v', '-r']);
  });

  it('reads it again faster when the first take runs past 30 seconds, and gives up when even that is too long', async () => {
    const commands: string[][] = [];
    // 16 s a line at 185 words a minute: 32.3 s in all; aiming at 27 s with the 0.3 s pause kept: 185 \u00d7 32 / 26.7 = 222.
    const result = await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run: fakeSay(commands, (rate) => (16 * 185) / rate) });
    expect(result).toMatchObject({ made: true, seconds: 27 });
    expect(result.made && (result.seconds ?? 99)).toBeLessThanOrEqual(VOICE_MAX_SECONDS);
    expect(commands.filter((command) => command[0] === 'say').map((command) => command[command.indexOf('-r') + 1])).toEqual(['185', '185', '222', '222']);
    // A take just under 28 s is kept as it is.
    const kept = await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run: fakeSay([], () => 13.8) });
    expect(kept).toMatchObject({ made: true, seconds: 27.9 });
    const slow = await makeVoiceNote({ lines: LINES, dir, platform: 'darwin', run: fakeSay([], () => 40) });
    expect(slow).toEqual({ made: false, why: 'the script runs 80.3 s even read fast, over 30 s' });
  });

  it('joins only lines recorded in one format', () => {
    const odd = readWave(wave(1));
    expect(() => joinWaves([odd, { format: Buffer.from(odd.format).fill(7, 4, 8), data: odd.data }])).toThrow('the lines were recorded in different formats');
    expect(() => readWave(Buffer.from('not a wave at all'))).toThrow('not a WAVE file');
  });

  it('gives say and afconvert absolute paths when the folder is named relatively, since they run inside it', async () => {
    const seen: { command: string[]; cwd: string }[] = [];
    const say = fakeSay([], () => 1);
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
