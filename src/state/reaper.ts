// Kills processes a crashed night left behind (docs/design.md, "How it must use Omega" 6). Omega's LocalSandbox
// tags every command it starts with `_OMEGA_SBX_REAP_ID=<token>`; after a crash those commands (Tirion, its test
// runs) live on, re-parented to pid 1. The token is random per sandbox and not exported, so a leftover is a process
// whose environment carries the tag and whose parent is pid 1: an orphan nobody will wait for.
import { readFileSync, readdirSync } from 'node:fs';
import { runProcess } from '../tools/process.ts';

export const REAP_TAG = '_OMEGA_SBX_REAP_ID';

/** One process, as the reaper sees it. */
export interface ProcessInfo {
  readonly pid: number;
  readonly ppid: number;
  /** The program name. */
  readonly command: string;
  /** The command line, plus the environment where the platform shows it. */
  readonly text: string;
}

export interface ReapOptions {
  /** Lists the machine's processes; tests pass a fake. */
  readonly list?: () => Promise<ProcessInfo[]>;
  /** Sends a signal; tests pass a fake. */
  readonly kill?: (pid: number, signal: NodeJS.Signals) => void;
  /** Waits between SIGTERM and SIGKILL. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly selfPid?: number;
  readonly graceMs?: number;
}

export interface Reaped {
  readonly pid: number;
  readonly command: string;
}

const TAGGED = new RegExp(`(?:^|[\\s\\0])${REAP_TAG}=\\S`);
const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\S.*)$/;

/** True when the process carries Omega's reap tag. */
export function isTagged(info: ProcessInfo): boolean {
  return TAGGED.test(info.text);
}

/** The leftovers among `processes`: tagged, orphaned (parent pid 1), and not this process. */
export function leftovers(processes: readonly ProcessInfo[], selfPid: number = process.pid): ProcessInfo[] {
  return processes.filter((info) => info.pid !== selfPid && info.ppid === 1 && isTagged(info));
}

/** Parses `ps eww -ax -o pid=,ppid=,command=` (macOS: the command line followed by the environment). */
export function parsePs(output: string): ProcessInfo[] {
  const processes: ProcessInfo[] = [];
  for (const line of output.split('\n')) {
    const match = PS_LINE.exec(line);
    if (match === null) continue;
    const text = match[3] ?? '';
    processes.push({ pid: Number(match[1]), ppid: Number(match[2]), command: text.split(' ')[0] ?? '', text });
  }
  return processes;
}

function readProc(pid: string): ProcessInfo | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // `pid (comm) state ppid ...`; comm may hold spaces and parentheses, so read after the last ')'.
    const close = stat.lastIndexOf(')');
    const command = stat.slice(stat.indexOf('(') + 1, close);
    const ppid = Number(stat.slice(close + 2).split(' ')[1]);
    const environ = readFileSync(`/proc/${pid}/environ`, 'utf8');
    return { pid: Number(pid), ppid, command, text: `${command}\0${environ}` };
  } catch {
    return undefined;
  }
}

/** Every process this user may inspect: /proc on Linux, `ps` elsewhere. */
export async function listProcesses(): Promise<ProcessInfo[]> {
  if (process.platform === 'linux') {
    return readdirSync('/proc')
      .filter((entry) => /^\d+$/.test(entry))
      .map(readProc)
      .filter((info) => info !== undefined);
  }
  const result = await runProcess(['ps', 'eww', '-ax', '-o', 'pid=,ppid=,command='], {
    cwd: '/',
    timeoutMs: 10_000,
    maxOutputChars: 50_000_000,
  });
  if (result.exitCode !== 0) throw new Error(`ps failed (exit ${String(result.exitCode)})`);
  return parsePs(result.stdout);
}

function sendSignal(kill: NonNullable<ReapOptions['kill']>, pid: number, signal: NodeJS.Signals): boolean {
  try {
    kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Kills the leftovers of an earlier night: SIGTERM, a short grace, then SIGKILL for any still there. */
export async function reapLeftovers(options: ReapOptions = {}): Promise<Reaped[]> {
  const list = options.list ?? listProcesses;
  const kill = options.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const selfPid = options.selfPid ?? process.pid;

  const found = leftovers(await list(), selfPid);
  if (found.length === 0) return [];
  const signalled = found.filter((info) => sendSignal(kill, info.pid, 'SIGTERM'));
  await sleep(options.graceMs ?? 1_000);
  const still = new Set(leftovers(await list(), selfPid).map((info) => info.pid));
  for (const info of signalled) {
    if (still.has(info.pid)) sendSignal(kill, info.pid, 'SIGKILL');
  }
  return signalled.map((info) => ({ pid: info.pid, command: info.command }));
}
