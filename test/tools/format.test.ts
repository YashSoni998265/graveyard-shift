import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileChange } from '../../src/guards/diff-guard.ts';
import { checkFormatted, formatFiles, formattableFiles, pathArgument } from '../../src/tools/format.ts';
import type { ProcessResult, RunProcessOptions } from '../../src/tools/process.ts';

let root: string;
let counter = 0;
/** A formatter like the projects' own: tabs become two spaces, every file ends with one newline; `syntax error` fails it. */
let formatter: string;

const FORMATTER = `import { readFileSync, writeFileSync } from 'node:fs';
let failed = false;
for (const file of process.argv.slice(2)) {
  const text = readFileSync(file, 'utf8');
  if (text.includes('syntax error')) { console.error(file + ': syntax error'); failed = true; continue; }
  const formatted = text.replaceAll('\\t', '  ').trimEnd() + '\\n';
  if (formatted !== text) writeFileSync(file, formatted);
}
process.exit(failed ? 2 : 0);
`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'graveyard-format-'));
  const script = join(root, 'fmt.mjs');
  writeFileSync(script, FORMATTER);
  formatter = `${process.execPath} ${script}`;
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function repo(files: Readonly<Record<string, string>>): string {
  counter += 1;
  const dir = join(root, `repo-${String(counter)}`);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function read(dir: string, path: string): string {
  return readFileSync(join(dir, path), 'utf8');
}

describe('formattableFiles', () => {
  it('takes the text files a change added or modified, never deleted or binary ones', () => {
    const change = (path: string, status: FileChange['status'], binary = false): FileChange => ({ path, status, binary, addedLines: [], deletedLineCount: 0 });
    expect(formattableFiles([change('src/a.ts', 'modified'), change('test/a.test.ts', 'added'), change('src/old.ts', 'deleted'), change('logo.png', 'added', true)])).toEqual(['src/a.ts', 'test/a.test.ts']);
  });
});

describe('pathArgument', () => {
  it('keeps a path that cannot be read as an option or an exclusion as it is', () => {
    expect(pathArgument('src/a.ts')).toBe('src/a.ts');
    expect(pathArgument('-rf.ts')).toBe('./-rf.ts');
    expect(pathArgument('!x.ts')).toBe('./!x.ts');
  });
});

describe('formatFiles', () => {
  it('runs the formatter from the repo root on the files, and says which it changed', async () => {
    const dir = repo({ 'src/a.ts': 'export const a = {\n\tb: 1,\n}', 'test/a.test.ts': 'ok\n' });
    const run = await formatFiles({ workDir: dir, command: formatter, files: ['src/a.ts', 'test/a.test.ts'] });
    expect(run).toEqual({ ok: true, files: ['src/a.ts', 'test/a.test.ts'], changed: ['src/a.ts'], detail: `${formatter}: 2 file(s), formatted src/a.ts` });
    expect(read(dir, 'src/a.ts')).toBe('export const a = {\n  b: 1,\n}\n');
  });

  it('runs nothing when no file changed', async () => {
    const calls: string[][] = [];
    const run = await formatFiles({
      workDir: root,
      command: 'npx vp fmt',
      files: [],
      run: (command) => {
        calls.push([...command]);
        return Promise.reject(new Error('not called'));
      },
    });
    expect(run).toEqual({ ok: true, files: [], changed: [], detail: 'no changed files to format' });
    expect(calls).toEqual([]);
  });

  it('passes the paths after the command words, without a shell and without the crew\u2019s secrets', async () => {
    const seen: { command: readonly string[]; options: RunProcessOptions }[] = [];
    const result: ProcessResult = { command: [], exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: '', stdout: '' };
    process.env.GITHUB_TOKEN = 'secret';
    try {
      await formatFiles({
        workDir: '/work/hono',
        command: 'npx vp fmt',
        files: ['src/jsx/hooks/dom.test.tsx', '-odd.ts'],
        timeoutMs: 1_000,
        run: (command, options) => {
          seen.push({ command, options });
          return Promise.resolve(result);
        },
      });
    } finally {
      delete process.env.GITHUB_TOKEN;
    }
    expect(seen[0]?.command).toEqual(['npx', 'vp', 'fmt', 'src/jsx/hooks/dom.test.tsx', './-odd.ts']);
    expect(seen[0]?.options).toMatchObject({ cwd: '/work/hono', timeoutMs: 1_000 });
    expect(seen[0]?.options.env).not.toHaveProperty('GITHUB_TOKEN');
  });

  it('says why when the formatter fails, times out or cannot start', async () => {
    const dir = repo({ 'src/bad.ts': 'syntax error\n' });
    const failed = await formatFiles({ workDir: dir, command: formatter, files: ['src/bad.ts'] });
    expect(failed.ok).toBe(false);
    expect(failed.detail).toBe(`${formatter} failed (exit 2):\nsrc/bad.ts: syntax error`);

    const slow: ProcessResult = { command: [], exitCode: null, signal: 'SIGTERM', timedOut: true, durationMs: 1, output: '', stdout: '' };
    const timedOut = await formatFiles({ workDir: dir, command: 'npx vp fmt', files: ['src/bad.ts'], run: () => Promise.resolve(slow) });
    expect(timedOut).toMatchObject({ ok: false, detail: 'npx vp fmt failed (timed out):\n(no output)' });

    const missing = await formatFiles({ workDir: dir, command: 'graveyard-no-such-formatter --write', files: ['src/bad.ts'] });
    expect(missing.ok).toBe(false);
    expect(missing.detail).toMatch(/^graveyard-no-such-formatter --write could not start: could not start graveyard-no-such-formatter: ENOENT/);
  });

  it('refuses a command a shell would read differently', async () => {
    await expect(formatFiles({ workDir: root, command: 'prettier --write "src/**"', files: ['a.ts'] })).rejects.toThrow(/without a shell/);
  });
});

describe('checkFormatted', () => {
  it('passes files the formatter leaves as they are', async () => {
    const dir = repo({ 'src/a.ts': 'export const a = 1\n' });
    expect(await checkFormatted({ workDir: dir, command: formatter, files: ['src/a.ts'] })).toEqual({
      formatted: true,
      unformatted: [],
      detail: `1 file(s) formatted (\`${formatter}\` changes nothing)`,
    });
    expect(await checkFormatted({ workDir: dir, command: formatter, files: [] })).toEqual({ formatted: true, unformatted: [], detail: 'no changed files to check' });
  });

  it('fails the files the formatter would change, and puts them back as they were', async () => {
    const dir = repo({ 'src/a.ts': 'export const a = 1\n', 'test/a.test.ts': 'it(() => {\n\texpect(1)\n})\n' });
    const check = await checkFormatted({ workDir: dir, command: formatter, files: ['src/a.ts', 'test/a.test.ts'] });
    expect(check).toEqual({ formatted: false, unformatted: ['test/a.test.ts'], detail: `not formatted the project's way: test/a.test.ts (\`${formatter}\` changes them)` });
    expect(read(dir, 'test/a.test.ts')).toBe('it(() => {\n\texpect(1)\n})\n');
  });

  it('fails when the formatter itself fails', async () => {
    const dir = repo({ 'src/bad.ts': 'syntax error\n' });
    const check = await checkFormatted({ workDir: dir, command: formatter, files: ['src/bad.ts'] });
    expect(check.formatted).toBe(false);
    expect(check.detail).toContain('failed (exit 2)');
  });
});
