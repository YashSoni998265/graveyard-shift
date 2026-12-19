// Facts about a source file the crew needs before and after Stryker: line ranges, and which function encloses a
// line or a position. Functions are found with the TypeScript parser, which reads JavaScript too.
import ts from 'typescript';

/** Lines `startLine` to `endLine`, 1-based and inclusive. */
export interface LineRange {
  readonly startLine: number;
  readonly endLine: number;
}

/** A position in a file: 1-based line and 1-based column (as in Stryker's report). */
export interface Position {
  readonly line: number;
  readonly column: number;
}

/** A function-like declaration and the lines it spans. */
export interface FunctionSpan extends LineRange {
  /** The enclosing classes and functions from outside in, joined with ".", like `Cart.total` or `outer.<anonymous>`. */
  readonly name: string;
}

/** The name used for code outside every function. */
export const MODULE_SCOPE = '<module>';
export const ANONYMOUS = '<anonymous>';

/** Checks that a range is two whole line numbers from 1 on, in order. */
export function assertRange(range: LineRange): void {
  const { startLine, endLine } = range;
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
    throw new RangeError(`not a line range: ${String(startLine)}-${String(endLine)}`);
  }
}

/** `12` for a one-line range, else `12-18`. */
export function formatRange(range: LineRange): string {
  return range.startLine === range.endLine
    ? String(range.startLine)
    : `${String(range.startLine)}-${String(range.endLine)}`;
}

/** Sorts ranges and joins the ones that overlap or touch. */
export function mergeRanges(ranges: readonly LineRange[]): LineRange[] {
  for (const range of ranges) assertRange(range);
  const sorted = [...ranges].sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  const merged: { startLine: number; endLine: number }[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && range.startLine <= last.endLine + 1) {
      last.endLine = Math.max(last.endLine, range.endLine);
    } else {
      merged.push({ startLine: range.startLine, endLine: range.endLine });
    }
  }
  return merged;
}

/** True when lines `from`-`to` lie wholly inside `range`. */
export function rangeContains(range: LineRange, from: number, to: number = from): boolean {
  return from >= range.startLine && to <= range.endLine;
}

function isFunctionLike(node: ts.Node): node is ts.SignatureDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function propertyName(name: ts.PropertyName | ts.BindingName, sourceFile: ts.SourceFile): string {
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return name.getText(sourceFile);
}

/** The name a function is known by: its own, or the variable, property or export it is assigned to. */
function functionName(node: ts.SignatureDeclaration, sourceFile: ts.SourceFile): string {
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  if (node.name !== undefined) return propertyName(node.name, sourceFile);
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) {
    return propertyName(parent.name, sourceFile);
  }
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return parent.left.getText(sourceFile);
  }
  if (ts.isExportAssignment(parent) || isDefaultExport(node)) return 'default';
  return ANONYMOUS;
}

/** True for `export default function () {}` and `export default class {}`. */
function isDefaultExport(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
}

function className(node: ts.ClassLikeDeclaration, sourceFile: ts.SourceFile): string {
  if (node.name !== undefined) return node.name.text;
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent)) return propertyName(parent.name, sourceFile);
  return isDefaultExport(node) ? 'default' : ANONYMOUS;
}

interface ScopeVisit {
  readonly node: ts.Node;
  /** Names of the enclosing classes and functions, this node's own included when it is one. */
  readonly path: readonly string[];
  readonly isFunction: boolean;
}

/** Visits every node with the chain of enclosing class and function names. */
function walk(sourceFile: ts.SourceFile, visit: (scope: ScopeVisit) => void): void {
  const step = (node: ts.Node, path: readonly string[]): void => {
    let own = path;
    let isFunction = false;
    if (isFunctionLike(node)) {
      own = [...path, functionName(node, sourceFile)];
      isFunction = true;
    } else if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      own = [...path, className(node, sourceFile)];
    }
    visit({ node, path: own, isFunction });
    ts.forEachChild(node, (child) => {
      step(child, own);
    });
  };
  ts.forEachChild(sourceFile, (child) => {
    step(child, []);
  });
}

function parse(source: string, fileName: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
}

function lineOf(sourceFile: ts.SourceFile, offset: number): number {
  return sourceFile.getLineAndCharacterOfPosition(offset).line + 1;
}

/** Every function-like declaration in a file, outermost first. */
export function listFunctions(source: string, fileName: string): FunctionSpan[] {
  const sourceFile = parse(source, fileName);
  const spans: FunctionSpan[] = [];
  walk(sourceFile, ({ node, path, isFunction }) => {
    if (!isFunction) return;
    spans.push({
      name: path.join('.'),
      startLine: lineOf(sourceFile, node.getStart(sourceFile)),
      endLine: lineOf(sourceFile, node.getEnd()),
    });
  });
  return spans;
}

/** The innermost function whose lines hold the whole range; undefined outside every function. */
export function enclosingFunction(source: string, fileName: string, range: LineRange): FunctionSpan | undefined {
  assertRange(range);
  let best: FunctionSpan | undefined;
  for (const span of listFunctions(source, fileName)) {
    if (!rangeContains(span, range.startLine, range.endLine)) continue;
    if (best === undefined || span.endLine - span.startLine <= best.endLine - best.startLine) best = span;
  }
  return best;
}

