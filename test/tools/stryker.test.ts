import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CREW_VITEST_CONFIG } from '../../src/config.ts';
import type { ProcessResult } from '../../src/tools/process.ts';
import {
  STRYKER_HOME,
  STRYKER_TEMP_DIR,
  STRYKER_VERSION,
  StrykerNotInstalledError,
  StrykerRunError,
  clearStrykerTemp,
  describeMutant,
  describeProgress,
  describeRanges,
  ensureStryker,
  groupMutants,
  mutantKey,
  mutateArg,
  parseProgress,
  parseReport,
  resolveStryker,
  runStryker,
  crewVitestConfigIn,
  strykerConfig,
  verdictOf,
} from '../../src/tools/stryker.ts';

const PRACTICE = join(import.meta.dirname, '..', '..', 'practice');

const SOURCE = [
  'export function grow(a: number): number {', // 1
  '  if (a >= 10) {', // 2
  '    return a + 1;', // 3
  '  }', // 4
  '  return a + 1;', // 5
  '}', // 6
  '',
].join('\n');

/** The same code three lines lower and indented differently. */
const MOVED_SOURCE = ['// a', '// b', '', 'export function grow(a: number): number {', '    if (a >= 10) {', '        return a + 1;', '    }', '    return a + 1;', '}', ''].join('\n');

interface RawMutant {
  id: string;
  mutatorName: string;
  replacement: string;
  status: string;
  location: { start: { line: number; column: number }; end: { line: number; column: number } };
  killedBy?: string[];
  coveredBy?: string[];
  statusReason?: string;
}

function at(startLine: number, startColumn: number, endLine: number, endColumn: number): RawMutant['location'] {
  return { start: { line: startLine, column: startColumn }, end: { line: endLine, column: endColumn } };
}

function report(source: string, mutants: RawMutant[], file = 'src/grow.ts'): unknown {
  return {
    schemaVersion: '1.0',
    thresholds: { high: 80, low: 60 },
    files: { [file]: { language: 'typescript', source, mutants } },
    testFiles: {
      'test/grow.test.ts': {
        tests: [
          { id: 't1', name: 'grow > big numbers' },
          { id: 't2', name: 'grow > small numbers' },
        ],
      },
    },
  };
}

const MUTANTS: RawMutant[] = [
  { id: '0', mutatorName: 'EqualityOperator', replacement: 'a > 10', status: 'Survived', location: at(2, 7, 2, 14), coveredBy: ['t1'] },
  { id: '1', mutatorName: 'ArithmeticOperator', replacement: 'a - 1', status: 'Killed', location: at(3, 12, 3, 17), killedBy: ['t1'], coveredBy: ['t1'] },
  { id: '2', mutatorName: 'ArithmeticOperator', replacement: 'a - 1', status: 'Killed', location: at(5, 10, 5, 15), killedBy: ['t9'], coveredBy: ['t2'] },
  { id: '3', mutatorName: 'BlockStatement', replacement: '{}', status: 'CompileError', location: at(2, 16, 4, 4), statusReason: 'TS2322' },
  { id: '4', mutatorName: 'ConditionalExpression', replacement: 'true', status: 'Timeout', location: at(2, 7, 2, 14) },
  { id: '5', mutatorName: 'ConditionalExpression', replacement: 'false', status: 'NoCoverage', location: at(2, 7, 2, 14) },
  { id: '6', mutatorName: 'EqualityOperator', replacement: 'a < 10', status: 'Ignored', location: at(2, 7, 2, 14) },
];

