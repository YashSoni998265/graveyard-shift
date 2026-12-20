// `npm run results`: writes runs/results.md, the results table with one row per target repo, from every run folder's
// records (src/report/results.ts).
//
//   npm run results [-- --runs <folder with run folders>]
import { realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CONFIG_ROOT } from './config.ts';
import { writeResults } from './report/results.ts';

export const RESULTS_USAGE = 'usage: npm run results [-- --runs <folder with run folders>]';

export interface ResultsIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

/**
 * The real path of the runs folder, which must be inside `root` (this repository): the command reads every run folder
 * in it and writes results.md there, so an agent or a typo cannot point it anywhere else.
 */
export function runsFolderInside(path: string, root: string): string {
  const resolved = realpathSync(path);
  const baseDir = realpathSync(root);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + sep)) throw new Error(`${path} is outside the repository (${baseDir}); only folders inside it are accepted`);
  return resolved;
}

/** Runs the command; returns the exit code. */
export function resultsMain(argv: readonly string[], io: ResultsIo): number {
  let values: { runs?: string };
  try {
    ({ values } = parseArgs({ args: [...argv], options: { runs: { type: 'string' } }, strict: true }));
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n${RESULTS_USAGE}`);
    return 2;
  }
  let runsRoot: string;
  try {
    runsRoot = runsFolderInside(values.runs ?? join(CONFIG_ROOT, 'runs'), CONFIG_ROOT);
  } catch (error) {
    io.err(`--runs: ${error instanceof Error ? error.message : String(error)}\n${RESULTS_USAGE}`);
    return 2;
  }
  const { path, results } = writeResults(runsRoot);
  io.out(`wrote ${path}: ${String(results.repos.length)} repos from ${String(results.runs.length)} runs`);
  for (const item of results.unreadable) io.err(`not read: ${item.run}: ${item.why}`);
  return 0;
}

const script = process.argv[1];
if (script !== undefined && resolve(script) === fileURLToPath(import.meta.url)) {
  process.exitCode = resultsMain(process.argv.slice(2), {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
  });
}
