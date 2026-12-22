// Fakes for Tirion and Stryker, so the night runs in CI with no model calls and no mutation runs. The real Breaker
// and Writer code runs around them (summaries, prompts, log lines); only Stryker and Tirion are replaced, plus the
// Prover, whose real checks need both. Every fake call appends one line to an effects file, so a test can count what
// ran, even across processes it killed.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NightDeps } from '../../src/night.ts';
import { writeMorningReport } from '../../src/report/morning-report.ts';
import { type BreakFileOptions, breakFile } from '../../src/roles/breaker.ts';
import { type GatekeeperInput, gatekeep } from '../../src/roles/gatekeeper.ts';
import type { ProveTaskAInput, ProveTaskBInput, ProverVerdict } from '../../src/roles/prover.ts';
import { type WriterRunOptions, runWriter } from '../../src/roles/writer.ts';
import type { FormatOptions } from '../../src/tools/format.ts';
import type { ProcessResult } from '../../src/tools/process.ts';
import { type LineRange, enclosingFunction } from '../../src/tools/source.ts';
import { type Mutant, type RunStrykerOptions, type StrykerRun, groupMutants, mutantKey, verdictOf } from '../../src/tools/stryker.ts';
import type { RunTirionOptions, TirionRunResult } from '../../src/tools/tirion.ts';
import { NO_TRACING } from '../../src/tracing.ts';
import { FakeGitHub, type Round, fakeSonar } from './fake-github.ts';

export interface Effect {
  readonly what: string;
  readonly pid: number;
}

export function record(effectsPath: string, what: string): void {
  appendFileSync(effectsPath, `${JSON.stringify({ what, pid: process.pid })}\n`);
}

export function readEffects(effectsPath: string): Effect[] {
  if (!existsSync(effectsPath)) return [];
  return readFileSync(effectsPath, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Effect);
}

/** How many times each effect happened. */
export function effectCounts(effectsPath: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const effect of readEffects(effectsPath)) counts[effect.what] = (counts[effect.what] ?? 0) + 1;
  return counts;
}

/**
 * One mutant per range, on its first line, inside the enclosing function; none outside every function. In
 * `mutants-1`, a mutant on a line with `>=` survives (the practice tests miss every boundary); later breaks catch all.
 */
export function fakeMutants(cwd: string, file: string, ranges: readonly LineRange[], label: string): Mutant[] {
  const source = readFileSync(join(cwd, file), 'utf8');
  const lines = source.split('\n');
  const mutants: Mutant[] = [];
  for (const range of ranges) {
    const fn = enclosingFunction(source, file, range);
    if (fn === undefined) continue;
    const original = (lines[range.startLine - 1] ?? '').trim();
    const replacement = original.includes('>=') ? original.replace('>=', '>') : `/* ${original} */`;
    const status = label === 'mutants-1' && original.includes('>=') ? 'Survived' : 'Killed';
    mutants.push({
      key: mutantKey({ file, functionName: fn.name, mutator: 'EqualityOperator', original, replacement }),
      file,
      functionName: fn.name,
      mutator: 'EqualityOperator',
      original,
      replacement,
      status,
      verdict: verdictOf(status),
      start: { line: range.startLine, column: 1 },
      end: { line: range.startLine, column: 2 },
      killedBy: status === 'Killed' ? [{ id: 't-new', name: 'new test', file: 'test/graveyard.test.ts' }] : [],
      coveredBy: [],
    });
  }
  return mutants;
}

function fakeStryker(options: RunStrykerOptions): Promise<StrykerRun> {
  const mutants = fakeMutants(options.cwd, options.file, options.ranges, options.label);
  return Promise.resolve({ mutants, ...groupMutants(mutants), reportPath: join(options.outDir, `${options.label}.report.json`), durationMs: 1, mutate: options.file });
}