const MOVED_MUTANTS: RawMutant[] = [
  { id: '40', mutatorName: 'EqualityOperator', replacement: 'a > 10', status: 'Killed', location: at(5, 9, 5, 16) },
  { id: '41', mutatorName: 'ArithmeticOperator', replacement: 'a - 1', status: 'Killed', location: at(6, 16, 6, 21) },
  { id: '42', mutatorName: 'ArithmeticOperator', replacement: 'a - 1', status: 'Killed', location: at(8, 12, 8, 17) },
];

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-stryker-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function freshDir(name: string): string {
  counter += 1;
  const dir = join(root, `${name}-${String(counter)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

/** Installs a fake package in `dir/node_modules`. */
function fakePackage(dir: string, name: string, manifest: Record<string, unknown> = {}): string {
  const folder = join(dir, 'node_modules', name);
  writeJson(join(folder, 'package.json'), { name, version: STRYKER_VERSION, ...manifest });
  return folder;
}

/**
 * A fake Stryker CLI: writes the report in report.json next to it to the config's jsonReporter.fileName.
 * `--mutate` naming fail.ts makes it exit 2; noreport.ts makes it write nothing.
 */
const FAKE_CLI = `
const fs = require('node:fs');
const path = require('node:path');
const [, , command, configPath, flag, mutate] = process.argv;
if (command !== 'run' || flag !== '--mutate') { console.error('bad arguments'); process.exit(9); }
if (mutate.includes('fail.ts')) { console.error('Stryker exploded'); process.exit(2); }
if (mutate.includes('noreport.ts')) process.exit(0);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
if (mutate.includes('hang.ts') || mutate.includes('leaves.ts')) {
  // Like Stryker: a copy of the project, tests included, in .stryker-tmp/sandbox-<random>.
  fs.mkdirSync('.stryker-tmp', { recursive: true });
  const sandbox = fs.mkdtempSync(path.join('.stryker-tmp', 'sandbox-'));
  fs.mkdirSync(path.join(sandbox, 'test'), { recursive: true });
  fs.writeFileSync(path.join(sandbox, 'test', 'grow.test.ts'), '// a copy');
}
if (mutate.includes('hang.ts')) {
  // A test runner worker in the same process group that ignores SIGTERM: only SIGKILL ends it.
  const worker = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: 'ignore' });
  fs.writeFileSync('worker.pid', String(worker.pid));
  console.log('1/40 tested (0 survived, 0 timed out)');
  setInterval(() => {}, 1000);
} else {
  fs.writeFileSync(config.jsonReporter.fileName, fs.readFileSync(path.join(__dirname, 'report.json')));
}
`;

function fakeStrykerPackage(cannedReport: unknown): string {
  const dir = freshDir('pkg');
  const core = fakePackage(dir, '@stryker-mutator/core', { bin: { stryker: 'bin/stryker.cjs' } });
  fakePackage(dir, '@stryker-mutator/vitest-runner');
  mkdirSync(join(core, 'bin'), { recursive: true });
  writeFileSync(join(core, 'bin', 'stryker.cjs'), FAKE_CLI);
  writeJson(join(core, 'bin', 'report.json'), cannedReport);
  return dir;
}

describe('verdictOf (decision 2)', () => {
  it('sorts every Stryker status', () => {
    expect(['Killed', 'Timeout'].map(verdictOf)).toEqual(['caught', 'caught']);
    expect(['Survived', 'NoCoverage', 'Ignored'].map(verdictOf)).toEqual(['not_caught', 'not_caught', 'not_caught']);
    expect(['CompileError', 'RuntimeError', 'Pending', 'Something'].map(verdictOf)).toEqual(['invalid', 'invalid', 'invalid', 'invalid']);
  });
});

describe('parseReport', () => {
  const mutants = parseReport(report(SOURCE, MUTANTS));

  it('reads each mutant with its original text, function, verdict and tests', () => {
    const survived = mutants.find((mutant) => mutant.status === 'Survived');
    expect(survived).toMatchObject({
      file: 'src/grow.ts',
      functionName: 'grow',
      mutator: 'EqualityOperator',
      original: 'a >= 10',
      replacement: 'a > 10',
      verdict: 'not_caught',
      start: { line: 2, column: 7 },
      killedBy: [],
      coveredBy: [{ id: 't1', name: 'grow > big numbers', file: 'test/grow.test.ts' }],
    });
    const invalid = mutants.find((mutant) => mutant.status === 'CompileError');
    expect(invalid).toMatchObject({ verdict: 'invalid', statusReason: 'TS2322', original: '{\n    return a + 1;\n  }' });
  });

  it('names the tests that killed a mutant, or their ids when the report has no name', () => {
    const killed = mutants.filter((mutant) => mutant.status === 'Killed');
    expect(killed.map((mutant) => mutant.killedBy)).toEqual([[{ id: 't1', name: 'grow > big numbers', file: 'test/grow.test.ts' }], [{ id: 't9', name: 't9' }]]);
  });

  it('groups mutants into caught, not caught and invalid', () => {
    const groups = groupMutants(mutants);
    expect(groups.caught.map((mutant) => mutant.status).sort()).toEqual(['Killed', 'Killed', 'Timeout']);
    expect(groups.notCaught.map((mutant) => mutant.status).sort()).toEqual(['Ignored', 'NoCoverage', 'Survived']);
    expect(groups.invalid.map((mutant) => mutant.status)).toEqual(['CompileError']);
  });

  it('gives identical mutants in one function numbered keys', () => {
    const [first, second] = mutants.filter((mutant) => mutant.mutator === 'ArithmeticOperator');
    expect(first?.key).toMatch(/^[0-9a-f]{16}$/);
    expect(second?.key).toBe(`${first?.key ?? ''}-2`);
    expect(new Set(mutants.map((mutant) => mutant.key)).size).toBe(mutants.length);
  });

  it('keeps keys when the code moves and is re-indented (decision 7)', () => {
    const moved = parseReport(report(MOVED_SOURCE, MOVED_MUTANTS));
    const pick = (list: typeof mutants, mutator: string, replacement: string): string[] =>
      list.filter((mutant) => mutant.mutator === mutator && mutant.replacement === replacement).map((mutant) => mutant.key);
    expect(pick(moved, 'EqualityOperator', 'a > 10')).toEqual(pick(mutants, 'EqualityOperator', 'a > 10'));
    expect(pick(moved, 'ArithmeticOperator', 'a - 1')).toEqual(pick(mutants, 'ArithmeticOperator', 'a - 1'));
  });

  it('changes the key when the file, function, mutator or text changes', () => {
    const parts = { file: 'src/a.ts', functionName: 'f', mutator: 'EqualityOperator', original: 'a >= 1', replacement: 'a > 1' };
    const key = mutantKey(parts);
    expect(mutantKey({ ...parts, original: '  a  >=  1 ' })).toBe(key);
    for (const change of [{ file: 'src/b.ts' }, { functionName: 'g' }, { mutator: 'X' }, { original: 'b >= 1' }, { replacement: 'a < 1' }]) {
      expect(mutantKey({ ...parts, ...change }), JSON.stringify(change)).not.toBe(key);
    }
  });

  it('refuses something that is not a report', () => {
    expect(() => parseReport({ files: 3 })).toThrow(/not a Stryker JSON report/);
    expect(parseReport({ files: {} })).toEqual([]);
  });
});

describe('mutateArg, strykerConfig and descriptions', () => {
  it('passes each merged range as path:start-end', () => {
    expect(mutateArg('src/a.ts', [{ startLine: 23, endLine: 27 }, { startLine: 11, endLine: 11 }, { startLine: 26, endLine: 30 }])).toBe(
      'src/a.ts:11-11,src/a.ts:23-30',
    );
  });

  it('refuses no ranges and paths --mutate cannot hold', () => {
    expect(() => mutateArg('src/a.ts', [])).toThrow(/at least one/);
    expect(() => mutateArg('src/a,b.ts', [{ startLine: 1, endLine: 1 }])).toThrow(/cannot pass/);
    expect(() => mutateArg('C:/a.ts', [{ startLine: 1, endLine: 1 }])).toThrow(/cannot pass/);
  });

  it('asks for per-test coverage and a JSON report', () => {
    expect(strykerConfig('jest', '/out/r.json')).toMatchObject({
      testRunner: 'jest',
      coverageAnalysis: 'perTest',
      reporters: ['json', 'progress-append-only'],
      jsonReporter: { fileName: '/out/r.json' },
      incremental: false,
    });
    expect(strykerConfig('jest', '/out/r.json')).not.toHaveProperty('vitest');
    expect(strykerConfig('vitest', '/out/r.json', 'vitest.graveyard-shift.config.mts')).toMatchObject({
      testRunner: 'vitest',
      vitest: { configFile: 'vitest.graveyard-shift.config.mts' },
    });
  });

  it('describes mutants and ranges in one line', () => {
    const [survived] = parseReport(report(SOURCE, [MUTANTS[0] as RawMutant]));
    expect(survived === undefined ? '' : describeMutant(survived)).toBe('src/grow.ts:2:7 grow EqualityOperator: a >= 10 → a > 10');
    expect(describeRanges('src/a.ts', [{ startLine: 3, endLine: 3 }])).toBe('src/a.ts line 3');
    expect(describeRanges('src/a.ts', [{ startLine: 3, endLine: 5 }, { startLine: 9, endLine: 9 }])).toBe('src/a.ts lines 3-5, 9');
  });
});

describe('resolveStryker and ensureStryker', () => {
  it('pins the same Stryker version as practice/', () => {
    const manifest = JSON.parse(readFileSync(join(PRACTICE, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> };
    expect(manifest.devDependencies['@stryker-mutator/core']).toBe(STRYKER_VERSION);
    expect(manifest.devDependencies['@stryker-mutator/vitest-runner']).toBe(STRYKER_VERSION);
  });

  it('finds Stryker installed in practice/, from a folder below it too', async () => {
    expect(resolveStryker(PRACTICE, 'vitest')).toMatch(/@stryker-mutator[/\\]core[/\\]bin[/\\]stryker\.js$/);
    expect(resolveStryker(join(PRACTICE, 'src'), 'vitest')).toBe(resolveStryker(PRACTICE, 'vitest'));
    await expect(ensureStryker({ cwd: PRACTICE, testRunner: 'vitest' })).resolves.toBe('present');
  });

  it('names what is missing', () => {
    const dir = freshDir('missing');
    expect(() => resolveStryker(dir, 'vitest')).toThrow(StrykerNotInstalledError);
    fakePackage(dir, '@stryker-mutator/core', { bin: 'bin/stryker.js' });
    expect(() => resolveStryker(dir, 'jest')).toThrow(/@stryker-mutator\/jest-runner is not installed/);
    fakePackage(dir, '@stryker-mutator/jest-runner');
    expect(resolveStryker(dir, 'jest')).toBe(join(dir, 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js'));
  });

  it('refuses a Stryker without a CLI', () => {
    const dir = freshDir('nobin');
    fakePackage(dir, '@stryker-mutator/core');
    fakePackage(dir, '@stryker-mutator/vitest-runner');
    expect(() => resolveStryker(dir, 'vitest')).toThrow(/no stryker command/);
  });

  it('installs Stryker in its own .graveyard-stryker folder at the work folder root, never in the target\'s packages', async () => {
    const dir = freshDir('install');
    const packageDir = join(dir, 'packages', 'core');
    mkdirSync(packageDir, { recursive: true });
    const commands: { command: string[]; cwd: string }[] = [];
    const result = await ensureStryker({
      cwd: packageDir,
      installRoot: dir,
      testRunner: 'jest',
      run: (command, options): Promise<ProcessResult> => {
        commands.push({ command: [...command], cwd: options.cwd });
        fakePackage(join(dir, STRYKER_HOME), '@stryker-mutator/core', { bin: { stryker: 'bin/stryker.js' } });
        fakePackage(join(dir, STRYKER_HOME), '@stryker-mutator/jest-runner');
        return Promise.resolve({ command, exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: '', stdout: '' });
      },
    });
    expect(result).toBe('installed');
    expect(commands).toEqual([
      {
        command: ['npm', 'install', '--no-package-lock', '--no-audit', '--no-fund', `@stryker-mutator/core@${STRYKER_VERSION}`, `@stryker-mutator/jest-runner@${STRYKER_VERSION}`],
        cwd: join(dir, STRYKER_HOME),
      },
    ]);
    expect(existsSync(join(packageDir, 'node_modules'))).toBe(false);
    expect(resolveStryker(packageDir, 'jest')).toBe(join(dir, STRYKER_HOME, 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js'));
    expect(await ensureStryker({ cwd: packageDir, testRunner: 'jest', run: () => Promise.reject(new Error('not again')) })).toBe('present');
  });

  it('reads Stryker\'s progress lines', () => {
    const text = 'Mutation testing 10% (elapsed: <1m, remaining: ~2m) 3/30 tested (1 survived, 0 timed out)\nMutation testing 40% (elapsed: ~1m, remaining: ~1m) 12/30 tested (3 survived, 1 timed out)\n';
    const progress = parseProgress(text);
    expect(progress).toEqual({ tested: 12, total: 30, survived: 3, timedOut: 1 });
    expect(describeProgress(progress ?? { tested: 0, total: 0, survived: 0, timedOut: 0 })).toBe('12/30 mutants tested (3 survived)');
    expect(parseProgress('Starting initial test run')).toBeUndefined();
    expect(parseProgress('x tested (1 survived, 0 timed out)\n3/4 tested (oops)')).toBeUndefined();
    expect(parseProgress(`${'9'.repeat(100_000)}/ tested (`)).toBeUndefined();
  });

  it('reports a failed install with its output', async () => {
    const dir = freshDir('install-fails');
    await expect(
      ensureStryker({
        cwd: dir,
        testRunner: 'vitest',
        run: (command) => Promise.resolve({ command, exitCode: 1, signal: null, timedOut: false, durationMs: 1, output: 'E404', stdout: '' }),
      }),
    ).rejects.toThrow(/installing Stryker .* failed\nE404/);
  });
});

/** True while the process exists. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('runStryker (with a fake Stryker CLI)', () => {
  const canned = {
    files: {
      'src/grow.ts': { source: SOURCE, mutants: MUTANTS },
      'src/other.ts': { source: SOURCE, mutants: [MUTANTS[1]] },
    },
  };

  it('runs on the ranges, keeps the config and report in outDir and reads only the asked file', async () => {
    const pkg = fakeStrykerPackage(canned);
    const outDir = freshDir('out');
    const run = await runStryker({
      cwd: pkg,
      file: 'src/grow.ts',
      ranges: [{ startLine: 2, endLine: 5 }],
      testRunner: 'vitest',
      outDir,
      label: 'mutants-1',
    });
    expect(run.mutate).toBe('src/grow.ts:2-5');
    expect(run.reportPath).toBe(join(outDir, 'mutants-1.report.json'));
    expect(run.mutants).toHaveLength(MUTANTS.length);
    expect(run.mutants.every((mutant) => mutant.file === 'src/grow.ts')).toBe(true);
    expect(run.notCaught).toHaveLength(3);
    const config = JSON.parse(readFileSync(join(outDir, 'mutants-1.stryker.json'), 'utf8')) as Record<string, unknown>;
    expect(config).toMatchObject({ testRunner: 'vitest', coverageAnalysis: 'perTest' });
    // The package has no crew Vitest settings: Vitest finds the target's own.
    expect(config).not.toHaveProperty('vitest');
  });

  it("has Vitest load the crew's settings when the package folder has them, so Stryker runs the test command's tests", async () => {
    const pkg = fakeStrykerPackage(canned);
    writeFileSync(join(pkg, CREW_VITEST_CONFIG), 'export default {};\n');
    const outDir = freshDir('out');
    await runStryker({ cwd: pkg, file: 'src/grow.ts', ranges: [{ startLine: 2, endLine: 5 }], testRunner: 'vitest', outDir, label: 'm' });
    const config = JSON.parse(readFileSync(join(outDir, 'm.stryker.json'), 'utf8')) as Record<string, unknown>;
    expect(config).toMatchObject({ vitest: { configFile: CREW_VITEST_CONFIG } });
    expect(crewVitestConfigIn(pkg, 'vitest')).toBe(CREW_VITEST_CONFIG);
    expect(crewVitestConfigIn(pkg, 'jest')).toBeUndefined();
    expect(crewVitestConfigIn(freshDir('none'), 'vitest')).toBeUndefined();
  });

  it('throws with Stryker output when it fails or leaves no report', async () => {
    const pkg = fakeStrykerPackage(canned);
    const options = { cwd: pkg, ranges: [{ startLine: 1, endLine: 1 }], testRunner: 'vitest' as const, outDir: freshDir('out'), label: 'm' };
    await expect(runStryker({ ...options, file: 'src/fail.ts' })).rejects.toThrow(/Stryker failed on src\/fail\.ts:1-1 \(exit 2\)\nStryker exploded/);
    await expect(runStryker({ ...options, file: 'src/noreport.ts' })).rejects.toThrow(StrykerRunError);
  });

  it('leaves no sandbox behind when the crew stops a run, and removes it only once its processes are gone', async () => {
    const pkg = fakeStrykerPackage(canned);
    const stop = new AbortController();
    const run = runStryker({
      cwd: pkg,
      file: 'src/hang.ts',
      ranges: [{ startLine: 1, endLine: 1 }],
      testRunner: 'vitest',
      outDir: freshDir('out'),
      label: 'm',
      // Stopped once it is testing mutants, as a gate's result stops a survey part.
      onProgress: () => {
        stop.abort();
      },
      signal: stop.signal,
    });
    const error = await run.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StrykerRunError);
    expect((error as StrykerRunError).message).toMatch(/^Stryker was stopped on src\/hang\.ts:1-1/);
    expect((error as StrykerRunError).result).toMatchObject({ stopped: true, timedOut: false });
    // The worker that ignored SIGTERM is gone too, and then the sandbox, with its copy of the tests.
    const worker = Number(readFileSync(join(pkg, 'worker.pid'), 'utf8'));
    expect(alive(worker)).toBe(false);
    expect(existsSync(join(pkg, STRYKER_TEMP_DIR))).toBe(false);
  }, 30_000);

  it("removes its own sandbox however the run ended, and leaves another run's alone", async () => {
    const pkg = fakeStrykerPackage(canned);
    // Another Stryker run's sandbox, there before this one started.
    mkdirSync(join(pkg, STRYKER_TEMP_DIR, 'sandbox-other'), { recursive: true });
    const run = await runStryker({ cwd: pkg, file: 'src/leaves.ts', ranges: [{ startLine: 1, endLine: 1 }], testRunner: 'vitest', outDir: freshDir('out'), label: 'm' });
    expect(run.mutate).toBe('src/leaves.ts:1-1');
    expect(readdirSync(join(pkg, STRYKER_TEMP_DIR))).toEqual(['sandbox-other']);
    // When no Stryker runs (before the full suite, when a night starts), the whole folder goes.
    expect(clearStrykerTemp(pkg)).toBe(true);
    expect(existsSync(join(pkg, STRYKER_TEMP_DIR))).toBe(false);
    expect(clearStrykerTemp(pkg)).toBe(false);
  });

  it('throws when Stryker is not installed in the target', async () => {
    await expect(
      runStryker({ cwd: freshDir('empty'), file: 'src/a.ts', ranges: [{ startLine: 1, endLine: 1 }], testRunner: 'vitest', outDir: freshDir('out'), label: 'm' }),
    ).rejects.toThrow(StrykerNotInstalledError);
  });
});
