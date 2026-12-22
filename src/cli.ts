// The command line: `node src/cli.ts night [--practice | --dry-run] [--drill] [--config <file>]… [--only <path>]`
// (`npm run night -- …`). Without --practice or --dry-run it is a real night: pull requests on the targets.
// `--config` can be repeated: one settings file per target repo, all in one night (decision 21). `--only` limits the
// run to one file (its path in the package folder or the repo) and makes it a short test run, not a night: its morning
// report is written but posts nothing (no Discord message, no email); `--no-post` does the same for any run.
// `--stop-at HH:MM` replaces stop_at for this run (a run by day); the 6-hour minimum still holds. `--run-dir <folder>`
// is how `npm run shift` hands the night the run folder it claimed (src/state/run-folder.ts); people need not pass it.
// Report, board, results, onboard and plug-test are commands of their own (package.json).
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXIT, type NightOptions, type NightOutcome, runNight } from './night.ts';

export const USAGE = 'usage: npm run night -- [--practice | --dry-run] [--drill] [--config <graveyard.yml>]... [--only <path>] [--stop-at HH:MM] [--no-post]';

const STOP_AT = /^([01]\d|2[0-3]):[0-5]\d$/;

export type ParsedCommand =
  | { readonly ok: true; readonly options: Pick<NightOptions, 'practice' | 'dryRun' | 'drill' | 'configPaths' | 'only' | 'stopAt' | 'runDir' | 'noPost'> }
  | { readonly ok: false; readonly message: string };

/** Reads `night`'s arguments (everything after the command name). */
export function parseNightArgs(args: readonly string[]): ParsedCommand {
  let values: { practice?: boolean; drill?: boolean; config?: string[]; 'dry-run'?: boolean; only?: string; 'stop-at'?: string; 'run-dir'?: string; 'no-post'?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        practice: { type: 'boolean' },
        drill: { type: 'boolean' },
        config: { type: 'string', multiple: true },
        'dry-run': { type: 'boolean' },
        only: { type: 'string' },
        'stop-at': { type: 'string' },
        'run-dir': { type: 'string' },
        'no-post': { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { ok: false, message: `${error instanceof Error ? error.message : String(error)}\n${USAGE}` };
  }
  if (values['dry-run'] === true && values.practice === true) {
    return { ok: false, message: `--practice and --dry-run do not go together\n${USAGE}` };
  }
  if (values.only?.trim() === '') {
    return { ok: false, message: `--only needs a file path\n${USAGE}` };
  }
  const stopAt = values['stop-at']?.trim();
  if (stopAt !== undefined && !STOP_AT.test(stopAt)) {
    return { ok: false, message: `--stop-at needs a 24-hour time like 13:05, got "${stopAt}"\n${USAGE}` };
  }
  return {
    ok: true,
    options: {
      practice: values.practice === true,
      dryRun: values['dry-run'] === true,
      drill: values.drill === true,
      ...(values.config === undefined ? {} : { configPaths: values.config }),
      ...(values.only === undefined ? {} : { only: values.only.trim() }),
      ...(stopAt === undefined ? {} : { stopAt }),
      ...(values['run-dir'] === undefined || values['run-dir'].trim() === '' ? {} : { runDir: values['run-dir'].trim() }),
      ...(values['no-post'] === true ? { noPost: true } : {}),
    },
  };
}

export interface CliIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly run?: (options: NightOptions) => Promise<NightOutcome>;
}

const CONSOLE_IO: CliIo = {
  out: (line) => {
    process.stdout.write(`${line}\n`);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

/** Runs one command; returns the exit code. */
export async function main(argv: readonly string[], io: CliIo = CONSOLE_IO): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== 'night') {
    io.err(command === undefined ? USAGE : `unknown command "${command}"\n${USAGE}`);
    return EXIT.usage;
  }
  const parsed = parseNightArgs(rest);
  if (!parsed.ok) {
    io.err(parsed.message);
    return EXIT.usage;
  }
  const outcome = await (io.run ?? runNight)({ ...parsed.options, echo: io.out });
  (outcome.exitCode === EXIT.ok ? io.out : io.err)(outcome.message);
  return outcome.exitCode;
}

function isMainModule(): boolean {
  const script = process.argv[1];
  return script !== undefined && resolve(script) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  process.exitCode = await main(process.argv.slice(2));
}
