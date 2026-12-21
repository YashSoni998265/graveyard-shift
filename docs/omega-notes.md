# Omega notes: what the spike found

> Step 2 of `docs/plan.md` §5, run on 17 Dec 2026 against the installed `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` **1.5.0** (Node 26 here, Node 22.18 in CI). Every statement below is checked by `test/spike/omega.spike.test.ts`, which runs real workflows on a real SQLite run store and kills a real child process with `SIGKILL`. References: the Omega docs (`docs/public-docs/how-to/workflows/keep-workflow-state-on-a-thread.md`, `resume-after-a-crash.md`) and cookbook recipes 9, 13, 39, 42, 46 and 52 in github.com/future-agi/omega. `docs/design.md` has been corrected to match.

## Where each API lives

Everything the design names comes from **`@future-agi/omega-core`** (the root entry point). The cookbook imports `@omega/core`, which is the monorepo's internal name: our code always imports `@future-agi/omega-core`, and nothing is installed from `@omega/*`.

| The design says | Real import and shape | Notes |
| --- | --- | --- |
| `defineWorkflow` | `import { defineWorkflow } from '@future-agi/omega-core'` (also `/framework`) | `defineWorkflow({ id, name, steps })`. Steps come from `inputStep`, `toolStep`, `mapStep`, `outputStep`; without `edges` they run in order. |
| `mapStep` | same entry point (also `/framework`) | `mapStep('files', fileJobWorkflow, { inputFrom: 'nodes.scout.content.fileIds', maxConcurrency: 1 })`. Each list element is the input of one run of a child workflow, so `fileJob` becomes a `tool({ name, inputSchema, execute })` inside a `toolStep` of a small item workflow. The step's output is the list of item outputs, in order. |
| `createWorkflowCheckpointer` | same entry point | `createWorkflowCheckpointer({ store })`. Defaults: `durability: 'sync'` (each checkpoint is written before the next round), `maxCheckpoints: 10` per run, `claimLeaseMs: 300000`. |
| `SqliteWorkflowRunStore` | same entry point | `await SqliteWorkflowRunStore.open('state/runs.sqlite')`, a static async `open`, not `new`; `store.close()` when done. It uses `node:sqlite`, so no extra package. One row per run in the table `omega_workflow_runs`. |
| `app.runWorkflow(night, input, { threadId, checkpointer })` | `const app = createOmega()` from the same entry point (also `/framework`; `@future-agi/omega-sdk` re-exports `createOmega`) | Exactly as the design writes it. `app.getWorkflowState(threadId, { checkpointer })` reads the thread's newest checkpoint; `app.resumeWorkflow` continues a stored run from a checkpoint. |
| `runOmegaDurableTaskEpoch` | same entry point | With `await SqliteOmegaDurableTaskJournalStore.open(path)` or `new FileOmegaDurableTaskJournalStore(path)`. Recovery helpers: `planOmegaDurableTaskRecovery`, `compensateOmegaDurableTaskEpoch`. |
| `CommandSubagentRunner`, `SubagentSupervisor` | same entry point (also `/subagents`) | With `createShellSubagentProfile({ command, args, env, timeoutMs })`, `new LocalSandbox({ mode: 'local', root, inheritEnv: false })` and `new FileSubagentSessionStore(path)`. |
| `spendBudget` | **not an export**: an option of `createOmega`, `runAgent` and the runtime | `spendBudget: { maxRunUsd, priceTable, mode }` caps one run. One cap shared by many runs: `createSpendBudgetLedger({ policy, initialSpend })` plus `createSpendBudgetedModelProvider(model, ledger)`. A refusal throws `OmegaSpendBudgetExceededError`. |
| the approval inbox | `PermissionController`, `FilePermissionStore`, `createPermissionApprovalHandler` from the same entry point | Recipe 13. See "The approval inbox" below. |

`@future-agi/omega-sdk` adds nothing we need: it has no workflow, checkpoint or subagent API. Nothing on this list comes from `@future-agi/omega-memory` (omega-core depends on it).

## The three questions

