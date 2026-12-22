// `npm run board`: the Night Board (docs/design.md), a read-only page on this machine. It needs only a run folder: no
// keys, and nothing written anywhere.
//
//   npm run board                        follows the live night (state/current-night.json), else the newest run
//   npm run board -- runs/2026-12-22     replays a finished night from its records (or follows it while it runs)
//   npm run board -- <run> --port 8080   on another port (4646 by default)
//   npm run board -- <run> --save        saves the page as <run>/night-board.html (the voice note inside) and stops
//
// The night saves night-board.html itself at its end, after the morning report.
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CONFIG_ROOT } from './config.ts';
import { EVENTS_FILE } from './log.ts';
import { saveNightBoard } from './board/page.ts';
import { type BoardServer, DEFAULT_BOARD_PORT, startBoardServer } from './board/server.ts';
import { CURRENT_NIGHT_FILE, readCurrentNight } from './state/thread.ts';

export const BOARD_USAGE = 'usage: npm run board -- [runs/<run>] [--port <number>] [--save]';

export interface BoardIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** The repo root, whose state/ and runs/ name the live night; the repo by default. */
  readonly root?: string;
  /** Tests replace the server. */
  readonly serve?: typeof startBoardServer;
}

/**
 * The real path of the run folder, which must be inside `root` (this repository) and hold an events.jsonl: the board
 * reads only the run folder's own files and --save writes there, so an agent or a typo cannot point it anywhere else
 * (SonarQube S8707).
 */
export function runFolderInside(path: string, root: string): string {
  const resolved = realpathSync(path);
  const baseDir = realpathSync(root);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + sep)) throw new Error(`${path} is outside the repository (${baseDir}); only run folders inside it are accepted`);
  if (!existsSync(join(resolved, EVENTS_FILE))) throw new Error(`${path} has no ${EVENTS_FILE}: name a run folder, like runs/2026-12-22`);
  return resolved;
}

/** The newest run folder under runs/: the one whose events.jsonl was written last. */
export function newestRun(runsDir: string): string | undefined {
  if (!existsSync(runsDir)) return undefined;
  const runs = readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(runsDir, entry.name, EVENTS_FILE)))
    .map((entry) => ({ dir: join(runsDir, entry.name), at: statSync(join(runsDir, entry.name, EVENTS_FILE)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  return runs[0]?.dir;
}

/** The live night's folder (state/current-night.json), else the newest run. */
export function liveRun(root: string): string | undefined {
  try {
    const saved = readCurrentNight(join(root, 'state', CURRENT_NIGHT_FILE))?.runDir;
    if (saved !== undefined && existsSync(join(resolve(root, saved), EVENTS_FILE))) return resolve(root, saved);
  } catch {
    // A broken current-night.json: the newest run instead.
  }
  return newestRun(join(root, 'runs'));
}

type Parsed = { readonly ok: true; readonly runDir?: string; readonly port: number; readonly save: boolean } | { readonly ok: false; readonly message: string };

/** Reads the arguments. */
export function parseBoardArgs(argv: readonly string[]): Parsed {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options: { port: { type: 'string' }, save: { type: 'boolean' } }, allowPositionals: true, strict: true });
  } catch (error) {
    return { ok: false, message: `${error instanceof Error ? error.message : String(error)}\n${BOARD_USAGE}` };
  }
  const { values, positionals } = parsed;
  if (positionals.length > 1) return { ok: false, message: BOARD_USAGE };
  const port = values.port === undefined ? DEFAULT_BOARD_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) return { ok: false, message: `--port needs a number from 0 to 65535, got "${values.port ?? ''}"\n${BOARD_USAGE}` };
  const [runDir] = positionals;
  return { ok: true, port, save: values.save === true, ...(runDir === undefined ? {} : { runDir }) };
}

/** Runs the command; returns the exit code, and the server while it serves. */
export async function boardMain(argv: readonly string[], io: BoardIo): Promise<{ code: number; server?: BoardServer }> {
  const parsed = parseBoardArgs(argv);
  if (!parsed.ok) {
    io.err(parsed.message);
    return { code: 2 };
  }
  const root = io.root ?? CONFIG_ROOT;
  const named = parsed.runDir ?? liveRun(root);
  if (named === undefined) {
    io.err(`runs/ has no run folder with an ${EVENTS_FILE}: name a run folder, like runs/2026-12-22\n${BOARD_USAGE}`);
    return { code: 2 };
  }
  let runDir: string;
  try {
    runDir = runFolderInside(named, root);
  } catch (error) {
    const why = error instanceof Error && 'code' in error && error.code === 'ENOENT' ? `${named} has no ${EVENTS_FILE}: name a run folder, like runs/2026-12-22` : error instanceof Error ? error.message : String(error);
    io.err(`${why}\n${BOARD_USAGE}`);
    return { code: 2 };
  }
  const shown = relative(process.cwd(), runDir) || runDir;
  if (parsed.save) {
    io.out(`night board saved: ${relative(process.cwd(), saveNightBoard(runDir))}`);
    return { code: 0 };
  }
  const server = await (io.serve ?? startBoardServer)({ runDir, port: parsed.port });
  io.out(`Night Board: ${server.url} (${shown}; read-only, nothing written; Ctrl-C stops it)`);
  return { code: 0, server };
}

const script = process.argv[1];
if (script !== undefined && resolve(script) === fileURLToPath(import.meta.url)) {
  const { code } = await boardMain(process.argv.slice(2), {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
  });
  if (code !== 0) process.exitCode = code;
}
