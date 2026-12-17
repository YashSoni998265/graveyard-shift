import { describe, expect, it } from 'vitest';
import {
  MODULE_SCOPE,
  assertRange,
  enclosingFunction,
  formatRange,
  functionNamer,
  listFunctions,
  mergeRanges,
  rangeContains,
  textBetween,
} from '../../src/tools/source.ts';

const SAMPLE = [
  "import { x } from './x.ts';", // 1
  'export function outer(a: number): number {', // 2
  '  const inner = (b: number) => b * 2;', // 3
  '  return [a].map(function (c) { return inner(c); })[0] ?? 0;', // 4
  '}', // 5
  'export class Cart {', // 6
  '  constructor(private items: number[]) {}', // 7
  '  get size(): number {', // 8
  '    return this.items.length;', // 9
  '  }', // 10
  '  total(): number {', // 11
  '    return this.items.reduce((sum, item) => sum + item, 0);', // 12
  '  }', // 13
  '}', // 14
  'const handlers = { onSave: () => 1 };', // 15
  'export default function () { return 2; }', // 16
].join('\n');

describe('line ranges', () => {
  it('merges overlapping and touching ranges, sorted', () => {
    expect(
      mergeRanges([
        { startLine: 20, endLine: 22 },
        { startLine: 1, endLine: 3 },
        { startLine: 4, endLine: 4 },
        { startLine: 21, endLine: 30 },
        { startLine: 10, endLine: 10 },
      ]),
    ).toEqual([
      { startLine: 1, endLine: 4 },
      { startLine: 10, endLine: 10 },
      { startLine: 20, endLine: 30 },
    ]);
    expect(mergeRanges([])).toEqual([]);
  });

  it('refuses ranges that are not two whole line numbers in order', () => {
    expect(() => {
      assertRange({ startLine: 0, endLine: 1 });
    }).toThrow(RangeError);
    expect(() => {
      assertRange({ startLine: 5, endLine: 4 });
    }).toThrow(RangeError);
    expect(() => mergeRanges([{ startLine: 1.5, endLine: 2 }])).toThrow(RangeError);
  });

  it('formats and tests containment', () => {
    expect(formatRange({ startLine: 7, endLine: 7 })).toBe('7');
    expect(formatRange({ startLine: 7, endLine: 9 })).toBe('7-9');
    expect(rangeContains({ startLine: 7, endLine: 9 }, 7, 9)).toBe(true);
    expect(rangeContains({ startLine: 7, endLine: 9 }, 8)).toBe(true);
    expect(rangeContains({ startLine: 7, endLine: 9 }, 6, 8)).toBe(false);
  });
});

describe('listFunctions', () => {
  it('names functions by declaration, variable, property, class and export', () => {
    expect(listFunctions(SAMPLE, 'sample.ts').map((span) => [span.name, span.startLine, span.endLine])).toEqual([
      ['outer', 2, 5],
      ['outer.inner', 3, 3],
      ['outer.<anonymous>', 4, 4],
      ['Cart.constructor', 7, 7],
      ['Cart.size', 8, 10],
      ['Cart.total', 11, 13],
      ['Cart.total.<anonymous>', 12, 12],
      ['onSave', 15, 15],
      ['default', 16, 16],
    ]);
  });

  it('names a function assigned to a property path', () => {
    const source = 'module.exports.run = function () {};\nconst A = class { go() {} };\nexport default class { stop() {} }';
    expect(listFunctions(source, 'a.js').map((s) => s.name)).toEqual(['module.exports.run', 'A.go', 'default.stop']);
  });
});

describe('enclosingFunction', () => {
  it('finds the innermost function holding the whole range', () => {
    expect(enclosingFunction(SAMPLE, 'sample.ts', { startLine: 9, endLine: 9 })).toEqual({ name: 'Cart.size', startLine: 8, endLine: 10 });
    expect(enclosingFunction(SAMPLE, 'sample.ts', { startLine: 12, endLine: 12 })?.name).toBe('Cart.total.<anonymous>');
    expect(enclosingFunction(SAMPLE, 'sample.ts', { startLine: 3, endLine: 4 })?.name).toBe('outer');
  });

  it('finds nothing outside every function', () => {
    expect(enclosingFunction(SAMPLE, 'sample.ts', { startLine: 1, endLine: 1 })).toBeUndefined();
    expect(enclosingFunction(SAMPLE, 'sample.ts', { startLine: 9, endLine: 12 })).toBeUndefined();
  });
});

describe('functionNamer', () => {
  it('names the innermost function at a position, or the module scope', () => {
    const nameAt = functionNamer(SAMPLE, 'sample.ts');
    expect(nameAt({ line: 3, column: 33 })).toBe('outer.inner');
    expect(nameAt({ line: 4, column: 3 })).toBe('outer');
    expect(nameAt({ line: 1, column: 1 })).toBe(MODULE_SCOPE);
    expect(nameAt({ line: 12, column: 45 })).toBe('Cart.total.<anonymous>');
  });

  it('refuses positions outside the file', () => {
    const nameAt = functionNamer(SAMPLE, 'sample.ts');
    expect(() => nameAt({ line: 99, column: 1 })).toThrow(RangeError);
    expect(() => nameAt({ line: 1, column: 0 })).toThrow(RangeError);
  });
});

describe('textBetween', () => {
  it('slices from a start to an exclusive end, across lines', () => {
    const source = 'let a = 1;\nif (a >= 100) {\n  go();\n}\n';
    expect(textBetween(source, { line: 2, column: 5 }, { line: 2, column: 13 })).toBe('a >= 100');
    expect(textBetween(source, { line: 2, column: 15 }, { line: 4, column: 2 })).toBe('{\n  go();\n}');
  });

  it('refuses positions outside the text', () => {
    expect(() => textBetween('a', { line: 1, column: 1 }, { line: 3, column: 1 })).toThrow(RangeError);
  });
});
