// `npm run plug-test`: the pull-the-plug test, for judges. A practice night on practice/ with the same fakes the CI
// tests use (test/helpers/night-fakes.ts: Tirion, Stryker and the Prover faked), so it needs no API key, no Tirion and
// no SonarQube account, and runs in well under 2 minutes. Inside the first file, right after its task A was proven,
// committed and saved, it pauses with a countdown: press Ctrl+C then, and run it again. The second start picks up the
// same run, and its log ends with `picked up again: …` and `finished steps redone: 0`.
//
//   npm run plug-test [-- --seconds <countdown>] [--dir <folder>]
//
// Everything goes into state/plug-test/ (git-ignored): the night's state, its log (runs/practice/night.log), its work
// folder, and effects.jsonl, one line per fake call, which shows that nothing ran twice. A start after a finished plug
// test starts a new one. The night runs with Omega's durable tool journal (state/nights/<threadId>/tool-journal.sqlite),
// so Omega no longer warns that tool calls re-run on resume; should any warning still come, it is shown, not hidden.
// The last line counts any repeats.
import { existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXIT, REPO_ROOT, runNight } from '../src/night.ts';
import { CURRENT_NIGHT_FILE } from '../src/state/thread.ts';
import { effectCounts, fakeNightDeps } from '../test/helpers/night-fakes.ts';

/** The saved step the plug test pauses after: inside the first file, once its task A is proven and committed. */
export const PLUG_STEP = 'src/pricing.ts task-a';
export const DEFAULT_SECONDS = 30;
/** The exit code after Ctrl+C, as a shell reports it (128 + SIGINT). */
export const CTRL_C_EXIT = 130;
export const PLUG_USAGE = 'usage: npm run plug-test [-- --seconds <countdown, 1-120>] [--dir <folder>]';

/** The code of Omega's warning "tool calls re-run on resume: no durable tool journal". */
export const JOURNAL_WARNING_CODE = 'OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT';
/** The one line printed right after that warning. */
export const JOURNAL_WARNING_NOTE =
  "plug test: that warning is Omega's own, shown on purpose: the night should run with Omega's tool journal, and the crew's own journal keeps finished steps from running again; the last line counts any repeats.";

/** A process warning as the plug test prints it: Node's own words, then the note after Omega's tool-journal warning. */
export function warningLines(warning: Error & { readonly code?: string }): string[] {
  const shown = `(node) ${warning.code === undefined ? '' : `[${warning.code}] `}${warning.name}: ${warning.message}`;
  return warning.code === JOURNAL_WARNING_CODE ? [shown, JOURNAL_WARNING_NOTE] : [shown];
}

export interface PlugIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

/** Fake calls that happened more than once over every start of this plug test, with how often each ran. */
export function repeatedCalls(effectsPath: string): Record<string, number> {
  return Object.fromEntries(Object.entries(effectCounts(effectsPath)).filter(([, count]) => count > 1));
}

/**
 * The end of the last line: `0` when nothing ran twice. A plug pulled in the middle of a step makes that one step run
 * again, and with no finished step redone, every repeat is such a step, so the line says so. Should a finished step have
 * been redone, the repeats are only counted.
 */
export function repeatsText(repeated: Readonly<Record<string, number>>, redone: number): string {
  const entries = Object.entries(repeated);
  if (entries.length === 0) return '0';
  return entries
    .map(([what, count]) => {
      if (redone > 0) return `${what} (${String(count)} times)`;
      const ran = count === 2 ? 'ran again' : `ran ${String(count)} times`;
      return `${what} (its step had not finished when the plug was pulled, so it ${ran})`;
    })
    .join(', ');
}

