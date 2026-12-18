import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PathRefusedError, realPathInside } from '../../src/tools/safe-path.ts';

let top: string;
let root: string;

beforeAll(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), 'graveyard-safe-path-')));
  root = join(top, 'root');
  mkdirSync(join(root, 'sub'), { recursive: true });
  writeFileSync(join(root, 'sub', 'a.ts'), '');
  writeFileSync(join(root, 'notes.md'), '');
  mkdirSync(join(top, 'root-evil'));
  writeFileSync(join(top, 'root-evil', 'b.ts'), '');
  symlinkSync(root, join(top, 'alias'));
});

afterAll(() => {
  rmSync(top, { recursive: true, force: true });
});

const options = (extra: object = {}) => ({ root: join(top, 'root'), rootName: 'the folder', extensions: ['.ts'], ...extra });

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(PathRefusedError);
    return (error as Error).message;
  }
  throw new Error('expected a PathRefusedError');
}

describe('realPathInside', () => {
  it('returns the real path of a file inside the folder, relative to base or absolute', () => {
    expect(realPathInside('sub/a.ts', options({ base: root }))).toBe(join(root, 'sub', 'a.ts'));
    expect(realPathInside(join(root, 'sub', '..', 'sub', 'a.ts'), options())).toBe(join(root, 'sub', 'a.ts'));
  });

  it('accepts paths through a symbolic link to the folder, and a folder given by its link', () => {
    expect(realPathInside(join(top, 'alias', 'sub', 'a.ts'), options())).toBe(join(root, 'sub', 'a.ts'));
    expect(realPathInside('sub/a.ts', options({ root: join(top, 'alias'), base: root }))).toBe(join(root, 'sub', 'a.ts'));
  });

  it('refuses a sibling folder whose name starts with the folder name', () => {
    expect(refusal(() => realPathInside(join(top, 'root-evil', 'b.ts'), options()))).toBe(
      `is outside the folder (${root}); only files inside it are accepted`,
    );
    expect(refusal(() => realPathInside('../root-evil/b.ts', options({ base: root })))).toMatch(/^is outside the folder/);
  });

  it('refuses the wrong extension and names the allowed ones', () => {
    expect(refusal(() => realPathInside('notes.md', options({ base: root })))).toBe('must be a .ts file');
    expect(refusal(() => realPathInside('notes.md', options({ base: root, extensions: ['.yml', '.yaml', '.json'] })))).toBe(
      'must be a .yml, .yaml or .json file',
    );
  });

  it('passes on the file system error for a missing file inside the folder', () => {
    expect(() => realPathInside('sub/missing.ts', options({ base: root }))).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  it('gives the same refusal for an existing and a missing file outside the folder', () => {
    const message = `is outside the folder (${root}); only files inside it are accepted`;
    expect(refusal(() => realPathInside(join(top, 'root-evil', 'b.ts'), options()))).toBe(message);
    expect(refusal(() => realPathInside(join(top, 'root-evil', 'missing.ts'), options()))).toBe(message);
  });

  it('names the real target of a link inside the folder that leads out of it', () => {
    symlinkSync(join(top, 'root-evil', 'b.ts'), join(root, 'out.ts'));
    expect(refusal(() => realPathInside('out.ts', options({ base: root })))).toBe(
      `resolves to ${join(top, 'root-evil', 'b.ts')}, which is outside the folder (${root}); only files inside it are accepted`,
    );
  });
});
