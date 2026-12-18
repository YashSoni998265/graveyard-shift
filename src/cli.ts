// The command line: `node src/cli.ts night [--practice | --dry-run] [--drill] [--config <file>]…` (`npm run night -- …`).
// `--config` can be repeated: one settings file per target repo, all in one night (decision 21).
// Board, report and onboard come in later steps of docs/plan.md §5.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXIT, type NightOptions, type NightOutcome, runNight } from './night.ts';

export const USAGE = 'usage: npm run night -- [--practice | --dry-run] [--drill] [--config <graveyard.yml>]...';

export type ParsedCommand =
  | { readonly ok: true; readonly options: Pick<NightOptions, 'practice' | 'dryRun' | 'drill' | 'configPaths'> }
  | { readonly ok: false; readonly message: string };

/** Reads `night`'s arguments (everything after the command name). */
export function parseNightArgs(args: readonly string[]): ParsedCommand {
  let values: { practice?: boolean; drill?: boolean; config?: string[]; 'dry-run'?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        practice: { type: 'boolean' },
        drill: { type: 'boolean' },
        config: { type: 'string', multiple: true },
        'dry-run': { type: 'boolean' },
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
  return {
    ok: true,
    options: {
      practice: values.practice === true,
      dryRun: values['dry-run'] === true,
      drill: values.drill === true,
      ...(values.config === undefined ? {} : { configPaths: values.config }),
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
