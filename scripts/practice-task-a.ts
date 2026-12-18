// One real task A on practice/ (docs/plan.md §5 step 6): Break #1, start-fix, the Writer (Tirion, headless), then the
// Prover, with up to two hand-backs on the same Tirion session. The whole night runs with `npm run night -- --practice`
// (src/night.ts); this script stays for trying task A alone.
//
//   node scripts/practice-task-a.ts [src/pricing.ts]
//
// The file must be a .ts file inside practice/src/ (its real path is checked; anything else is refused).
//
// It copies practice/ to a fresh work folder outside the repo and $TMPDIR (~/.graveyard/work/practice), makes it a git
// repo, and logs to runs/practice/ (night.log, events.jsonl, files/<fileId>/). Practice mode skips GitHub and
// SonarQube projects (decision 12): the issues come from practice/issues.json. Tirion needs the network and its own
// credential stores, so run it outside any sandbox.
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { checkStartFix } from '../src/guards/start-fix.ts';
import { NightLog } from '../src/log.ts';
import { breakFile } from '../src/roles/breaker.ts';
import { type ProverVerdict, proveTaskA } from '../src/roles/prover.ts';
import { MAX_HANDBACKS, type WriterRun, handbackPrompt, runWriter, taskAPrompt } from '../src/roles/writer.ts';
import { issuesByFile, rangesForIssues, readIssuesFile } from '../src/tools/issues.ts';
import { PathRefusedError, realPathInside } from '../src/tools/safe-path.ts';
import type { LineRange } from '../src/tools/source.ts';
import { formatUsd } from '../src/tools/tirion.ts';

const REPO = resolve(import.meta.dirname, '..');
const PRACTICE = join(REPO, 'practice');
const FILE = practiceFile(process.argv[2] ?? 'src/pricing.ts');
const WORK = join(homedir(), '.graveyard', 'work', 'practice');
const RUN_DIR = join(REPO, 'runs', 'practice');
const FILE_ID = `practice-${FILE.replaceAll('/', '-').replace(/\.ts$/, '')}`;
const OUT_DIR = join(RUN_DIR, 'files', FILE_ID);
const TEST_COMMAND = 'npx vitest run';
const STRYKER_TIMEOUT_MS = 10 * 60_000;

/** The file to work on, relative to practice/ with forward slashes; exits with a message when it is refused. */
function practiceFile(given: string): string {
  try {
    const real = realPathInside(given, { root: join(PRACTICE, 'src'), rootName: 'practice/src', extensions: ['.ts'], base: PRACTICE });
    return relative(realpathSync(PRACTICE), real).split(sep).join('/');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason = error instanceof PathRefusedError ? error.message : code === 'ENOENT' ? 'file not found' : String(error);
    console.error(`${given}: ${reason}\nusage: node scripts/practice-task-a.ts [src/<file>.ts]  (a file inside practice/src/)`);
    process.exit(2);
  }
}

function git(...args: string[]): string {
  return execFileSync('git', ['-C', WORK, '-c', 'user.name=Graveyard Shift', '-c', 'user.email=crew@graveyard.invalid', ...args], {
    encoding: 'utf8',
  });
}