### Does a resume skip mapStep items that already finished? Yes.

The test runs the night (items `a b c d`, `maxConcurrency: 1`) in a child process, waits until item `c` has started, and kills the process with `SIGKILL`. Then it calls `app.runWorkflow(night, input, { threadId, checkpointer })` again from the test process, with the same thread id and SQLite file:

- before the call, the thread's state is `running`, with `files` as the next step;
- the call resumes **the same run** (same run id): `a` and `b` do not run again, `c` runs again from the start, then `d` runs, and the run succeeds with all four outputs.

How: during a map step Omega rewrites the parent's checkpoint after every round of every item, not only at step boundaries. `state.inFlightChildRuns.files.childRuns` lists each finished item with its status and output, and the item in flight with its own child checkpoint (here "input done, `work` next").

What this means for us:

- **The item in flight re-runs its current tool step from scratch.** If `fileJob` is one tool step, a crash redoes the whole file, including every paid Writer run so far. So the file journal (decision 3) is still needed. The alternative, one workflow step per sub-stage inside the item, would let Omega resume at the last finished sub-stage, but the hand-back loops make that graph much more complex. Keep the file journal.
- **A resume needs the same workflow graph.** A changed graph throws `WorkflowGraphChangedError`, and a graph that lost the step named in the checkpoint throws `Checkpoint … references unknown workflow node: files`. Neither call changes the stored run, so it still resumes with the old graph. (`app.resumeWorkflow` takes `allowGraphChange: true`.) Don't change `night.ts` between a crash and the restart.
- Without a tool journal, Omega prints the warning `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` ("tool calls re-run on resume: no durable tool journal") once per process. The night now gives the runner Omega's durable tool journal: `createOmega({ journal: { store, runId } })` with a `SqliteOmegaDurableTaskJournalStore` in `state/nights/<threadId>/tool-journal.sqlite` and the thread id as `runId`, so a tool step that finished replays its saved output after a restart. Each step is annotated `idempotent: true` (it picks its own work up from the crew's journals), so a step a crash cut off runs again instead of being refused. `npm run plug-test` shows no warning now, and its last line still counts any repeats.
- Omega's docs warn that a second process calling the same thread resumes the run too, even while the first is still running, so a step can run twice. The single-instance lock is essential.

### Does an item that throws stop the rest? Yes.

With item `b` throwing, the map step fails with `Map step files failed at item 1 (child workflow file-job): file b blew up`. Items `c` and `d` never start, and the run ends `failed` with that message as its output.

Two more things the test checks:

- **Running the same thread again after a failed run does not resume it.** It starts a new run, with a new id, from item `a` (which then runs twice). The thread resumes only a run that stopped mid-way (a crash) or one waiting for an answer.
- `app.resumeWorkflow(night, input, { checkpoint: workflowRunCheckpoint(record, 'latest'), previousSteps: record.run.steps, previousCheckpoints: record.run.checkpoints })` does continue a failed run: it skipped `a` and re-ran `b`, `c` and `d`, under a new run id.

So the design's rule stands: `fileJob` never throws; any exception becomes `{ status: "gave_up", reason }`.

### What does a checkpoint store?

Each checkpoint has `id`, `phase` (`after_superstep`, `waiting`, `failed` or `finished`), `superstep`, `createdAt`, `completedNodeIds`, `scheduledNodeIds`, `matchedEdgeIds`, `nextNodeIds`, `graphFingerprint` and `state`. The `state` holds:

