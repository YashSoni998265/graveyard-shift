// Tests check behaviour, not how the code is written. A test that spies on a global or a built-in (`isNaN`,
// `Math.max`, `RegExp.prototype.test`, ...) to catch a mutant locks in the very call it watches: in Run 1 Writer A
// added "every range bound and a plain number are checked with isNaN as written", which spies on the global isNaN to
// catch mutants that cannot change any result, and so fails when SonarQube's own fix (`Number.isNaN`) is applied.
//
// - The Prover rejects new test lines that spy on, stub or replace a global or a built-in (`implementationSpies`), and
//   any that switch the code's mode; a value the file under test reads as its own test override may be set (GLOBALS_RULE).
// - A mutant no test can catch through inputs and outputs is possibly harmless: it goes to the approval inbox.
// - When a fix fails a test the crew itself added in an earlier pull request, and that test only observes how the code
//   is written (`crewImplementationTests`), Writer A may replace it with a behaviour test or remove it, and the mutants
//   it caught are filed as possibly harmless.
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript';
import { git } from '../tools/git.ts';
import { isTestFile } from './diff-guard.ts';

/** The crew's commit identity (src/tools/git.ts): lines it wrote are the crew's own. */
export const CREW_EMAIL = 'crew@graveyard.invalid';

/**
 * Globals that switch the code's mode (test mode, Playwright, the environment): a test that sets one runs a branch the
 * real app never runs in the suite's way, or skips the one it does, so it proves nothing about the app. In P10c Writer A
 * set `global.IS_TESTING = false` to reach months.ts's real-date branch.
 */
export const MODE_SWITCHES: readonly string[] = ['IS_TESTING', 'isPlaywright', 'NODE_ENV', 'ENV'];

/**
 * The Prover's one rule about globals, the same in its code check (`implementationSpies`) and in its agent's
 * instructions: a file's own test override (Actual's `global.currentWeek`) may be set; a mode switch or a built-in may not.
 */
export const GLOBALS_RULE =
  "A test may set a value that the file under test reads as its own test override (like Actual's global.currentWeek, " +
  `which months.ts reads in test mode), but never a global that switches the code's mode (${MODE_SWITCHES.join(', ')}) ` +
  'or a built-in (isNaN, Math, Date, JSON, RegExp.prototype, String.prototype, globalThis, ...), and never spies on or stubs one.';

