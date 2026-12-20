// The morning approval inbox (recipe 13, docs/omega-notes.md "The approval inbox"). A surviving mutant that task A
// could not kill may be harmless (an equivalent mutant: the change makes no difference anyone could test). The crew
// never decides that itself: it files a gated `accept_mutant({ mutantKey })` call in Omega's durable approval inbox
// (`PermissionController` over a `FilePermissionStore`, state/approvals.json, encrypted with Omega's store key) and
// moves on. In the morning a person approves it with `npm run approve`; the grant lasts until revoked, so on later
// nights the start-fix gate counts that mutant as approved (and only that one: the key is the mutant's stable key).
import {
  FilePermissionStore,
  PermissionController,
  type PermissionRequestRecord,
  type RuntimeContext,
  ToolPermissionRequiredError,
  assertToolPermissionGrant,
  createToolPermissionApprovalRequest,
  tool,
} from '@future-agi/omega-core';

export const APPROVALS_FILE = 'approvals.json';
export const ACCEPT_MUTANT = 'accept_mutant';
/** A request nobody decided expires after two weeks. */
const REQUEST_TTL_MS = 14 * 24 * 60 * 60_000;

/** The gated call: it does nothing itself; its grant is the approval. */
export const acceptMutantTool = tool({
  name: ACCEPT_MUTANT,
  description: 'Treat one surviving mutant, by its stable key, as harmless, so the start-fix gate lets task B start.',
  inputSchema: { mutantKey: 'string' },
  annotations: {
    risk: 'high',
    approval: { mode: 'always', reason: 'A person decides whether a mutant is harmless.' },
    permissions: [
      {
        id: 'mutant.accept',
        label: 'Accept a harmless mutant',
        surface: 'process',
        grants: ['execute'],
        scope: 'workspace',
        reason: 'Lets task B start with this mutant still alive.',
        risk: 'high',
        duration: 'until-revoked',
      },
    ],
  },
  execute: ({ mutantKey }: { mutantKey: string }) => ({ accepted: mutantKey }),
});

/** Every night files and checks its calls as the same agent, user and workspace, so a grant covers later nights. */
const CONTEXT = {
  runId: 'graveyard-shift-night',
  traceId: 'graveyard-shift-night',
  sessionId: 'graveyard-shift',
  userId: 'night',
  workspaceId: 'graveyard-shift',
  agent: { id: 'prover', name: 'Prover', instructions: 'The Prover of Graveyard Shift.', model: 'none' },
} as unknown as RuntimeContext;

/** One mutant to ask about. */
export interface MutantQuestion {
  readonly key: string;
  /** One line: `src/a.ts:23:9 discountRate EqualityOperator: total >= 100 → total > 100`. */
  readonly description: string;
  /** github.com/OWNER/NAME, or `practice`. */
  readonly repo: string;
  /** The Prover agent's reason no test catches it, and what it would do in the real app. */
  readonly why?: string;
}

/** The request's reason: what a person reads in `npm run approve`, and how the Scout finds the file it waits on. */
export function requestReason(mutant: MutantQuestion): string {
  const why = mutant.why === undefined || mutant.why.trim() === '' ? '' : ` — the Prover: ${mutant.why.trim()}`;
  return `mutant no test catches in ${mutant.repo}: ${mutant.description}${why}`;
}

/** The repo and file a request's reason names (also the older "possibly harmless mutant in …" wording). */
const REASON_FILE = /^(?:possibly harmless mutant|mutant no test catches) in (\S+): ([^\s:]+):\d+:\d+/;

export function reasonFile(reason: string): { repo: string; file: string } | undefined {
  const match = REASON_FILE.exec(reason);
  return match === null ? undefined : { repo: match[1] ?? '', file: match[2] ?? '' };
}

/** Where one mutant's request stands: still waiting, or decided by a person (who, when and why). */
export interface MutantDecision {
  readonly key: string;
  readonly requestId: string;
  readonly status: 'pending' | 'approved' | 'denied' | 'expired' | 'other';
  /** What the night filed: the mutant and the Prover's reason. */
  readonly requestReason: string;
  readonly reviewer?: string;
  /** The person's own reason. */
  readonly reason?: string;
  readonly decidedAt?: string;
}

