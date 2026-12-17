// The Omega spike (docs/plan.md §5, step 2): does every Omega API the design names exist, where is it
// imported from, and what do resume, a failing mapStep item and a checkpoint really do?
// The answers are written up in docs/omega-notes.md. Each test here backs one statement there.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as omegaCore from '@future-agi/omega-core';
import * as omegaFramework from '@future-agi/omega-core/framework';
import * as omegaSubagents from '@future-agi/omega-core/subagents';
import { lastToolOutputs, scriptedModel } from '@future-agi/omega-core/testing';
import type { ModelProvider } from '@future-agi/omega-core';
import * as omegaSdk from '@future-agi/omega-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FILE_IDS, nightInput, nightWorkflow, openThread, readEffects } from './fixtures/night-workflow.ts';
import type { SpikeEffect } from './fixtures/night-workflow.ts';

const CHILD_SCRIPT = fileURLToPath(new URL('fixtures/night-child.ts', import.meta.url));

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-omega-spike-'));
  // Omega's file stores (approval inbox, subagent sessions) encrypt at rest with a key kept in the
  // Omega home, ~/.omega/store.key by default. Keep the spike's key out of the real home.
  process.env.OMEGA_HOME = join(dir, 'omega-home');
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function exportsOf(module: object): Record<string, unknown> {
  return module as Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  expect(value).toBeTypeOf('object');
  expect(value).not.toBeNull();
  return value as Record<string, unknown>;
}

/** "a:started a:finished b:started ..." from the effects file, to compare runs at a glance. */
function trail(effects: readonly SpikeEffect[]): string {
  return effects.map((effect) => `${effect.fileId}:${effect.event}`).join(' ');
}

