// Tests check behaviour, not how the code is written. A test that spies on a global or a built-in (`isNaN`,
// `Math.max`, `RegExp.prototype.test`, ...) to catch a mutant locks in the very call it watches: in Run 1 Writer A
// added "every range bound and a plain number are checked with isNaN as written", which spies on the global isNaN to
// catch mutants that cannot change any result, and so fails when SonarQube's own fix (`Number.isNaN`) is applied.
//
// - The Prover rejects new test lines that spy on, stub or replace a global or a built-in (`implementationSpies`).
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

/** Globals and built-in objects a test must not spy on, stub or replace. */
const BUILT_INS = [
  'globalThis', 'global', 'window', 'self', 'Math', 'JSON', 'Date', 'Number', 'String', 'Array', 'Object', 'Reflect', 'Promise', 'RegExp',
  'Boolean', 'Symbol', 'Map', 'Set', 'WeakMap', 'Intl', 'console', 'process', 'performance', 'crypto',
].join('|');
const SPY_PATTERNS: readonly { readonly pattern: RegExp; readonly what: (match: RegExpExecArray) => string }[] = [
  {
    pattern: new RegExp(String.raw`\b(?:vi|jest|sinon)\.(?:spyOn|replaceProperty)\(\s*(${BUILT_INS}|[A-Z]\w*\.prototype)\s*,\s*['"\x60]([\w$]+)['"\x60]`),
    what: (match) => `spies on the built-in ${match[1] === 'globalThis' || match[1] === 'global' || match[1] === 'window' ? (match[2] ?? '') : `${match[1] ?? ''}.${match[2] ?? ''}`}`,
  },
  { pattern: /\b(?:vi|jest)\.stubGlobal\(\s*['"`]([\w$]+)['"`]/, what: (match) => `stubs the global ${match[1] ?? ''}` },
  {
    pattern: new RegExp(String.raw`\b(?:${BUILT_INS}|[A-Z]\w*\.prototype)\.([\w$]+)\s*=(?!=)`),
    what: (match) => `replaces the built-in ${match[0].split('=')[0]?.trim() ?? match[1] ?? ''}`,
  },
];

/** One line that spies on, stubs or replaces a global or a built-in. */
export interface ImplementationSpy {
  /** 1-based, in the text it was found in. */
  readonly line: number;
  readonly what: string;
  readonly text: string;
}

/** The lines of a test's text that observe how the code is written through a global or a built-in. */
export function implementationSpies(lines: readonly string[]): ImplementationSpy[] {
  const found: ImplementationSpy[] = [];
  lines.forEach((text, index) => {
    for (const { pattern, what } of SPY_PATTERNS) {
      const match = pattern.exec(text);
      if (match === null) continue;
      found.push({ line: index + 1, what: what(match), text: text.trim() });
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
export async function crewImplementationTests(workDir: string, packagePath: string): Promise<ImplementationTest[]> {
  const prefix = packagePath === '.' || packagePath === '' ? '' : `${posix.normalize(packagePath).replace(/\/$/, '')}/`;
  const listed = await git(workDir, ['ls-files', '--', prefix === '' ? '.' : prefix]);
  const files = listed.split('\n').filter((path) => path !== '' && path.startsWith(prefix) && isTestFile(path.slice(prefix.length)));
  const found: ImplementationTest[] = [];
  for (const path of files) {
    const source = readFileSync(join(workDir, path), 'utf8');
    const spies = implementationSpies(source.split('\n'));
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
