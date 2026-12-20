// The voice note (decision 23): macOS `say` reads the script into an AIFF file, `afconvert` turns it into an .m4a for
// Discord. Made on the machine that ran the night, with no paid service; on other systems it is skipped with a reason.
import { rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runProcess } from './process.ts';

export const VOICE_FILE = 'morning-report.m4a';

export interface VoiceOptions {
  readonly script: string;
  /** The run folder: the note is written there as morning-report.m4a. */
  readonly dir: string;
  /** process.platform by default; tests pass their own. */
  readonly platform?: NodeJS.Platform;
  /** Runs a command; runProcess by default. */
  readonly run?: (command: readonly string[], cwd: string) => Promise<{ exitCode: number | null; output: string }>;
}

export type VoiceResult = { readonly made: true; readonly path: string } | { readonly made: false; readonly why: string };

const defaultRun: NonNullable<VoiceOptions['run']> = (command, cwd) => runProcess(command, { cwd, timeoutMs: 60_000 });

/** Makes the voice note, or says why not. Never throws. */
export async function makeVoiceNote(options: VoiceOptions): Promise<VoiceResult> {
  if ((options.platform ?? process.platform) !== 'darwin') return { made: false, why: 'the voice note needs macOS say and afconvert' };
  const run = options.run ?? defaultRun;
  // The commands run inside the folder, so every path is absolute: `npm run report -- runs/x` names it relatively.
  const dir = resolve(options.dir);
  const scriptPath = join(dir, 'morning-report.voice.txt');
  const aiffPath = join(dir, 'morning-report.aiff');
  const path = join(dir, VOICE_FILE);
  try {
    writeFileSync(scriptPath, `${options.script}\n`);
    const said = await run(['say', '-f', scriptPath, '-o', aiffPath], dir);
    if (said.exitCode !== 0) return { made: false, why: `say failed: ${said.output.trim().slice(0, 200)}` };
    const converted = await run(['afconvert', '-f', 'm4af', '-d', 'aac', aiffPath, path], dir);
    if (converted.exitCode !== 0) return { made: false, why: `afconvert failed: ${converted.output.trim().slice(0, 200)}` };
    return { made: true, path };
  } catch (error) {
    return { made: false, why: error instanceof Error ? error.message : String(error) };
  } finally {
    rmSync(aiffPath, { force: true });
    rmSync(scriptPath, { force: true });
  }
}