/** Tirion: task A adds a test file, task B (and a gate hand-back, `g`) adds a line to the file it fixes. */
function fakeTirion(file: string): (options: RunTirionOptions) => Promise<TirionRunResult> {
  return (options) => {
    const run = /writer-([abgrt])(\d?)-(\d+)/.exec(options.promptFile);
    const task = run?.[1] ?? 'a';
    const label = `${task}${run?.[2] ?? ''}-${run?.[3] ?? '1'}`;
    // a: task A, r: the replacement of tests, t: tests for the surviving mutants a failed gate named.
    if (task === 'a' || task === 'r' || task === 't') {
      mkdirSync(join(options.workDir, 'test'), { recursive: true });
      writeFileSync(join(options.workDir, 'test', `graveyard-${label}.test.ts`), `// task A run ${label}\n`);
    } else {
      // Like a real fix: it edits the lines the prompt's issues point at (`…, line 33: …`); a hand-back adds a line.
      const prompt = existsSync(options.promptFile) ? readFileSync(options.promptFile, 'utf8') : '';
      const issueLines = [...prompt.matchAll(/, line (\d+)(?:-\d+)?: /g)].map((match) => Number(match[1]));
      const path = join(options.workDir, file);
      if (issueLines.length === 0) appendFileSync(path, `// task B run ${label}\n`);
      else {
        const lines = readFileSync(path, 'utf8').split('\n');
        for (const line of issueLines) if (lines[line - 1] !== undefined) lines[line - 1] = `${lines[line - 1] ?? ''} // task B run ${label}`;
        writeFileSync(path, lines.join('\n'));
      }
    }
    return Promise.resolve({
      status: 'succeeded',
      exitCode: 0,
      attempts: [],
      sessionId: 'sess_fake',
      costUsdMicros: 10_000,
      savingsSource: 'not_reported',
      sonarCalls: [],
      finalText: `fake Writer, run ${label}: what I changed and why`,
    });
  };
}

function verdict(task: 'A' | 'B', file: string, passed: boolean, extra: Partial<ProverVerdict> = {}): ProverVerdict {
  return { task, file, passed, checks: [], reasons: passed ? [] : [`fake prover: task ${task} not proven`], changes: [], ...extra };
}

export interface FakeBehaviour {
  /** The Prover's answers for task A, call by call; the last repeats. Default: pass. */
  readonly proveA?: readonly boolean[];
  readonly proveB?: readonly boolean[];
  /** The decision `tirion permissions check` prints. Default: Allow. */
  readonly permission?: string;
  /** `tirion mcp test sonarqube`'s exit code. Default: 0. */
  readonly mcpExit?: number;
  /** What `claude auth status` says: signed in or not. Default: signed in. */
  readonly claudeSignedIn?: boolean;
  /** Stryker throws for this file. */
  readonly breakThrowsOn?: string;
  /** What the checks say on each commit the Gatekeeper pushes; the last repeats. Default: success. */
  readonly gate?: readonly Round[];
  /** The fake GitHub to use; a new one by default. */
  readonly github?: FakeGitHub;
}

function answer(answers: readonly boolean[] | undefined, call: number): boolean {
  if (answers === undefined || answers.length === 0) return true;
  return answers[Math.min(call, answers.length - 1)] ?? true;
}

function processResult(command: readonly string[], exitCode: number, stdout: string, stderr = ''): ProcessResult {
  return { command, exitCode, signal: null, timedOut: false, durationMs: 1, output: stdout + stderr, stdout };
}

