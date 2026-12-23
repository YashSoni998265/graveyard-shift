// `npm run plug-test`, as a judge runs it: start it, press Ctrl+C (SIGINT) during its countdown, start it again, and
// read "picked up again" and "finished steps redone: 0"; a start after a finished plug test starts a new one.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CTRL_C_EXIT, JOURNAL_WARNING_CODE, JOURNAL_WARNING_NOTE, plugTest, repeatsText, warningLines } from '../scripts/plug-test.ts';

const SCRIPT = fileURLToPath(new URL('../scripts/plug-test.ts', import.meta.url));

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'graveyard-plug-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Started {
  readonly output: () => string;
  readonly exited: Promise<number | null>;
  interrupt(): void;
}

function start(): Started {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT, '--dir', dir, '--seconds', '3'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => (text += chunk));
  child.stderr.on('data', (chunk: string) => (text += chunk));
  const exited = new Promise<number | null>((resolveExit) => {
    child.once('exit', (code) => {
      resolveExit(code);
    });
  });
  return { output: () => text, exited, interrupt: () => child.kill('SIGINT') };
}

async function waitFor(started: Started, needle: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!started.output().includes(needle)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for "${needle}"\n${started.output()}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
}

describe('npm run plug-test', () => {
  it('stops on Ctrl+C during the countdown and picks up again, redoing nothing', async () => {
    const first = start();
    await waitFor(first, '>>> Pull the plug now');
    first.interrupt();
    expect(await first.exited).toBe(CTRL_C_EXIT);
    expect(first.output()).toContain('plug pulled (Ctrl+C)');
    expect(first.output()).not.toContain('night finished');
    // The runner has Omega's durable tool journal: Omega no longer warns that tool calls re-run on resume.
    expect(first.output()).not.toContain(JOURNAL_WARNING_CODE);
    expect(first.output()).not.toContain('no durable tool journal');
    expect(first.output()).not.toContain(JOURNAL_WARNING_NOTE);

    const second = start();
    expect(await second.exited).toBe(0);
    const text = second.output();
    expect(text).toContain('picking it up again');
    expect(text).toMatch(/picked up again: thread \S+; run \S+; steps done: preflight, scout; files done: 0; next: files/);
    expect(text).toMatch(/picked up again: src\/pricing\.ts after break-1, task-a/);
    expect(text).toContain('finished steps redone: 0');
    expect(text).toContain('plug test: finished steps redone: 0');
    // The last line counts the repeats, as the line after the warning says.
    expect(text.trimEnd().split('\n').at(-1)).toBe('plug test: fake Tirion, Stryker and Prover calls made twice: 0');
    expect(text).not.toContain('>>> Pull the plug now');

    // The plug test finished: the next start is a new one, and says so when nobody stops it.
    const third = start();
    expect(await third.exited).toBe(0);
    expect(third.output()).toContain('night started');
    expect(third.output()).toContain('ran to the end');
  }, 120_000);

  it("prints Omega's tool-journal warning with the line that explains it, and any other warning alone", () => {
    const omega = Object.assign(new Error('tool calls re-run on resume: no durable tool journal'), { name: 'Warning', code: JOURNAL_WARNING_CODE });
    expect(warningLines(omega)).toEqual([`(node) [${JOURNAL_WARNING_CODE}] Warning: tool calls re-run on resume: no durable tool journal`, JOURNAL_WARNING_NOTE]);
    expect(warningLines(Object.assign(new Error('old'), { name: 'DeprecationWarning' }))).toEqual(['(node) DeprecationWarning: old']);
  });

  it('says a call made twice ran again because its step had not finished, and keeps the plain 0 when nothing ran twice', () => {
    expect(repeatsText({}, 0)).toBe('0');
    expect(repeatsText({ 'writer:a-1:src/pricing.ts': 2 }, 0)).toBe(
      'writer:a-1:src/pricing.ts (its step had not finished when the plug was pulled, so it ran again)',
    );
    expect(repeatsText({ 'writer:a-1:src/pricing.ts': 3 }, 0)).toBe(
      'writer:a-1:src/pricing.ts (its step had not finished when the plug was pulled, so it ran 3 times)',
    );
    // A finished step redone is a fault: then the repeats are only counted.
    expect(repeatsText({ 'writer:a-1:src/pricing.ts': 2 }, 1)).toBe('writer:a-1:src/pricing.ts (2 times)');
  });

  it('refuses a countdown it cannot run', async () => {
    const errors: string[] = [];
    const io = { out: () => undefined, err: (line: string) => errors.push(line) };
    expect(await plugTest(['--seconds', '0'], io)).toBe(2);
    expect(await plugTest(['--nope'], io)).toBe(2);
    expect(errors.join('\n')).toContain('--seconds must be a whole number from 1 to 120');
  });
});
