// Tests check behaviour, not how the code is written: the spies the crew refuses, and the crew's own spy tests it may
// replace when a fix breaks them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CREW_EMAIL, GLOBALS_RULE, crewImplementationTests, implementationSpies, testNameAt, testOverrides, titlePattern } from '../../src/guards/behaviour-tests.ts';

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

  it("lets a test set the file's own test override, never a mode switch or a built-in (GLOBALS_RULE)", () => {
    // Actual's months.ts reads global.currentWeek in test mode, and IS_TESTING to choose the mode.
    const source = "if (global.IS_TESTING || Platform.isPlaywright) { return global.currentWeek || '2017-01-01'; }\nglobal.fetch(url); globalThis.isNaN(x);";
    const overrides = testOverrides(source);
    expect(overrides).toEqual(new Set(['currentWeek']));
    const found = implementationSpies(
      [
        "global.currentWeek = '2020-02-02';",
        "vi.stubGlobal('currentWeek', '2020-02-02');",
        "vi.spyOn(globalThis, 'currentWeek', 'get');",
        'global.IS_TESTING = false;',
        '(global as any).IS_TESTING = false;',
        'testGlobal.isPlaywright = true;',
        "process.env.NODE_ENV = 'production';",
        "vi.stubEnv('NODE_ENV', 'production');",
        "global['ENV'] = 'prod';",
        'global.fetch = vi.fn();',
        "global.somethingElse = 'x';",
        'if (global.IS_TESTING === false) {}',
      ],
      overrides,
    );
    expect(found.map((spy) => [spy.line, spy.what])).toEqual([
      [4, "switches the code's mode (sets IS_TESTING)"],
      [5, "switches the code's mode (sets IS_TESTING)"],
      [6, "switches the code's mode (sets isPlaywright)"],
      [7, "switches the code's mode (sets NODE_ENV)"],
      [8, "switches the code's mode (sets NODE_ENV)"],
      [9, "switches the code's mode (sets ENV)"],
      [10, 'replaces the built-in fetch'],
      [11, 'replaces the global somethingElse, which the file under test does not read as its own test override'],
    ]);
    // Without the file's overrides, setting currentWeek is refused like any other global.
    expect(implementationSpies(["global.currentWeek = '2020-02-02';"]).map((spy) => spy.what)).toEqual(['replaces the global currentWeek, which the file under test does not read as its own test override']);
    expect(GLOBALS_RULE).toContain('IS_TESTING, isPlaywright, NODE_ENV, ENV');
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
