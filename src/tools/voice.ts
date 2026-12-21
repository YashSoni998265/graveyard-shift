// The voice note (decision 23), read out by the crew itself: each role says its own line in its own macOS voice
// (`say -v`), the lines are joined into one recording with a short pause between speakers, and `afconvert` turns it
// into an .m4a for Discord. It must stay under 30 seconds: when the first take runs past 28, it is read again faster.
// Made on the machine that ran the night, with no paid service; on other systems it is skipped with a reason.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runProcess } from './process.ts';

export const VOICE_FILE = 'morning-report.m4a';
/** The longest the voice note may run. */
export const VOICE_MAX_SECONDS = 30;
/** A take longer than this is read again, aiming at VOICE_TARGET_SECONDS: room to spare under the limit. */
const VOICE_REDO_SECONDS = 28;
const VOICE_TARGET_SECONDS = 27;
/** `say`'s pace for the first take, in words per minute. */
export const VOICE_RATE = 185;
/** The fastest it reads a second take, so it still sounds like speech. */
const FASTEST_RATE = 260;
/** The pause between two speakers. */
const PAUSE_SECONDS = 0.3;
/** One format for every line, so the lines can be joined. */
const DATA_FORMAT = 'LEI16@22050';

export interface SpokenLine {
  /** The macOS voice; the system's own voice when it is not installed. */
  readonly voice?: string;
  readonly text: string;
}

export interface VoiceOptions {
  /** The lines in order, each in its own voice. */
  readonly lines: readonly SpokenLine[];
  /** The run folder: the note is written there as morning-report.m4a. */
  readonly dir: string;
  /** process.platform by default; tests pass their own. */
  readonly platform?: NodeJS.Platform;
  /** Runs a command; runProcess by default. */
  readonly run?: (command: readonly string[], cwd: string) => Promise<{ exitCode: number | null; output: string }>;
}

export type VoiceResult =
  | { readonly made: true; readonly path: string; readonly seconds?: number; readonly missingVoices?: readonly string[] }
  | { readonly made: false; readonly why: string };

const defaultRun: NonNullable<VoiceOptions['run']> = (command, cwd) => runProcess(command, { cwd, timeoutMs: 60_000 });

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

/** Bytes of sound per second. */
function byteRate(format: Buffer): number {
  return format.readUInt32LE(8);
}

/** The lines joined into one WAVE file, a pause between each two; and how long it runs. */
export function joinWaves(waves: readonly Wave[], pauseSeconds = PAUSE_SECONDS): { bytes: Buffer; seconds: number } {
  const [first] = waves;
  if (first === undefined) throw new Error('no lines to join');
  if (waves.some((wave) => !wave.format.equals(first.format))) throw new Error('the lines were recorded in different formats');
  const align = first.format.readUInt16LE(12);
  const pause = Buffer.alloc(Math.round((byteRate(first.format) * pauseSeconds) / align) * align);
  const data = Buffer.concat(waves.flatMap((wave, index) => (index === 0 ? [wave.data] : [pause, wave.data])));
  const header = Buffer.alloc(12 + 8 + first.format.length + 8);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(header.length - 8 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(first.format.length, 16);
  first.format.copy(header, 20);
  header.write('data', 20 + first.format.length, 'ascii');
  header.writeUInt32LE(data.length, 24 + first.format.length);
  return { bytes: Buffer.concat([header, data]), seconds: data.length / byteRate(first.format) };
}

interface Take {
  readonly wave: { bytes: Buffer; seconds: number };
  readonly missing: readonly string[];
}

/** Records every line at one pace, each in its voice (or the system's own when that voice is not installed). */
async function record(lines: readonly SpokenLine[], run: NonNullable<VoiceOptions['run']>, dir: string, rate: number, temp: string[]): Promise<Take> {
  const waves: Wave[] = [];
  const missing: string[] = [];
  for (const [index, line] of lines.entries()) {
    const text = join(dir, `morning-report.voice-${String(index)}.txt`);
    const wave = join(dir, `morning-report.voice-${String(index)}.wav`);
    temp.push(text, wave);
    writeFileSync(text, `${line.text}\n`);
    const say = (voice: string | undefined): Promise<{ exitCode: number | null; output: string }> =>
      run(['say', ...(voice === undefined ? [] : ['-v', voice]), '-r', String(rate), '--file-format=WAVE', `--data-format=${DATA_FORMAT}`, '-o', wave, '-f', text], dir);
    let said = await say(line.voice);
    if (said.exitCode !== 0 && line.voice !== undefined) {
      missing.push(line.voice);
      said = await say(undefined);
    }
    if (said.exitCode !== 0) throw new Error(`say failed: ${said.output.trim().slice(0, 200)}`);
    waves.push(readWave(readFileSync(wave)));
  }
  return { wave: joinWaves(waves), missing };
}

/** Makes the voice note, or says why not. Never throws. */
export async function makeVoiceNote(options: VoiceOptions): Promise<VoiceResult> {
  if ((options.platform ?? process.platform) !== 'darwin') return { made: false, why: 'the voice note needs macOS say and afconvert' };
  if (options.lines.length === 0) return { made: false, why: 'there was nothing to say' };
  const run = options.run ?? defaultRun;
  // The commands run inside the folder, so every path is absolute: `npm run report -- runs/x` names it relatively.
  const dir = resolve(options.dir);
  const joined = join(dir, 'morning-report.wav');
  const path = join(dir, VOICE_FILE);
  const temp: string[] = [joined];
  try {
    let take = await record(options.lines, run, dir, VOICE_RATE, temp);
    if (take.wave.seconds > VOICE_REDO_SECONDS) {
      // Read it again just fast enough to fit: only the speech speeds up, the pauses between speakers stay.
      const pauses = PAUSE_SECONDS * (options.lines.length - 1);
      const rate = Math.min(Math.ceil((VOICE_RATE * (take.wave.seconds - pauses)) / (VOICE_TARGET_SECONDS - pauses)), FASTEST_RATE);
      take = await record(options.lines, run, dir, rate, temp);
    }
    if (take.wave.seconds > VOICE_MAX_SECONDS) {
      return { made: false, why: `the script runs ${take.wave.seconds.toFixed(1)} s even read fast, over ${String(VOICE_MAX_SECONDS)} s` };
    }
    writeFileSync(joined, take.wave.bytes);
    const converted = await run(['afconvert', '-f', 'm4af', '-d', 'aac', joined, path], dir);
    if (converted.exitCode !== 0) return { made: false, why: `afconvert failed: ${converted.output.trim().slice(0, 200)}` };
    const missing = [...new Set(take.missing)];
    return { made: true, path, seconds: Math.round(take.wave.seconds * 10) / 10, ...(missing.length === 0 ? {} : { missingVoices: missing }) };
  } catch (error) {
    return { made: false, why: error instanceof Error ? error.message : String(error) };
  } finally {
    for (const file of temp) rmSync(file, { force: true });
  }
}
