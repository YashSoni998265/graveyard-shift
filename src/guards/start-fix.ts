// The start-fix gate (enforced in code, not in prompts): task B may start only when every mutant in the issues'
// ranges is caught, apart from mutants a person approved (with a reason of their own).
//
// Decision 1: a range with no mutants is widened to its enclosing function and broken again; if it still has no
// mutants, or lies outside every function, the file is refused ("nothing to prove"). An empty range never counts
// as proven. Decision 2: invalid mutants (CompileError, RuntimeError) count neither way, so a range with only
// invalid mutants is empty too.
//
// fileJob calls this right after Break #1 as well: an answer of `not_caught` is not a refusal there but task A's work
// ("the tests miss a planted bug": the Writer writes tests first), and names the effective ranges and the mutants task
// A must catch, so task A works on the widened ranges too. Only `nothing_to_prove` is a refusal.
import { type LineRange, enclosingFunction, formatRange, mergeRanges, rangeContains } from '../tools/source.ts';
import { type Mutant, describeMutant } from '../tools/stryker.ts';

export interface StartFixInput {
  /** The file, relative to the package folder, as in the mutants. */
  readonly file: string;
  /** The file's current source, for finding enclosing functions. */
  readonly source: string;
  /** The issues' line ranges. */
  readonly ranges: readonly LineRange[];
  /** The mutants of the latest break of these ranges. */
  readonly mutants: readonly Mutant[];
  /** Keys of mutants a person approved. */
  readonly approvedKeys?: ReadonlySet<string>;
  /**
   * Looks up which of these not-caught mutants a person approved (the approval inbox). It is asked once, after widening,
   * for every not-caught mutant in scope: also those only the widened break found, so an approved mutant never becomes
   * task A's work.
   */
  readonly approvedKeysOf?: (keys: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Breaks the given (widened) ranges and returns their mutants: the Breaker, in practice. */
  readonly rebreak: (ranges: LineRange[]) => Promise<readonly Mutant[]>;
}

/** An empty range and what it was widened to. */
export interface Widening {
  readonly from: LineRange;
  /** The enclosing function's lines; absent when the range lies outside every function. */
  readonly to?: LineRange;
  readonly functionName?: string;
}

interface DecisionBase {
  /** The ranges the decision covers: the issues' ranges with empty ones widened. */
  readonly ranges: readonly LineRange[];
  readonly widened: readonly Widening[];
  /** Every valid mutant in `ranges`. */
  readonly inScope: readonly Mutant[];
  /** Invalid mutants in `ranges`, for the log. */
  readonly invalid: readonly Mutant[];
  /** One line for night.log. */
  readonly message: string;
}

export type StartFixDecision =
  | (DecisionBase & { readonly allowed: true; readonly approved: readonly Mutant[] })
  | (DecisionBase & { readonly allowed: false; readonly reason: 'not_caught'; readonly notCaught: readonly Mutant[] })
  | (DecisionBase & {
      readonly allowed: false;
      readonly reason: 'nothing_to_prove';
      /** The ranges that have no mutants even after widening. */
      readonly emptyRanges: readonly LineRange[];
    });

function inRange(mutant: Mutant, range: LineRange): boolean {
  return rangeContains(range, mutant.start.line, mutant.end.line);
}

function inAny(mutant: Mutant, ranges: readonly LineRange[]): boolean {
  return ranges.some((range) => inRange(mutant, range));
}

function uniqueByKey(mutants: readonly Mutant[]): Mutant[] {
  const byKey = new Map<string, Mutant>();
  for (const mutant of mutants) {
    if (!byKey.has(mutant.key)) byKey.set(mutant.key, mutant);
  }
  return [...byKey.values()];
}

function rangesText(ranges: readonly LineRange[]): string {
  return ranges.map(formatRange).join(', ');
}

/** Decides whether task B may start on `file`. Never throws for a refusal; it returns one. */
export async function checkStartFix(input: StartFixInput): Promise<StartFixDecision> {
  const approvedKeys = input.approvedKeys ?? new Set<string>();
  const ranges = mergeRanges(input.ranges);
  const ofFile = input.mutants.filter((mutant) => mutant.file === input.file);
  const isValid = (mutant: Mutant): boolean => mutant.verdict !== 'invalid';

  if (ranges.length === 0) {
    return {
      allowed: false,
      reason: 'nothing_to_prove',
      ranges,
      widened: [],
      inScope: [],
      invalid: [],
      emptyRanges: [],
      message: `refused ${input.file}: nothing to prove (no line ranges)`,
    };
  }

  const kept: LineRange[] = [];
  const widened: Widening[] = [];
  for (const range of ranges) {
    if (ofFile.some((mutant) => isValid(mutant) && inRange(mutant, range))) {
      kept.push(range);
      continue;
    }
    const fn = enclosingFunction(input.source, input.file, range);
    widened.push(
      fn === undefined
        ? { from: range }
        : { from: range, to: { startLine: fn.startLine, endLine: fn.endLine }, functionName: fn.name },
    );
  }

  const outside = widened.filter((widening) => widening.to === undefined).map((widening) => widening.from);
  if (outside.length > 0) {
    const invalid = ofFile.filter((mutant) => !isValid(mutant) && inAny(mutant, ranges));
    return {
      allowed: false,
      reason: 'nothing_to_prove',
      ranges,
      widened,
      inScope: [],
      invalid,
      emptyRanges: outside,
      message: `refused ${input.file}: nothing to prove on line ${rangesText(outside)} (no mutants, outside every function)`,
    };
  }

  const wideRanges = mergeRanges(widened.flatMap((widening) => (widening.to === undefined ? [] : [widening.to])));
  const all = wideRanges.length === 0 ? ofFile : uniqueByKey([...ofFile, ...(await input.rebreak(wideRanges)).filter((m) => m.file === input.file)]);
  const effective = mergeRanges([...kept, ...wideRanges]);

  const stillEmpty = wideRanges.filter((range) => !all.some((mutant) => isValid(mutant) && inRange(mutant, range)));
  const inScope = all.filter((mutant) => isValid(mutant) && inAny(mutant, effective));
  const invalid = all.filter((mutant) => !isValid(mutant) && inAny(mutant, effective));
  const base = { ranges: effective, widened, inScope, invalid };

  if (stillEmpty.length > 0) {
    return {
      ...base,
      allowed: false,
      reason: 'nothing_to_prove',
      emptyRanges: stillEmpty,
      message: `refused ${input.file}: nothing to prove on line ${rangesText(stillEmpty)} (no mutants even in the enclosing function)`,
    };
  }

  const missed = inScope.filter((mutant) => mutant.verdict === 'not_caught');
  const unknown = missed.filter((mutant) => !approvedKeys.has(mutant.key)).map((mutant) => mutant.key);
  const looked = input.approvedKeysOf === undefined || unknown.length === 0 ? new Set<string>() : await input.approvedKeysOf(unknown);
  const isApproved = (mutant: Mutant): boolean => approvedKeys.has(mutant.key) || looked.has(mutant.key);
  const notCaught = missed.filter((mutant) => !isApproved(mutant));
  const approved = missed.filter(isApproved);
  // Approved means a person accepted the mutant, with a reason of their own: never "harmless" on the crew's word.
  const approvedText = approved.length > 0 ? ` (${String(approved.length)} approved by a person)` : '';
  if (notCaught.length > 0) {
    return {
      ...base,
      allowed: false,
      reason: 'not_caught',
      notCaught,
      message:
        `the tests miss ${String(notCaught.length)} of ${String(inScope.length)} planted bugs (mutants) on line ${rangesText(effective)} of ${input.file}${approvedText}: ` +
        notCaught.map(describeMutant).join('; '),
    };
  }

  return {
    ...base,
    allowed: true,
    approved,
    message:
      approved.length === 0
        ? `task B may start on ${input.file}: all ${String(inScope.length)} mutants on line ${rangesText(effective)} caught`
        : `task B may start on ${input.file}: ${String(inScope.length - approved.length)} of ${String(inScope.length)} mutants on line ${rangesText(effective)} caught, ` +
          `and ${String(approved.length)} the tests miss approved by a person`,
  };
}
