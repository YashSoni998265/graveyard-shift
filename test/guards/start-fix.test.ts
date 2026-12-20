import { describe, expect, it } from 'vitest';
import { checkStartFix } from '../../src/guards/start-fix.ts';
import type { LineRange } from '../../src/tools/source.ts';
import type { Mutant } from '../../src/tools/stryker.ts';
import { mutant } from '../helpers/mutants.ts';

const SOURCE = [
  'const LIMIT = 10;', // 1
  'export function f(x: number): number {', // 2
  '  let y: number = 0;', // 3
  '  if (x >= LIMIT) {', // 4
  '    y = 1;', // 5
  '  }', // 6
  '  return y;', // 7
  '}', // 8
  '',
].join('\n');

function rebreakWith(mutants: readonly Mutant[], calls: LineRange[][] = []): (ranges: LineRange[]) => Promise<readonly Mutant[]> {
  return (ranges) => {
    calls.push(ranges);
    return Promise.resolve(mutants);
  };
}

const noRebreak = (): Promise<readonly Mutant[]> => Promise.reject(new Error('rebreak should not run'));

describe('checkStartFix', () => {
  it('allows task B when every mutant in the ranges is caught', async () => {
    const decision = await checkStartFix({
      file: 'src/a.ts',
      source: SOURCE,
      ranges: [{ startLine: 4, endLine: 6 }],
      mutants: [mutant({ line: 4 }), mutant({ line: 5, status: 'Timeout' }), mutant({ line: 4, endLine: 6, mutator: 'BlockStatement' })],
      rebreak: noRebreak,
    });
    expect(decision.allowed).toBe(true);
    expect(decision.inScope).toHaveLength(3);
    expect(decision.message).toBe('task B may start on src/a.ts: all 3 mutants on line 4-6 caught');
  });

  it('refuses while a mutant survives, and names it', async () => {
    const survivor = mutant({ line: 4, status: 'Survived' });
    const decision = await checkStartFix({
      file: 'src/a.ts',
      source: SOURCE,
      ranges: [{ startLine: 4, endLine: 6 }],
      mutants: [mutant({ line: 5 }), survivor, mutant({ line: 5, status: 'NoCoverage', original: 'y = 1', replacement: 'y = 2' })],
      rebreak: noRebreak,
    });
    expect(decision.allowed).toBe(false);
    if (decision.allowed || decision.reason !== 'not_caught') throw new Error('expected a not_caught refusal');
    expect(decision.notCaught.map((one) => one.key)).toEqual([survivor.key, expect.any(String)]);
    expect(decision.message).toMatch(/^the tests miss 2 of 3 planted bugs \(mutants\) on line 4-6 of src\/a\.ts: src\/a\.ts:4:3 f EqualityOperator: x >= 4 → x > 4; /);
  });

  it('counts Ignored as not caught', async () => {
    const decision = await checkStartFix({
      file: 'src/a.ts',
      source: SOURCE,
      ranges: [{ startLine: 4, endLine: 4 }],
      mutants: [mutant({ line: 4, status: 'Ignored' })],
      rebreak: noRebreak,
    });
    expect(decision).toMatchObject({ allowed: false, reason: 'not_caught' });
  });

  it('allows mutants a person approved, and says a person approved them, never "harmless"', async () => {
    const survivor = mutant({ line: 4, status: 'Survived' });
    const decision = await checkStartFix({
      file: 'src/a.ts',
      source: SOURCE,
      ranges: [{ startLine: 4, endLine: 4 }],
      mutants: [survivor, mutant({ line: 4, mutator: 'ConditionalExpression' })],
      approvedKeys: new Set([survivor.key]),
      rebreak: noRebreak,
    });
    expect(decision.allowed).toBe(true);
    if (!decision.allowed) throw new Error('expected allowed');
    expect(decision.approved).toEqual([survivor]);
    expect(decision.message).toBe('task B may start on src/a.ts: 1 of 2 mutants on line 4 caught, and 1 the tests miss approved by a person');
    expect(decision.message).not.toContain('harmless');
  });

  it('ignores mutants of other files and lines outside the ranges', async () => {
    const decision = await checkStartFix({
      file: 'src/a.ts',
      source: SOURCE,
      ranges: [{ startLine: 4, endLine: 4 }],
      mutants: [mutant({ line: 4 }), mutant({ line: 4, status: 'Survived', file: 'src/b.ts' }), mutant({ line: 7, status: 'Survived' })],
      rebreak: noRebreak,
    });
    expect(decision.allowed).toBe(true);
  });

  describe('empty ranges (decision 1)', () => {
    it('widens an empty range to its enclosing function and breaks that', async () => {
      const calls: LineRange[][] = [];
      const decision = await checkStartFix({
        file: 'src/a.ts',
        source: SOURCE,
        ranges: [{ startLine: 3, endLine: 3 }],
        mutants: [],
        rebreak: rebreakWith([mutant({ line: 4 }), mutant({ line: 2, endLine: 8, mutator: 'BlockStatement' })], calls),
      });
      expect(calls).toEqual([[{ startLine: 2, endLine: 8 }]]);
      expect(decision.allowed).toBe(true);
      expect(decision.ranges).toEqual([{ startLine: 2, endLine: 8 }]);
      expect(decision.widened).toEqual([{ from: { startLine: 3, endLine: 3 }, to: { startLine: 2, endLine: 8 }, functionName: 'f' }]);
    });

    it('treats a range with only invalid mutants as empty', async () => {
      const calls: LineRange[][] = [];
      const decision = await checkStartFix({
        file: 'src/a.ts',
        source: SOURCE,
        ranges: [{ startLine: 3, endLine: 3 }],
        mutants: [mutant({ line: 3, status: 'CompileError' })],
        rebreak: rebreakWith([mutant({ line: 3, status: 'CompileError' }), mutant({ line: 5, status: 'Survived' })], calls),
      });
      expect(calls).toHaveLength(1);
      expect(decision).toMatchObject({ allowed: false, reason: 'not_caught' });
      expect(decision.invalid).toHaveLength(1);
    });

    it('refuses when the widened range finds a mutant the tests miss', async () => {
      const decision = await checkStartFix({
        file: 'src/a.ts',
        source: SOURCE,
        ranges: [{ startLine: 3, endLine: 3 }, { startLine: 5, endLine: 5 }],
        mutants: [mutant({ line: 5 })],
        rebreak: rebreakWith([mutant({ line: 5 }), mutant({ line: 7, status: 'Survived', original: 'y', replacement: '0' })]),
      });
      expect(decision).toMatchObject({ allowed: false, reason: 'not_caught' });
      expect(decision.ranges).toEqual([{ startLine: 2, endLine: 8 }]);
      expect(decision.inScope).toHaveLength(2);
    });

    it('counts a mutant only the widened break finds as approved when a person approved it, so it is never task A\'s work', async () => {
      // Like Actual's months.ts: the issue's line (3) has no mutant, the widened function has two the tests miss, and a
      // person approved one of them in the inbox. The inbox is asked after widening, for every not-caught mutant in scope.
      const approvedOne = mutant({ line: 5, status: 'Survived', original: 'y = 1', replacement: '' });
      const other = mutant({ line: 7, status: 'Survived', original: 'y', replacement: '0' });
      const asked: string[][] = [];
      const approvedKeysOf = (keys: readonly string[]): Promise<ReadonlySet<string>> => {
        asked.push([...keys]);
        return Promise.resolve(new Set(keys.filter((key) => key === approvedOne.key)));
      };
      const decision = await checkStartFix({
        file: 'src/a.ts',
        source: SOURCE,
        ranges: [{ startLine: 3, endLine: 3 }],
        mutants: [],
        approvedKeysOf,
        rebreak: rebreakWith([mutant({ line: 4 }), approvedOne, other]),
      });
      expect(asked).toEqual([[approvedOne.key, other.key]]);
      if (decision.allowed || decision.reason !== 'not_caught') throw new Error('expected a not_caught refusal');
      expect(decision.notCaught).toEqual([other]);
      expect(decision.message).toMatch(/^the tests miss 1 of 3 planted bugs \(mutants\) on line 2-8 of src\/a\.ts \(1 approved by a person\): /);
      expect(decision.message).not.toContain('y = 1');

      // Once the other one is caught (after task A), task B may start: the approved one does not stop it.
      const after = await checkStartFix({
        file: 'src/a.ts',
        source: SOURCE,
        ranges: [{ startLine: 3, endLine: 3 }],
        mutants: [],
        approvedKeysOf,
        rebreak: rebreakWith([mutant({ line: 4 }), approvedOne, { ...other, status: 'Killed', verdict: 'caught' }]),
      });
      expect(after).toMatchObject({ allowed: true, approved: [approvedOne] });
      expect(asked.at(-1)).toEqual([approvedOne.key]);
    });

    it('refuses "nothing to prove" when the function has no mutants either', async () => {
      const decision = await checkStartFix({
        file: 'src/a.ts',
        source: SOURCE,
        ranges: [{ startLine: 3, endLine: 3 }],
        mutants: [],
        rebreak: rebreakWith([mutant({ line: 5, file: 'src/b.ts' })]),
      });
      expect(decision).toMatchObject({ allowed: false, reason: 'nothing_to_prove', emptyRanges: [{ startLine: 2, endLine: 8 }] });
      expect(decision.message).toBe('refused src/a.ts: nothing to prove on line 2-8 (no mutants even in the enclosing function)');
    });

    it('refuses "nothing to prove" outside every function, without breaking again', async () => {
      const decision = await checkStartFix({
        file: 'src/a.ts',
        source: SOURCE,
        ranges: [{ startLine: 1, endLine: 1 }, { startLine: 4, endLine: 4 }],
        mutants: [mutant({ line: 4 })],
        rebreak: noRebreak,
      });
      expect(decision).toMatchObject({ allowed: false, reason: 'nothing_to_prove', emptyRanges: [{ startLine: 1, endLine: 1 }] });
      expect(decision.widened).toEqual([{ from: { startLine: 1, endLine: 1 } }]);
      expect(decision.message).toBe('refused src/a.ts: nothing to prove on line 1 (no mutants, outside every function)');
    });

    it('refuses "nothing to prove" when there are no ranges at all', async () => {
      const decision = await checkStartFix({ file: 'src/a.ts', source: SOURCE, ranges: [], mutants: [mutant({ line: 4 })], rebreak: noRebreak });
      expect(decision).toMatchObject({ allowed: false, reason: 'nothing_to_prove', message: 'refused src/a.ts: nothing to prove (no line ranges)' });
    });
  });
});
