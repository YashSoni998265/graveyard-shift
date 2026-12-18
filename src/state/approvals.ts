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
          reason: `possibly harmless mutant in ${mutant.repo}: ${mutant.description}`,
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

  async approve(id: string, reviewerId: string, reason: string): Promise<void> {
    await this.controller.approve(id, { reviewerId, reason });
  }
}
