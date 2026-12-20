// `npm run results`: writes runs/results.md, the results table with one row per target repo, from every run folder's
// records (src/report/results.ts).
//
//   npm run results [-- --runs <folder with run folders>]
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CONFIG_ROOT } from './config.ts';
import { writeResults } from './report/results.ts';

export const RESULTS_USAGE = 'usage: npm run results [-- --runs <folder with run folders>]';

export interface ResultsIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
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
  const { path, results } = writeResults(values.runs ?? join(CONFIG_ROOT, 'runs'));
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
