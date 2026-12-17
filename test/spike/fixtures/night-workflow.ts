// A miniature "night" for the Omega spike: input -> mapStep("files") -> output, one tool step per item.
// Used by test/spike/omega.spike.test.ts and by night-child.ts, which runs it in a child process that the test kills.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import {
  SqliteWorkflowRunStore,
  createWorkflowCheckpointer,
  defineWorkflow,
  inputStep,
  mapStep,
  outputStep,
  tool,
  toolStep,
} from '@future-agi/omega-core';
import type { OmegaWorkflow, WorkflowCheckpointer } from '@future-agi/omega-core';

/** How the per-file tool misbehaves, by file id. */
export interface SpikeBehaviour {
  /** This item throws. */
  readonly throwOn?: string;
  /** This item never returns (the process must be killed). */
  readonly hangOn?: string;
  /** This item returns about this many bytes of padding, to see whether outputs land in checkpoints. */
  readonly padBytes?: number;
}

export interface SpikeEffect {
  readonly fileId: string;
  readonly event: 'started' | 'finished';
  readonly pid: number;
}

export const FILE_IDS = ['a', 'b', 'c', 'd'] as const;

export function nightInput(fileIds: readonly string[] = FILE_IDS): { files: { fileId: string }[] } {
  return { files: fileIds.map((fileId) => ({ fileId })) };
}

function record(effectsPath: string, effect: Omit<SpikeEffect, 'pid'>): void {
  appendFileSync(effectsPath, `${JSON.stringify({ ...effect, pid: process.pid })}\n`);
}

export function readEffects(effectsPath: string): SpikeEffect[] {
  if (!existsSync(effectsPath)) return [];
  return readFileSync(effectsPath, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as SpikeEffect);
}

/** The night workflow; every item appends `started` and `finished` lines to `effectsPath`. */
export function nightWorkflow(effectsPath: string, behaviour: SpikeBehaviour = {}): OmegaWorkflow {
  const fileJob = tool({
    name: 'file_job',
    description: 'Runs the whole pipeline for one file.',
    inputSchema: { fileId: 'string' },
    execute: async ({ fileId }: { fileId: string }) => {
      record(effectsPath, { fileId, event: 'started' });
      if (fileId === behaviour.hangOn) {
        await new Promise<never>(() => setInterval(() => undefined, 1_000));
      }
      if (fileId === behaviour.throwOn) {
        throw new Error(`file ${fileId} blew up`);
      }
      record(effectsPath, { fileId, event: 'finished' });
      return { fileId, status: 'pr_ready', padding: 'x'.repeat(behaviour.padBytes ?? 0) };
    },
  });
  const item = defineWorkflow({
    id: 'file-job',
    name: 'File job',
    steps: [
      inputStep(),
      toolStep('work', fileJob, { arguments: { fileId: '{{input.fileId}}' } }),
      outputStep('final', { inputFrom: 'nodes.work.content' }),
    ],
  });
  return defineWorkflow({
    id: 'night',
    name: 'Night',
    steps: [
      inputStep(),
      mapStep('files', item, { inputFrom: 'input.files', maxConcurrency: 1 }),
      outputStep('final', { inputFrom: 'nodes.files' }),
    ],
  });
}

export interface SpikeThread {
  readonly store: SqliteWorkflowRunStore;
  readonly checkpointer: WorkflowCheckpointer;
  close(): void;
}

/** Opens the SQLite run store at `dbPath` and a checkpointer over it (default settings), as night.ts will. */
export async function openThread(dbPath: string): Promise<SpikeThread> {
  const store = await SqliteWorkflowRunStore.open(dbPath);
  const checkpointer = createWorkflowCheckpointer({ store });
  return {
    store,
    checkpointer,
    close: () => {
      store.close();
    },
  };
}
