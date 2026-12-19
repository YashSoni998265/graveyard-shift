import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DiffRules, type FileChange, checkDiff, collectChanges, isTestFile, parseUnifiedDiff } from '../../src/guards/diff-guard.ts';
import { minimalEnv, runProcess } from '../../src/tools/process.ts';

const RULES_A: DiffRules = {
  task: 'A',
  packagePath: 'packages/core',
  allowedPaths: ['src/'],
  targetFile: 'src/pricing.ts',
  maxLinesChangedPerFix: 10,
  maxTestLinesPerFile: 20,
};
const RULES_B: DiffRules = { ...RULES_A, task: 'B' };

function change(path: string, fields: Partial<FileChange> = {}): FileChange {
  return { path, status: 'modified', binary: false, addedLines: ['x'], deletedLineCount: 1, ...fields };
}

function rules(verdict: ReturnType<typeof checkDiff>): string[] {
  return verdict.violations.map((violation) => violation.rule);
}

describe('isTestFile', () => {
  it('knows test files by name or folder', () => {
    for (const path of ['src/a.test.ts', 'src/a.spec.js', 'src/a.test.tsx', 'src/a.test.mjs', 'test/helpers.ts', 'tests/a.ts', 'src/__tests__/a.ts', 'src/__snapshots__/a.test.ts.snap']) {
      expect(isTestFile(path), path).toBe(true);
    }
    for (const path of ['src/a.ts', 'src/testing.ts', 'src/latest/a.ts', 'contest/a.ts', 'src/a.test.ts.bak']) {
      expect(isTestFile(path), path).toBe(false);
    }
  });
});

describe('checkDiff, task A (tests only)', () => {
  it('accepts test files inside the package', () => {
    const verdict = checkDiff(
      [change('packages/core/test/pricing.test.ts'), change('packages/core/src/pricing.spec.ts', { status: 'added', addedLines: ['a', 'b'], deletedLineCount: 0 })],
      RULES_A,
    );
    expect(verdict).toEqual({ ok: true, violations: [], linesChanged: 4 });
  });

  it('refuses source files, deleted tests and files outside the package', () => {
    const verdict = checkDiff(
      [change('packages/core/src/pricing.ts'), change('packages/core/test/old.test.ts', { status: 'deleted' }), change('packages/other/test/a.test.ts')],
      RULES_A,
    );
    expect(rules(verdict)).toEqual(['not_a_test_file', 'deleted_file', 'outside_package']);
    expect(verdict.violations[0]?.message).toBe('task A may change test files only, not packages/core/src/pricing.ts');
  });

  it('holds max_test_lines_per_file over all test files of the job', () => {
    const lines = Array.from({ length: 8 }, (_, index) => `line ${String(index)}`);
    const verdict = checkDiff(
      [change('packages/core/test/a.test.ts', { addedLines: lines, deletedLineCount: 4 }), change('packages/core/test/b.test.ts', { addedLines: lines, deletedLineCount: 1 })],
      RULES_A,
    );
    expect(rules(verdict)).toEqual(['line_cap']);
    expect(verdict.violations[0]?.message).toBe('task A changed 21 lines; max_test_lines_per_file is 20');
  });

  it('refuses a change that changes nothing', () => {
    expect(rules(checkDiff([], RULES_A))).toEqual(['no_changes']);
  });
});

describe('checkDiff, task B (the one file)', () => {
  it('accepts a small change to the target file', () => {
    expect(checkDiff([change('packages/core/src/pricing.ts')], RULES_B).ok).toBe(true);
  });

  it('refuses other files, even tests', () => {
    const verdict = checkDiff([change('packages/core/src/pricing.ts'), change('packages/core/test/pricing.test.ts')], RULES_B);
    expect(rules(verdict)).toEqual(['not_the_target_file', 'outside_allowed_paths']);
  });

  it('refuses a target outside allowed_paths, a new or deleted target and binaries', () => {
    expect(rules(checkDiff([change('packages/core/lib/a.ts')], { ...RULES_B, targetFile: 'lib/a.ts' }))).toEqual(['outside_allowed_paths']);
    expect(rules(checkDiff([change('packages/core/src/pricing.ts', { status: 'added' })], RULES_B))).toEqual(['added_file']);
    expect(rules(checkDiff([change('packages/core/src/pricing.ts', { status: 'deleted' })], RULES_B))).toEqual(['deleted_file']);
    expect(rules(checkDiff([change('packages/core/src/pricing.ts', { binary: true })], RULES_B))).toEqual(['binary_file']);
  });

  it('holds max_lines_changed_per_fix, counting added plus deleted lines', () => {
    const verdict = checkDiff([change('packages/core/src/pricing.ts', { addedLines: Array.from({ length: 6 }, () => 'x'), deletedLineCount: 5 })], RULES_B);
    expect(verdict.linesChanged).toBe(11);
    expect(verdict.violations).toEqual([{ rule: 'line_cap', message: 'task B changed 11 lines; max_lines_changed_per_fix is 10' }]);
  });

  it('reads paths for a single-package repo and folders written loosely', () => {
    const single = { ...RULES_B, packagePath: './', allowedPaths: ['./src//'], targetFile: './src/pricing.ts' };
    expect(checkDiff([change('src/pricing.ts')], single).ok).toBe(true);
    expect(rules(checkDiff([change('lib/pricing.ts')], single))).toEqual(['not_the_target_file', 'outside_allowed_paths']);
  });
});