/** A fresh copy of practice/ as a git repo with one commit; node_modules is linked, not copied. */
function resetWorkFolder(): void {
  rmSync(WORK, { recursive: true, force: true });
  cpSync(PRACTICE, WORK, { recursive: true, filter: (source) => !/[/\\](node_modules|reports|\.stryker-tmp)$/.test(source) });
  symlinkSync(join(PRACTICE, 'node_modules'), join(WORK, 'node_modules'), 'dir');
  git('init', '-q');
  writeFileSync(join(WORK, '.git', 'info', 'exclude'), 'node_modules\nreports/\n.stryker-tmp/\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'practice base');
}

function summary(run: WriterRun): Record<string, unknown> {
  return {
    label: run.label,
    status: run.status,
    exitCode: run.exitCode,
    sessionId: run.sessionId,
    cost: formatUsd(run.costUsdMicros),
    savings: run.savingsSource === 'not_reported' ? 'not reported' : `${formatUsd(run.savingsUsdMicros)} (${run.savingsSource})`,
    sonarCalls: run.sonarCalls.map((call) => `${call.tool} ${JSON.stringify(call.arguments)} → ${call.status ?? 'no result'}`),
    finalText: run.finalText,
  };
}

async function main(): Promise<void> {
  const config = loadConfig(join(REPO, 'graveyard.yml'));
  resetWorkFolder();
  const log = new NightLog({ dir: RUN_DIR });
  log.say('night', `practice run, task A on ${FILE}: GitHub and SonarQube projects skipped (practice mode); issues from practice/issues.json`);

  const issues = issuesByFile(readIssuesFile(join(WORK, 'issues.json'))).get(FILE) ?? [];
  const { ranges } = rangesForIssues(issues);
  const breakOptions = { packageDir: WORK, file: FILE, testRunner: 'vitest' as const, outDir: OUT_DIR, log, timeoutMs: STRYKER_TIMEOUT_MS };
  const first = await breakFile({ ...breakOptions, ranges, label: 'mutants-1' });
  const decision = await checkStartFix({
    file: FILE,
    source: readFileSync(join(WORK, FILE), 'utf8'),
    ranges,
    mutants: first.mutants,
    rebreak: async (wide: LineRange[]) => (await breakFile({ ...breakOptions, ranges: wide, label: 'mutants-1-widened' })).mutants,
  });
  log.say('night', decision.message, { type: 'startfix.decision' });
  if (decision.allowed || decision.reason !== 'not_caught') {
    console.log(`No task A to do: ${decision.message}`);
    return;
  }

  const runs: WriterRun[] = [];
  let run = await runWriter({
    task: 'A',
    file: FILE,
    prompt: taskAPrompt({
      file: FILE,
      packagePath: '.',
      ranges: decision.ranges,
      mutants: decision.notCaught,
      testCommand: TEST_COMMAND,
      maxTestLines: config.max_test_lines_per_file,
    }),
    label: 'a-1',
    workDir: WORK,
    outDir: OUT_DIR,
    model: config.models.writer,
    log,
  });
  runs.push(run);

  let verdict: ProverVerdict | undefined;
  for (let handback = 0; handback <= MAX_HANDBACKS; handback += 1) {
    verdict = await proveTaskA({
      workDir: WORK,
      packagePath: '.',
      file: FILE,
      testCommand: TEST_COMMAND,
      testRunner: 'vitest',
      allowedPaths: config.allowed_paths,
      maxLinesChangedPerFix: config.max_lines_changed_per_fix,
      maxTestLinesPerFile: config.max_test_lines_per_file,
      outDir: OUT_DIR,
      breakLabel: `mutants-${String(handback + 2)}`,
      ranges: decision.ranges,
      survivors: decision.notCaught,
      strykerTimeoutMs: STRYKER_TIMEOUT_MS,
      log,
    });
    if (verdict.passed || handback === MAX_HANDBACKS || run.sessionId === undefined) break;
    run = await runWriter({
      task: 'A',
      file: FILE,
      prompt: handbackPrompt({ task: 'A', file: FILE, attempt: handback + 1, reasons: verdict.reasons }),
      label: `a-${String(handback + 2)}`,
      workDir: WORK,
      outDir: OUT_DIR,
      model: config.models.writer,
      resumeSessionId: run.sessionId,
      log,
    });
    runs.push(run);
  }

  git('add', '-A');
  writeFileSync(join(OUT_DIR, 'task-a.diff'), git('diff', '--cached'));
  console.log(
    JSON.stringify(
      {
        file: FILE,
        survivorsBefore: decision.notCaught.length,
        writerRuns: runs.map(summary),
        prover: verdict === undefined ? undefined : { passed: verdict.passed, checks: verdict.checks, reasons: verdict.reasons },
        diff: join(OUT_DIR, 'task-a.diff'),
        log: log.logPath,
      },
      null,
      2,
    ),
  );
}

await main();