export interface Asked {
  readonly key: string;
  /** `approved`: a person already said yes; `queued`: a request waits for the morning. */
  readonly status: 'approved' | 'queued';
  readonly requestId?: string;
}

/** A request waiting in the inbox, as `npm run approve` lists it. */
export interface PendingApproval {
  readonly id: string;
  readonly mutantKey: string;
  readonly reason: string;
  readonly requestedAt: string;
}

function mutantKeyOf(request: PermissionRequestRecord): string {
  const key = request.arguments.mutantKey;
  return typeof key === 'string' ? key : '';
}

export class ApprovalInbox {
  readonly path: string;
  readonly controller: PermissionController;

  constructor(path: string) {
    this.path = path;
    this.controller = new PermissionController(new FilePermissionStore(path), { requestTtlMs: REQUEST_TTL_MS });
  }

  private approval(key: string): ReturnType<typeof createToolPermissionApprovalRequest> {
    return createToolPermissionApprovalRequest(acceptMutantTool, { mutantKey: key }, CONTEXT);
  }

  /** The keys among `keys` a person approved. */
  async approvedKeys(keys: Iterable<string>): Promise<Set<string>> {
    const approved = new Set<string>();
    for (const key of new Set(keys)) {
      if ((await this.controller.activeGrantForToolApproval(this.approval(key), CONTEXT)) !== undefined) approved.add(key);
    }
    return approved;
  }

  /** Files a request for each mutant no grant covers yet; one request per mutant, however often it is asked. */
  async ask(mutants: readonly MutantQuestion[]): Promise<Asked[]> {
    const answers: Asked[] = [];
    for (const mutant of mutants) {
      try {
        await assertToolPermissionGrant(this.controller, acceptMutantTool, { mutantKey: mutant.key }, CONTEXT, {
          reason: requestReason(mutant),
        });
        answers.push({ key: mutant.key, status: 'approved' });
      } catch (error) {
        if (!(error instanceof ToolPermissionRequiredError)) throw error;
        answers.push({ key: mutant.key, status: 'queued', requestId: error.request.id });
      }
    }
    return answers;
  }

  /** The requests waiting for a person, oldest first. */
  async pending(): Promise<PendingApproval[]> {
    const requests = await this.controller.store.listRequests({ status: 'pending' });
    return requests
      .filter((request) => request.toolName === ACCEPT_MUTANT)
      .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt))
      .map((request) => ({ id: request.id, mutantKey: mutantKeyOf(request), reason: request.reason, requestedAt: request.requestedAt }));
  }

  /** The pending requests of one repo, by the file they wait on (relative to the package folder). */
  async pendingByFile(repo: string): Promise<Map<string, PendingApproval[]>> {
    const byFile = new Map<string, PendingApproval[]>();
    for (const item of await this.pending()) {
      const where = reasonFile(item.reason);
      if (where?.repo !== repo) continue;
      byFile.set(where.file, [...(byFile.get(where.file) ?? []), item]);
    }
    return byFile;
  }

  /** Where each mutant's newest request stands; a key never asked about is left out. */
  async decisions(keys: Iterable<string>): Promise<Map<string, MutantDecision>> {
    const wanted = new Set(keys);
    const requests = await this.controller.store.listRequests({ toolName: ACCEPT_MUTANT });
    const found = new Map<string, MutantDecision>();
    for (const request of [...requests].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt))) {
      const key = mutantKeyOf(request);
      if (!wanted.has(key)) continue;
      const known = ['pending', 'approved', 'denied', 'expired'] as const;
      const status = (known as readonly string[]).includes(request.status) ? (request.status as MutantDecision['status']) : 'other';
      found.set(key, {
        key,
        requestId: request.id,
        status,
        requestReason: request.reason,
        ...(request.reviewerId === undefined ? {} : { reviewer: request.reviewerId }),
        ...(request.decisionReason === undefined ? {} : { reason: request.decisionReason }),
        ...(request.decidedAt === undefined ? {} : { decidedAt: request.decidedAt }),
      });
    }
    return found;
  }

  async approve(id: string, reviewerId: string, reason: string): Promise<void> {
    await this.controller.approve(id, { reviewerId, reason });
  }
}
