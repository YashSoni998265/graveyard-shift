// Runs the spike's night in its own process so the test can kill it mid-mapStep with SIGKILL.
// Usage: node night-child.ts <dbPath> <effectsPath> <threadId> <hangOn>
import { createOmega } from '@future-agi/omega-core';
import { nightInput, nightWorkflow, openThread } from './night-workflow.ts';

const [dbPath, effectsPath, threadId, hangOn] = process.argv.slice(2);
if (dbPath === undefined || effectsPath === undefined || threadId === undefined || hangOn === undefined) {
  throw new Error('usage: night-child.ts <dbPath> <effectsPath> <threadId> <hangOn>');
}

const thread = await openThread(dbPath);
await createOmega().runWorkflow(nightWorkflow(effectsPath, { hangOn }), nightInput(), {
  threadId,
  checkpointer: thread.checkpointer,
});
