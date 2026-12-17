// The core proof (docs/plan.md §5 step 5), on practice/ with real Stryker runs: the Breaker finds the known
// surviving mutants in the issues' ranges, start-fix refuses task B until tests catch them, and allows it after.
// It needs practice/'s own install (`npm ci --prefix practice`). Each run works on a copy of practice/, so the
// repo's copy stays as it is.
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkStartFix } from '../src/guards/start-fix.ts';
import { type BreakResult, breakFile } from '../src/roles/breaker.ts';
import { issuesByFile, rangesForIssues, readIssuesFile } from '../src/tools/issues.ts';
import type { LineRange } from '../src/tools/source.ts';
import type { Mutant } from '../src/tools/stryker.ts';

const PRACTICE = join(import.meta.dirname, '..', 'practice');
const STRYKER_TIMEOUT_MS = 180_000;

/** Tests a Writer would add in task A: they sit on the boundaries the practice tests miss. */
const BOUNDARY_TESTS = `import { describe, expect, it } from 'vitest';
import { discountRate, shippingCost } from '../src/pricing.ts';

describe('boundaries', () => {
  it('gives everyone else 5 % from exactly 100 on', () => {
    expect(discountRate(100, false)).toBe(0.05);
  });

  it('ships free from exactly 50 on', () => {
    expect(shippingCost(50, false)).toBe(0);
  });
});
`;

let root = '';
let work = '';
let outDir = '';

/** One mutant as people read it, without its key or test ids. */
function summary(mutant: Mutant): string {
  return `${String(mutant.start.line)} ${mutant.functionName} ${mutant.mutator}: ${mutant.original} → ${mutant.replacement} (${mutant.status})`;
}

function breakPractice(file: string, ranges: readonly LineRange[], label: string): Promise<BreakResult> {
  return breakFile({ packageDir: work, file, ranges, testRunner: 'vitest', outDir, label, timeoutMs: STRYKER_TIMEOUT_MS });
}

function practiceRanges(file: string): LineRange[] {
  return rangesForIssues(issuesByFile(readIssuesFile(join(work, 'issues.json'))).get(file) ?? []).ranges;
}

beforeAll(() => {
  if (!existsSync(join(PRACTICE, 'node_modules', '@stryker-mutator', 'core'))) {
    throw new Error('practice/ is not installed: run `npm ci --prefix practice` first');
  }
  // realpath: on macOS the temp folder is behind a symlink, and Vitest finds no tests through it.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'graveyard-practice-')));
  work = join(root, 'practice');
  outDir = join(root, 'runs', 'files', 'practice');
  cpSync(PRACTICE, work, {
    recursive: true,
    filter: (source) => !/[/\\](node_modules|reports|\.stryker-tmp)$/.test(source),
  });
  symlinkSync(join(PRACTICE, 'node_modules'), join(work, 'node_modules'), 'dir');
});