/** The objects that hold globals: a property set on one of them is a global. */
const GLOBAL_HOLDERS = new Set(['globalThis', 'global', 'window', 'self']);
/** Globals and built-in objects a test must not spy on, stub or replace. */
const BUILT_IN_NAMES = [
  ...GLOBAL_HOLDERS, 'Math', 'JSON', 'Date', 'Number', 'String', 'Array', 'Object', 'Reflect', 'Promise', 'RegExp',
  'Boolean', 'Symbol', 'Map', 'Set', 'WeakMap', 'Intl', 'console', 'process', 'performance', 'crypto',
];
const BUILT_INS = BUILT_IN_NAMES.join('|');
/** Browser globals Node does not have; Node's own are found on `globalThis`. */
const BROWSER_GLOBALS = new Set(['document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'indexedDB', 'requestAnimationFrame', 'history', 'matchMedia']);
const MODES = MODE_SWITCHES.join('|');

/** Is `name` a built-in global (Node's own, a browser's, or a built-in object)? */
function isBuiltInGlobal(name: string): boolean {
  return name in globalThis || BROWSER_GLOBALS.has(name) || BUILT_IN_NAMES.includes(name);
}

/**
 * The globals the file under test reads as its own test overrides: `global.X`, `globalThis.X` or `window.X` in its source,
 * apart from the mode switches and the built-ins.
 */
export function testOverrides(source: string): Set<string> {
  const names = new Set<string>();
  for (const match of source.matchAll(/\b(?:global|globalThis|window|self)\.([A-Za-z_$][\w$]*)/g)) {
    const name = match[1] ?? '';
    if (name !== '' && !MODE_SWITCHES.includes(name) && !isBuiltInGlobal(name)) names.add(name);
  }
  return names;
}

type SpyPattern = {
  readonly pattern: RegExp;
  /** What the line does, or undefined when the rule allows it (a test override of the file under test). */
  readonly what: (match: RegExpExecArray, overrides: ReadonlySet<string>) => string | undefined;
};

const SPY_PATTERNS: readonly SpyPattern[] = [
  // A mode switch, however it is reached: `global.IS_TESTING = false`, an alias's `.IS_TESTING =`, `process.env.NODE_ENV =`,
  // `vi.stubGlobal('IS_TESTING', …)`, `vi.stubEnv('NODE_ENV', …)`, a spy on `isPlaywright`.
  {
    pattern: new RegExp(String.raw`(?:\.(${MODES})\s*=(?!=)|\[\s*['"\x60](${MODES})['"\x60]\s*\]\s*=(?!=)|\b(?:vi|jest|sinon)\.(?:stubGlobal|stubEnv|spyOn|replaceProperty)\([^)]*['"\x60](${MODES})['"\x60])`),
    what: (match) => `switches the code's mode (sets ${match[1] ?? match[2] ?? match[3] ?? ''})`,
  },
  {
    pattern: new RegExp(String.raw`\b(?:vi|jest|sinon)\.(?:spyOn|replaceProperty)\(\s*(${BUILT_INS}|[A-Z]\w*\.prototype)\s*,\s*['"\x60]([\w$]+)['"\x60]`),
    what: (match, overrides) => {
      const [holder, name] = [match[1] ?? '', match[2] ?? ''];
      if (GLOBAL_HOLDERS.has(holder)) return overrides.has(name) ? undefined : `spies on the built-in ${name}`;
      return `spies on the built-in ${holder}.${name}`;
    },
  },
  {
    pattern: /\b(?:vi|jest)\.stubGlobal\(\s*['"`]([\w$]+)['"`]/,
    what: (match, overrides) => (overrides.has(match[1] ?? '') ? undefined : `stubs the global ${match[1] ?? ''}`),
  },
  {
    pattern: new RegExp(String.raw`\b(${BUILT_INS}|[A-Z]\w*\.prototype)\.([\w$]+)\s*=(?!=)`),
    what: (match, overrides) => {
      const [holder, name] = [match[1] ?? '', match[2] ?? ''];
      if (!GLOBAL_HOLDERS.has(holder)) return `replaces the built-in ${holder}.${name}`;
      if (overrides.has(name)) return undefined;
      return isBuiltInGlobal(name) ? `replaces the built-in ${name}` : `replaces the global ${name}, which the file under test does not read as its own test override`;
    },
  },
];

/** One line that spies on, stubs or replaces a global or a built-in. */
export interface ImplementationSpy {
  /** 1-based, in the text it was found in. */
  readonly line: number;
  readonly what: string;
  readonly text: string;
}

/**
 * The lines of a test's text that observe how the code is written through a global or a built-in (GLOBALS_RULE).
 * `overrides` are the file under test's own test overrides (`testOverrides`), which a test may set.
 */
export function implementationSpies(lines: readonly string[], overrides: ReadonlySet<string> = new Set()): ImplementationSpy[] {
  const found: ImplementationSpy[] = [];
  lines.forEach((text, index) => {
    for (const { pattern, what } of SPY_PATTERNS) {
      const match = pattern.exec(text);
      if (match === null) continue;
      const problem = what(match, overrides);
      if (problem !== undefined) found.push({ line: index + 1, what: problem, text: text.trim() });
      break;
    }
  });
  return found;
}

/** The innermost `it(...)`/`test(...)` around a line, with its describe blocks: `outer > inner > name`. */
export function testNameAt(source: string, fileName: string, line: number): { name: string; title: string } | undefined {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const offset = sourceFile.getPositionOfLineAndCharacter(Math.max(line - 1, 0), 0);
  let best: { name: string; title: string } | undefined;
  const visit = (node: ts.Node, path: readonly string[]): void => {
    if (offset < node.getFullStart() || offset > node.getEnd()) return;
    let own = path;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const base = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
      const word = ts.isIdentifier(base) ? base.text : '';
      const [first] = node.arguments;
      const title = first !== undefined && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) ? first.text : undefined;
      if (title !== undefined && (word === 'describe' || word === 'it' || word === 'test')) {
        own = [...path, title];
        if (word !== 'describe') best = { name: own.join(' > '), title };
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, own);
    });
  };
  visit(sourceFile, []);
  return best;
}

/** A test the crew added that observes how the code is written. */
export interface ImplementationTest {
  /** Relative to the package folder. */
  readonly file: string;
  /** `describe > ... > test`. */
  readonly name: string;
  /** The test's own title. */
  readonly title: string;
  readonly line: number;
  readonly what: string;
}

/**
 * The tests the crew itself added (git blame names its identity) that spy on, stub or replace a global or a built-in,
 * in the package's test files.
 */
export async function crewImplementationTests(workDir: string, packagePath: string, overrides: ReadonlySet<string> = new Set()): Promise<ImplementationTest[]> {
  const prefix = packagePath === '.' || packagePath === '' ? '' : `${posix.normalize(packagePath).replace(/\/$/, '')}/`;
  const listed = await git(workDir, ['ls-files', '--', prefix === '' ? '.' : prefix]);
  const files = listed.split('\n').filter((path) => path !== '' && path.startsWith(prefix) && isTestFile(path.slice(prefix.length)));
  const found: ImplementationTest[] = [];
  for (const path of files) {
    const source = readFileSync(join(workDir, path), 'utf8');
    const spies = implementationSpies(source.split('\n'), overrides);
    if (spies.length === 0) continue;
    for (const spy of spies) {
      const blame = await git(workDir, ['blame', '--porcelain', '-L', `${String(spy.line)},${String(spy.line)}`, '--', path]);
      if (!blame.includes(`author-mail <${CREW_EMAIL}>`)) continue;
      const test = testNameAt(source, path, spy.line);
      if (test === undefined || found.some((known) => known.file === path.slice(prefix.length) && known.name === test.name)) continue;
      found.push({ file: path.slice(prefix.length), name: test.name, title: test.title, line: spy.line, what: spy.what });
    }
  }
  return found;
}

/** A regular expression that matches exactly this test title (Jest and Vitest take `-t <pattern>`). */
export function titlePattern(title: string): string {
  return title.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}