/** Runs (or picks up) the plug test; returns the exit code. */
export async function plugTest(argv: readonly string[], io: PlugIo): Promise<number> {
  let values: { seconds?: string; dir?: string };
  try {
    ({ values } = parseArgs({ args: [...argv], options: { seconds: { type: 'string' }, dir: { type: 'string' } }, strict: true }));
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : String(error)}\n${PLUG_USAGE}`);
    return EXIT.usage;
  }
  const seconds = values.seconds === undefined ? DEFAULT_SECONDS : Number(values.seconds);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 120) {
    io.err(`--seconds must be a whole number from 1 to 120\n${PLUG_USAGE}`);
    return EXIT.usage;
  }
  const dir = resolve(values.dir ?? join(REPO_ROOT, 'state', 'plug-test'));
  const stateRoot = join(dir, 'state');
  const effectsPath = join(dir, 'effects.jsonl');
  const stopped = existsSync(join(stateRoot, 'practice', CURRENT_NIGHT_FILE));
  if (stopped) {
    io.out(`plug test: a plug test was stopped part-way (${dir}); picking it up again\n`);
  } else {
    rmSync(dir, { recursive: true, force: true });
    io.out(
      [
        'plug test: a practice night on practice/ with the CI tests\' fakes (no API keys, no Tirion, no SonarQube account).',
        `It pauses for ${String(seconds)} s after ${PLUG_STEP} is saved: press Ctrl+C then, and run \`npm run plug-test\` again.`,
        '',
      ].join('\n'),
    );
  }

  const started = Date.now();
  const outcome = await runNight({
    practice: true,
    drill: true,
    drillSeconds: seconds,
    drillAt: [PLUG_STEP],
    stateRoot,
    runsRoot: join(dir, 'runs'),
    workRoot: join(dir, 'work'),
    pauseRoot: dir,
    tempRoots: [],
    echo: (line) => {
      io.out(line);
      if (line.includes(`drill: ${PLUG_STEP} saved`)) io.out('>>> Pull the plug now: press Ctrl+C, then run `npm run plug-test` again.');
    },
    deps: { ...fakeNightDeps(effectsPath), sleep: (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)) },
  });
  if (outcome.exitCode !== EXIT.ok) {
    io.err(`plug test: the night stopped: ${outcome.message}`);
    return outcome.exitCode;
  }
  const took = `${String(Math.round((Date.now() - started) / 1000))} s`;
  if (outcome.resumed !== true) {
    io.out(`\nplug test: the night ran to the end in ${took} without being stopped. Run \`npm run plug-test\` again and press Ctrl+C during the countdown.`);
    return EXIT.ok;
  }
  const repeated = repeatedCalls(effectsPath);
  const redone = outcome.redone ?? 0;
  io.out(
    [
      '',
      `plug test: picked up again: the same run (${outcome.runId ?? '?'}) carried on from where the plug was pulled, and finished in ${took}`,
      `plug test: the whole log: ${join(dir, 'runs', 'practice', 'night.log')}`,
      `plug test: finished steps redone: ${String(redone)}`,
      // The last line: the repeats, counted from every fake call of every start.
      `plug test: fake Tirion, Stryker and Prover calls made twice: ${repeatsText(repeated, redone)}`,
    ].join('\n'),
  );
  // A repeat with no finished step redone is the step the plug cut off, run again: the test still passes.
  return redone === 0 ? EXIT.ok : EXIT.failed;
}

const script = process.argv[1];
if (script !== undefined && resolve(script) === fileURLToPath(import.meta.url)) {
  const io: PlugIo = { out: (line) => process.stdout.write(`${line}\n`), err: (line) => process.stderr.write(`${line}\n`) };
  // The plug test prints process warnings itself, so the line that explains Omega's comes right after it.
  process.removeAllListeners('warning');
  process.on('warning', (warning) => {
    for (const line of warningLines(warning)) io.err(line);
  });
  // Ctrl+C pulls the plug: the process ends at once, mid-step, as in a crash; the next start picks up the same run.
  process.once('SIGINT', () => {
    io.out('\n\nplug pulled (Ctrl+C). Now run `npm run plug-test` again: it picks up where this one stopped.');
    process.exit(CTRL_C_EXIT);
  });
  process.exitCode = await plugTest(process.argv.slice(2), io);
}