- `input`: the run's input;
- `nodes`: the output of every finished step, by step id;
- `steps`: the full record of every finished step (input, output, status, times, attempts, and for a map step each item's child run with its output);
- during a map step, `inFlightChildRuns` (see above).

The outputs are copied several times: four items with 10 kB outputs each produced a checkpoint of about 0.5 MB after the map step (the test checks it is over 5 times the outputs), and each later checkpoint holds them all again. The run store keeps the newest 10 checkpoints of each run by default.

So design rule 3 is right: step outputs hold only ids, paths and counts. The details live on disk under `runs/<date>/files/<fileId>/`.

## Other findings

### Durable tasks (recipe 42)

- Re-running the same `taskId` and `epochId` replays the activities that succeeded instead of running them again.
- A step that **threw** is journaled `failed`, and re-running the same epoch then throws `Omega durable-task journal transition conflict … cannot replace failed with started`. A retry needs a new epoch id. The default idempotency key includes the epoch id, so give each outside action a fixed `idempotencyKey` (e.g. `file-a:push`): then the actions that already succeeded replay in the new epoch.
- A step cut off by a **crash** stays `started`. A new run of the epoch is refused until the claim lease ends (`claimLeaseMs`, 600000 ms by default), unless it passes `takeOverStepIds`. That is where the Gatekeeper checks GitHub's real state first (recipe 42 uses `planOmegaDurableTaskRecovery` for this).
- **Only a succeeded key replays across epochs.** A fixed key whose record `failed`, or is still `started` after a crash, cannot be used by another epoch: Omega throws `durable-task journal identity conflict` (the identity includes the epoch id). So `src/state/journal.ts` runs the first attempt under the fixed key, takes a cut-off attempt over in its own epoch (`takeOverStepIds`), and retries a failed one under `<key>#<attempt>` in a new epoch. Checked in `test/state/journal.test.ts`.

### CommandSubagentRunner and SubagentSupervisor (recipe 52)

- The default timeout is 120000 ms, as the design says. Set `timeoutMs` on the profile or on the run (960000 ms, decision 15).
- The task string is written to the program's stdin. Tirion's flags go in `args`.
- The exit code is given as it is: an exit with 75 is `exitCode: 75`, `status: "failed"`.
- **The runner's own timeout is `status: "timed_out"`, `timedOut: true`, with exit code 1, not 143.** Our code must check `timedOut` as well as Tirion's own exit code 143.
- **`secretEnv` belongs to `LocalSandbox`**, not to the runner or the profile: it names host variables copied into every command. With `inheritEnv: false` a command gets only `PATH`, `HOME`, the temp variables, the profile's `env` and those names. Decision 13 passes none.
- `FileSubagentSessionStore` encrypts its file (see below).

### spendBudget (recipe 9)

- It meters **only Omega's own model calls**. Tirion runs outside Omega, so `src/state/budget.ts` must add Tirion's reported cost itself. A ledger cannot be charged except through a model call, so the night's ledger is created with `initialSpend` set to everything spent so far (Tirion plus agents); the test shows that a ledger started at $14.999 of $15 refuses the next call before sending it.
- The default `mode` is `block`. It refuses a call when not even one output token fits the remaining budget, and it refuses any provider that does not declare `honorsMaxOutputTokens` and a `hardBudget` input estimator.
- It needs a `priceTable` entry for each Claude model: the built-in table knows only Gemini 3.5 Flash and GLM-5 on Vertex AI.

### The approval inbox (recipe 13)

- It queues **gated tool calls**, not free-form requests. A tool with `annotations.approval: { mode: 'always' }` and a `permissions` entry is denied and queued as a pending request while no grant covers it. `controller.approve(id, { reviewerId, reason })` creates a grant; with `duration: 'until-revoked'` it covers the same call (same arguments) in every later run.
- So a possibly-harmless mutant becomes a gated call such as `accept_mutant({ mutantKey })`, and the start-fix gate treats an active grant for that key as "approved".
- Recipe 13 approves with the `omega permissions approve` command. That CLI is not among our dependencies (there is no `omega` in `node_modules/.bin`), so the morning approval needs a small command of ours that calls `controller.approve`.

### Omega's file stores are encrypted

`FilePermissionStore` and `FileSubagentSessionStore` write `omega-encrypted-store v2 aes-256-gcm` files. The key comes from `OMEGA_STORE_KEY` or from `$OMEGA_HOME/store.key`, by default `~/.omega/store.key`, which is created on first use. If neither works, the write fails with `OMEGA_STORE_KEY_UNAVAILABLE`. The night run and the approval command must use the same key. The SQLite run store and journal are not encrypted.
