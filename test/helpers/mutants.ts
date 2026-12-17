// Builds mutants for guard and role tests without running Stryker.
import { type Mutant, mutantKey, verdictOf } from '../../src/tools/stryker.ts';

export interface MutantSpec {
  readonly line: number;
  readonly endLine?: number;
  readonly status?: string;
  readonly file?: string;
  readonly functionName?: string;
  readonly mutator?: string;
  readonly original?: string;
  readonly replacement?: string;
  readonly killedBy?: readonly string[];
}

export function mutant(spec: MutantSpec): Mutant {
  const file = spec.file ?? 'src/a.ts';
  const functionName = spec.functionName ?? 'f';
  const mutator = spec.mutator ?? 'EqualityOperator';
  const original = spec.original ?? `x >= ${String(spec.line)}`;
  const replacement = spec.replacement ?? `x > ${String(spec.line)}`;
  const status = spec.status ?? 'Killed';
  return {
    key: mutantKey({ file, functionName, mutator, original, replacement }),
    file,
    functionName,
    mutator,
    original,
    replacement,
    status,
    verdict: verdictOf(status),
    start: { line: spec.line, column: 3 },
    end: { line: spec.endLine ?? spec.line, column: 9 },
    killedBy: (spec.killedBy ?? (status === 'Killed' ? ['t1'] : [])).map((id) => ({ id, name: `test ${id}` })),
    coveredBy: [],
  };
}
