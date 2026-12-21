// The voice note (decision 23), read out by the Reporter: the whole script in one macOS voice (report.voice in
// graveyard.yml, Samantha by default; the Mac's own default voice when that one is not installed, so the note is never
// lost), at a natural 170 words a minute that never speeds up, and `afconvert` encodes it as a 64 kbps .m4a for
// Discord. It runs at most 45 seconds: a take that runs longer leaves out its least important line and is read again;
// the lines marked to keep (the fixes, what needs you) are never left out. Made on the machine that ran the night,
// with no paid service; on other systems it is skipped with a reason.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runProcess } from './process.ts';

export const VOICE_FILE = 'morning-report.m4a';
/** The longest the voice note may run. */
export const VOICE_MAX_SECONDS = 45;
/** `say`'s pace, in words per minute: natural, and never faster. */
export const VOICE_RATE = 170;
/** The voice when report.voice names none. */
export const DEFAULT_VOICE = 'Samantha';
/** The .m4a's bit rate: clear speech, far under Discord's 10 MiB. */
export const VOICE_BIT_RATE = 64_000;
/** One plain format to measure the take's length in. */
const DATA_FORMAT = 'LEI16@22050';

export interface SpokenLine {
  readonly text: string;
  /** Never left out (the fixes, what needs you). */
  readonly keep?: boolean;
  /** Of the other lines, the one with the highest rank is left out first. */
  readonly drop?: number;
}

export interface VoiceOptions {
  /** The script's lines, in order. */
  readonly lines: readonly SpokenLine[];
  /** The macOS voice that reads it all; DEFAULT_VOICE when none is given. */
  readonly voice?: string;
  /** The run folder: the note is written there as morning-report.m4a. */
  readonly dir: string;
  /** process.platform by default; tests pass their own. */
  readonly platform?: NodeJS.Platform;
  /** Runs a command; runProcess by default. */
  readonly run?: (command: readonly string[], cwd: string) => Promise<{ exitCode: number | null; output: string }>;
}

export type VoiceResult =
  | {
      readonly made: true;
      readonly path: string;
      readonly seconds?: number;
      /** The voice it was read in: the one asked for, or `the Mac's default voice`. */
      readonly voice?: string;
      /** The voice asked for, when it is not installed. */
      readonly missingVoice?: string;
      /** The lines it read, in order. */
      readonly spoken?: readonly string[];
      /** The lines left out to fit in 45 seconds. */
      readonly dropped?: readonly string[];
    }
  | { readonly made: false; readonly why: string };

export const MAC_DEFAULT_VOICE = "the Mac's default voice";

const defaultRun: NonNullable<VoiceOptions['run']> = (command, cwd) => runProcess(command, { cwd, timeoutMs: 120_000 });

/** A WAVE file's format chunk and its sound. */
export interface Wave {
  readonly format: Buffer;
  readonly data: Buffer;
}

/** Reads the `fmt ` and `data` chunks of a WAVE file. */
export function readWave(bytes: Buffer): Wave {
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a WAVE file');
  let format: Buffer | undefined;
  let data: Buffer | undefined;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString('ascii', at, at + 4);
    // A size past the end (a stream that never wrote it) means "the rest of the file".
    const size = Math.min(bytes.readUInt32LE(at + 4), bytes.length - at - 8);
    const body = bytes.subarray(at + 8, at + 8 + size);
    if (id === 'fmt ') format = body;
    if (id === 'data') data = body;
    at += 8 + size + (size % 2);
  }
  if (format === undefined || data === undefined) throw new Error('a WAVE file without its format or its sound');
  return { format, data };
}

/** How long a WAVE file runs, in seconds. */
export function waveSeconds(bytes: Buffer): number {
  const wave = readWave(bytes);
  return wave.data.length / wave.format.readUInt32LE(8);
}

/** The line to leave out next: the droppable one with the highest rank (the later one on a tie); -1 when none is left. */
export function nextToDrop(lines: readonly SpokenLine[]): number {
  let found = -1;
  lines.forEach((line, index) => {
    if (line.keep === true) return;
    const best = lines[found];
    if (found < 0 || best === undefined || (line.drop ?? 0) >= (best.drop ?? 0)) found = index;
  });
  return found;
}

/** Makes the voice note, or says why not. Never throws. */
export async function makeVoiceNote(options: VoiceOptions): Promise<VoiceResult> {
  if ((options.platform ?? process.platform) !== 'darwin') return { made: false, why: 'the voice note needs macOS say and afconvert' };
  if (options.lines.length === 0) return { made: false, why: 'there was nothing to say' };
  const run = options.run ?? defaultRun;
  // The commands run inside the folder, so every path is absolute: `npm run report -- runs/x` names it relatively.
  const dir = resolve(options.dir);
  const scriptPath = join(dir, 'morning-report.voice.txt');
  const wavePath = join(dir, 'morning-report.wav');
  const path = join(dir, VOICE_FILE);
  const asked = options.voice ?? DEFAULT_VOICE;
  let voice: string | undefined = asked;
  let lines = [...options.lines];
  const dropped: string[] = [];
  try {
    for (;;) {
      writeFileSync(scriptPath, `${lines.map((line) => line.text).join('\n')}\n`);
      const say = (name: string | undefined): Promise<{ exitCode: number | null; output: string }> =>
        run(['say', ...(name === undefined ? [] : ['-v', name]), '-r', String(VOICE_RATE), '--file-format=WAVE', `--data-format=${DATA_FORMAT}`, '-o', wavePath, '-f', scriptPath], dir);
      let said = await say(voice);
      if (said.exitCode !== 0 && voice !== undefined) {
        // The voice is not installed: the Mac's own default voice reads it, so the note is never lost.
        voice = undefined;
        said = await say(undefined);
      }
      if (said.exitCode !== 0) return { made: false, why: `say failed: ${said.output.trim().slice(0, 200)}` };
      const seconds = waveSeconds(readFileSync(wavePath));
      const drop = seconds > VOICE_MAX_SECONDS ? nextToDrop(lines) : -1;
      if (drop < 0) {
        const converted = await run(['afconvert', '-f', 'm4af', '-d', 'aac', '-b', String(VOICE_BIT_RATE), wavePath, path], dir);
        if (converted.exitCode !== 0) return { made: false, why: `afconvert failed: ${converted.output.trim().slice(0, 200)}` };
        return {
          made: true,
          path,
          seconds: Math.round(seconds * 10) / 10,
          voice: voice ?? MAC_DEFAULT_VOICE,
          ...(voice === undefined ? { missingVoice: asked } : {}),
          spoken: lines.map((line) => line.text),
          ...(dropped.length === 0 ? {} : { dropped }),
        };
      }
      // Too long: leave out the least important line, and read it again at the same pace.
      dropped.push(lines[drop]?.text ?? '');
      lines = lines.filter((_, index) => index !== drop);
    }
  } catch (error) {
    return { made: false, why: error instanceof Error ? error.message : String(error) };
  } finally {
    rmSync(wavePath, { force: true });
    rmSync(scriptPath, { force: true });
  }
}
