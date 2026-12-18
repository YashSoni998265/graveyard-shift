import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { repoTempDir } from '../helpers/repo-tmp.ts';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EFFORT_MINUTES,
  type Io,
  RULE_ID,
  SURVIVING_MUTANT_RULE,
  type SonarExternalReport,
  type StrykerReport,
  changedLines,
  isMutableSource,
  main,
  mutantMessage,
  mutateSpec,
  packageRelative,
  readStrykerReport,
  repoRelative,
  snippet,
  toSonarReport,
} from '../../src/tools/stryker-to-sonar.ts';

let root: string;

beforeAll(() => {
  // Inside the repo: the command line only takes files inside the folder it runs in (the tests run in the repo).
  root = repoTempDir('stryker-sonar-');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A pull request that adds an untested early return to take() and changes one line further down. */
const DIFF = [
  'diff --git a/src/CronExpression.ts b/src/CronExpression.ts',
  'index 7805c5c..3b6623d 100644',
  '--- a/src/CronExpression.ts',
  '+++ b/src/CronExpression.ts',
  '@@ -301,0 +302,3 @@ export class CronExpression {',
  '+    if (limit > 100000) {',
  '+      return [];',
  '+    }',
  '@@ -320 +323 @@ export class CronExpression {',
  '-    return items;',
  '+    return items.slice();',
  'diff --git a/tests/CronExpression.test.ts b/tests/CronExpression.test.ts',
  '--- a/tests/CronExpression.test.ts',
  '+++ b/tests/CronExpression.test.ts',
  '@@ -1,0 +2 @@',
  "+import { x } from './x';",
  '',
].join('\n');

const SOURCE = [
  'export function take(limit: number): number[] {', // 1
  '  if (limit > 100000) {', // 2
  '    return [];', // 3
  '  }', // 4
  '  const items = [limit];', // 5
  '  return items;', // 6
  '}', // 7
  '',
].join('\n');

interface MutantSpec {
  readonly status: string;
  readonly start: [number, number];
  readonly end: [number, number];
  readonly mutator?: string;
  readonly replacement?: string;
}

function report(mutants: readonly MutantSpec[], file = 'src/take.ts', source = SOURCE): StrykerReport {
  return {
    files: {
      [file]: {
        source,
        mutants: mutants.map((spec, index) => ({
          id: String(index),
          mutatorName: spec.mutator ?? 'EqualityOperator',
          ...(spec.replacement === undefined ? {} : { replacement: spec.replacement }),
          status: spec.status,
          location: { start: { line: spec.start[0], column: spec.start[1] }, end: { line: spec.end[0], column: spec.end[1] } },
        })),
      },
    },
  };
}

function capture(): Io & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return { lines, errors, out: (line) => lines.push(line), err: (line) => errors.push(line) };
}

describe('changedLines', () => {
  it('reads the new lines of each file, skipping removed lines', () => {
    const changed = changedLines(DIFF);
    expect([...changed.keys()]).toEqual(['src/CronExpression.ts', 'tests/CronExpression.test.ts']);
    expect(changed.get('src/CronExpression.ts')).toEqual([
      { startLine: 302, endLine: 304 },
      { startLine: 323, endLine: 323 },
    ]);
    expect(changed.get('tests/CronExpression.test.ts')).toEqual([{ startLine: 2, endLine: 2 }]);
  });

  it('reads diffs with context lines, and a removed line that looks like a header', () => {
    const diff = [
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -10,4 +10,4 @@',
      ' const a = 1;',
      '--- old comment',
      '+++ new comment',
      ' const b = 2;',
      '\\ No newline at end of file',
      ' const c = 3;',
    ].join('\n');
    expect(changedLines(diff)).toEqual(new Map([['src/a.ts', [{ startLine: 11, endLine: 11 }]]]));
  });

  it('leaves out deleted files, files with only removed lines, and quoted paths keep their name', () => {
    const diff = [
      'diff --git a/src/gone.ts b/src/gone.ts',
      '--- a/src/gone.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-a',
      '-b',
      'diff --git a/src/b.ts b/src/b.ts',
      '--- a/src/b.ts',
      '+++ b/src/b.ts',
      '@@ -3 +2,0 @@',
      '-c',
      'diff --git "a/src/sp ace.ts" "b/src/sp ace.ts"',
      '--- "a/src/sp ace.ts"',
      '+++ "b/src/sp ace.ts"',
      '@@ -0,0 +1 @@',
      '+x',
    ].join('\n');
    expect(changedLines(diff)).toEqual(new Map([['src/sp ace.ts', [{ startLine: 1, endLine: 1 }]]]));
    expect(changedLines('')).toEqual(new Map());
  });
});

describe('paths', () => {
  it('maps between the repo root and the package folder', () => {
    expect(packageRelative('src/a.ts', '.')).toBe('src/a.ts');
    expect(packageRelative('packages/core/src/a.ts', 'packages/core')).toBe('src/a.ts');
    expect(packageRelative('packages/core/src/a.ts', 'packages/core/')).toBe('src/a.ts');
    expect(packageRelative('packages/other/src/a.ts', 'packages/core')).toBeUndefined();
    expect(repoRelative('src/a.ts', '.')).toBe('src/a.ts');
    expect(repoRelative('src/a.ts', 'packages/core')).toBe('packages/core/src/a.ts');
  });

  it('mutates JavaScript and TypeScript sources only, never tests, mocks or declarations', () => {
    for (const path of ['src/a.ts', 'src/a.tsx', 'src/a.js', 'src/a.mjs', 'src/a.cts']) expect(isMutableSource(path)).toBe(true);
    for (const path of ['src/a.test.ts', 'src/a.spec.js', 'src/__tests__/a.ts', '__mocks__/a.ts', 'src/a.d.ts', 'README.md', 'src/a.json']) {
      expect(isMutableSource(path)).toBe(false);
    }
  });
});

describe('mutateSpec', () => {
  it('lists the changed source ranges inside the included paths, relative to the package', () => {
    const changed = changedLines(DIFF);
    expect(mutateSpec(changed, { packagePath: '.', include: ['src/'] })).toBe('src/CronExpression.ts:302-304,src/CronExpression.ts:323-323');
    expect(mutateSpec(changed, { packagePath: '.' })).toBe('src/CronExpression.ts:302-304,src/CronExpression.ts:323-323');
    expect(mutateSpec(changed, { packagePath: '.', include: ['lib'] })).toBe('');
  });

  it('keeps to the package folder and skips names Stryker cannot take', () => {
    const changed = new Map([
      ['packages/core/src/b.ts', [{ startLine: 1, endLine: 2 }]],
      ['packages/core/src/a.ts', [{ startLine: 5, endLine: 5 }]],
      ['packages/core/src/x,y.ts', [{ startLine: 1, endLine: 1 }]],
      ['packages/core/src/x:y.ts', [{ startLine: 1, endLine: 1 }]],
      ['packages/other/src/c.ts', [{ startLine: 1, endLine: 1 }]],
      ['packages/core/src/srcfoo.ts', [{ startLine: 1, endLine: 1 }]],
    ]);
    expect(mutateSpec(changed, { packagePath: 'packages/core', include: ['src'] })).toBe('src/a.ts:5-5,src/b.ts:1-2,src/srcfoo.ts:1-1');
    expect(mutateSpec(changed, { packagePath: 'packages/core', include: ['src/a.ts', '.'] })).toContain('src/b.ts:1-2');
  });
});

describe('readStrykerReport', () => {
  it('accepts a report and refuses anything else with the reason', () => {
    expect(readStrykerReport(report([{ status: 'Survived', start: [2, 7], end: [2, 21] }])).files['src/take.ts']?.mutants).toHaveLength(1);
    expect(() => readStrykerReport(null)).toThrow('it has no "files"');
    expect(() => readStrykerReport({ files: [] })).toThrow('it has no "files"');
    expect(() => readStrykerReport({ files: { 'a.ts': { mutants: [] } } })).toThrow('"a.ts" has no source or mutants');
    const bad = { files: { 'a.ts': { source: '', mutants: [{ id: '1', mutatorName: 'X', status: 'Killed', location: { start: { line: 0, column: 1 }, end: { line: 1, column: 1 } } }] } } };
    expect(() => readStrykerReport(bad)).toThrow('mutant 0 of "a.ts" is malformed');
    const noLocation = { files: { 'a.ts': { source: '', mutants: [{ id: '1', mutatorName: 'X', status: 'Killed' }] } } };
    expect(() => readStrykerReport(noLocation)).toThrow('malformed');
    const badReplacement = { files: { 'a.ts': { source: '', mutants: [{ id: '1', mutatorName: 'X', status: 'Killed', replacement: 3, location: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } } }] } } };
    expect(() => readStrykerReport(badReplacement)).toThrow('malformed');
  });
});

