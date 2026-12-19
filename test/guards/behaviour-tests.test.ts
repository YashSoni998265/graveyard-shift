// Tests check behaviour, not how the code is written: the spies the crew refuses, and the crew's own spy tests it may
// replace when a fix breaks them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CREW_EMAIL, crewImplementationTests, implementationSpies, testNameAt, titlePattern } from '../../src/guards/behaviour-tests.ts';

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** Run 1's tests in tests/CronExpressionParser.test.ts on the fork's master, trimmed. */
const SPY_TESTS = [
  "describe('how the parser reads its tokens', () => {",
  "  test('every range bound and a plain number are checked with isNaN as written', () => {",
  "    const spy = jest.spyOn(globalThis, 'isNaN');",
  '    CronExpressionParser.parse(\'0 7-58 5 5 5 5\');',
  '    expect(spy).toHaveBeenCalledWith(7);',
  '  });',
  "  test('a range bound is tested as digits only', () => {",
  "    const spy = jest.spyOn(RegExp.prototype, 'test').mockImplementation(function (this: RegExp, arg: string) {",
  '      return true;',
  '    });',
  '  });',
  '});',
  '',
];

describe('implementation spies', () => {
  it('finds spies, stubs and replacements of globals and built-ins', () => {
    const found = implementationSpies([
      ...SPY_TESTS,
      "vi.stubGlobal('fetch', vi.fn());",
      'Math.random = () => 0.5;',
      "const spy = vi.spyOn(parser, 'parse');",
      'expect(Number.isNaN(value)).toBe(true);',
      'const originalReplace = String.prototype.replace;',
    ]);
    expect(found.map((spy) => [spy.line, spy.what])).toEqual([
      [3, 'spies on the built-in isNaN'],
      [8, 'spies on the built-in RegExp.prototype.test'],
      [14, 'stubs the global fetch'],
      [15, 'replaces the built-in Math.random'],
    ]);
  });

  it('names the test around a line, with its describe blocks, and matches its title exactly', () => {
    expect(testNameAt(SPY_TESTS.join('\n'), 'a.test.ts', 3)).toEqual({
      name: 'how the parser reads its tokens > every range bound and a plain number are checked with isNaN as written',
      title: 'every range bound and a plain number are checked with isNaN as written',
    });
    expect(titlePattern('a (b) is 1.5?')).toBe(String.raw`a \(b\) is 1\.5\?`);
  });

  it("finds only the crew's own spy tests (git blame), not a person's", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'graveyard-behaviour-'));
    dirs.push(dir);
    const git = (args: string[], email: string): void => {
      execFileSync('git', ['-C', dir, '-c', `user.name=x`, '-c', `user.email=${email}`, '-c', 'commit.gpgsign=false', ...args]);
    };
    execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'master']);
    mkdirSync(join(dir, 'tests'));
    writeFileSync(join(dir, 'tests', 'person.test.ts'), "test('a person spies', () => {\n  jest.spyOn(console, 'log');\n});\n");
    git(['add', '-A'], 'person@example.com');
    git(['commit', '-q', '-m', 'person'], 'person@example.com');
    writeFileSync(join(dir, 'tests', 'CronExpressionParser.test.ts'), SPY_TESTS.join('\n'));
    git(['add', '-A'], CREW_EMAIL);
    git(['commit', '-q', '-m', 'test(src/CronExpressionParser.ts): catch 18 surviving mutants'], CREW_EMAIL);
    const found = await crewImplementationTests(dir, '.');
    expect(found.map((test) => [test.file, test.title, test.what])).toEqual([
      ['tests/CronExpressionParser.test.ts', 'every range bound and a plain number are checked with isNaN as written', 'spies on the built-in isNaN'],
      ['tests/CronExpressionParser.test.ts', 'a range bound is tested as digits only', 'spies on the built-in RegExp.prototype.test'],
    ]);
  });
});
