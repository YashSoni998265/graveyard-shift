// `npm run confirm -- runs/<run> [runs/<run> …]`: asks SonarQube and GitHub what became of each run's fixes after the
// night, and saves runs/<run>/confirmed.json (src/report/confirm.ts). The morning report says "fixed" only for what
// SonarQube closed as FIXED after the merge; `npm run report` and `npm run results` read it.
//
// SonarQube's Web API answers without a token for public projects; SONARQUBE_TOKEN from .env is sent when it is set.
// gh is signed in already.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runFolderInside } from './board.ts';
import { CONFIG_ROOT } from './config.ts';
import { Secrets } from './env.ts';
import { type ConfirmSources, confirmRun, describeConfirmed, liveSources, sonarGet, writeConfirmed } from './report/confirm.ts';
import { minimalEnv, runProcess } from './tools/process.ts';

export const CONFIRM_USAGE = 'usage: npm run confirm -- <run folder> [<run folder> …]';

export interface ConfirmIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** The repo root: run folders must be inside it. */
  readonly root?: string;
  /** Tests replace SonarQube and GitHub. */
  readonly sources?: ConfirmSources;
}

/** gh's JSON answer to `args`. */
async function ghJson(args: readonly string[]): Promise<unknown> {
  const result = await runProcess(['gh', ...args], {
    cwd: process.cwd(),
    timeoutMs: 120_000,
    env: minimalEnv(process.env, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }),
    maxOutputChars: 5_000_000,
  });
  if (result.exitCode !== 0 || result.timedOut) throw new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${result.output.trim().split('\n').at(-1) ?? ''}`);
  return JSON.parse(result.stdout) as unknown;
}

function defaultSources(): ConfirmSources {
  let token: string | undefined;
  try {
    token = Secrets.load().get('SONARQUBE_TOKEN');
  } catch {
    // No .env: the public projects answer without a token.
  }
  return liveSources(sonarGet(token), ghJson);
}

/** Runs the command; returns the exit code. */
export async function confirmMain(argv: readonly string[], io: ConfirmIo): Promise<number> {
  let positionals: string[];
  try {
    ({ positionals } = parseArgs({ args: [...argv], options: {}, allowPositionals: true, strict: true }));
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n${CONFIRM_USAGE}`);
    return 2;
  }
  if (positionals.length === 0) {
    io.err(CONFIRM_USAGE);
    return 2;
  }
  const sources = io.sources ?? defaultSources();
  let code = 0;
  for (const named of positionals) {
    let runDir: string;
    try {
      runDir = runFolderInside(named, io.root ?? CONFIG_ROOT);
    } catch (error) {
      io.err(`${named}: ${error instanceof Error ? error.message : String(error)}`);
      code = 2;
      continue;
    }
    try {
      const confirmed = await confirmRun(runDir, sources);
      writeConfirmed(runDir, confirmed);
      io.out(describeConfirmed(named, confirmed));
    } catch (error) {
      io.err(`${named}: not confirmed: ${error instanceof Error ? error.message : String(error)}`);
      code = 1;
    }
  }
  return code;
}

const script = process.argv[1];
if (script !== undefined && resolve(script) === fileURLToPath(import.meta.url)) {
  process.exitCode = await confirmMain(process.argv.slice(2), {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
  });
}