describe('toSonarReport', () => {
  const changed = new Map([['src/take.ts', [{ startLine: 2, endLine: 4 }]]]);

  it('turns each mutant the tests do not catch on a changed line into a RELIABILITY issue', () => {
    const sonar = toSonarReport(
      report([
        { status: 'Survived', start: [2, 7], end: [2, 21], replacement: 'limit >= 100000' },
        { status: 'NoCoverage', start: [3, 12], end: [3, 14], mutator: 'ArrayDeclaration', replacement: '["Stryker was here"]' },
        { status: 'Ignored', start: [2, 7], end: [2, 21], mutator: 'ConditionalExpression', replacement: 'true' },
        { status: 'Killed', start: [2, 7], end: [2, 21], replacement: 'limit < 100000' },
        { status: 'Timeout', start: [2, 7], end: [2, 21] },
        { status: 'CompileError', start: [2, 7], end: [2, 21] },
        { status: 'Survived', start: [5, 17], end: [5, 24], mutator: 'ArrayDeclaration', replacement: '[]' },
      ]),
      changed,
      { packagePath: '.' },
    );
    expect(sonar.rules).toEqual([SURVIVING_MUTANT_RULE]);
    expect(SURVIVING_MUTANT_RULE.impacts).toEqual([{ softwareQuality: 'RELIABILITY', severity: 'MEDIUM' }]);
    expect(SURVIVING_MUTANT_RULE.cleanCodeAttribute).toBe('TESTED');
    expect(sonar.issues.map((issue) => [issue.ruleId, issue.effortMinutes, issue.primaryLocation.textRange])).toEqual([
      [RULE_ID, EFFORT_MINUTES, { startLine: 2, endLine: 2, startColumn: 6, endColumn: 20 }],
      [RULE_ID, EFFORT_MINUTES, { startLine: 2, endLine: 2, startColumn: 6, endColumn: 20 }],
      [RULE_ID, EFFORT_MINUTES, { startLine: 3, endLine: 3, startColumn: 11, endColumn: 13 }],
    ]);
    expect(sonar.issues.map((issue) => issue.primaryLocation.message)).toEqual([
      'The tests miss a planted bug: changing `limit > 100000` to `limit >= 100000` (EqualityOperator) fails no test. Add a test that catches it.',
      'This mutant was ignored, so changing `limit > 100000` to `true` (ConditionalExpression) is never tested. Add a test that catches it.',
      'No test runs this code: changing `[]` to `["Stryker was here"]` (ArrayDeclaration) goes unnoticed. Add a test that catches it.',
    ]);
    expect(sonar.issues.every((issue) => issue.primaryLocation.filePath === 'src/take.ts')).toBe(true);
  });

  it('puts a mutant that only reaches into the changed lines on the first changed line it covers', () => {
    const sonar = toSonarReport(
      report([{ status: 'Survived', start: [1, 47], end: [7, 2], mutator: 'BlockStatement', replacement: '{}' }]),
      new Map([['src/take.ts', [{ startLine: 6, endLine: 6 }, { startLine: 3, endLine: 4 }]]]),
      { packagePath: '.' },
    );
    expect(sonar.issues[0]?.primaryLocation.textRange).toEqual({ startLine: 3, endLine: 3 });
    expect(sonar.issues[0]?.primaryLocation.message).toContain('changing `{ if (limit > 100000) { return []; } const items = [limit];…` to `{}`');
  });

  it('keeps a multi-line location, and drops columns that would be empty', () => {
    const sonar = toSonarReport(
      report([
        { status: 'Survived', start: [2, 22], end: [4, 4], mutator: 'BlockStatement', replacement: '{}' },
        { status: 'Survived', start: [3, 5], end: [3, 5], mutator: 'X' },
        { status: 'Survived', start: [3, 99], end: [3, 120], mutator: 'X' },
      ]),
      changed,
      { packagePath: '.' },
    );
    expect(sonar.issues.map((issue) => issue.primaryLocation.textRange)).toEqual([
      { startLine: 2, endLine: 4, startColumn: 21, endColumn: 3 },
      { startLine: 3, endLine: 3 },
      { startLine: 3, endLine: 3 },
    ]);
  });

  it('matches the report\u2019s package paths to the diff\u2019s repo paths, and reports nothing for unchanged files', () => {
    const mutants: MutantSpec[] = [{ status: 'Survived', start: [2, 7], end: [2, 21] }];
    const inPackage = toSonarReport(report(mutants), new Map([['packages/core/src/take.ts', [{ startLine: 2, endLine: 2 }]]]), { packagePath: 'packages/core' });
    expect(inPackage.issues[0]?.primaryLocation.filePath).toBe('packages/core/src/take.ts');
    const none = toSonarReport(report(mutants), new Map([['src/other.ts', [{ startLine: 2, endLine: 2 }]]]), { packagePath: '.' });
    expect(none).toEqual({ rules: [], issues: [] });
  });
});