describe('checkDiff, both tasks', () => {
  it('refuses any new Stryker disable comment', () => {
    for (const comment of ['// Stryker disable next-line all', '/* Stryker disable EqualityOperator */', '  // stryker  DISABLE all']) {
      const verdict = checkDiff([change('packages/core/test/a.test.ts', { addedLines: ['ok', comment] })], RULES_A);
      expect(rules(verdict), comment).toEqual(['stryker_disable']);
      expect(rules(checkDiff([change('packages/core/src/pricing.ts', { addedLines: [comment] })], RULES_B)), comment).toEqual(['stryker_disable']);
    }
    expect(checkDiff([change('packages/core/test/a.test.ts', { addedLines: ['// Stryker restore all'] })], RULES_A).ok).toBe(true);
  });
});

describe('parseUnifiedDiff', () => {
  it('reads added, deleted, binary and modified files with their lines', () => {
    const diff = [
      'diff --git a/src/a b.ts b/src/a b.ts',
      'index 1..2 100644',
      '--- a/src/a b.ts',
      '+++ b/src/a b.ts',
      '@@ -3 +3,2 @@',
      '-old',
      '+new',
      '+++ starts with pluses',
      '\\ No newline at end of file',
      '@@ -9 +10 @@',
      '-x',
      '+y',
      'diff --git a/test/new.test.ts b/test/new.test.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/test/new.test.ts',
      '@@ -0,0 +1 @@',
      '+it()',
      'diff --git a/old.ts b/old.ts',
      'deleted file mode 100644',
      '--- a/old.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-a',
      '-b',
      'diff --git a/logo.png b/logo.png',
      'index 3..4 100644',
      'Binary files a/logo.png and b/logo.png differ',
      '',
    ].join('\n');
    expect(parseUnifiedDiff(diff)).toEqual([
      { path: 'src/a b.ts', status: 'modified', binary: false, addedLines: ['new', '++ starts with pluses', 'y'], deletedLineCount: 2, deletedLines: ['old', 'x'] },
      { path: 'test/new.test.ts', status: 'added', binary: false, addedLines: ['it()'], deletedLineCount: 0, deletedLines: [] },
      { path: 'old.ts', status: 'deleted', binary: false, addedLines: [], deletedLineCount: 2, deletedLines: ['a', 'b'] },
      { path: 'logo.png', status: 'modified', binary: true, addedLines: [], deletedLineCount: 0, deletedLines: [] },
    ]);
    expect(parseUnifiedDiff('')).toEqual([]);
  });
});

describe('collectChanges (a real git work folder)', () => {
  let repo: string;

  async function git(...args: string[]): Promise<void> {
    const result = await runProcess(['git', '-C', repo, ...args], { cwd: repo, env: minimalEnv() });
    if (result.exitCode !== 0) throw new Error(result.output);
  }

  beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), 'graveyard-diff-'));
    mkdirSync(join(repo, 'src'));
    mkdirSync(join(repo, 'test'));
    writeFileSync(join(repo, 'src', 'pricing.ts'), 'export const a = 1;\nexport const b = 2;\n');
    writeFileSync(join(repo, 'test', 'old.test.ts'), 'old\n');
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
    await git('init', '-q');
    await git('add', '-A');
    await git('-c', 'user.name=Crew', '-c', 'user.email=crew@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'base');
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('lists tracked changes and untracked files, but not ignored ones', async () => {
    writeFileSync(join(repo, 'src', 'pricing.ts'), 'export const a = 1;\nexport const b = 3; // Stryker disable next-line all\n');
    unlinkSync(join(repo, 'test', 'old.test.ts'));
    writeFileSync(join(repo, 'test', 'new.test.ts'), 'one\ntwo\n');
    writeFileSync(join(repo, 'test', 'blob.bin'), Buffer.from([1, 0, 2]));
    mkdirSync(join(repo, 'node_modules'));
    writeFileSync(join(repo, 'node_modules', 'x.js'), 'ignored\n');

    const changes = await collectChanges(repo);
    expect(changes.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'src/pricing.ts', status: 'modified', binary: false, addedLines: ['export const b = 3; // Stryker disable next-line all'], deletedLineCount: 1, deletedLines: ['export const b = 2;'] },
      { path: 'test/blob.bin', status: 'added', binary: true, addedLines: [], deletedLineCount: 0 },
      { path: 'test/new.test.ts', status: 'added', binary: false, addedLines: ['one', 'two'], deletedLineCount: 0 },
      { path: 'test/old.test.ts', status: 'deleted', binary: false, addedLines: [], deletedLineCount: 1, deletedLines: ['old'] },
    ]);
    const verdict = checkDiff(changes, { ...RULES_A, packagePath: '.' });
    expect(rules(verdict)).toEqual(['not_a_test_file', 'stryker_disable', 'binary_file', 'deleted_file']);
  });

  it('throws when git fails', async () => {
    await expect(collectChanges(repo, 'no-such-commit')).rejects.toThrow(/git .* failed/);
  });
});
