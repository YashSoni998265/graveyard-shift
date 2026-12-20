// `npm run approve`: the morning's approvals. Lists the mutants no test catches that the night filed in Omega's approval
// inbox (state/approvals.json), each with the Prover's reason, and approves the ones a person names (by request id or
// mutant key) or all of them, always with the person's own reason (--reason).
// An approval lasts until revoked: on later nights the start-fix gate counts that mutant as approved.
//
//   npm run approve                              list what waits
//   npm run approve -- <id or key>... [--reason <why>] [--reviewer <name>] [--dry-run]
//   npm run approve -- --all [--dry-run]
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CONFIG_ROOT } from './config.ts';
import { APPROVALS_FILE, ApprovalInbox, type PendingApproval } from './state/approvals.ts';

export const APPROVE_USAGE = 'usage: npm run approve -- [<request id or mutant key>... | --all] [--reason <why>] [--reviewer <name>] [--dry-run]';

export interface ApproveIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** state/approvals.json by default. */
  readonly inboxPath?: string;
  readonly reviewer?: string;
}

function line(item: PendingApproval): string {
  return `${item.id}  ${item.mutantKey}  (${item.requestedAt.slice(0, 16).replace('T', ' ')})  ${item.reason}`;
}

function defaultReviewer(): string {
  try {
    return userInfo().username;
  } catch {
    return 'a person';
  }
}

/** Runs the command; returns the exit code. */
export async function approveMain(argv: readonly string[], io: ApproveIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { all: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, reason: { type: 'string' }, reviewer: { type: 'string' } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n${APPROVE_USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.all === true && positionals.length > 0) {
    io.err(`--all approves everything; name no requests with it\n${APPROVE_USAGE}`);
    return 2;
  }
  const inbox = new ApprovalInbox(io.inboxPath ?? join(CONFIG_ROOT, 'state', APPROVALS_FILE));
  const pending = await inbox.pending();
  if (values.all !== true && positionals.length === 0) {
    io.out(pending.length === 0 ? 'nothing waits for approval' : `${String(pending.length)} mutant(s) no test catches wait for a person:`);
    for (const item of pending) io.out(line(item));
    return 0;
  }
  const chosen = values.all === true ? pending : pending.filter((item) => positionals.includes(item.id) || positionals.includes(item.mutantKey));
  const unknown = positionals.filter((name) => !pending.some((item) => item.id === name || item.mutantKey === name));
  for (const name of unknown) io.err(`${name}: no pending request has this id or mutant key`);
  const dryRun = values['dry-run'] === true;
  const reviewer = values.reviewer ?? io.reviewer ?? defaultReviewer();
  // The person's own reason goes with the approval: the morning report shows it, never a blanket "harmless".
  const reason = values.reason?.trim() ?? '';
  if (!dryRun && chosen.length > 0 && reason === '') {
    io.err(`say why with --reason: the morning report shows your reason next to each mutant you approve\n${APPROVE_USAGE}`);
    return 2;
  }
  for (const item of chosen) {
    if (dryRun) {
      io.out(`dry run: would approve ${line(item)}`);
      continue;
    }
    await inbox.approve(item.id, reviewer, reason);
    io.out(`approved ${item.id} (mutant ${item.mutantKey}) by ${reviewer}: ${reason}`);
  }
  if (chosen.length === 0 && unknown.length === 0) io.out('nothing waits for approval');
  return unknown.length > 0 ? 1 : 0;
}

const script = process.argv[1];
if (script !== undefined && resolve(script) === fileURLToPath(import.meta.url)) {
  process.exitCode = await approveMain(process.argv.slice(2), {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
  });
}
