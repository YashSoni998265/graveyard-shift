import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { minimalEnv } from '../../src/tools/process.ts';
import { commandWithEnv, runSuite, runTestsRepeatedly, selectionArgs } from '../../src/tools/tests.ts';

const node = process.execPath;

/**
 * A fake test runner: appends its arguments to the log file named first, and fails on the run whose number is
 * given second (0 = never).
 */
const FAKE_RUNNER = `
const fs = require('node:fs');
const [log, failOn, ...rest] = process.argv.slice(1);
fs.appendFileSync(log, JSON.stringify(rest) + '\\n');
const run = fs.readFileSync(log, 'utf8').trim().split('\\n').length;
process.exit(String(run) === failOn ? 1 : 0);
`;

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-tests-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function freshLog(): string {
  counter += 1;
  return join(root, `runs-${String(counter)}.log`);
}

function loggedArgs(log: string): string[][] {
  return readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as string[]);
}

describe('selectionArgs', () => {
  it('passes files as filters and the name pattern after -t', () => {
    expect(selectionArgs({ files: ['test/a.test.ts', 'test/b.test.ts'] })).toEqual(['test/a.test.ts', 'test/b.test.ts']);
    expect(selectionArgs({ namePattern: 'at exactly 100' })).toEqual(['-t', 'at exactly 100']);
    expect(selectionArgs({ files: ['test/a.test.ts'], namePattern: 'x' })).toEqual(['test/a.test.ts', '-t', 'x']);
  });

  it('refuses an empty selection, which would run the whole suite', () => {
    expect(() => selectionArgs({})).toThrow(/at least one/);
    expect(() => selectionArgs({ files: [] })).toThrow(/at least one/);
    expect(() => selectionArgs({ files: [' '] })).toThrow(/must not be empty/);
    expect(() => selectionArgs({ namePattern: '' })).toThrow(/must not be empty/);
  });
});

describe('commandWithEnv', () => {
  it('puts the env settings in front of the command, as a shell would take them', () => {
    expect(commandWithEnv('npx jest', { TZ: 'UTC' })).toBe('TZ=UTC npx jest');
    expect(commandWithEnv('npx jest', { TZ: 'UTC', LANG: 'en_US.UTF-8' })).toBe('TZ=UTC LANG=en_US.UTF-8 npx jest');
    expect(commandWithEnv('npx jest')).toBe('npx jest');
  });

  it('unsets the variables the settings leave out, with env -u', () => {
    expect(commandWithEnv('npx vitest run', { NO_COLOR: null })).toBe('env -u NO_COLOR npx vitest run');
    expect(commandWithEnv('npx jest', { NO_COLOR: null, TZ: 'UTC', FORCE_COLOR: null })).toBe('env -u NO_COLOR -u FORCE_COLOR TZ=UTC npx jest');
  });

  it('quotes values a shell would split or expand', () => {
    expect(commandWithEnv('npx jest', { NAME: 'a b' })).toBe("NAME='a b' npx jest");
    expect(commandWithEnv('npx jest', { NAME: "it's $HOME" })).toBe(String.raw`NAME='it'\''s $HOME' npx jest`);
    expect(commandWithEnv('npx jest', { EMPTY: '' })).toBe("EMPTY='' npx jest");
  });
});

describe('runSuite', () => {
  it('passes on exit code 0 and fails otherwise', async () => {
    const passing = await runSuite({ cwd: root, command: [node, '-e', 'process.exit(0)'] });
    expect(passing.passed).toBe(true);
    const failing = await runSuite({ cwd: root, command: [node, '-e', 'process.exit(1)'] });
    expect(failing.passed).toBe(false);
    expect(failing.exitCode).toBe(1);
  });

  it('fails a suite that runs past its time limit', async () => {
    const run = await runSuite({ cwd: root, command: [node, '-e', 'setTimeout(() => {}, 30000)'], timeoutMs: 200 });
    expect(run.passed).toBe(false);
    expect(run.timedOut).toBe(true);
  });

  it('runs with the environment it is given, like a target\u2019s TZ setting', async () => {
    const run = await runSuite({ cwd: root, command: [node, '-e', 'process.stdout.write(String(process.env.TZ))'], env: minimalEnv(process.env, { TZ: 'UTC' }) });
    expect(run.stdout).toBe('UTC');
  });

  it('removes a Stryker sandbox an earlier crash left before the full suite runs, so it never runs the copies\' tests', async () => {
    const cwd = join(root, 'leftover');
    // Run 4: a stopped mutation run's copy of the project, with its tests, which the test command found too.
    mkdirSync(join(cwd, '.stryker-tmp', 'sandbox-Ab12Cd', 'test'), { recursive: true });
    writeFileSync(join(cwd, '.stryker-tmp', 'sandbox-Ab12Cd', 'test', 'grow.test.ts'), '// a copy\n');
    // The suite fails when it can see the copy.
    const run = await runSuite({ cwd, command: [node, '-e', "process.exit(require('node:fs').existsSync('.stryker-tmp') ? 1 : 0)"] });
    expect(run.passed).toBe(true);
    expect(existsSync(join(cwd, '.stryker-tmp'))).toBe(false);
  });

  it('accepts the command as one string, as graveyard.yml writes it', async () => {
    const run = await runSuite({ cwd: root, command: `${node} --version` });
    expect(run.passed).toBe(true);
    expect(run.stdout).toMatch(/^v\d+/);
  });
});

describe('runTestsRepeatedly', () => {
  it('runs the chosen tests the given number of times', async () => {
    const log = freshLog();
    const result = await runTestsRepeatedly({
      cwd: root,
      command: [node, '-e', FAKE_RUNNER, log, '0'],
      selection: { files: ['test/new.test.ts'], namePattern: 'boundary' },
      times: 5,
    });
    expect(result.passed).toBe(true);
    expect(result.runs).toHaveLength(5);
    expect(result.firstFailure).toBeUndefined();
    expect(loggedArgs(log)).toEqual(Array.from({ length: 5 }, () => ['test/new.test.ts', '-t', 'boundary']));
  });

  it('stops at the first failing run', async () => {
    const log = freshLog();
    const result = await runTestsRepeatedly({
      cwd: root,
      command: [node, '-e', FAKE_RUNNER, log, '3'],
      selection: { files: ['test/new.test.ts'] },
      times: 5,
    });
    expect(result.passed).toBe(false);
    expect(result.firstFailure).toBe(3);
    expect(result.runs).toHaveLength(3);
  });

  it('can keep going after a failure', async () => {
    const log = freshLog();
    const result = await runTestsRepeatedly({
      cwd: root,
      command: [node, '-e', FAKE_RUNNER, log, '2'],
      selection: { files: ['test/new.test.ts'] },
      times: 4,
      stopOnFailure: false,
    });
    expect(result.passed).toBe(false);
    expect(result.firstFailure).toBe(2);
    expect(result.runs.map((run) => run.passed)).toEqual([true, false, true, true]);
  });

  it('refuses a number of runs below 1', async () => {
    const options = { cwd: root, command: [node, '-e', ''], selection: { files: ['a'] } };
    await expect(runTestsRepeatedly({ ...options, times: 0 })).rejects.toThrow(RangeError);
    await expect(runTestsRepeatedly({ ...options, times: 1.5 })).rejects.toThrow(RangeError);
  });
});