/** The night's dependencies with Tirion, Stryker and the Prover faked. */
export function fakeNightDeps(effectsPath: string, behaviour: FakeBehaviour = {}): Omit<NightDeps, 'cloneRepo' | 'scoutSources' | 'approvals' | 'surveyCommitOf'> {
  const calls = { A: 0, B: 0 };
  const github = behaviour.github ?? new FakeGitHub({ effects: effectsPath, rounds: behaviour.gate ?? ['success'], readBody: (path) => readFileSync(path, 'utf8') });
  return {
    github: () => github,
    gateSonar: fakeSonar(github),
    gateWait: { waitMs: 0, pollMs: 0 },
    installTarget: (options) => {
      record(effectsPath, `install:${options.command}`);
      return Promise.resolve(`${options.command} done; Stryker already there`);
    },
    gatekeep: (input: GatekeeperInput) => {
      record(effectsPath, `gatekeep:${input.file}`);
      return gatekeep(input);
    },
    reap: () => Promise.resolve([]),
    sleep: () => Promise.resolve(),
    readNightSwitch: () => Promise.resolve(undefined),
    // The network is up: a wait (none in these fakes) would end at its first look.
    networkProbe: () => Promise.resolve(undefined),
    intervals: {},
    tracing: NO_TRACING,
    // The morning report in its facts-only wording: no Reporter model, no Discord post, no real voice note.
    writeReport: (options) => {
      record(effectsPath, 'report');
      return writeMorningReport({ ...options, useModel: false, post: false, makeVoiceNote: () => Promise.resolve({ made: false, why: 'the fakes make no voice note' }) });
    },
    crewCommit: () => Promise.resolve({ sha: 'abc1234', dirty: false }),
    runCommand: (command) => {
      const words = command.join(' ');
      // Claude Code, which the agents reach their models through (models.provider: claude_code): installed, signed in.
      if (command[1] === '--version') return Promise.resolve(processResult(command, 0, '2.1.355 (Claude Code)'));
      if (words.endsWith('auth status --json')) {
        return Promise.resolve(processResult(command, behaviour.claudeSignedIn === false ? 1 : 0, JSON.stringify({ loggedIn: behaviour.claudeSignedIn ?? true, authMethod: 'claude.ai', subscriptionType: 'team' })));
      }
      record(effectsPath, `preflight:${words.includes('mcp test') ? 'mcp' : 'permission'}`);
      if (words.includes('mcp test')) {
        const exit = behaviour.mcpExit ?? 0;
        const stderr = exit === 0 ? '' : '{"error":{"message":"the server turned down its sign-in (HTTP 401)"}}';
        return Promise.resolve(processResult(command, exit, '', stderr));
      }
      return Promise.resolve(processResult(command, 0, JSON.stringify({ data: { decision: behaviour.permission ?? 'Allow' } })));
    },
    breakFile: (options: BreakFileOptions) => {
      record(effectsPath, `break:${options.label}:${options.file}`);
      if (options.file === behaviour.breakThrowsOn) return Promise.reject(new Error('Stryker blew up'));
      return breakFile({ ...options, stryker: fakeStryker });
    },
    // The target's formatter (npx prettier for cron-parser) is outside the night too: it changes nothing here.
    formatFiles: (options: FormatOptions) => {
      record(effectsPath, `format:${options.files.join(',')}`);
      return Promise.resolve({ ok: true, files: [...options.files], changed: [], detail: `${options.command}: ${String(options.files.length)} file(s), already formatted` });
    },
    runWriter: (options: WriterRunOptions) => {
      record(effectsPath, `writer:${options.label}:${options.file}`);
      return runWriter({ ...options, tirion: fakeTirion(options.file) });
    },
    proveTaskA: (input: ProveTaskAInput) => {
      record(effectsPath, `prove:A:${input.breakLabel}:${input.file}`);
      const passed = answer(behaviour.proveA, calls.A);
      calls.A += 1;
      const packageDir = join(input.workDir, input.packagePath);
      const mutants = fakeMutants(packageDir, input.file, input.ranges, input.breakLabel);
      const summaryPath = join(input.outDir, `${input.breakLabel}.json`);
      mkdirSync(input.outDir, { recursive: true });
      writeFileSync(summaryPath, JSON.stringify({ mutants }));
      const breakResult = {
        file: input.file,
        label: input.breakLabel,
        ranges: input.ranges,
        mutants,
        ...groupMutants(mutants),
        summaryPath,
        reportPath: summaryPath,
      };
      return Promise.resolve(verdict('A', input.file, passed, { breakResult }));
    },
    proveTaskB: (input: ProveTaskBInput) => {
      record(effectsPath, `prove:B:${input.breakLabel}:${input.file}`);
      const passed = answer(behaviour.proveB, calls.B);
      calls.B += 1;
      return Promise.resolve(verdict('B', input.file, passed));
    },
  };
}
