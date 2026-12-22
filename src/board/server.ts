// The Night Board's tiny server (`npm run board`): read-only, on this machine only (127.0.0.1). It answers GET and HEAD
// and writes nothing: the page, its sections as JSON for the live page (`/sections?at=<ms>` for a moment of a replay),
// and three files of the run folder as they are (night.log, morning-report.md and the voice note, which a browser
// asks for in ranges). Anything else is 404; any other method is 405.
import { existsSync, readFileSync } from 'node:fs';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { whyOf } from '../report/facts.ts';
import { SERVED_FILES, boardSections, momentLabel, renderBoard } from './page.ts';
import { type BoardMoment, BoardReader } from './read.ts';

export const DEFAULT_BOARD_PORT = 4646;
export const BOARD_HOST = '127.0.0.1';

export interface BoardServerOptions {
  readonly runDir: string;
  /** 0 picks a free port. */
  readonly port?: number;
  /** The clock; tests pass a fixed one. */
  readonly now?: () => number;
}

export interface BoardServer {
  readonly url: string;
  close(): Promise<void>;
}

const TEXT_TYPE = 'text/plain; charset=utf-8';
const TYPES: Readonly<Record<string, string>> = {
  'night.log': TEXT_TYPE,
  'morning-report.md': TEXT_TYPE,
  'morning-report.m4a': 'audio/mp4',
};
const RANGE = /^bytes=(\d*)-(\d*)$/;

/** One answer: its status, type, body and any more headers. */
interface Reply {
  readonly status: number;
  readonly type: string;
  readonly body: string | Buffer;
  readonly headers?: Readonly<Record<string, string>>;
}

function text(status: number, body: string, headers?: Readonly<Record<string, string>>): Reply {
  return { status, type: TEXT_TYPE, body, ...(headers === undefined ? {} : { headers }) };
}

function send(response: ServerResponse, reply: Reply): void {
  response.writeHead(reply.status, { 'Content-Type': reply.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...reply.headers });
  response.end(reply.body);
}

/** The bytes a `Range: bytes=a-b` header asks for, or undefined when it asks for none of them. */
export function byteRange(header: string, size: number): { start: number; end: number } | undefined {
  const match = RANGE.exec(header.trim());
  if (match === null) return undefined;
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') return undefined;
  const start = first === '' ? Math.max(size - Number(last), 0) : Number(first);
  const end = first === '' || last === '' ? size - 1 : Math.min(Number(last), size - 1);
  return start > end || start >= size ? undefined : { start, end };
}

function fileReply(request: IncomingMessage, path: string, type: string): Reply {
  if (!existsSync(path)) return text(404, 'not in this run folder yet\n');
  const bytes = readFileSync(path);
  const header = request.headers.range;
  if (header === undefined) return { status: 200, type, body: bytes, headers: { 'Accept-Ranges': 'bytes' } };
  const range = byteRange(header, bytes.length);
  if (range === undefined) return text(416, 'range not satisfiable\n', { 'Content-Range': `bytes */${String(bytes.length)}` });
  const headers = { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${String(range.start)}-${String(range.end)}/${String(bytes.length)}` };
  return { status: 206, type, body: bytes.subarray(range.start, range.end + 1), headers };
}

/** The moment a request asks for: `?at=<ms>`, or now (live) without it. */
export function momentOf(search: URLSearchParams, now?: () => number): BoardMoment {
  const at = Number(search.get('at') ?? Number.NaN);
  return { ...(Number.isFinite(at) && at > 0 ? { at } : {}), ...(now === undefined ? {} : { now }) };
}

/** Answers one request, read-only. */
export function boardHandler(options: BoardServerOptions): (request: IncomingMessage, response: ServerResponse) => void {
  const reader = new BoardReader(options.runDir);
  const answer = (request: IncomingMessage): Reply => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'the Night Board is read-only\n', { Allow: 'GET, HEAD' });
    const url = new URL(request.url ?? '/', 'http://localhost');
    const file = url.pathname.slice(1);
    if (url.pathname === '/') return { status: 200, type: 'text/html; charset=utf-8', body: renderBoard(reader.board(momentOf(url.searchParams, options.now)), { mode: 'serve' }) };
    if (url.pathname === '/sections') {
      const board = reader.board(momentOf(url.searchParams, options.now));
      const body = JSON.stringify({ sections: boardSections(board, { mode: 'serve' }), from: board.from, to: board.to, label: momentLabel(board) });
      return { status: 200, type: 'application/json; charset=utf-8', body };
    }
    if (SERVED_FILES.includes(file)) return fileReply(request, join(options.runDir, file), TYPES[file] ?? 'application/octet-stream');
    return text(404, 'not on the Night Board\n');
  };
  return (request, response) => {
    let reply: Reply;
    try {
      reply = answer(request);
    } catch (error) {
      reply = text(500, `the Night Board could not read the run folder: ${whyOf(error)}\n`);
    }
    send(response, reply);
  };
}

/** Starts the server on 127.0.0.1. */
export async function startBoardServer(options: BoardServerOptions): Promise<BoardServer> {
  const server: Server = createServer(boardHandler(options));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? DEFAULT_BOARD_PORT, BOARD_HOST, () => {
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${BOARD_HOST}:${String(port)}/`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
        server.closeAllConnections();
      }),
  };
}