function startedCount(effects: readonly SpikeEffect[], fileId: string): number {
  return effects.filter((effect) => effect.fileId === fileId && effect.event === 'started').length;
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Runs the night in a child process that hangs on `hangOn`, and kills it with SIGKILL once that item started. */
async function crashNight(db: string, effects: string, threadId: string, hangOn: string): Promise<NodeJS.Signals | null> {
  const child = spawn(process.execPath, ['--no-warnings', CHILD_SCRIPT, db, effects, threadId, hangOn], {
    stdio: 'ignore',
  });
  const exited = new Promise<NodeJS.Signals | null>((resolve) => {
    child.once('exit', (_code, signal) => {
      resolve(signal);
    });
  });
  await waitFor(() => startedCount(readEffects(effects), hangOn) > 0, `item ${hangOn} to start`);
  child.kill('SIGKILL');
  return exited;
}

describe('the Omega APIs the design names', () => {
  const core = exportsOf(omegaCore);

  it.each([
    'defineWorkflow',
    'mapStep',
    'createWorkflowCheckpointer',
    'SqliteWorkflowRunStore',
    'createOmega',
    'runOmegaDurableTaskEpoch',
    'CommandSubagentRunner',
    'SubagentSupervisor',
    'LocalSandbox',
    'createSpendBudgetLedger',
    'createSpendBudgetedModelProvider',
    'OmegaSpendBudgetExceededError',
    'PermissionController',
    'FilePermissionStore',
    'createPermissionApprovalHandler',
  ])('%s is exported by @future-agi/omega-core', (name) => {
    expect(core[name]).toBeTypeOf('function');
  });

  it('runWorkflow is a method of the app createOmega returns', () => {
    expect(exportsOf(omegaCore.createOmega()).runWorkflow).toBeTypeOf('function');
  });

  it('spendBudget is a run option, not an export', () => {
    expect(core.spendBudget).toBeUndefined();
    const policy = { maxRunUsd: 2, priceTable: { 'claude-haiku-5-5': { inputPerMillionUsd: 1, outputPerMillionUsd: 5 } } };
    expect(omegaCore.createOmega({ spendBudget: policy }).runtime.spendBudget).toEqual(policy);
  });

  it('the subpath entry points export the same objects as the root', () => {
    expect(omegaFramework.defineWorkflow).toBe(omegaCore.defineWorkflow);
    expect(omegaFramework.mapStep).toBe(omegaCore.mapStep);
    expect(omegaFramework.createOmega).toBe(omegaCore.createOmega);
    expect(omegaSubagents.CommandSubagentRunner).toBe(omegaCore.CommandSubagentRunner);
    expect(omegaSubagents.SubagentSupervisor).toBe(omegaCore.SubagentSupervisor);
  });

  it('@future-agi/omega-sdk has no workflow, checkpoint or subagent APIs', () => {
    const sdk = exportsOf(omegaSdk);
    for (const name of ['defineWorkflow', 'mapStep', 'createWorkflowCheckpointer', 'CommandSubagentRunner']) {
      expect(sdk[name], name).toBeUndefined();
    }
    expect(sdk.createOmega).toBe(omegaCore.createOmega);
  });
});

describe('mapStep and resume', () => {
  it('a resume after a crash skips the items that already finished', { timeout: 30_000 }, async () => {
    const db = join(dir, 'crash.sqlite');
    const effects = join(dir, 'crash.jsonl');
    expect(await crashNight(db, effects, 'night-crash', 'c')).toBe('SIGKILL');
    expect(trail(readEffects(effects))).toBe('a:started a:finished b:started b:finished c:started');

    const thread = await openThread(db);
    try {
      const app = omegaCore.createOmega();
      const stopped = await app.getWorkflowState('night-crash', { checkpointer: thread.checkpointer });
      expect(stopped?.status).toBe('running');
      expect(stopped?.nextNodeIds).toEqual(['files']);

      // What the last checkpoint holds mid-mapStep: each finished item with its output, and the
      // in-flight item with its own child checkpoint.
      const inFlight = asRecord(asRecord(stopped?.state.inFlightChildRuns).files);
      const childRuns = inFlight.childRuns as { index: number; status: string; output?: unknown; checkpoint?: unknown }[];
      expect(childRuns.map((child) => `${String(child.index)}:${child.status}`)).toEqual([
        '0:succeeded',
        '1:succeeded',
        '2:failed',
      ]);
      expect(childRuns[0]?.output).toMatchObject({ fileId: 'a', status: 'pr_ready' });
      expect(childRuns[2]?.checkpoint).toMatchObject({ phase: 'after_superstep', nextNodeIds: ['work'] });

      // A changed graph is refused, and leaves the run resumable: one with the same step ids but
      // another item workflow, and one that lost the step the checkpoint names.
      const otherItem = omegaCore.defineWorkflow({
        id: 'file-job',
        name: 'File job',
        steps: [omegaCore.inputStep(), omegaCore.outputStep('final')],
      });
      const changed = omegaCore.defineWorkflow({
        id: 'night',
        name: 'Night',
        steps: [
          omegaCore.inputStep(),
          omegaCore.mapStep('files', otherItem, { inputFrom: 'input.files', maxConcurrency: 1 }),
          omegaCore.outputStep('final', { inputFrom: 'nodes.files' }),
        ],
      });
      const withoutFiles = omegaCore.defineWorkflow({
        id: 'night',
        name: 'Night',
        steps: [omegaCore.inputStep(), omegaCore.outputStep('final')],
      });
      const onThread = { threadId: 'night-crash', checkpointer: thread.checkpointer };
      await expect(app.runWorkflow(changed, nightInput(), onThread)).rejects.toMatchObject({
        name: 'WorkflowGraphChangedError',
      });
      await expect(app.runWorkflow(withoutFiles, nightInput(), onThread)).rejects.toThrow(
        /references unknown workflow node: files/,
      );

      // Running the same thread again resumes the stopped run under its own id.
      const resumed = await app.runWorkflow(nightWorkflow(effects), nightInput(), onThread);
      expect(resumed.status).toBe('succeeded');
      expect(resumed.id).toBe(stopped?.runId);
      expect(resumed.output).toEqual(FILE_IDS.map((fileId) => ({ fileId, status: 'pr_ready', padding: '' })));
      const after = readEffects(effects);
      expect(trail(after)).toBe(
        'a:started a:finished b:started b:finished c:started c:started c:finished d:started d:finished',
      );
      expect(after.filter((effect) => effect.fileId === 'a').every((effect) => effect.pid !== process.pid)).toBe(true);
    } finally {
      thread.close();
    }
  });

  it('an item that throws fails the map step, and no later item starts', async () => {
    const effects = join(dir, 'throw.jsonl');
    const thread = await openThread(join(dir, 'throw.sqlite'));
    try {
      const run = await omegaCore.createOmega().runWorkflow(nightWorkflow(effects, { throwOn: 'b' }), nightInput(), {
        threadId: 'night-throw',
        checkpointer: thread.checkpointer,
      });
      expect(run.status).toBe('failed');
      expect(run.output).toEqual({
        error: 'Map step files failed at item 1 (child workflow file-job): file b blew up',
      });
      expect(trail(readEffects(effects))).toBe('a:started a:finished b:started');
      const files = run.steps.find((step) => step.nodeId === 'files');
      expect(files?.childRuns?.map((child) => child.status)).toEqual(['succeeded', 'failed']);
    } finally {
      thread.close();
    }
  });

  it('running the thread again after a failed run starts a new run from the first item', async () => {
    const effects = join(dir, 'rerun.jsonl');
    const thread = await openThread(join(dir, 'rerun.sqlite'));
    try {
      const app = omegaCore.createOmega();
      const options = { threadId: 'night-rerun', checkpointer: thread.checkpointer };
      const failed = await app.runWorkflow(nightWorkflow(effects, { throwOn: 'b' }), nightInput(), options);
      const again = await app.runWorkflow(nightWorkflow(effects), nightInput(), options);
      expect(failed.status).toBe('failed');
      expect(again.status).toBe('succeeded');
      expect(again.id).not.toBe(failed.id);
      expect(startedCount(readEffects(effects), 'a')).toBe(2);
    } finally {
      thread.close();
    }
  });

  it('resumeWorkflow from a failed run re-runs only the failed item and the ones after it', async () => {
    const effects = join(dir, 'resume-failed.jsonl');
    const thread = await openThread(join(dir, 'resume-failed.sqlite'));
    try {
      const app = omegaCore.createOmega();
      const failed = await app.runWorkflow(nightWorkflow(effects, { throwOn: 'b' }), nightInput(), {
        threadId: 'night-resume-failed',
        checkpointer: thread.checkpointer,
      });
      const record = await thread.store.get(failed.id);
      if (record === undefined) throw new Error('the failed run was not stored');
      const resumed = await app.resumeWorkflow(nightWorkflow(effects), nightInput(), {
        checkpoint: omegaCore.workflowRunCheckpoint(record, 'latest'),
        previousSteps: record.run.steps,
        previousCheckpoints: record.run.checkpoints,
      });
      expect(resumed.status).toBe('succeeded');
      expect(resumed.id).not.toBe(failed.id);
      expect(trail(readEffects(effects))).toBe(
        'a:started a:finished b:started b:started b:finished c:started c:finished d:started d:finished',
      );
    } finally {
      thread.close();
    }
  });

  it('a checkpoint stores the input, every finished output and the full step records', async () => {
    const padBytes = 10_000;
    const thread = await openThread(join(dir, 'size.sqlite'));
    try {
      const run = await omegaCore.createOmega().runWorkflow(
        nightWorkflow(join(dir, 'size.jsonl'), { padBytes }),
        nightInput(),
        { threadId: 'night-size', checkpointer: thread.checkpointer },
      );
      expect(run.checkpoints.map((checkpoint) => `${checkpoint.phase}@${String(checkpoint.superstep)}`)).toEqual([
        'after_superstep@0',
        'after_superstep@1',
        'after_superstep@2',
        'finished@2',
      ]);
      const afterMap = run.checkpoints[1];
      expect(Object.keys(afterMap ?? {}).sort()).toEqual([
        'completedNodeIds',
        'createdAt',
        'graphFingerprint',
        'id',
        'matchedEdgeIds',
        'nextNodeIds',
        'phase',
        'scheduledNodeIds',
        'state',
        'superstep',
      ]);
      const state = asRecord(afterMap?.state);
      expect(Object.keys(state).sort()).toEqual(['input', 'nodes', 'steps']);
      expect(Object.keys(asRecord(state.nodes)).sort()).toEqual(['files', 'input']);
      // Four outputs of 10 kB each make a checkpoint of several hundred kB: outputs are copied into
      // the node outputs, the step records and each item's child run.
      const totalOutput = FILE_IDS.length * padBytes;
      expect(JSON.stringify(afterMap).length).toBeGreaterThan(5 * totalOutput);
      const stored = await thread.store.get(run.id);
      expect(stored?.run.checkpoints).toHaveLength(4);
    } finally {
      thread.close();
    }
  });
});

describe('runOmegaDurableTaskEpoch (recipe 42)', () => {
  it('replays a succeeded activity, but never re-runs a failed step in the same epoch', async () => {
    const journal = await omegaCore.SqliteOmegaDurableTaskJournalStore.open(join(dir, 'journal.sqlite'));
    try {
      const pushes: string[] = [];
      const steps = (failOpenPr: boolean): omegaCore.OmegaDurableTaskStepDefinition[] => [
        {
          stepId: 'push',
          stepKind: 'activity',
          // A fixed key, not the default (which includes the epoch id), so a later epoch replays it.
          idempotencyKey: 'file-a:push',
          handler: () => {
            pushes.push('graveyard/file-a');
            return { result: { sha: 'abc123' } };
          },
        },
        {
          stepId: 'open-pr',
          stepKind: 'activity',
          handler: () => {
            if (failOpenPr) throw new Error('GitHub returned 502');
            return { result: { pr: 7 } };
          },
        },
      ];
      const task = { taskId: 'file-a', journal };
      const first = await omegaCore.runOmegaDurableTaskEpoch({ ...task, epochId: 'attempt-1', steps: steps(true) });
      expect(first.status).toBe('failed');
      await expect(
        omegaCore.runOmegaDurableTaskEpoch({ ...task, epochId: 'attempt-1', steps: steps(false) }),
      ).rejects.toThrow(/cannot replace failed with started/);

      const second = await omegaCore.runOmegaDurableTaskEpoch({ ...task, epochId: 'attempt-2', steps: steps(false) });
      expect(second.status).toBe('succeeded');
      expect(second.steps.map((step) => `${step.stepId}:${String(step.replayed)}`)).toEqual([
        'push:true',
        'open-pr:false',
      ]);
      expect(pushes).toEqual(['graveyard/file-a']);
    } finally {
      journal.close();
    }
  });
});

describe('CommandSubagentRunner and SubagentSupervisor (recipe 52)', () => {
  const profile = (code: string, timeoutMs?: number): omegaCore.SubagentProfile =>
    omegaCore.createShellSubagentProfile({
      id: 'tirion',
      name: 'Tirion',
      command: process.execPath,
      args: ['-e', code],
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
  const sandbox = (): omegaCore.LocalSandbox =>
    new omegaCore.LocalSandbox({ mode: 'local', root: dir, inheritEnv: false, secretEnv: ['SPIKE_NAMED_VAR'] });

  it('times out after 120 seconds unless told otherwise', () => {
    expect(new omegaCore.CommandSubagentRunner().defaultTimeoutMs).toBe(120_000);
  });

  it('gives the exit code as it is, writes the task to stdin and passes only named host variables', async () => {
    process.env.SPIKE_HOST_ONLY = 'host-only';
    process.env.SPIKE_NAMED_VAR = 'named';
    const code = [
      'let task = "";',
      'process.stdin.on("data", (chunk) => { task += chunk; });',
      'process.stdin.on("end", () => {',
      '  console.log([task, process.env.SPIKE_HOST_ONLY ?? "unset", process.env.SPIKE_NAMED_VAR ?? "unset"].join(" "));',
      '  process.exit(75);',
      '});',
    ].join('\n');
    const result = await new omegaCore.CommandSubagentRunner().run({
      task: 'fix-file',
      profile: profile(code, 10_000),
      sandbox: sandbox(),
    });
    expect(result.status).toBe('failed');
    expect(result.exitCode).toBe(75);
    expect(result.stdout.trim()).toBe('fix-file unset named');
  });

  it("reports its own timeout as timed_out, not as exit code 143", async () => {
    const result = await new omegaCore.CommandSubagentRunner().run({
      task: 'hang',
      profile: profile('setTimeout(() => undefined, 60_000);', 300),
      sandbox: sandbox(),
    });
    expect(result.status).toBe('timed_out');
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).not.toBe(143);
  });

  it('keeps supervised sessions in an encrypted file store', async () => {
    const storePath = join(dir, 'subagent-sessions.json');
    const supervisor = new omegaCore.SubagentSupervisor({ store: new omegaCore.FileSubagentSessionStore(storePath) });
    try {
      const started = await supervisor.start({ task: 'ok', profile: profile('process.exit(0)', 10_000), sandbox: sandbox() });
      const finished = await supervisor.wait(started.id);
      expect(finished.status).toBe('succeeded');
      expect(finished.result?.exitCode).toBe(0);
      expect(readFileSync(storePath, 'utf8')).toMatch(/^omega-encrypted-store /);
    } finally {
      supervisor.dispose();
    }
  });
});

describe('spendBudget (recipe 9)', () => {
  const price = { inputPerMillionUsd: 3, outputPerMillionUsd: 15 };
  const zeroSpend = { inputTokens: 0, outputTokens: 0, totalTokens: 0, usd: 0 };

  /** A scripted model that declares what a hard budget needs: a provider-side output cap and an input estimate. */
  function meteredModel(): ModelProvider {
    const scripted = scriptedModel({
      id: 'metered',
      turns: [{ content: 'report written', usage: { inputTokens: 1_000, outputTokens: 200 } }],
    });
    return {
      id: 'metered',
      supports: scripted.supports,
      honorsMaxOutputTokens: true,
      hardBudget: { estimateInputTokens: () => 2_000 },
      generate: (request) => scripted.generate(request),
    };
  }

  async function runOnLedger(spentSoFarUsd: number, model: ModelProvider = meteredModel()): Promise<string> {
    const ledger = omegaCore.createSpendBudgetLedger({
      id: 'night',
      policy: { maxRunUsd: 15, priceTable: { [model.id]: price } },
      initialSpend: { ...zeroSpend, usd: spentSoFarUsd },
    });
    const budgeted = omegaCore.createSpendBudgetedModelProvider(model, ledger);
    const result = await omegaCore.runAgent({ name: 'Reporter', instructions: 'Write the report.', model: budgeted.id }, 'go', {
      providers: [budgeted],
    });
    expect(ledger.snapshot().usd).toBeCloseTo(spentSoFarUsd + 0.006, 6);
    return JSON.stringify(result.content);
  }

  it('a shared ledger charges each model call', async () => {
    expect(await runOnLedger(0)).toBe('"report written"');
  });

  it('spend carried in with initialSpend (such as Tirion runs) blocks the next model call', async () => {
    await expect(runOnLedger(14.999)).rejects.toBeInstanceOf(omegaCore.OmegaSpendBudgetExceededError);
  });

  it('a hard budget refuses a provider that does not cap output tokens', async () => {
    const plain = scriptedModel({ id: 'metered', turns: [{ content: 'never sent' }] });
    await expect(runOnLedger(0, plain)).rejects.toThrow(/does not declare provider-side maxOutputTokens/);
  });
});

describe('the durable approval inbox (recipe 13)', () => {
  it('queues a gated call for a person, and covers the same call once approved', async () => {
    const storePath = join(dir, 'approvals.json');
    const controller = new omegaCore.PermissionController(new omegaCore.FilePermissionStore(storePath));
    const accepted: string[] = [];
    const acceptMutant = omegaCore.tool({
      name: 'accept_mutant',
      description: 'Treat a surviving mutant as harmless.',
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
      execute: ({ mutantKey }: { mutantKey: string }) => {
        accepted.push(mutantKey);
        return { accepted: mutantKey };
      },
    });
    const runProver = async (): Promise<string> => {
      const model = scriptedModel({
        id: 'scripted-prover',
        turns: [
          { content: '', toolCalls: [{ id: 'call-1', name: 'accept_mutant', arguments: { mutantKey: 'm-42' } }] },
          (request) => ({ content: JSON.stringify(lastToolOutputs(request)[0]?.output) }),
        ],
      });
      const result = await omegaCore.runAgent(
        { id: 'prover', name: 'Prover', instructions: 'Accept mutant m-42.', model: model.id, tools: [acceptMutant] },
        'go',
        { providers: [model], approveTool: omegaCore.createPermissionApprovalHandler(controller), run: { userId: 'night' } },
      );
      return typeof result.content === 'string' ? result.content : JSON.stringify(result.content);
    };

    expect(await runProver()).toMatch(/"approval":"rejected".*queued request perm_req_/);
    expect(accepted).toEqual([]);
    const [pending] = await controller.store.listRequests({ status: 'pending' });
    expect(pending).toMatchObject({ toolName: 'accept_mutant', arguments: { mutantKey: 'm-42' } });
    expect(readFileSync(storePath, 'utf8')).toMatch(/^omega-encrypted-store /);

    await controller.approve(pending?.id ?? '', { reviewerId: 'morning-person', reason: 'equivalent mutant' });
    expect(await runProver()).toBe('{"accepted":"m-42"}');
    expect(accepted).toEqual(['m-42']);
  });
});