afterAll(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

describe('the proof on practice/', () => {
  let first: BreakResult;
  let widened: readonly Mutant[] = [];
  const rebreak = async (ranges: LineRange[]): Promise<readonly Mutant[]> => {
    widened = (await breakPractice('src/pricing.ts', ranges, `widened-${String(Date.now())}`)).mutants;
    return widened;
  };

  it(
    'Break #1 finds the known surviving mutants in src/pricing.ts, and only in the issues\u2019 ranges',
    async () => {
      expect(practiceRanges('src/pricing.ts')).toEqual([
        { startLine: 11, endLine: 11 },
        { startLine: 23, endLine: 27 },
        { startLine: 33, endLine: 33 },
      ]);
      first = await breakPractice('src/pricing.ts', practiceRanges('src/pricing.ts'), 'mutants-1');
      expect(first.notCaught.map(summary)).toEqual([
        '23 discountRate EqualityOperator: total >= 100 → total > 100 (Survived)',
        '33 shippingCost EqualityOperator: total >= 50 → total > 50 (Survived)',
      ]);
      expect(first.invalid).toEqual([]);
      expect(first.caught.length).toBeGreaterThan(0);
      for (const mutant of first.caught) {
        expect(mutant.killedBy.length, summary(mutant)).toBeGreaterThan(0);
        expect(mutant.start.line === 11 || mutant.start.line >= 23).toBe(true);
      }
      // Line 21 has a surviving mutant too, but no issue points there, so it is not mutated.
      expect(first.mutants.some((mutant) => mutant.start.line === 21)).toBe(false);
      // Line 11 (a type annotation) has no mutants: start-fix widens it.
      expect(first.mutants.some((mutant) => mutant.start.line === 11)).toBe(false);
      expect(existsSync(join(outDir, 'mutants-1.json'))).toBe(true);
    },
    STRYKER_TIMEOUT_MS,
  );

  it(
    'start-fix refuses task B, widening line 11 to subtotal, and names the surviving mutants',
    async () => {
      const decision = await checkStartFix({
        file: 'src/pricing.ts',
        source: readFileSync(join(work, 'src', 'pricing.ts'), 'utf8'),
        ranges: practiceRanges('src/pricing.ts'),
        mutants: first.mutants,
        rebreak,
      });
      expect(decision.widened).toEqual([{ from: { startLine: 11, endLine: 11 }, to: { startLine: 10, endLine: 16 }, functionName: 'subtotal' }]);
      expect(widened.length).toBeGreaterThan(0);
      expect(widened.every((mutant) => mutant.functionName === 'subtotal' && mutant.verdict === 'caught')).toBe(true);
      expect(decision.ranges).toEqual([
        { startLine: 10, endLine: 16 },
        { startLine: 23, endLine: 27 },
        { startLine: 33, endLine: 33 },
      ]);
      expect(decision).toMatchObject({ allowed: false, reason: 'not_caught' });
      if (decision.allowed || decision.reason !== 'not_caught') return;
      expect(decision.notCaught.map((mutant) => mutant.key)).toEqual(first.notCaught.map((mutant) => mutant.key));
    },
    STRYKER_TIMEOUT_MS,
  );

  it(
    'after task A adds boundary tests, every mutant is caught by them and start-fix allows task B',
    async () => {
      writeFileSync(join(work, 'test', 'pricing.boundaries.test.ts'), BOUNDARY_TESTS);
      const second = await breakPractice('src/pricing.ts', practiceRanges('src/pricing.ts'), 'mutants-2');
      expect(second.notCaught).toEqual([]);
      for (const survivor of first.notCaught) {
        const now = second.mutants.find((mutant) => mutant.key === survivor.key);
        expect(now?.status, summary(survivor)).toBe('Killed');
        expect(now?.killedBy.map((test) => test.name).join(' | ')).toMatch(/^boundaries > /);
      }
      const decision = await checkStartFix({
        file: 'src/pricing.ts',
        source: readFileSync(join(work, 'src', 'pricing.ts'), 'utf8'),
        ranges: practiceRanges('src/pricing.ts'),
        mutants: second.mutants,
        rebreak,
      });
      expect(decision.allowed).toBe(true);
      expect(decision.message).toMatch(/^task B may start on src\/pricing\.ts: all \d+ mutants on line 10-16, 23-27, 33 caught$/);
    },
    STRYKER_TIMEOUT_MS * 2,
  );

  it(
    'src/text.ts: the survivor on line 7 is found, and the unused import on line 3 has nothing to prove',
    async () => {
      const result = await breakPractice('src/text.ts', practiceRanges('src/text.ts'), 'text-mutants-1');
      expect(result.notCaught.map(summary)).toEqual(['7 truncate EqualityOperator: text.length <= max → text.length < max (Survived)']);
      const decision = await checkStartFix({
        file: 'src/text.ts',
        source: readFileSync(join(work, 'src', 'text.ts'), 'utf8'),
        ranges: practiceRanges('src/text.ts'),
        mutants: result.mutants,
        rebreak: () => Promise.reject(new Error('an import has no function to widen to')),
      });
      expect(decision).toMatchObject({ allowed: false, reason: 'nothing_to_prove', emptyRanges: [{ startLine: 3, endLine: 3 }] });
    },
    STRYKER_TIMEOUT_MS,
  );
});