/** Turns positions into the name of the innermost function holding each; reuses one parse of the file. */
export function functionNamer(source: string, fileName: string): (position: Position) => string {
  const sourceFile = parse(source, fileName);
  const spans: { start: number; end: number; name: string }[] = [];
  walk(sourceFile, ({ node, path, isFunction }) => {
    if (isFunction) spans.push({ start: node.getStart(sourceFile), end: node.getEnd(), name: path.join('.') });
  });
  const lineCount = sourceFile.getLineStarts().length;
  return (position) => {
    if (position.line < 1 || position.line > lineCount || position.column < 1) {
      throw new RangeError(`${fileName} has no position ${String(position.line)}:${String(position.column)}`);
    }
    const offset = sourceFile.getPositionOfLineAndCharacter(position.line - 1, position.column - 1);
    let best: { start: number; end: number; name: string } | undefined;
    for (const span of spans) {
      if (offset < span.start || offset >= span.end) continue;
      if (best === undefined || span.end - span.start <= best.end - best.start) best = span;
    }
    return best?.name ?? MODULE_SCOPE;
  };
}

/** The statements, members, properties or clauses directly inside a node: where a long node may be cut. */
function childUnits(node: ts.Node): readonly ts.Node[] {
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) return node.statements;
  if (ts.isClassLike(node)) return node.members;
  if (ts.isObjectLiteralExpression(node)) return node.properties;
  if (ts.isCaseBlock(node)) return node.clauses;
  if (ts.isArrayLiteralExpression(node)) return node.elements;
  return [];
}

/**
 * Splits lines `range` of a file into parts of about `maxLines` lines each, for a survey that keeps every finished
 * part. Parts end between top-level statements where they can, and between the statements of a function, class or
 * object that is longer than a part itself, so few mutants span two parts (Stryker plants only mutants wholly inside
 * the lines it is given: a block cut in two loses its own "remove the whole block" mutant). A part with no place to cut
 * within twice `maxLines` is cut at `maxLines`.
 */
export function splitIntoParts(source: string, fileName: string, range: LineRange, maxLines: number): LineRange[] {
  assertRange(range);
  const size = Math.max(1, Math.floor(maxLines));
  const sourceFile = parse(source, fileName);
  const cuts = new Set<number>();
  const visit = (node: ts.Node): void => {
    const start = lineOf(sourceFile, node.getStart(sourceFile));
    const end = lineOf(sourceFile, node.getEnd());
    if (end < range.startLine || start > range.endLine || end - start + 1 <= size) return;
    const units = childUnits(node);
    if (units.length === 0) {
      ts.forEachChild(node, visit);
      return;
    }
    for (const unit of units) {
      cuts.add(lineOf(sourceFile, unit.getStart(sourceFile)));
      visit(unit);
    }
  };
  for (const statement of sourceFile.statements) {
    cuts.add(lineOf(sourceFile, statement.getStart(sourceFile)));
    visit(statement);
  }
  // A cut at line c starts a part at c; only cuts strictly inside the range count.
  const sorted = [...cuts].filter((line) => line > range.startLine && line <= range.endLine).sort((a, b) => a - b);
  const parts: LineRange[] = [];
  let start = range.startLine;
  while (range.endLine - start + 1 > size) {
    const fitting = sorted.filter((line) => line > start && line - start <= size);
    const next = sorted.find((line) => line > start && line - start > size);
    let cut: number;
    if (fitting.length > 0) cut = fitting.at(-1) as number;
    else if (next !== undefined && next - start <= 2 * size) cut = next;
    else cut = start + size;
    parts.push({ startLine: start, endLine: cut - 1 });
    start = cut;
  }
  parts.push({ startLine: start, endLine: range.endLine });
  return parts;
}

/** The parts of `range` no range in `done` covers, merged. */
export function uncoveredRanges(range: LineRange, done: readonly LineRange[]): LineRange[] {
  const left: LineRange[] = [];
  let start = range.startLine;
  for (const covered of mergeRanges(done)) {
    if (covered.endLine < start) continue;
    if (covered.startLine > range.endLine) break;
    if (covered.startLine > start) left.push({ startLine: start, endLine: Math.min(covered.startLine - 1, range.endLine) });
    start = Math.max(start, covered.endLine + 1);
    if (start > range.endLine) break;
  }
  if (start <= range.endLine) left.push({ startLine: start, endLine: range.endLine });
  return left;
}

/** The text between two positions (end column exclusive), as Stryker's report locates a mutant. */
export function textBetween(source: string, start: Position, end: Position): string {
  const lines = source.split('\n');
  const offset = (position: Position): number => {
    const before = lines.slice(0, position.line - 1).reduce((sum, line) => sum + line.length + 1, 0);
    return before + position.column - 1;
  };
  if (start.line < 1 || end.line > lines.length || end.line < start.line) {
    throw new RangeError(`no text between ${String(start.line)}:${String(start.column)} and ${String(end.line)}:${String(end.column)}`);
  }
  return source.slice(offset(start), offset(end));
}