describe('messages', () => {
  it('collapses whitespace and cuts long code', () => {
    expect(snippet('  a  >=\n   b ')).toBe('a >= b');
    expect(snippet('x'.repeat(80))).toBe(`${'x'.repeat(59)}…`);
    expect(mutantMessage('Survived', 'StringLiteral', '"a"', '""')).toBe('The tests miss a planted bug: changing `"a"` to `""` (StringLiteral) fails no test. Add a test that catches it.');
  });
});

describe('main', () => {
  it('prints the --mutate value for the changed lines', () => {
    const diffPath = join(root, 'changes.diff');
    writeFileSync(diffPath, DIFF);
    const io = capture();
    expect(main(['ranges', '--diff', diffPath, '--include', 'src'], io)).toBe(0);
    expect(io.lines).toEqual(['src/CronExpression.ts:302-304,src/CronExpression.ts:323-323']);
  });

  it('writes the SonarQube report and lists each issue', () => {
    const diffPath = join(root, 'take.diff');
    writeFileSync(diffPath, ['--- a/src/take.ts', '+++ b/src/take.ts', '@@ -1,0 +2,3 @@', '+a', '+b', '+c'].join('\n'));
    const reportPath = join(root, 'mutation.json');
    writeFileSync(reportPath, JSON.stringify(report([{ status: 'Survived', start: [2, 7], end: [2, 21], replacement: 'false' }])));
    const out = join(root, 'sonar.json');
    const io = capture();
    expect(main(['convert', '--diff', diffPath, '--report', reportPath, '--out', out], io)).toBe(0);
    const written = JSON.parse(readFileSync(out, 'utf8')) as SonarExternalReport;
    expect(written.issues).toHaveLength(1);
    expect(io.lines).toEqual([
      'src/take.ts:2: The tests miss a planted bug: changing `limit > 100000` to `false` (EqualityOperator) fails no test. Add a test that catches it.',
      `1 mutant(s) not caught on changed lines, written to ${out}`,
    ]);
  });

  it('exits 2 with the usage for a wrong command line, and 1 when a file is missing or wrong', () => {
    for (const argv of [[], ['other'], ['ranges'], ['convert', '--diff', 'x'], ['ranges', '--bogus']]) {
      const io = capture();
      expect(main(argv, io)).toBe(2);
      expect(io.errors.at(-1)).toContain('usage: stryker-to-sonar.ts ranges');
    }
    const missing = capture();
    expect(main(['ranges', '--diff', join(root, 'missing.diff')], missing)).toBe(1);
    expect(missing.errors[0]).toContain('ENOENT');
    const notReport = join(root, 'not-report.json');
    writeFileSync(notReport, '{}');
    const wrong = capture();
    expect(main(['convert', '--diff', join(root, 'changes.diff'), '--report', notReport, '--out', join(root, 'x.json')], wrong)).toBe(1);
    expect(wrong.errors).toEqual(['stryker-to-sonar: not a Stryker JSON report: it has no "files"']);
  });

  it('refuses files outside the folder it runs in, an output folder that does not exist, and an output that names no file', () => {
    const outside = mkdtempSync(join(tmpdir(), 'graveyard-outside-'));
    try {
      const diffPath = join(outside, 'changes.diff');
      writeFileSync(diffPath, DIFF);
      const io = capture();
      expect(main(['ranges', '--diff', diffPath], io)).toBe(1);
      expect(io.errors[0]).toMatch(/changes\.diff is outside /);
      const inside = join(root, 'changes.diff');
      const report = join(root, 'mutation.json');
      const elsewhere = capture();
      expect(main(['convert', '--diff', inside, '--report', report, '--out', join(outside, 'x.json')], elsewhere)).toBe(1);
      expect(elsewhere.errors[0]).toContain('is outside');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
    const noFolder = capture();
    expect(main(['convert', '--diff', join(root, 'changes.diff'), '--report', join(root, 'mutation.json'), '--out', join(root, 'nope', 'x.json')], noFolder)).toBe(1);
    expect(noFolder.errors[0]).toContain('ENOENT');
    const noName = capture();
    expect(main(['convert', '--diff', join(root, 'changes.diff'), '--report', join(root, 'mutation.json'), '--out', `${root}/..`], noName)).toBe(2);
    expect(noName.errors[0]).toContain('--out must name a file');
  });

  it('imports only Node\u2019s own modules, so a target repo can run its copy as it is', () => {
    const source = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'tools', 'stryker-to-sonar.ts'), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.every((name) => name?.startsWith('node:'))).toBe(true);
  });
});
