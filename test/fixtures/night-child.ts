// Runs a practice night with Tirion, Stryker and the Prover faked, in its own process, so a test can kill it with
// SIGKILL mid-way. Usage: node night-child.ts '<json>' with { dir, drillSeconds? } ; exits with the night's code.
import { join } from 'node:path';
import { runNight } from '../../src/night.ts';
import { fakeNightDeps } from '../helpers/night-fakes.ts';

const settings = JSON.parse(process.argv[2] ?? '{}') as { dir?: string; drillSeconds?: number };
if (settings.dir === undefined) throw new Error("usage: night-child.ts '{\"dir\": \"…\", \"drillSeconds\": 600}'");
const dir = settings.dir;

const outcome = await runNight({
  practice: true,
  ...(settings.drillSeconds === undefined ? {} : { drill: true, drillSeconds: settings.drillSeconds }),
  stateRoot: join(dir, 'state'),
  runsRoot: join(dir, 'runs'),
  workRoot: join(dir, 'work'),
  tempRoots: [],
  deps: { ...fakeNightDeps(join(dir, 'effects.jsonl')), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
});
process.exit(outcome.exitCode);
